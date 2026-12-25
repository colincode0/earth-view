import { getLatestCompleteDate } from "@/lib/dates";
import { composeDays, daysToCompose } from "@/lib/partialDay";
import type { BoundingBox, GibsTiles, ImageryProvider, ImageryRequest } from "@/types/imagery";

const GIBS_TILE_URL = "https://gibs.earthdata.nasa.gov/wmts/epsg4326/best";
const GIBS_WMS_URL = "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi";

type GibsLayerConfig = {
  id: string;
  layerId: string;
  name: string;
  satellite: string;
  category: string;
  resolution: number;
  summary: string;
  bestFor: string;
  caveat: string;
  overlayOnly?: boolean;
  displayGain?: number;
  tiles?: GibsTiles;
  hasPartialDays?: boolean;
  gapMaskLayerId?: string;
};

function bboxParam(bbox: BoundingBox) {
  return [bbox.minLat, bbox.minLon, bbox.maxLat, bbox.maxLon]
    .map((value) => Number(value.toFixed(4)))
    .join(",");
}

export function buildGibsWmsUrl(
  layerId: string,
  params: ImageryRequest,
  options?: { transparent?: boolean; lossless?: boolean },
) {
  const search = new URLSearchParams({
    SERVICE: "WMS",
    REQUEST: "GetMap",
    VERSION: "1.3.0",
    LAYERS: layerId,
    CRS: "EPSG:4326",
    TIME: params.date,
    WIDTH: String(params.width),
    HEIGHT: String(params.height),
    BBOX: bboxParam(params.bbox),
    // JPEG is 10-16x smaller, but has no transparency.
    FORMAT: options?.transparent || options?.lossless ? "image/png" : "image/jpeg",
    TRANSPARENT: options?.transparent ? "TRUE" : "FALSE",
  });

  return `${GIBS_WMS_URL}?${search.toString()}`;
}

export function buildGibsTileUrl(
  layerId: string,
  date: string,
  tiles: GibsTiles,
  zoom: number,
  row: number,
  column: number,
) {
  return `${GIBS_TILE_URL}/${layerId}/default/${date}/${tiles.matrixSet}/${zoom}/${row}/${column}.${tiles.format}`;
}

export function buildGlobalGibsTextureUrl(
  layerId: string,
  date: string,
  options?: { transparent?: boolean; width?: number },
) {
  const width = options?.width ?? 4096;
  return buildGibsWmsUrl(
    layerId,
    {
      date,
      width,
      height: width / 2,
      bbox: {
        minLat: -90,
        minLon: -180,
        maxLat: 90,
        maxLon: 180,
      },
    },
    { transparent: options?.transparent },
  );
}

async function fetchBitmap(url: string, signal?: AbortSignal) {
  const response = await fetch(url, { signal });

  // GIBS reports errors as XML, sometimes with a 200 status.
  if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) {
    throw new Error("NASA GIBS imagery is unavailable right now.");
  }

  return createImageBitmap(await response.blob());
}

/** A view of a daily layer, with today's gaps filled in by the days before. */
export function fetchGapFreeView(
  layerId: string,
  params: ImageryRequest,
  gapMaskLayerId?: string,
) {
  const fetchDay = (id: string) => (date: string) =>
    fetchBitmap(buildGibsWmsUrl(id, { ...params, date }), params.signal);

  return composeDays(daysToCompose(params.date), params, fetchDay(layerId), {
    signal: params.signal,
    fetchGapMask: gapMaskLayerId ? fetchDay(gapMaskLayerId) : undefined,
  });
}

// Adds the image onto itself, which works in browsers without canvas filters.
async function brightenImage(url: string, gain: number, signal?: AbortSignal) {
  const bitmap = await fetchBitmap(url, signal);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext("2d");

  if (!context) {
    throw new Error("This browser could not compose the imagery.");
  }

  context.globalCompositeOperation = "lighter";

  for (let remaining = gain; remaining > 0; remaining -= 1) {
    context.globalAlpha = Math.min(1, remaining);
    context.drawImage(bitmap, 0, 0);
  }

  bitmap.close();

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Could not compose the imagery."))),
      "image/png",
    );
  });
}

/** For opaque canvases only: JPEG has no transparency. */
export function canvasToJpeg(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Could not compose the imagery."))),
      "image/jpeg",
      0.95,
    );
  });
}

export class GibsProvider implements ImageryProvider {
  id: string;
  layerId: string;
  name: string;
  satellite: string;
  category: string;
  resolution: number;
  summary: string;
  bestFor: string;
  caveat: string;
  requiresAuth = false;
  loadingMessage?: string;
  sentinelVariantId?: string;
  overlayOnly: boolean;
  displayGain?: number;
  tiles?: GibsTiles;
  hasPartialDays: boolean;
  gapMaskLayerId?: string;

  constructor(config: GibsLayerConfig) {
    this.id = config.id;
    this.layerId = config.layerId;
    this.name = config.name;
    this.satellite = config.satellite;
    this.category = config.category;
    this.resolution = config.resolution;
    this.summary = config.summary;
    this.bestFor = config.bestFor;
    this.caveat = config.caveat;
    this.overlayOnly = config.overlayOnly ?? false;
    this.displayGain = config.displayGain;
    this.tiles = config.tiles;
    this.hasPartialDays = config.hasPartialDays ?? false;
    this.gapMaskLayerId = config.gapMaskLayerId;
  }

  resolveDate(date: string) {
    const complete = getLatestCompleteDate();
    return !this.hasPartialDays && date > complete ? complete : date;
  }

  async fetchImage(params: ImageryRequest) {
    const date = this.resolveDate(params.date);

    if (daysToCompose(date).length > 1) {
      return canvasToJpeg(
        await fetchGapFreeView(this.layerId, { ...params, date }, this.gapMaskLayerId),
      );
    }

    const url = buildGibsWmsUrl(
      this.layerId,
      { ...params, date },
      // Brightening would also amplify JPEG artifacts.
      { lossless: this.displayGain !== undefined },
    );

    return this.displayGain ? brightenImage(url, this.displayGain, params.signal) : url;
  }
}
