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
  fixedDate?: string;
  // Last complete day for a satellite that has stopped collecting.
  endDate?: string;
  // Brightness multiplier for layers GIBS renders very dark.
  displayGain?: number;
  // Composed in the browser from several days of narrow passes.
  isMosaic?: boolean;
  // Narrowest longitude span worth zooming to in the detailed view.
  minLonSpan?: number;
  gapFillName?: string;
  resolveDate(date: string): string;
  fetchImage(params: ImageryRequest): Promise<string | Blob>;
  fetchSinglePass?(params: ImageryRequest, minCoverage: number): Promise<Blob | null>;
}
