import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getLatestCompleteDate, getRecentIsoDates } from "@/lib/dates";
import { clamp } from "@/lib/geo";
import { getSentinelVariant } from "@/lib/sentinelVariants";
import type { BoundingBox, ImageryProvider } from "@/types/imagery";
import type { TimeLapseFrame } from "../TimeLapseModal";
import {
  addUtcYears,
  isoDateFromDate,
  preloadImage,
  selectEvenlySpacedScenes,
  SENTINEL_FIVE_YEAR_LOOKBACK_DAYS,
  SENTINEL_FRAME_CONCURRENCY,
  SENTINEL_RENDER_SIZE,
  SENTINEL_SCENE_LOOKBACK_DAYS,
  SENTINEL_SCENE_SEARCH_LIMIT,
  SENTINEL_YEAR_SCENE_SAMPLE_SIZE,
  SENTINEL_YEAR_SCENE_SEARCH_LIMIT,
  sentinelTimeLapseBboxKey,
} from "./imageryModalHelpers";
import type {
  ManagedObjectUrl,
  SentinelScene,
  SentinelTimeLapseCacheValue,
  TimeLapseMode,
} from "./types";

type TimeLapseOptions = ManagedObjectUrl & {
  bbox: BoundingBox | null;
  date: string;
  provider: ImageryProvider;
};

function centeredRange(center: number, span: number, min: number, max: number) {
  const clampedSpan = Math.min(span, max - min);
  let rangeMin = center - clampedSpan / 2;
  let rangeMax = center + clampedSpan / 2;

  if (rangeMin < min) {
    rangeMax += min - rangeMin;
    rangeMin = min;
  }

  if (rangeMax > max) {
    rangeMin -= rangeMax - max;
    rangeMax = max;
  }

  return {
    min: clamp(rangeMin, min, max),
    max: clamp(rangeMax, min, max),
  };
}

function squareTimeLapseBbox(bbox: BoundingBox): BoundingBox {
  const centerLat = (bbox.minLat + bbox.maxLat) / 2;
  const centerLon = (bbox.minLon + bbox.maxLon) / 2;
  const span = Math.max(
    bbox.maxLat - bbox.minLat,
    bbox.maxLon - bbox.minLon,
  );
  const latRange = centeredRange(centerLat, span, -85, 85);
  const lonRange = centeredRange(centerLon, span, -180, 180);

  return {
    minLat: latRange.min,
    maxLat: latRange.max,
    minLon: lonRange.min,
    maxLon: lonRange.max,
  };
}

const PASS_SEARCH_DAYS_PER_FRAME = 12;
// Previews are a few KB, so many days can be checked at once.
const PASS_SEARCH_BATCH_DAYS = 24;
const PASS_RENDER_CONCURRENCY = 6;
const PASS_FRAME_SIZE = 1024;
// Skip passes that only clip the corner of the view.
const PASS_MIN_COVERAGE = 0.6;

