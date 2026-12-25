import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Quaternion, Raycaster, Sphere, Vector2, Vector3 } from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import { getImageryProvider } from "@/providers/registry";
import { useAppStore } from "@/store/useAppStore";
import { latLonToVector, normalizeLongitude, pointToLatLon } from "@/lib/geo";
import { globeTextureKey, type GlobeTextureSource } from "@/lib/globeTextures";
import { BoundaryLines } from "./BoundaryLines";
import { CityLabels } from "./CityLabels";
import { Earth } from "./Earth";
import { ActivityHoverPopup } from "./EventOverlays/ActivityHoverPopup";
import { EarthquakeMarkers } from "./EventOverlays/EarthquakeMarkers";
import { StormTracks } from "./EventOverlays/StormTracks";
import { VolcanoMarkers } from "./EventOverlays/VolcanoMarkers";

const MIN_GLOBE_DISTANCE = 1.06;
const MAX_GLOBE_DISTANCE = 6;
const MAX_ZOOM_DISTANCE = 1.16;
const MIN_ROTATE_SPEED = 0.012;
const MAX_ROTATE_SPEED = 0.36;
const MIN_PAN_SPEED = 0.018;
const MAX_PAN_SPEED = 0.24;
const DRAG_SPEED_CURVE = 1.25;
const MIN_ZOOM_SPEED = 0.075;
const MAX_ZOOM_SPEED = 0.5;
const ZOOM_SPEED_CURVE = 1.45;
const SHIFT_WHEEL_ZOOM_MULTIPLIER = 3.5;
const VIEW_REPORT_INTERVAL = 8;
const VIEW_SETTLE_MS = 120;
const DETAIL_DISTANCE_MATCH_ITERATIONS = 14;
const DETAIL_LENS_MATCH_ITERATIONS = 4;
const CURSOR_ZOOM_ANCHOR_ITERATIONS = 6;

function zoomProgressForDistance(distance: number) {
  const progress = (distance - MIN_GLOBE_DISTANCE) / (MAX_GLOBE_DISTANCE - MIN_GLOBE_DISTANCE);

  return Math.min(1, Math.max(0, progress));
}

