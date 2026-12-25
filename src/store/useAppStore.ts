import { create } from "zustand";
import { getDateForMode, getLatestTrueColorImagery, type ImageryMode } from "@/lib/dates";
import {
  DEFAULT_IMAGERY_ZOOM_DEGREES,
  IMAGERY_ZOOM_MAX_DEGREES,
  IMAGERY_ZOOM_MIN_DEGREES,
  clamp,
} from "@/lib/geo";
import { modalImageryProviders } from "@/providers/registry";

type SelectedPoint = {
  lat: number;
  lon: number;
  imageryView?: ImageryView;
};

type ImageryView = {
  latSpan: number;
  lonSpan: number;
  pixelWidth: number;
  pixelHeight: number;
};

type GlobeView = {
  lat: number;
  lon: number;
  latSpan: number;
  lonSpan: number;
  distance: number;
  atMaxZoom: boolean;
};

type GlobeFocusRequest = {
  lat: number;
  lon: number;
  immediate: boolean;
  nonce: number;
};

type GlobeZoomRequest = {
  deltaY: number;
  shiftKey: boolean;
  nonce: number;
};

type GlobeDetailViewRequest = {
  lat: number;
  lon: number;
  latSpan: number;
  lonSpan: number;
  active: boolean;
  nonce: number;
};

type ModalReturnState = {
  date: string;
  layerId: string;
  dateManuallySelected: boolean;
  layerManuallySelected: boolean;
  overlayLayerIds: string[];
};

export type ActivityOverlayKey = "earthquakes" | "volcanoes" | "storms";
export type OverlayLoadStatus = {
  state: "loading" | "loaded";
  url: string;
};

type AppState = {
  selectedPoint: SelectedPoint | null;
  globeView: GlobeView | null;
  globeFocusRequest: GlobeFocusRequest | null;
  globeZoomRequest: GlobeZoomRequest | null;
  globeDetailViewRequest: GlobeDetailViewRequest | null;
  modalOpen: boolean;
  modalReturnState: ModalReturnState | null;
  date: string;
  layerId: string;
  imageryVisible: boolean;
  boundaryLinesVisible: boolean;
  overlayLayersVisible: boolean;
  overlayLayerIds: string[];
  overlayLoadStatuses: Record<string, OverlayLoadStatus>;
  activityOverlays: Record<ActivityOverlayKey, boolean>;
  dateManuallySelected: boolean;
  imageryMode: ImageryMode;
  layerManuallySelected: boolean;
  imageryZoomDegrees: number;
  sentinelConfigured: boolean;
  setSentinelConfigured: (configured: boolean) => void;
  selectPoint: (lat: number, lon: number, zoom?: number | ImageryView) => void;
  recenterPoint: (lat: number, lon: number) => void;
  setGlobeView: (view: GlobeView) => void;
  focusGlobeAt: (
    lat: number,
    lon: number,
    options?: { immediate?: boolean; syncView?: boolean },
  ) => void;
  requestGlobeZoom: (deltaY: number, shiftKey?: boolean) => void;
  syncGlobeDetailView: (
    view: Pick<GlobeDetailViewRequest, "lat" | "lon" | "latSpan" | "lonSpan"> | null,
  ) => void;
  closeModal: () => void;
  setDate: (date: string) => void;
  setImageryMode: (mode: ImageryMode) => void;
  refreshDate: () => void;
  setLayer: (id: string) => void;
  setGlobeLayer: (id: string) => void;
  toggleImageryVisible: () => void;
  toggleBoundaryLinesVisible: () => void;
  toggleOverlayLayersVisible: () => void;
  addOverlayLayer: (id: string) => void;
  removeOverlayLayer: (id: string) => void;
  moveOverlayLayer: (id: string, direction: "up" | "down") => void;
  clearOverlayLayers: () => void;
  toggleActivityOverlay: (key: ActivityOverlayKey) => void;
  setImageryZoomDegrees: (degrees: number) => void;
  setRegionalView: (lat: number, lon: number, imageryZoomDegrees: number) => void;
  setOverlayLoadStatus: (id: string, status: OverlayLoadStatus) => void;
};

const initialTrueColorImagery = getLatestTrueColorImagery();
const SENTINEL_MODAL_LAYER_ID =
  modalImageryProviders.find((provider) => provider.sentinelVariantId)?.id ??
  initialTrueColorImagery.layerId;
