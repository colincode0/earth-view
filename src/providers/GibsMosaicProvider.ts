import { buildGibsWmsUrl } from "@/providers/GibsProvider";
import { renderTiles } from "@/lib/gibsTiles";
import type { GibsTiles, ImageryProvider, ImageryRequest } from "@/types/imagery";

const MOSAIC_TILES: GibsTiles = { matrixSet: "31.25m", format: "png" };
const MOSAIC_MAX_ZOOM = 11;
const COVERAGE_SAMPLE_SIZE = 64;
const COMPLETE_COVERAGE = 0.995;
// Grid cells a day must add to be worth downloading, about 0.1% of the view.
const MIN_NEW_CELLS = 4;
// The newest day may be published later, so ask again after a while.
const UNPUBLISHED_TTL_MS = 10 * 60 * 1000;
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

// Which cells of a small grid over the view an image has data for.
function readFootprint(source: HTMLCanvasElement | ImageBitmap) {
  const { context } = createCanvas(COVERAGE_SAMPLE_SIZE, COVERAGE_SAMPLE_SIZE);
  context.drawImage(source, 0, 0, COVERAGE_SAMPLE_SIZE, COVERAGE_SAMPLE_SIZE);
  const { data } = context.getImageData(0, 0, COVERAGE_SAMPLE_SIZE, COVERAGE_SAMPLE_SIZE);

  return Array.from(
    { length: COVERAGE_SAMPLE_SIZE * COVERAGE_SAMPLE_SIZE },
    (_, index) => data[index * 4 + 3] > 127,
  );
}

function footprintCoverage(footprint: boolean[]) {
  return footprint.filter(Boolean).length / footprint.length;
}

// The canvas is always opaque by now, so JPEG loses no transparency.
function canvasToBlob(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Could not compose the imagery."))),
      "image/jpeg",
      0.95,
    );
  });
}

/**
 * High-resolution GIBS layers only cover narrow strips each day. This provider
 * finds the newest passes that fill the view from tiny previews of every recent
 * day, then downloads and stacks only those.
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
  // "layer|date" pairs GIBS has no tiles for, with when to check again.
  private unpublished = new Map<string, number>();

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
    const gapFill = this.config.gapFill;
    const gapFillRequest = gapFill
      ? fetchBitmap(buildGibsWmsUrl(gapFill.layerId, params), params.signal).catch(() => null)
      : Promise.resolve(null);
    const dates = await this.findPasses(params);
    params.signal?.throwIfAborted();

    const [background, ...passes] = await Promise.all([
      gapFillRequest,
      ...dates.map((date) => this.fetchPass(params, date).catch(() => null)),
    ]);
    params.signal?.throwIfAborted();

    // Everything drawn later lands underneath what is already there.
    context.globalCompositeOperation = "destination-over";
    passes.forEach((pass) => {
      if (pass) {
        context.drawImage(pass, 0, 0, params.width, params.height);
      }
    });

    const coverage = footprintCoverage(readFootprint(canvas));

    if (coverage === 0 && !background) {
      throw new Error(
        dates.length > 0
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
    params.onMosaic?.({
      dates: dates.filter((_, index) => passes[index]),
      coverage,
      gapFilled: background !== null,
    });

    return canvasToBlob(canvas);
  }

  async measurePass(params: ImageryRequest) {
    return footprintCoverage(await this.fetchFootprint(params, params.date));
  }

  /** One day's pass on its own, on black. */
  async fetchSinglePass(params: ImageryRequest) {
    const pass = await this.fetchPass(params, params.date);
    const { canvas, context } = createCanvas(params.width, params.height);
    context.fillStyle = "#000";
    context.fillRect(0, 0, params.width, params.height);
    context.drawImage(pass, 0, 0, params.width, params.height);

    return canvasToBlob(canvas);
  }

  // Dates that each add something to the view, newest first.
  private async findPasses(params: ImageryRequest) {
    const candidates = Array.from({ length: this.config.lookbackDays + 1 }, (_, offset) =>
      daysBefore(params.date, offset),
    );
    const footprints = await Promise.allSettled(
      candidates.map((date) => this.fetchFootprint(params, date)),
    );
    params.signal?.throwIfAborted();

    if (footprints.every((result) => result.status === "rejected")) {
      // The gap fill, if there is one, may still have something to show.
      if (this.config.gapFill) return [];
      throw new Error("NASA GIBS imagery is unavailable right now.");
    }

    const dates: string[] = [];
    let covered: boolean[] = [];

    for (const [index, result] of footprints.entries()) {
      if (result.status === "rejected") continue;

      const footprint = result.value;
      const newCells = footprint.filter((hasData, cell) => hasData && !covered[cell]).length;

      if (newCells >= MIN_NEW_CELLS) {
        dates.push(candidates[index]);
        covered = footprint.map((hasData, cell) => hasData || Boolean(covered[cell]));
      }

      if (covered.length > 0 && footprintCoverage(covered) >= COMPLETE_COVERAGE) break;
    }

    return dates;
  }

  // Also learns which layers have nothing that day. GIBS answers those with an
  // error the browser can't tell from an outage, so WMS settles it when no
  // layer has tiles.
  private async fetchFootprint(params: ImageryRequest, date: string) {
    const request = {
      ...params,
      date,
      width: COVERAGE_SAMPLE_SIZE,
      height: COVERAGE_SAMPLE_SIZE,
    };
    const layerIds = this.publishedLayers(date);

    if (layerIds.length === 0) {
      return new Array<boolean>(COVERAGE_SAMPLE_SIZE * COVERAGE_SAMPLE_SIZE).fill(false);
    }

    const results = await Promise.allSettled(
      layerIds.map((layerId) =>
        renderTiles([layerId], MOSAIC_TILES, MOSAIC_MAX_ZOOM, request).then(readFootprint),
      ),
    );
    params.signal?.throwIfAborted();
    const footprints = results.flatMap((result) =>
      result.status === "fulfilled" ? [result.value] : [],
    );

    if (footprints.length === 0) {
      const footprint = readFootprint(await this.fetchFromWms(request));

      // Tiles are down rather than missing: leave the day to the WMS fallback.
      if (footprint.some(Boolean)) return footprint;
      footprints.push(footprint);
    }

    results.forEach((result, index) => {
      if (result.status === "rejected") {
        this.unpublished.set(`${layerIds[index]}|${date}`, Date.now() + UNPUBLISHED_TTL_MS);
      }
    });

    return footprints[0].map((_, cell) => footprints.some((footprint) => footprint[cell]));
  }

  private publishedLayers(date: string) {
    return this.config.mosaicLayerIds.filter(
      (layerId) => (this.unpublished.get(`${layerId}|${date}`) ?? 0) < Date.now(),
    );
  }

  // Ready-made tiles arrive several times faster than an image GIBS has to
  // render, which stays as the fallback.
  private async fetchPass(params: ImageryRequest, date: string) {
    const request = { ...params, date };

    try {
      return await renderTiles(
        this.publishedLayers(date),
        MOSAIC_TILES,
        MOSAIC_MAX_ZOOM,
        request,
      );
    } catch {
      params.signal?.throwIfAborted();
      return this.fetchFromWms(request);
    }
  }

  private fetchFromWms(request: ImageryRequest) {
    return fetchBitmap(
      buildGibsWmsUrl(this.config.mosaicLayerIds.join(","), request, { transparent: true }),
      request.signal,
    );
  }
}
