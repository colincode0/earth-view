import type { BoundingBox, ImageryProvider, ImageryRequest } from "@/types/imagery";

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
  fixedDate?: string;
  endDate?: string;
  displayGain?: number;
};

function bboxParam(bbox: BoundingBox) {
  return [bbox.minLat, bbox.minLon, bbox.maxLat, bbox.maxLon]
    .map((value) => Number(value.toFixed(4)))
    .join(",");
}

export function buildGibsWmsUrl(
  layerId: string,
  params: ImageryRequest,
  options?: { transparent?: boolean },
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
    FORMAT: "image/png",
    TRANSPARENT: options?.transparent ? "TRUE" : "FALSE",
  });

  return `${GIBS_WMS_URL}?${search.toString()}`;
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

// Adds the image onto itself, which works in browsers without canvas filters.
async function brightenImage(url: string, gain: number, signal?: AbortSignal) {
  const response = await fetch(url, { signal });

  if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) {
    throw new Error("NASA GIBS imagery is unavailable right now.");
  }

  const bitmap = await createImageBitmap(await response.blob());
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
  fixedDate?: string;
  endDate?: string;
  displayGain?: number;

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
    this.fixedDate = config.fixedDate;
    this.endDate = config.endDate;
    this.displayGain = config.displayGain;
  }

  resolveDate(date: string) {
    if (this.fixedDate) {
      return this.fixedDate;
    }

    return this.endDate && date > this.endDate ? this.endDate : date;
  }

  async fetchImage(params: ImageryRequest) {
    const url = buildGibsWmsUrl(this.layerId, {
      ...params,
      date: this.resolveDate(params.date),
    });

    return this.displayGain ? brightenImage(url, this.displayGain, params.signal) : url;
  }
}
