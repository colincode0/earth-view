export type BoundingBox = {
  minLat: number;
  minLon: number;
  maxLat: number;
  maxLon: number;
};

export type SentinelScenePosition = [number, number] | [number, number, number];

export type SentinelSceneGeometry =
  | {
      type: "Polygon";
      coordinates: SentinelScenePosition[][];
    }
  | {
      type: "MultiPolygon";
      coordinates: SentinelScenePosition[][][];
    };

export type ImageryRequest = {
  bbox: BoundingBox;
  date: string;
  sceneDateTime?: string;
  signal?: AbortSignal;
  width: number;
  height: number;
  onMosaic?: (info: MosaicInfo) => void;
};

// Where a layer's ready-made GIBS map tiles live.
export type GibsTiles = {
  matrixSet: "31.25m" | "250m" | "500m" | "1km" | "2km";
  format: "jpg" | "png";
};

export type MosaicInfo = {
  // Pass dates visible in the image, newest first.
  dates: string[];
  // Share of the view covered by those passes, 0-1.
  coverage: number;
  gapFilled: boolean;
};

export interface ImageryProvider {
  id: string;
  layerId?: string;
  name: string;
  satellite: string;
  category: string;
  resolution: number;
  requiresAuth: boolean;
  summary: string;
  bestFor: string;
  caveat: string;
  loadingMessage?: string;
  sentinelVariantId?: string;
  overlayOnly?: boolean;
  // Brightness multiplier for layers GIBS renders very dark.
  displayGain?: number;
  // Composed in the browser from several days of narrow passes.
  isMosaic?: boolean;
  // Narrowest longitude span worth zooming to in the detailed view.
  minLonSpan?: number;
  gapFillName?: string;
  tiles?: GibsTiles;
  // GIBS adds today's passes as they arrive, leaving the rest black.
  hasPartialDays?: boolean;
  // Shows where today's gaps are, for layers in which clear water is black too.
  gapMaskLayerId?: string;
  resolveDate(date: string): string;
  fetchImage(params: ImageryRequest): Promise<string | Blob>;
  // Share of the view one day's pass covers, 0-1, from a tiny preview.
  measurePass?(params: ImageryRequest): Promise<number>;
  fetchSinglePass?(params: ImageryRequest): Promise<Blob>;
}
