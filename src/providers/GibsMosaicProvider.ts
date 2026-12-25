import { buildGibsWmsUrl } from "@/providers/GibsProvider";
import type { ImageryProvider, ImageryRequest } from "@/types/imagery";

// Days fetched per round. Later rounds only run while there are still gaps.
const DAYS_PER_ROUND = 3;
const COVERAGE_SAMPLE_SIZE = 64;
const COMPLETE_COVERAGE = 0.995;
const DAY_MS = 24 * 60 * 60 * 1000;

type GibsMosaicConfig = {
  id: string;
  mosaicLayerIds: string[];
  name: string;
  satellite: string;
  category: string;
  resolution: number;
  lookbackDays: number;
  // Daily global layer drawn beneath the mosaic where no pass was found.
  gapFill?: { layerId: string; name: string };
  minLonSpan: number;
  summary: string;
  bestFor: string;
  caveat: string;
  loadingMessage?: string;
};

function daysBefore(date: string, days: number) {
  return new Date(new Date(`${date}T00:00:00Z`).getTime() - days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

async function fetchBitmap(url: string, signal?: AbortSignal) {
  const response = await fetch(url, { signal });

  // GIBS reports WMS errors as XML with a 200 status.
  if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) {
    throw new Error("NASA GIBS imagery is unavailable right now.");
  }

  return createImageBitmap(await response.blob());
}

function createCanvas(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");

  if (!context) {
    throw new Error("This browser could not compose the imagery.");
  }

  return { canvas, context };
}

function measureCoverage(source: HTMLCanvasElement | ImageBitmap) {
  const { context } = createCanvas(COVERAGE_SAMPLE_SIZE, COVERAGE_SAMPLE_SIZE);
  context.drawImage(source, 0, 0, COVERAGE_SAMPLE_SIZE, COVERAGE_SAMPLE_SIZE);
  const { data } = context.getImageData(0, 0, COVERAGE_SAMPLE_SIZE, COVERAGE_SAMPLE_SIZE);
  let covered = 0;

  for (let index = 3; index < data.length; index += 4) {
    if (data[index] > 127) {
      covered += 1;
    }
  }

  return covered / (COVERAGE_SAMPLE_SIZE * COVERAGE_SAMPLE_SIZE);
}

function canvasToBlob(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Could not compose the imagery."))),
      "image/png",
    );
  });
}

/**
 * High-resolution GIBS layers only cover narrow strips each day. This provider
 * stacks the newest passes first and works back in time until the view is full.
 */
export class GibsMosaicProvider implements ImageryProvider {
  id: string;
  name: string;
  satellite: string;
  category: string;
  resolution: number;
  requiresAuth = false;
  summary: string;
  bestFor: string;
  caveat: string;
  loadingMessage?: string;
  isMosaic = true;
  minLonSpan: number;
  gapFillName?: string;
  private config: GibsMosaicConfig;

  constructor(config: GibsMosaicConfig) {
    this.config = config;
    this.id = config.id;
    this.name = config.name;
    this.satellite = config.satellite;
    this.category = config.category;
    this.resolution = config.resolution;
    this.summary = config.summary;
    this.bestFor = config.bestFor;
    this.caveat = config.caveat;
    this.loadingMessage = config.loadingMessage;
    this.minLonSpan = config.minLonSpan;
    this.gapFillName = config.gapFill?.name;
  }

  resolveDate(date: string) {
    return date;
  }

  async fetchImage(params: ImageryRequest) {
    const { canvas, context } = createCanvas(params.width, params.height);
    // Everything drawn later lands underneath what is already there.
    context.globalCompositeOperation = "destination-over";

    const gapFill = this.config.gapFill;
    const gapFillRequest = gapFill
      ? fetchBitmap(buildGibsWmsUrl(gapFill.layerId, params), params.signal).catch(() => null)
      : Promise.resolve(null);
    const dates: string[] = [];
    let coverage = 0;
    let failures = 0;
    let requests = 0;

    for (
      let offset = 0;
      offset <= this.config.lookbackDays && coverage < COMPLETE_COVERAGE;
      offset += DAYS_PER_ROUND
    ) {
      const roundDates = Array.from(
        { length: Math.min(DAYS_PER_ROUND, this.config.lookbackDays - offset + 1) },
        (_, index) => daysBefore(params.date, offset + index),
      );
      const bitmaps = await Promise.allSettled(
        roundDates.map((date) => this.fetchPass(params, date)),
      );
      params.signal?.throwIfAborted();

      bitmaps.forEach((result, index) => {
        requests += 1;

        if (result.status === "rejected") {
          failures += 1;
          return;
        }

        if (coverage < COMPLETE_COVERAGE) {
          context.drawImage(result.value, 0, 0, params.width, params.height);
          const nextCoverage = measureCoverage(canvas);

          if (nextCoverage > coverage) {
            dates.push(roundDates[index]);
            coverage = nextCoverage;
          }
        }

        result.value.close();
      });
    }

    const background = await gapFillRequest;
    params.signal?.throwIfAborted();

    if (coverage === 0 && !background) {
      throw new Error(
        failures === requests
          ? "NASA GIBS imagery is unavailable right now."
          : `No ${this.name} pass covers this view in the last ${this.config.lookbackDays} days.`,
      );
    }

    if (background) {
      context.drawImage(background, 0, 0, params.width, params.height);
      background.close();
    }

    context.fillStyle = "#000";
    context.fillRect(0, 0, params.width, params.height);
    params.onMosaic?.({ dates, coverage, gapFilled: background !== null });

    return canvasToBlob(canvas);
  }

  /** One day's pass on its own, or null when it covers too little of the view. */
  async fetchSinglePass(params: ImageryRequest, minCoverage: number) {
    const bitmap = await this.fetchPass(params, params.date);

    try {
      if (measureCoverage(bitmap) < minCoverage) {
        return null;
      }

      const { canvas, context } = createCanvas(params.width, params.height);
      context.fillStyle = "#000";
      context.fillRect(0, 0, params.width, params.height);
      context.drawImage(bitmap, 0, 0, params.width, params.height);
      return await canvasToBlob(canvas);
    } finally {
      bitmap.close();
    }
  }

  private fetchPass(params: ImageryRequest, date: string) {
    return fetchBitmap(
      buildGibsWmsUrl(
        this.config.mosaicLayerIds.join(","),
        { ...params, date },
        { transparent: true },
      ),
      params.signal,
    );
  }
}