// 30 m imagery that works without Copernicus credentials.
const KEYLESS_MODAL_LAYER_ID = "hls-true-color";

// Shift-clicking from the detail view opens the modal at this consistent
// regional framing centered on the click, rather than inheriting the (often
// very wide) detail-pass span.
const REGIONAL_OPEN_WIDTH_KM = 150;

export const useAppStore = create<AppState>((set) => ({
  selectedPoint: null,
  globeView: null,
  globeFocusRequest: null,
  globeZoomRequest: null,
  globeDetailViewRequest: null,
  modalOpen: false,
  modalReturnState: null,
  date: initialTrueColorImagery.date,
  layerId: initialTrueColorImagery.layerId,
  imageryVisible: true,
  boundaryLinesVisible: true,
  overlayLayersVisible: true,
  overlayLayerIds: [],
  overlayLoadStatuses: {},
  activityOverlays: { earthquakes: false, volcanoes: false, storms: false },
  dateManuallySelected: false,
  imageryMode: "full-day",
  layerManuallySelected: false,
  imageryZoomDegrees: DEFAULT_IMAGERY_ZOOM_DEGREES,
  sentinelConfigured: false,
  setSentinelConfigured: (sentinelConfigured) => set({ sentinelConfigured }),
  selectPoint: (lat, lon, zoom) =>
    set((state) => {
      const zoomDegrees = typeof zoom === "number" ? zoom : zoom?.lonSpan;
      // Latitude-aware so the opening framing is a true ~150 km wide regardless
      // of where on the globe the click lands.
      const regionalOpenZoom = clamp(
        REGIONAL_OPEN_WIDTH_KM / (111 * Math.max(Math.cos((lat * Math.PI) / 180), 0.05)),
        IMAGERY_ZOOM_MIN_DEGREES,
        IMAGERY_ZOOM_MAX_DEGREES,
      );

      return {
        selectedPoint: { lat, lon, imageryView: typeof zoom === "object" ? zoom : undefined },
        modalOpen: true,
        modalReturnState: state.modalOpen
          ? state.modalReturnState
          : {
              date: state.date,
              layerId: state.layerId,
              dateManuallySelected: state.dateManuallySelected,
              layerManuallySelected: state.layerManuallySelected,
              overlayLayerIds: state.overlayLayerIds,
            },
        date: state.dateManuallySelected ? state.date : getDateForMode(state.imageryMode),
        layerId: state.layerManuallySelected
          ? state.layerId
          : state.sentinelConfigured
            ? SENTINEL_MODAL_LAYER_ID
            : KEYLESS_MODAL_LAYER_ID,
        imageryZoomDegrees:
          typeof zoom === "object"
            ? regionalOpenZoom
            : zoomDegrees === undefined
              ? state.globeView?.atMaxZoom
                ? clamp(state.globeView.lonSpan, IMAGERY_ZOOM_MIN_DEGREES, IMAGERY_ZOOM_MAX_DEGREES)
                : state.imageryZoomDegrees
              : clamp(zoomDegrees, IMAGERY_ZOOM_MIN_DEGREES, IMAGERY_ZOOM_MAX_DEGREES),
      };
    }),
  recenterPoint: (lat, lon) =>
    set((state) => ({
      selectedPoint: state.selectedPoint
        ? {
            ...state.selectedPoint,
            lat,
            lon,
          }
        : { lat, lon },
    })),
  setGlobeView: (globeView) => set({ globeView }),
  focusGlobeAt: (lat, lon, options) =>
    set((state) => ({
      globeFocusRequest: {
        lat,
        lon,
        immediate: options?.immediate ?? false,
        nonce: (state.globeFocusRequest?.nonce ?? 0) + 1,
      },
      globeView: (options?.syncView ?? true) && state.globeView
        ? {
            ...state.globeView,
            lat,
            lon,
          }
        : state.globeView,
    })),
  requestGlobeZoom: (deltaY, shiftKey = false) =>
    set((state) => ({
      globeZoomRequest: {
        deltaY,
        shiftKey,
        nonce: (state.globeZoomRequest?.nonce ?? 0) + 1,
      },
    })),
  syncGlobeDetailView: (view) =>
    set((state) => ({
      globeDetailViewRequest: view
        ? {
            ...view,
            active: true,
            nonce: (state.globeDetailViewRequest?.nonce ?? 0) + 1,
          }
        : state.globeDetailViewRequest
          ? {
              ...state.globeDetailViewRequest,
              active: false,
              nonce: state.globeDetailViewRequest.nonce + 1,
            }
          : null,
    })),
  closeModal: () =>
    set((state) => {
      if (!state.modalReturnState) {
        return { modalOpen: false };
      }

      return {
        modalOpen: false,
        date: state.modalReturnState.date,
        layerId: state.modalReturnState.layerId,
        dateManuallySelected: state.modalReturnState.dateManuallySelected,
        layerManuallySelected: state.modalReturnState.layerManuallySelected,
        overlayLayerIds: state.modalReturnState.overlayLayerIds,
        modalReturnState: null,
      };
    }),
  setDate: (date) => set({ date, dateManuallySelected: true }),
  setImageryMode: (imageryMode) =>
    set({ imageryMode, date: getDateForMode(imageryMode), dateManuallySelected: false }),
  // Moves an open tab on to the next day. Waits while a close-up is open.
  refreshDate: () =>
    set((state) =>
      state.modalOpen || state.dateManuallySelected
        ? state
        : { date: getDateForMode(state.imageryMode) },
    ),
  setLayer: (layerId) =>
    set((state) => ({
      layerId,
      layerManuallySelected: true,
      overlayLayerIds: state.overlayLayerIds.filter((id) => id !== layerId),
      overlayLoadStatuses: Object.fromEntries(
        Object.entries(state.overlayLoadStatuses).filter(([id]) => id !== layerId),
      ),
    })),
  setGlobeLayer: (layerId) =>
    set((state) => ({
      layerId,
      layerManuallySelected: false,
      overlayLayerIds: state.overlayLayerIds.filter((id) => id !== layerId),
      overlayLoadStatuses: Object.fromEntries(
        Object.entries(state.overlayLoadStatuses).filter(([id]) => id !== layerId),
      ),
    })),
  toggleImageryVisible: () =>
    set((state) => ({
      imageryVisible: !state.imageryVisible,
    })),
  toggleBoundaryLinesVisible: () =>
    set((state) => ({
      boundaryLinesVisible: !state.boundaryLinesVisible,
    })),
  toggleOverlayLayersVisible: () =>
    set((state) => ({
      overlayLayersVisible: !state.overlayLayersVisible,
    })),
  addOverlayLayer: (id) =>
    set((state) => {
      if (id === state.layerId || state.overlayLayerIds.includes(id)) {
        return state;
      }
      return {
        overlayLayerIds: [...state.overlayLayerIds, id],
      };
    }),
  removeOverlayLayer: (id) =>
    set((state) => {
      const { [id]: _removedStatus, ...overlayLoadStatuses } = state.overlayLoadStatuses;

      return {
        overlayLayerIds: state.overlayLayerIds.filter((existing) => existing !== id),
        overlayLoadStatuses,
      };
    }),
  moveOverlayLayer: (id, direction) =>
    set((state) => {
      const index = state.overlayLayerIds.indexOf(id);
      if (index < 0) return state;
      const target = direction === "up" ? index - 1 : index + 1;
      if (target < 0 || target >= state.overlayLayerIds.length) return state;
      const next = [...state.overlayLayerIds];
      [next[index], next[target]] = [next[target], next[index]];
      return { overlayLayerIds: next };
    }),
  clearOverlayLayers: () => set({ overlayLayerIds: [], overlayLoadStatuses: {} }),
  toggleActivityOverlay: (key) =>
    set((state) => ({
      activityOverlays: { ...state.activityOverlays, [key]: !state.activityOverlays[key] },
    })),
  setImageryZoomDegrees: (imageryZoomDegrees) => set({ imageryZoomDegrees }),
  setRegionalView: (lat, lon, imageryZoomDegrees) =>
    set((state) => ({
      selectedPoint: state.selectedPoint
        ? {
            ...state.selectedPoint,
            lat,
            lon,
          }
        : { lat, lon },
      imageryZoomDegrees,
    })),
  setOverlayLoadStatus: (id, status) =>
    set((state) => {
      const existing = state.overlayLoadStatuses[id];

      if (existing?.state === status.state && existing.url === status.url) {
        return state;
      }

      return {
        overlayLoadStatuses: {
          ...state.overlayLoadStatuses,
          [id]: status,
        },
      };
    }),
}));