function AdaptiveControls() {
  const controlsRef = useRef<OrbitControlsImpl>(null);
  const camera = useThree((state) => state.camera);
  const gl = useThree((state) => state.gl);
  const invalidate = useThree((state) => state.invalidate);
  const focusRequest = useAppStore((state) => state.globeFocusRequest);
  const zoomRequest = useAppStore((state) => state.globeZoomRequest);
  const detailViewRequest = useAppStore((state) => state.globeDetailViewRequest);
  const setGlobeView = useAppStore((state) => state.setGlobeView);
  const lastFocusNonce = useRef(0);
  const lastZoomNonce = useRef(0);
  const lastDetailViewNonce = useRef(0);
  const frameCount = useRef(0);
  const settleTimerRef = useRef<number | null>(null);
  const lastReportedView = useRef<{
    lat: number;
    lon: number;
    latSpan: number;
    lonSpan: number;
    distance: number;
    atMaxZoom: boolean;
  } | null>(null);
  const raycasterRef = useRef(new Raycaster());
  const sphereRef = useRef(new Sphere(undefined, 1));
  const centerPointRef = useRef(new Vector2(0, 0));
  const intersectionRef = useRef(new Vector3());
  const cursorAnchorRef = useRef(new Vector3());
  const cursorHitRef = useRef(new Vector3());
  const cursorCorrectionRef = useRef(new Quaternion());

  const readSurfaceVector = useCallback(
    (ndcX: number, ndcY: number, target: Vector3) => {
      raycasterRef.current.setFromCamera(centerPointRef.current.set(ndcX, ndcY), camera);

      const point = raycasterRef.current.ray.intersectSphere(sphereRef.current, target);

      return point ? target.copy(point).normalize() : null;
    },
    [camera],
  );

  const readSurfacePoint = useCallback(
    (ndcX: number, ndcY: number) => {
      const point = readSurfaceVector(ndcX, ndcY, intersectionRef.current);

      return point ? pointToLatLon(point) : null;
    },
    [readSurfaceVector],
  );

  const readCurrentView = useCallback(() => {
    const centerPoint = readSurfacePoint(0, 0);

    if (!centerPoint) {
      return null;
    }

    const leftPoint = readSurfacePoint(-1, 0);
    const rightPoint = readSurfacePoint(1, 0);
    const topPoint = readSurfacePoint(0, 1);
    const bottomPoint = readSurfacePoint(0, -1);

    return {
      lat: centerPoint.lat,
      lon: centerPoint.lon,
      latSpan:
        topPoint && bottomPoint
          ? Math.max(0.01, Math.abs(topPoint.lat - bottomPoint.lat))
          : 8,
      lonSpan:
        leftPoint && rightPoint
          ? Math.max(0.01, Math.abs(normalizeLongitude(rightPoint.lon - leftPoint.lon)))
          : 8,
    };
  }, [readSurfacePoint]);

  const moveCameraTo = useCallback(
    (lat: number, lon: number, distance: number) => {
      const direction = latLonToVector(lat, lon).normalize();

      camera.position.copy(direction.multiplyScalar(distance));
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();
    },
    [camera],
  );

  const setLensZoom = useCallback(
    (zoom: number) => {
      if (camera.zoom !== zoom) {
        camera.zoom = zoom;
        camera.updateProjectionMatrix();
      }
    },
    [camera],
  );

  // The 30 m layers zoom in past the closest camera distance. Narrow the lens
  // for the rest, so the globe still lines up with the image and drags with it.
  const matchLensForDetailView = useCallback(
    (targetLonSpan: number) => {
      for (let index = 0; index < DETAIL_LENS_MATCH_ITERATIONS; index += 1) {
        const view = readCurrentView();

        if (!view) {
          return;
        }

        setLensZoom(Math.max(1, (camera.zoom * view.lonSpan) / Math.max(0.01, targetLonSpan)));
      }
    },
    [camera, readCurrentView, setLensZoom],
  );

  const matchDistanceForDetailView = useCallback(
    (lat: number, lon: number, targetLatSpan: number, targetLonSpan: number) => {
      const targetLat = Math.max(0.01, targetLatSpan);
      const targetLon = Math.max(0.01, targetLonSpan);
      let low = MIN_GLOBE_DISTANCE;
      let high = MAX_ZOOM_DISTANCE;
      let bestDistance = low;
      let bestScore = Number.POSITIVE_INFINITY;

      for (let index = 0; index < DETAIL_DISTANCE_MATCH_ITERATIONS; index += 1) {
        const distance = (low + high) / 2;

        moveCameraTo(lat, lon, distance);
        const view = readCurrentView();

        if (!view) {
          return MIN_GLOBE_DISTANCE;
        }

        const latRatio = view.latSpan / targetLat;
        const lonRatio = view.lonSpan / targetLon;
        const score = Math.abs(Math.log(latRatio)) + Math.abs(Math.log(lonRatio));

        if (score < bestScore) {
          bestScore = score;
          bestDistance = distance;
        }

        if (Math.max(latRatio, lonRatio) > 1) {
          high = distance;
        } else {
          low = distance;
        }
      }

      return bestDistance;
    },
    [moveCameraTo, readCurrentView],
  );

  useEffect(() => {
    const element = gl.domElement;

    function dolly(controls: OrbitControlsImpl, deltaY: number, shiftKey: boolean) {
      const zoomMultiplier = shiftKey ? SHIFT_WHEEL_ZOOM_MULTIPLIER : 1;
      const zoomScale = Math.pow(controls.getZoomScale(), zoomMultiplier);

      if (deltaY < 0) {
        controls.dollyIn(zoomScale);
      } else {
        controls.dollyOut(zoomScale);
      }
    }

    function handleWheel(event: WheelEvent) {
      const controls = controlsRef.current;

      if (!controls || event.deltaY === 0) {
        return;
      }

      event.preventDefault();
      event.stopImmediatePropagation();

      const rect = element.getBoundingClientRect();
      const hasPointer =
        rect.width > 0 &&
        rect.height > 0 &&
        event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top &&
        event.clientY <= rect.bottom;
      const ndcX = hasPointer ? ((event.clientX - rect.left) / rect.width) * 2 - 1 : 0;
      const ndcY = hasPointer ? -(((event.clientY - rect.top) / rect.height) * 2 - 1) : 0;
      const anchor = hasPointer ? readSurfaceVector(ndcX, ndcY, cursorAnchorRef.current) : null;
      const originalDamping = controls.enableDamping;

      controls.enableDamping = false;
      controls.target.set(0, 0, 0);
      dolly(controls, event.deltaY, event.shiftKey);
      controls.update();

      if (anchor) {
        for (let index = 0; index < CURSOR_ZOOM_ANCHOR_ITERATIONS; index += 1) {
          const currentHit = readSurfaceVector(ndcX, ndcY, cursorHitRef.current);

          if (!currentHit) {
            break;
          }

          if (currentHit.angleTo(anchor) < 0.0001) {
            break;
          }

          cursorCorrectionRef.current.setFromUnitVectors(currentHit, anchor);
          camera.position.applyQuaternion(cursorCorrectionRef.current);
          camera.lookAt(controls.target);
          camera.updateMatrixWorld();
          controls.update();
        }
      }

      controls.enableDamping = originalDamping;
    }

    element.addEventListener("wheel", handleWheel, { capture: true, passive: false });
    return () => {
      element.removeEventListener("wheel", handleWheel, { capture: true });
    };
  }, [camera, gl, readSurfaceVector]);

  // The canvas only draws on demand, so camera requests have to ask for a frame.
  useEffect(() => {
    invalidate();
  }, [detailViewRequest, focusRequest, invalidate, zoomRequest]);

  useEffect(
    () => () => {
      if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current);
    },
    [],
  );

  const reportView = useCallback(() => {
    const view = readCurrentView();

    if (!view) {
      return;
    }

    const distance = camera.position.length();
    const atMaxZoom = distance <= MAX_ZOOM_DISTANCE;
    const previous = lastReportedView.current;

    if (
      previous &&
      previous.atMaxZoom === atMaxZoom &&
      Math.abs(previous.distance - distance) < 0.005 &&
      Math.abs(previous.lat - view.lat) < 0.01 &&
      Math.abs(previous.lon - view.lon) < 0.01 &&
      Math.abs(previous.latSpan - view.latSpan) < 0.05 &&
      Math.abs(previous.lonSpan - view.lonSpan) < 0.05
    ) {
      return;
    }

    const nextView = { ...view, distance, atMaxZoom };
    lastReportedView.current = nextView;
    setGlobeView(nextView);
  }, [camera, readCurrentView, setGlobeView]);

  useFrame(() => {
    const controls = controlsRef.current;

    if (!controls) {
      return;
    }

    if (detailViewRequest && detailViewRequest.nonce !== lastDetailViewNonce.current) {
      lastDetailViewNonce.current = detailViewRequest.nonce;
      setLensZoom(1);

      if (detailViewRequest.active) {
        const distance = matchDistanceForDetailView(
          detailViewRequest.lat,
          detailViewRequest.lon,
          detailViewRequest.latSpan,
          detailViewRequest.lonSpan,
        );
        const originalDamping = controls.enableDamping;

        controls.enableDamping = false;
        controls.target.set(0, 0, 0);
        moveCameraTo(detailViewRequest.lat, detailViewRequest.lon, distance);
        matchLensForDetailView(detailViewRequest.lonSpan);
        controls.update();
        controls.enableDamping = originalDamping;
      }
    }

    if (focusRequest && focusRequest.nonce !== lastFocusNonce.current) {
      const distance = Math.max(MIN_GLOBE_DISTANCE, camera.position.distanceTo(controls.target));
      const direction = latLonToVector(focusRequest.lat, focusRequest.lon).normalize();
      const originalDamping = controls.enableDamping;

      controls.enableDamping = focusRequest.immediate ? false : originalDamping;
      controls.target.set(0, 0, 0);
      camera.position.copy(direction.multiplyScalar(distance));
      camera.lookAt(controls.target);
      controls.update();
      controls.enableDamping = originalDamping;
      lastFocusNonce.current = focusRequest.nonce;
    }

    if (zoomRequest && zoomRequest.nonce !== lastZoomNonce.current && zoomRequest.deltaY !== 0) {
      const zoomMultiplier = zoomRequest.shiftKey ? SHIFT_WHEEL_ZOOM_MULTIPLIER : 1;
      const zoomScale = Math.pow(controls.getZoomScale(), zoomMultiplier);

      if (zoomRequest.deltaY < 0) {
        controls.dollyIn(zoomScale);
      } else {
        controls.dollyOut(zoomScale);
      }

      controls.update();
      lastZoomNonce.current = zoomRequest.nonce;
    }

    const distance = camera.position.distanceTo(controls.target);
    const zoomProgress = zoomProgressForDistance(distance);
    const dragSpeedProgress = Math.pow(zoomProgress, DRAG_SPEED_CURVE);
    const zoomSpeedProgress = Math.pow(zoomProgress, ZOOM_SPEED_CURVE);

    controls.rotateSpeed = MIN_ROTATE_SPEED + dragSpeedProgress * (MAX_ROTATE_SPEED - MIN_ROTATE_SPEED);
    controls.panSpeed = MIN_PAN_SPEED + dragSpeedProgress * (MAX_PAN_SPEED - MIN_PAN_SPEED);
    controls.zoomSpeed = MIN_ZOOM_SPEED + zoomSpeedProgress * (MAX_ZOOM_SPEED - MIN_ZOOM_SPEED);

    frameCount.current += 1;

    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
    }

    // Frames stop when the camera does, so report the resting view as well.
    settleTimerRef.current = window.setTimeout(() => {
      settleTimerRef.current = null;
      reportView();
    }, VIEW_SETTLE_MS);

    if (frameCount.current % VIEW_REPORT_INTERVAL === 0) {
      reportView();
    }
  });

  return (
    <OrbitControls
      ref={controlsRef}
      enablePan={false}
      enableDamping
      dampingFactor={0.08}
      minDistance={MIN_GLOBE_DISTANCE}
      maxDistance={MAX_GLOBE_DISTANCE}
      rotateSpeed={MIN_ROTATE_SPEED}
      zoomSpeed={MIN_ZOOM_SPEED}
      panSpeed={MIN_PAN_SPEED}
    />
  );
}

