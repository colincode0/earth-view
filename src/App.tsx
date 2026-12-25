import { Satellite } from "lucide-react";
import { lazy, Suspense, useEffect } from "react";
import { Globe } from "@/components/Globe/Globe";
import { CameraHotkeys } from "@/components/Globe/CameraHotkeys";
import { MaxZoomImagery } from "@/components/Globe/MaxZoomImagery";
import { formatGibsCaptureTime, formatSentinelCaptureTime } from "@/lib/captureTime";
import type { ImageryMode } from "@/lib/dates";
import { getImageryProvider } from "@/providers/registry";
import { useAppStore } from "@/store/useAppStore";

// Loads right after the globe, so it never delays the first image.
const ImageryModal = lazy(() =>
  import("@/components/Modal/ImageryModal").then((module) => ({ default: module.ImageryModal })),
);

const DATE_REFRESH_MS = 5 * 60 * 1000;
const IMAGERY_MODES: { mode: ImageryMode; label: string; hint: string }[] = [
  { mode: "full-day", label: "Full day", hint: "The newest day with the whole globe covered" },
  {
    mode: "latest",
    label: "Latest",
    hint: "Today's passes so far, with yesterday where the satellite hasn't been yet",
  },
];

function ImageryModeToggle() {
  const imageryMode = useAppStore((state) => state.imageryMode);
  const setImageryMode = useAppStore((state) => state.setImageryMode);

  return (
    <div
      role="group"
      aria-label="Imagery date"
      className="pointer-events-auto flex shrink-0 rounded-md border border-white/10 bg-black/25 p-0.5 text-xs"
    >
      {IMAGERY_MODES.map(({ mode, label, hint }) => (
        <button
          key={mode}
          type="button"
          title={hint}
          aria-pressed={imageryMode === mode}
          onClick={() => setImageryMode(mode)}
          className={`rounded px-2 py-0.5 transition-colors ${
            imageryMode === mode
              ? "bg-primary text-primary-foreground"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

// Separate from App so that moving the globe only re-renders this label.
function AppHeader() {
  const date = useAppStore((state) => state.date);
  const layerId = useAppStore((state) => state.layerId);
  // Quarter degrees are one minute of solar time, the most the label can show.
  const lon = useAppStore((state) =>
    state.globeView ? Math.round(state.globeView.lon * 4) / 4 : undefined,
  );
  const provider = getImageryProvider(layerId);
  const captureLabel = provider.sentinelVariantId
    ? formatSentinelCaptureTime(date, provider.sentinelVariantId, lon)
    : formatGibsCaptureTime(provider.resolveDate(date), provider.id, lon);

  return (
    <header
      data-testid="app-chrome"
      className="pointer-events-none absolute left-4 top-4 z-10 flex max-w-[calc(100vw-2rem)] items-center gap-3 rounded-lg border border-white/10 bg-background/55 px-4 py-3 shadow-2xl backdrop-blur md:left-6 md:top-6"
    >
      <div className="flex h-10 w-10 items-center justify-center rounded-md bg-primary text-primary-foreground">
        <Satellite className="h-5 w-5" />
      </div>
      <div className="min-w-0">
        <div className="flex items-center gap-3">
          <h1 className="truncate text-base font-semibold tracking-normal">Earth View</h1>
          <ImageryModeToggle />
        </div>
        <p className="truncate text-sm text-muted-foreground">
          {provider.name} · {captureLabel}
        </p>
      </div>
    </header>
  );
}

export default function App() {
  const setSentinelConfigured = useAppStore((state) => state.setSentinelConfigured);

  const refreshDate = useAppStore((state) => state.refreshDate);

  useEffect(() => {
    const timer = window.setInterval(refreshDate, DATE_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [refreshDate]);

  // Without Copernicus keys, Sentinel layers are hidden and close-ups open on HLS.
  useEffect(() => {
    function checkKeys() {
      fetch("/api/sentinel-status")
        .then((response) => (response.ok ? response.json() : null))
        .then((body: { configured?: boolean } | null) => {
          if (body) {
            setSentinelConfigured(body.configured === true);
          }
        })
        .catch(() => undefined);
    }

    checkKeys();
    // The desktop app can save keys in its settings window while this one is open.
    window.addEventListener("focus", checkKeys);
    return () => window.removeEventListener("focus", checkKeys);
  }, [setSentinelConfigured]);

  return (
    <main className="relative h-dvh w-screen overflow-hidden bg-space">
      <Globe />
      <MaxZoomImagery />
      <CameraHotkeys />

      <AppHeader />

      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-40 bg-gradient-to-t from-background/75 to-transparent" />
      <Suspense fallback={null}>
        <ImageryModal />
      </Suspense>
    </main>
  );
}
