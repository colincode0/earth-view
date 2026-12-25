import type { MosaicInfo } from "@/types/imagery";
import { daysBefore, formatLongDate } from "./dates";

// How long after a pass GIBS usually has it. About 2 to 2.5 hours, plus margin.
const PUBLISH_DELAY_MS = 3 * 60 * 60 * 1000;

type CaptureTiming = {
  localSolarMinutes: number;
  note?: string;
};

const GIBS_CAPTURE_TIMING: Record<string, CaptureTiming> = {
  "modis-aqua": {
    localSolarMinutes: 13 * 60 + 30,
    note: "Aqua afternoon orbit",
  },
  "viirs-noaa20": {
    localSolarMinutes: 13 * 60 + 25,
  },
  "viirs-noaa21": {
    localSolarMinutes: 13 * 60 + 25,
  },
  "viirs-noaa21-cloud-snow": {
    localSolarMinutes: 13 * 60 + 25,
  },
  "viirs-city-lights": {
    localSolarMinutes: 1 * 60 + 30,
    note: "gap-filled nightly composite",
  },
  "viirs-snow-cover": {
    localSolarMinutes: 13 * 60 + 25,
  },
  "viirs-noaa20-swir": {
    localSolarMinutes: 13 * 60 + 25,
  },
  "modis-aod": {
    localSolarMinutes: 12 * 60,
    note: "Terra + Aqua daily product",
  },
  "modis-cloud-top-temp": {
    localSolarMinutes: 13 * 60 + 30,
  },
  "ghrsst-sst": {
    localSolarMinutes: 12 * 60,
    note: "daily L4 composite",
  },
  "modis-chlorophyll": {
    localSolarMinutes: 13 * 60 + 30,
  },
  "viirs-noaa20-fires": {
    localSolarMinutes: 13 * 60 + 25,
    note: "VIIRS daytime thermal pass",
  },
  "modis-fires": {
    localSolarMinutes: 12 * 60,
    note: "Terra + Aqua combined thermal anomalies",
  },
};

const SENTINEL_CAPTURE_TIMING: Record<string, CaptureTiming> = {
  "s2-true-color": {
    localSolarMinutes: 10 * 60 + 30,
  },
  "s2-false-color": {
    localSolarMinutes: 10 * 60 + 30,
  },
  "s2-swir": {
    localSolarMinutes: 10 * 60 + 30,
  },
  "s1-radar": {
    localSolarMinutes: 18 * 60,
    note: "can also pass near dawn",
  },
};

const BROWSER_LOCAL_TIME_FORMATTER = new Intl.DateTimeFormat("en", {
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});
const EXACT_CAPTURE_DATE_FORMATTER = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

function formatBrowserLocalTime(date: Date) {
  return BROWSER_LOCAL_TIME_FORMATTER.format(date);
}

export function formatExactCaptureTime(value: string) {
  const date = new Date(value);

  return `${EXACT_CAPTURE_DATE_FORMATTER.format(date)} · ${formatBrowserLocalTime(date)}`;
}

export function formatSceneAcquisition(scene: {
  dateTime: string;
  cloudCover: number | null;
}) {
  const cloudSuffix =
    typeof scene.cloudCover === "number" ? ` · ${Math.round(scene.cloudCover)}% cloud` : "";

  return `${formatExactCaptureTime(scene.dateTime)}${cloudSuffix}`;
}

function formatLocalSolarTime(totalMinutes: number) {
  const normalizedMinutes = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  const hour24 = Math.floor(normalizedMinutes / 60);
  const minute = normalizedMinutes % 60;
  const suffix = hour24 >= 12 ? "PM" : "AM";
  const hour12 = hour24 % 12 || 12;

  return `${hour12}:${String(minute).padStart(2, "0")} ${suffix}`;
}

function estimatedUtcDate(date: string, lon: number, localSolarMinutes: number) {
  const utcMinutes = localSolarMinutes - lon * 4;
  return new Date(`${date}T00:00:00Z`).getTime() + utcMinutes * 60 * 1000;
}

function formatEstimatedCaptureTime(date: string, timing: CaptureTiming, lon?: number) {
  const localSolar = formatLocalSolarTime(timing.localSolarMinutes);
  const note = timing.note ? ` · ${timing.note}` : "";

  if (lon === undefined) {
    return `${formatLongDate(date)} · est. ${localSolar} local solar${note}`;
  }

  // Today's pass may not be here yet, and then the day before is what's shown.
  const isPublished =
    estimatedUtcDate(date, lon, timing.localSolarMinutes) + PUBLISH_DELAY_MS <= Date.now();
  const shownDate = isPublished ? date : daysBefore(date, 1);

  return `${formatLongDate(shownDate)} · est. ${formatBrowserLocalTime(
    new Date(estimatedUtcDate(shownDate, lon, timing.localSolarMinutes)),
  )} (${localSolar} local solar)${note}`;
}

export function formatGibsCaptureTime(date: string, providerId: string, lon?: number) {
  return formatEstimatedCaptureTime(
    date,
    GIBS_CAPTURE_TIMING[providerId] ?? GIBS_CAPTURE_TIMING["viirs-noaa20"],
    lon,
  );
}

export function formatSentinelCaptureTime(date: string, variantId: string, lon?: number) {
  return formatEstimatedCaptureTime(
    date,
    SENTINEL_CAPTURE_TIMING[variantId] ?? SENTINEL_CAPTURE_TIMING["s2-true-color"],
    lon,
  );
}

export function formatMosaicCapture(info: MosaicInfo, providerName: string, gapFillName?: string) {
  if (info.dates.length === 0) {
    return `No recent ${providerName} pass here · showing ${gapFillName ?? "no imagery"}`;
  }

  const newest = formatLongDate(info.dates[0]);
  const oldest = formatLongDate(info.dates[info.dates.length - 1]);
  const range = info.dates.length === 1 ? newest : `${oldest} to ${newest}`;
  const passes = `${info.dates.length} ${info.dates.length === 1 ? "day" : "days"} of passes`;
  const gaps = info.gapFilled && info.coverage < 0.99 ? ` · gaps filled by ${gapFillName}` : "";

  return `${range} · ${passes}${gaps}`;
}
