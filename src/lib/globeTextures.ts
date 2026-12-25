import { CanvasTexture, RepeatWrapping, SRGBColorSpace } from "three";
import { buildGibsTileUrl, buildGlobalGibsTextureUrl } from "@/providers/GibsProvider";
import { composeDays, daysToCompose } from "@/lib/partialDay";
import type { GibsTiles } from "@/types/imagery";

export type GlobeTextureSource = {
  layerId: string;
  date: string;
  tiles?: GibsTiles;
  gapMaskLayerId?: string;
  detail: "preview" | "full";
  transparent?: boolean;
};

type CachedTexture = {
  promise: Promise<CanvasTexture>;
  texture?: CanvasTexture;
  controller: AbortController;
  refs: number;
  lastUsed: number;
};

const TILE_SIZE = 512;
// Zoom levels of the GIBS EPSG:4326 grids that cover the globe exactly.
const TILE_GRIDS = {
  preview: { zoom: 3, columns: 10, rows: 5 },
  full: { zoom: 4, columns: 20, rows: 10 },
} as const;
const TEXTURE_WIDTHS = { preview: 5120, full: 8192 } as const;
const WMS_WIDTHS = { preview: 4096, full: 8192 } as const;
const TILE_CONCURRENCY = 16;
// Textures kept after they leave the globe, so switching back is instant.
const MAX_UNUSED_TEXTURES = 2;

const cache = new Map<string, CachedTexture>();

export function globeTextureKey(source: GlobeTextureSource) {
  return [source.layerId, source.date, source.detail].join("|");
}

async function fetchBitmap(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal });

  // GIBS reports errors as XML, sometimes with a 200 status.
  if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) {
    throw new Error("NASA GIBS imagery is unavailable right now.");
  }

  return createImageBitmap(await response.blob());
}

function createCanvas(width: number, opaque: boolean) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = width / 2;
  const context = canvas.getContext("2d");

  if (!context) {
    throw new Error("This browser could not compose the imagery.");
  }

  if (opaque) {
    context.fillStyle = "#000";
    context.fillRect(0, 0, canvas.width, canvas.height);
  }

  return { canvas, context };
}

// GIBS renders a WMS world map on request, which takes many seconds. Its tiles
// are made in advance, so stitching them together is several times faster.
async function loadFromTiles(
  source: GlobeTextureSource,
  tiles: GibsTiles,
  width: number,
  signal: AbortSignal,
) {
  const { zoom, columns, rows } = TILE_GRIDS[source.detail];
  const { canvas, context } = createCanvas(width, !source.transparent);
  const scale = width / (columns * TILE_SIZE);
  // Whole-pixel edges, so scaled tiles meet without seams.
  const edge = (index: number) => Math.round(index * TILE_SIZE * scale);
  const queue = Array.from({ length: columns * rows }, (_, index) => ({
    column: index % columns,
    row: Math.floor(index / columns),
  }));
  const dates = daysToCompose(source.date);
  let next = 0;

  async function fetchDayTile(layerId: string, date: string, row: number, column: number) {
    const url = buildGibsTileUrl(layerId, date, tiles, zoom, row, column);

    return fetchBitmap(url, signal).catch(() => {
      signal.throwIfAborted();
      return fetchBitmap(url, signal);
    });
  }

  async function drawTiles() {
    while (next < queue.length) {
      const { column, row } = queue[next];
      next += 1;
      const maskLayerId = source.gapMaskLayerId;
      const image =
        dates.length > 1
          ? await composeDays(
              dates,
              { width: TILE_SIZE, height: TILE_SIZE },
              (date) => fetchDayTile(source.layerId, date, row, column),
              {
                signal,
                fetchGapMask: maskLayerId
                  ? (date) => fetchDayTile(maskLayerId, date, row, column)
                  : undefined,
              },
            )
          : await fetchDayTile(source.layerId, source.date, row, column);
      signal.throwIfAborted();
      const x = edge(column);
      const y = edge(row);
      context.drawImage(image, x, y, edge(column + 1) - x, edge(row + 1) - y);
      if (image instanceof ImageBitmap) image.close();
    }
  }

  await Promise.all(Array.from({ length: TILE_CONCURRENCY }, drawTiles));
  return canvas;
}

async function loadFromWms(source: GlobeTextureSource, maxSize: number, signal: AbortSignal) {
  const width = Math.min(WMS_WIDTHS[source.detail], maxSize);
  const fetchDay = (layerId: string) => (date: string) =>
    fetchBitmap(
      buildGlobalGibsTextureUrl(layerId, date, { transparent: source.transparent, width }),
      signal,
    );

  return composeDays(
    daysToCompose(source.date),
    { width, height: width / 2 },
    fetchDay(source.layerId),
    {
      signal,
      fetchGapMask: source.gapMaskLayerId ? fetchDay(source.gapMaskLayerId) : undefined,
    },
  );
}

async function loadTexture(
  source: GlobeTextureSource,
  limits: { maxSize: number; anisotropy: number },
  controller: AbortController,
) {
  const { signal } = controller;
  let canvas: HTMLCanvasElement;

  if (source.tiles) {
    const width = Math.min(TEXTURE_WIDTHS[source.detail], limits.maxSize);
    const tileController = new AbortController();
    const stopTiles = () => tileController.abort();
    signal.addEventListener("abort", stopTiles, { once: true });

    try {
      canvas = await loadFromTiles(source, source.tiles, width, tileController.signal);
    } catch {
      // Cancel the remaining tiles before falling back to one rendered image.
      stopTiles();
      signal.throwIfAborted();
      canvas = await loadFromWms(source, limits.maxSize, signal);
    } finally {
      signal.removeEventListener("abort", stopTiles);
    }
  } else {
    canvas = await loadFromWms(source, limits.maxSize, signal);
  }

  signal.throwIfAborted();
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.offset.x = 0.5;
  texture.anisotropy = limits.anisotropy;
  return texture;
}

function disposeTexture(texture: CanvasTexture) {
  texture.dispose();
  // Frees the pixels now rather than at the next garbage collection.
  texture.image.width = 0;
  texture.image.height = 0;
}

function pruneCache() {
  const unused = [...cache.entries()]
    .filter(([, entry]) => entry.refs === 0 && entry.texture)
    .sort(([, a], [, b]) => b.lastUsed - a.lastUsed);

  for (const [key, entry] of unused.slice(MAX_UNUSED_TEXTURES)) {
    cache.delete(key);
    if (entry.texture) disposeTexture(entry.texture);
  }
}

export function retainGlobeTexture(
  source: GlobeTextureSource,
  limits: { maxSize: number; anisotropy: number },
) {
  const key = globeTextureKey(source);
  let entry = cache.get(key);

  if (!entry) {
    const controller = new AbortController();
    const created: CachedTexture = {
      controller,
      refs: 0,
      lastUsed: Date.now(),
      promise: loadTexture(source, limits, controller).then(
        (texture) => {
          created.texture = texture;
          return texture;
        },
        (error: unknown) => {
          if (cache.get(key) === created) cache.delete(key);
          throw error;
        },
      ),
    };
    cache.set(key, created);
    entry = created;
  }

  const retained = entry;
  retained.refs += 1;

  function release() {
    retained.refs -= 1;
    retained.lastUsed = Date.now();

    // Deferred so an immediate re-mount can pick the same request back up.
    window.setTimeout(() => {
      if (retained.refs > 0) return;

      if (!retained.texture && cache.get(key) === retained) {
        cache.delete(key);
        retained.controller.abort();
      }

      pruneCache();
    }, 0);
  }

  return { promise: retained.promise, release };
}
