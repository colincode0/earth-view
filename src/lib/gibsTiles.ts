import { buildGibsTileUrl } from "@/providers/GibsProvider";
import type { GibsTiles, ImageryRequest } from "@/types/imagery";

const TILE_SIZE = 512;
// Width of one tile at zoom 0. Each level halves it.
const BASE_TILE_DEGREES = 288;
// How far tiles may be stretched before the next, 4x larger, level is used.
const MAX_STRETCH = 1.25;
const MAX_CACHE_BYTES = 64 * 1024 * 1024;

// GIBS marks tiles as uncacheable, so panning would download them all again.
const tileCache = new Map<string, Blob>();
let tileCacheBytes = 0;

function rememberTile(url: string, blob: Blob) {
  if (tileCache.has(url)) return;

  tileCache.set(url, blob);
  tileCacheBytes += blob.size;

  for (const [oldestUrl, oldest] of tileCache) {
    if (tileCacheBytes <= MAX_CACHE_BYTES) break;
    tileCache.delete(oldestUrl);
    tileCacheBytes -= oldest.size;
  }
}

async function downloadTile(url: string, signal?: AbortSignal) {
  const response = await fetch(url, { signal });

  // GIBS reports errors as XML, sometimes with a 200 status.
  if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) {
    throw new Error("NASA GIBS imagery is unavailable right now.");
  }

  return response.blob();
}

export async function fetchTile(url: string, signal?: AbortSignal) {
  const cached = tileCache.get(url);

  if (cached) {
    // Re-inserted so the least recently used tile is always first.
    tileCache.delete(url);
    tileCache.set(url, cached);
    return createImageBitmap(cached);
  }

  const blob = await downloadTile(url, signal).catch(() => {
    signal?.throwIfAborted();
    return downloadTile(url, signal);
  });
  rememberTile(url, blob);
  return createImageBitmap(blob);
}

function zoomForResolution(degreesPerPixel: number, maxZoom: number) {
  const exact = Math.log2(BASE_TILE_DEGREES / TILE_SIZE / degreesPerPixel);

  return Math.min(maxZoom, Math.max(0, Math.ceil(exact - Math.log2(MAX_STRETCH))));
}

/** Stitches a view of any size from ready-made tiles. Later layers go on top. */
export async function renderTiles(
  layerIds: string[],
  tiles: GibsTiles,
  maxZoom: number,
  { bbox, date, width, height, signal }: ImageryRequest,
) {
  const lonSpan = bbox.maxLon - bbox.minLon;
  const latSpan = bbox.maxLat - bbox.minLat;
  const zoom = zoomForResolution(lonSpan / width, maxZoom);
  const tileDegrees = BASE_TILE_DEGREES / 2 ** zoom;
  const lastColumn = Math.ceil(360 / tileDegrees) - 1;
  const lastRow = Math.ceil(180 / tileDegrees) - 1;
  const firstVisibleColumn = Math.floor((bbox.minLon + 180) / tileDegrees);
  const firstVisibleRow = Math.floor((90 - bbox.maxLat) / tileDegrees);
  const lastVisibleColumn = Math.min(
    lastColumn,
    Math.ceil((bbox.maxLon + 180) / tileDegrees) - 1,
  );
  const lastVisibleRow = Math.min(lastRow, Math.ceil((90 - bbox.minLat) / tileDegrees) - 1);
  // Whole-pixel edges, so scaled tiles meet without seams.
  const left = (column: number) =>
    Math.round(((column * tileDegrees - 180 - bbox.minLon) / lonSpan) * width);
  const top = (row: number) =>
    Math.round(((bbox.maxLat - 90 + row * tileDegrees) / latSpan) * height);

  const positions: { layerId: string; row: number; column: number }[] = [];

  for (const layerId of layerIds) {
    for (let row = firstVisibleRow; row <= lastVisibleRow; row += 1) {
      for (let column = firstVisibleColumn; column <= lastVisibleColumn; column += 1) {
        positions.push({ layerId, row, column });
      }
    }
  }

  const bitmaps = await Promise.all(
    positions.map(({ layerId, row, column }) =>
      fetchTile(buildGibsTileUrl(layerId, date, tiles, zoom, row, column), signal),
    ),
  );
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");

  if (!context) {
    throw new Error("This browser could not compose the imagery.");
  }

  positions.forEach(({ row, column }, index) => {
    const x = left(column);
    const y = top(row);
    context.drawImage(bitmaps[index], x, y, left(column + 1) - x, top(row + 1) - y);
    bitmaps[index].close();
  });

  return canvas;
}