export function Globe() {
  const date = useAppStore((state) => state.date);
  const layerId = useAppStore((state) => state.layerId);
  const imageryVisible = useAppStore((state) => state.imageryVisible);
  const boundaryLinesVisible = useAppStore((state) => state.boundaryLinesVisible);
  const overlayLayersVisible = useAppStore((state) => state.overlayLayersVisible);
  const overlayLayerIds = useAppStore((state) => state.overlayLayerIds);
  const activityOverlays = useAppStore((state) => state.activityOverlays);
  const overlayLoadStatuses = useAppStore((state) => state.overlayLoadStatuses);
  const selectPoint = useAppStore((state) => state.selectPoint);
  const setOverlayLoadStatus = useAppStore((state) => state.setOverlayLoadStatus);
  const provider = getImageryProvider(layerId);
  const globeProvider = provider.layerId ? provider : getImageryProvider("viirs-noaa20");
  const baseDate = globeProvider.resolveDate(date);
  const previewSource: GlobeTextureSource = {
    layerId: globeProvider.layerId ?? "",
    date: baseDate,
    tiles: globeProvider.tiles,
    gapMaskLayerId: globeProvider.gapMaskLayerId,
    detail: "preview",
  };
  const fullSource: GlobeTextureSource = { ...previewSource, detail: "full" };
  const previewKey = globeTextureKey(previewSource);
  const overlayTextures = useMemo(
    () =>
      overlayLayersVisible
        ? overlayLayerIds.flatMap((id) => {
            const overlay = getImageryProvider(id);

            if (!overlay.layerId) {
              return [];
            }

            const source: GlobeTextureSource = {
              layerId: overlay.layerId,
              date: overlay.resolveDate(date),
              tiles: overlay.tiles,
              detail: "preview",
              transparent: true,
            };

            return [{ id, source, key: globeTextureKey(source) }];
          })
        : [],
    [date, overlayLayerIds, overlayLayersVisible],
  );
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const globeFailed = failedKey === previewKey;
  const globeLoading =
    !globeFailed && loadedKey !== previewKey && loadedKey !== globeTextureKey(fullSource);

  const handleOverlayReady = useCallback(
    (id: string, key: string) => {
      setOverlayLoadStatus(id, { state: "loaded", url: key });
    },
    [setOverlayLoadStatus],
  );

  useEffect(() => {
    overlayTextures.forEach((overlay) => {
      if (overlayLoadStatuses[overlay.id]?.url !== overlay.key) {
        setOverlayLoadStatus(overlay.id, { state: "loading", url: overlay.key });
      }
    });
  }, [overlayLoadStatuses, overlayTextures, setOverlayLoadStatus]);

  return (
    <div
      className="globe-stage absolute inset-0"
      data-testid="globe-stage"
      onDragStart={(event) => {
        event.preventDefault();
      }}
    >
      <Canvas
        className="globe-canvas"
        frameloop="demand"
        camera={{ position: [0, 0, 3.35], fov: 42, near: 0.01, far: 100 }}
        draggable={false}
        dpr={[1, 2]}
        gl={{ antialias: true, alpha: true }}
        onDragStart={(event) => {
          event.preventDefault();
        }}
      >
        <color attach="background" args={["#05070d"]} />
        <ambientLight intensity={0.5} />
        <directionalLight position={[4, 2.8, 2.2]} intensity={1.8} />
        <directionalLight position={[-3, -1.8, -3]} intensity={0.2} color="#ffffff" />
        <Earth
          imageryVisible={imageryVisible}
          previewSource={previewSource}
          fullSource={fullSource}
          displayGain={globeProvider.displayGain}
          overlayTextures={overlayTextures}
          onSelect={selectPoint}
          onReady={setLoadedKey}
          onError={setFailedKey}
          onOverlayReady={handleOverlayReady}
        />
        {boundaryLinesVisible ? <BoundaryLines /> : null}
        <CityLabels />
        {activityOverlays.earthquakes ? <EarthquakeMarkers /> : null}
        {activityOverlays.volcanoes ? <VolcanoMarkers /> : null}
        {activityOverlays.storms ? <StormTracks /> : null}
        <ActivityHoverPopup />
        <AdaptiveControls />
      </Canvas>
      {imageryVisible && globeFailed && (
        <div className="pointer-events-none absolute bottom-6 left-1/2 z-10 -translate-x-1/2 rounded-md border border-white/10 bg-background/75 px-3 py-2 text-sm text-foreground shadow-xl backdrop-blur">
          NASA imagery is unavailable right now
        </div>
      )}
      {imageryVisible && globeLoading && (
        <div className="pointer-events-none absolute bottom-6 left-1/2 z-10 -translate-x-1/2">
          <div className="flex items-center gap-2 rounded-md border border-white/10 bg-background/75 px-3 py-2 text-sm text-foreground shadow-xl backdrop-blur">
            <LoaderCircle className="h-4 w-4 animate-spin text-primary" />
            Loading globe imagery
          </div>
        </div>
      )}
    </div>
  );
}