export function useTimeLapse({
  bbox,
  date,
  provider,
  createObjectUrl,
  revokeObjectUrl,
}: TimeLapseOptions) {
  const sentinelTimeLapseCacheRef = useRef(new Map<string, SentinelTimeLapseCacheValue>());
  const sentinelTimeLapseScopeRef = useRef<string | null>(null);
  const timeLapseAbortRef = useRef<AbortController | null>(null);
  const [timeLapseOpen, setTimeLapseOpenState] = useState(false);
  const [timeLapseFrames, setTimeLapseFrames] = useState<TimeLapseFrame[]>([]);
  const [timeLapseLoading, setTimeLapseLoading] = useState(false);
  const [timeLapseLoadingProgress, setTimeLapseLoadingProgress] = useState<{
    loaded: number;
    total: number;
  } | null>(null);
  const [timeLapseError, setTimeLapseError] = useState<string | null>(null);
  const [timeLapseMode, setTimeLapseMode] = useState<TimeLapseMode>(7);
  const requestBbox = useMemo(() => (bbox ? squareTimeLapseBbox(bbox) : null), [bbox]);

  const clearSentinelTimeLapseCache = useCallback(() => {
    for (const cached of sentinelTimeLapseCacheRef.current.values()) {
      for (const frame of cached.frames) {
        revokeObjectUrl(frame.imageUrl);
      }
    }

    sentinelTimeLapseCacheRef.current.clear();
  }, [revokeObjectUrl]);

  const beginTimeLapseRequest = useCallback(() => {
    timeLapseAbortRef.current?.abort();

    const controller = new AbortController();
    timeLapseAbortRef.current = controller;
    return controller;
  }, []);

  const isCurrentTimeLapseRequest = useCallback(
    (controller: AbortController) =>
      timeLapseAbortRef.current === controller && !controller.signal.aborted,
    [],
  );

  const finishTimeLapseRequest = useCallback((controller: AbortController) => {
    if (timeLapseAbortRef.current === controller) {
      timeLapseAbortRef.current = null;
    }
  }, []);

  const setTimeLapseOpen = useCallback((open: boolean) => {
    if (!open) {
      timeLapseAbortRef.current?.abort();
      timeLapseAbortRef.current = null;
      setTimeLapseLoading(false);
      setTimeLapseLoadingProgress(null);
    }

    setTimeLapseOpenState(open);
  }, []);

  const getRegionalSentinelScope = useCallback(() => {
    if (!requestBbox || !provider.sentinelVariantId) {
      return null;
    }

    return [
      date,
      provider.id,
      provider.sentinelVariantId,
      sentinelTimeLapseBboxKey(requestBbox),
    ].join("|");
  }, [date, provider.id, provider.sentinelVariantId, requestBbox]);

  useEffect(() => {
    const nextScope = getRegionalSentinelScope();

    if (sentinelTimeLapseScopeRef.current === nextScope) {
      return;
    }

    sentinelTimeLapseScopeRef.current = nextScope;
    clearSentinelTimeLapseCache();
  }, [
    clearSentinelTimeLapseCache,
    getRegionalSentinelScope,
  ]);

  useEffect(
    () => () => {
      timeLapseAbortRef.current?.abort();
    },
    [],
  );

  // High-resolution passes are days apart, so walk back until enough are found.
  async function loadPassTimeLapse(passCount: 7 | 30) {
    if (!requestBbox || !provider.fetchSinglePass || !provider.measurePass) {
      return;
    }

    const fetchSinglePass = provider.fetchSinglePass.bind(provider);
    const measurePass = provider.measurePass.bind(provider);
    const controller = beginTimeLapseRequest();
    const searchDates = getRecentIsoDates(date, passCount * PASS_SEARCH_DAYS_PER_FRAME).reverse();
    const requestFor = (passDate: string) => ({
      bbox: requestBbox,
      date: passDate,
      signal: controller.signal,
      width: PASS_FRAME_SIZE,
      height: PASS_FRAME_SIZE,
    });
    const passes: TimeLapseFrame[] = [];
    let found = 0;
    let failures = 0;

    setTimeLapseMode(passCount);
    setTimeLapseOpen(true);
    setTimeLapseFrames([]);
    setTimeLapseError(null);
    setTimeLapseLoadingProgress({ loaded: 0, total: passCount });
    setTimeLapseLoading(true);

    async function renderPasses(passDates: string[]) {
      let next = 0;

      async function renderNext() {
        while (next < passDates.length) {
          const passDate = passDates[next];
          next += 1;

          try {
            const blob = await fetchSinglePass(requestFor(passDate));

            if (!isCurrentTimeLapseRequest(controller)) {
              return;
            }

            passes.push({ date: passDate, imageUrl: createObjectUrl(blob) });
            passes.sort((a, b) => a.date.localeCompare(b.date));
            setTimeLapseFrames([...passes]);
            setTimeLapseLoadingProgress({ loaded: passes.length, total: passCount });
          } catch {
            failures += 1;
          }
        }
      }

      await Promise.all(Array.from({ length: PASS_RENDER_CONCURRENCY }, renderNext));
    }

    const renders: Promise<void>[] = [];

    for (
      let index = 0;
      index < searchDates.length && found < passCount;
      index += PASS_SEARCH_BATCH_DAYS
    ) {
      const batch = searchDates.slice(index, index + PASS_SEARCH_BATCH_DAYS);
      const coverages = await Promise.allSettled(
        batch.map((passDate) => measurePass(requestFor(passDate))),
      );

      if (!isCurrentTimeLapseRequest(controller)) {
        return;
      }

      failures += coverages.filter((result) => result.status === "rejected").length;
      const passDates = batch
        .filter((_, day) => {
          const result = coverages[day];
          return result.status === "fulfilled" && result.value >= PASS_MIN_COVERAGE;
        })
        .slice(0, passCount - found);
      found += passDates.length;
      // Render this batch while the next one is being searched.
      renders.push(renderPasses(passDates));
    }

    await Promise.all(renders);

    if (!isCurrentTimeLapseRequest(controller)) {
      return;
    }

    setTimeLapseLoading(false);
    setTimeLapseLoadingProgress(null);
    finishTimeLapseRequest(controller);

    if (passes.length === 0) {
      setTimeLapseError(
        failures > 0
          ? "NASA GIBS imagery is unavailable right now."
          : `No ${provider.name} passes were found for this view.`,
      );
    } else if (passes.length < passCount) {
      setTimeLapseError(`Only ${passes.length} passes covering this view were found.`);
    }
  }

  async function loadTimeLapse(dayCount: 7 | 30) {
    if (provider.isMosaic) {
      await loadPassTimeLapse(dayCount);
      return;
    }

    if (!requestBbox) {
      return;
    }

    const controller = beginTimeLapseRequest();
    // Whole days only: today's frame would mostly repeat yesterday's.
    const complete = getLatestCompleteDate();
    const lastDate = provider.resolveDate(date);
    const frameDates = getRecentIsoDates(lastDate > complete ? complete : lastDate, dayCount);
    setTimeLapseMode(dayCount);
    setTimeLapseOpen(true);
    setTimeLapseFrames([]);
    setTimeLapseError(null);
    setTimeLapseLoadingProgress(null);
    setTimeLapseLoading(true);

    const frames = await Promise.allSettled(
      frameDates.map(async (frameDate) => {
        const result = await provider.fetchImage({
          bbox: requestBbox,
          date: frameDate,
          signal: controller.signal,
          width: 1024,
          height: 1024,
        });
        const imageUrl = typeof result === "string" ? result : createObjectUrl(result);

        await preloadImage(imageUrl);

        return {
          date: frameDate,
          imageUrl,
        };
      }),
    );
    const loadedFrames = frames
      .filter((frame): frame is PromiseFulfilledResult<TimeLapseFrame> => frame.status === "fulfilled")
      .map((frame) => frame.value);

    if (!isCurrentTimeLapseRequest(controller)) {
      return;
    }

    setTimeLapseFrames(loadedFrames);
    setTimeLapseLoading(false);
    setTimeLapseLoadingProgress(null);
    finishTimeLapseRequest(controller);

    if (loadedFrames.length === 0) {
      setTimeLapseError(`No imagery frames were available for this ${dayCount}-day view.`);
    } else if (loadedFrames.length < frameDates.length) {
      setTimeLapseError("Some daily frames were unavailable, so the sequence is partial.");
    }
  }

  async function fetchSentinelScenesForWindow(
    sentinelBbox: BoundingBox,
    variantId: string,
    windowDate: string,
    limit: number,
    lookbackDays: number,
    signal: AbortSignal,
  ) {
    const scenesResponse = await fetch("/api/sentinel-scenes", {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({
        bbox: sentinelBbox,
        date: windowDate,
        variantId,
        limit,
        lookbackDays,
      }),
      signal,
    });

    if (!scenesResponse.ok) {
      let message = "Sentinel scene search failed.";

      try {
        const body = (await scenesResponse.json()) as { error?: string };
        message = body.error ?? message;
      } catch {
        message = await scenesResponse.text();
      }

      throw new Error(message);
    }

    const { scenes } = (await scenesResponse.json()) as { scenes?: SentinelScene[] };
    return scenes ?? [];
  }

  async function renderSentinelTimeLapseFrames(
    scenes: SentinelScene[],
    requestedCount: number,
    cacheKey: string | null,
    renderTarget: { bbox: BoundingBox; variantId: string },
    controller: AbortController,
  ) {
    const variant = getSentinelVariant(renderTarget.variantId);
    const activeBbox = renderTarget.bbox;
    const distinctSceneDates = new Map<string, SentinelScene>();
    const seenSceneDateTimes = new Set<string>();
    scenes
      .filter((scene) => {
        if (seenSceneDateTimes.has(scene.dateTime)) {
          return false;
        }

        seenSceneDateTimes.add(scene.dateTime);
        return true;
      })
      .sort((a, b) => new Date(a.dateTime).getTime() - new Date(b.dateTime).getTime())
      .forEach((scene) => {
        distinctSceneDates.set(isoDateFromDate(new Date(scene.dateTime)), scene);
      });
    const scenesToRender = Array.from(distinctSceneDates.values()).slice(-requestedCount);

    if (distinctSceneDates.size === 0) {
      const nextError = `No distinct ${variant.name} scenes were found for this view.`;
      setTimeLapseFrames([]);
      setTimeLapseLoading(false);
      setTimeLapseLoadingProgress(null);
      setTimeLapseError(nextError);

      if (cacheKey) {
        sentinelTimeLapseCacheRef.current.set(cacheKey, {
          frames: [],
          error: nextError,
        });
      }

      return;
    }

    setTimeLapseLoadingProgress({ loaded: 0, total: scenesToRender.length });

    const loadedSceneFrames: TimeLapseFrame[] = [];
    let completedSceneRequests = 0;
    let nextSceneIndex = 0;

    async function renderNextScene() {
      while (nextSceneIndex < scenesToRender.length) {
        const scene = scenesToRender[nextSceneIndex];
        const frameDate = isoDateFromDate(new Date(scene.dateTime));
        nextSceneIndex += 1;

        try {
          const response = await fetch("/api/sentinel-image", {
            method: "POST",
            headers: {
              "content-type": "application/json",
            },
            body: JSON.stringify({
              bbox: activeBbox,
              date: frameDate,
              variantId: variant.id,
              width: SENTINEL_RENDER_SIZE,
              height: SENTINEL_RENDER_SIZE,
            }),
            signal: controller.signal,
          });

          if (!response.ok) {
            throw new Error(`${variant.name} imagery is unavailable for ${scene.dateTime}.`);
          }

          const imageUrl = createObjectUrl(await response.blob());
          await preloadImage(imageUrl);

          const frame = {
            date: frameDate,
            imageUrl,
          };

          loadedSceneFrames.push(frame);
          loadedSceneFrames.sort(
            (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime(),
          );
          if (isCurrentTimeLapseRequest(controller)) {
            setTimeLapseFrames([...loadedSceneFrames]);
          }
        } finally {
          completedSceneRequests += 1;
          if (isCurrentTimeLapseRequest(controller)) {
            setTimeLapseLoadingProgress({
              loaded: completedSceneRequests,
              total: scenesToRender.length,
            });
          }
        }
      }
    }

    await Promise.all(
      Array.from(
        { length: Math.min(SENTINEL_FRAME_CONCURRENCY, scenesToRender.length) },
        renderNextScene,
      ),
    );

    if (!isCurrentTimeLapseRequest(controller)) {
      return;
    }

    setTimeLapseFrames(loadedSceneFrames);
    setTimeLapseLoading(false);
    setTimeLapseLoadingProgress(null);

    let nextError: string | null = null;

    if (loadedSceneFrames.length === 0) {
      nextError = `No ${variant.name} mosaic frames were available for this view.`;
    } else if (loadedSceneFrames.length < scenesToRender.length) {
      nextError = "Some Sentinel mosaic frames were unavailable, so the sequence is partial.";
    } else if (loadedSceneFrames.length < requestedCount) {
      nextError = `Only ${loadedSceneFrames.length} distinct mosaic dates were found in the latest available imagery.`;
    }

    setTimeLapseError(nextError);

    if (cacheKey) {
      sentinelTimeLapseCacheRef.current.set(cacheKey, {
        frames: loadedSceneFrames,
        error: nextError,
      });
    }

    finishTimeLapseRequest(controller);
  }

  async function loadRegionalSentinelTimeLapse(dayCount: 7 | 30) {
    if (!requestBbox || !provider.sentinelVariantId) {
      return;
    }

    const controller = beginTimeLapseRequest();
    const variant = getSentinelVariant(provider.sentinelVariantId);
    const cacheScope = getRegionalSentinelScope();
    const cacheKey = cacheScope ? `${cacheScope}|${dayCount}` : null;
    const cached = cacheKey ? sentinelTimeLapseCacheRef.current.get(cacheKey) : undefined;

    setTimeLapseMode(dayCount);
    setTimeLapseOpen(true);

    if (cached) {
      setTimeLapseFrames(cached.frames);
      setTimeLapseError(cached.error);
      setTimeLapseLoading(false);
      setTimeLapseLoadingProgress(null);
      finishTimeLapseRequest(controller);
      return;
    }

    setTimeLapseFrames([]);
    setTimeLapseError(null);
    setTimeLapseLoadingProgress(null);
    setTimeLapseLoading(true);

    try {
      const scenes = await fetchSentinelScenesForWindow(
        requestBbox,
        variant.id,
        date,
        SENTINEL_SCENE_SEARCH_LIMIT,
        SENTINEL_SCENE_LOOKBACK_DAYS,
        controller.signal,
      );
      await renderSentinelTimeLapseFrames(scenes, dayCount, cacheKey, {
        bbox: requestBbox,
        variantId: variant.id,
      }, controller);
    } catch (sceneError) {
      if (!isCurrentTimeLapseRequest(controller)) {
        return;
      }

      setTimeLapseFrames([]);
      setTimeLapseLoading(false);
      setTimeLapseLoadingProgress(null);
      setTimeLapseError(
        sceneError instanceof Error ? sceneError.message : "Sentinel scene search failed.",
      );
    } finally {
      finishTimeLapseRequest(controller);
    }
  }

  async function loadRegionalSentinelFiveYearTimeLapse() {
    if (!requestBbox || !provider.sentinelVariantId) {
      return;
    }

    const controller = beginTimeLapseRequest();
    const variant = getSentinelVariant(provider.sentinelVariantId);
    const cacheScope = getRegionalSentinelScope();
    const cacheKey = cacheScope ? `${cacheScope}|5y` : null;
    const cached = cacheKey ? sentinelTimeLapseCacheRef.current.get(cacheKey) : undefined;

    setTimeLapseMode("5y");
    setTimeLapseOpen(true);

    if (cached) {
      setTimeLapseFrames(cached.frames);
      setTimeLapseError(cached.error);
      setTimeLapseLoading(false);
      setTimeLapseLoadingProgress(null);
      finishTimeLapseRequest(controller);
      return;
    }

    setTimeLapseFrames([]);
    setTimeLapseError(null);
    setTimeLapseLoadingProgress(null);
    setTimeLapseLoading(true);

    try {
      const endDate = new Date(`${date}T23:59:59Z`);
      const yearlyScenes = await Promise.all(
        [4, 3, 2, 1, 0].map((yearsBack) =>
          fetchSentinelScenesForWindow(
            requestBbox,
            variant.id,
            isoDateFromDate(addUtcYears(endDate, -yearsBack)),
            SENTINEL_YEAR_SCENE_SEARCH_LIMIT,
            SENTINEL_FIVE_YEAR_LOOKBACK_DAYS,
            controller.signal,
          ),
        ),
      );
      const selectedScenes = yearlyScenes.flatMap((scenes) =>
        selectEvenlySpacedScenes(scenes, SENTINEL_YEAR_SCENE_SAMPLE_SIZE),
      );

      await renderSentinelTimeLapseFrames(
        selectedScenes,
        SENTINEL_YEAR_SCENE_SAMPLE_SIZE * 5,
        cacheKey,
        {
          bbox: requestBbox,
          variantId: variant.id,
        },
        controller,
      );
    } catch (sceneError) {
      if (!isCurrentTimeLapseRequest(controller)) {
        return;
      }

      setTimeLapseFrames([]);
      setTimeLapseLoading(false);
      setTimeLapseLoadingProgress(null);
      setTimeLapseError(
        sceneError instanceof Error ? sceneError.message : "Sentinel scene search failed.",
      );
    } finally {
      finishTimeLapseRequest(controller);
    }
  }

  return {
    timeLapseOpen,
    timeLapseFrames,
    timeLapseLoading,
    timeLapseLoadingProgress,
    timeLapseError,
    timeLapseMode,
    setTimeLapseOpen,
    loadTimeLapse,
    loadRegionalSentinelTimeLapse,
    loadRegionalSentinelFiveYearTimeLapse,
  };
}
