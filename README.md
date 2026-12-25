<img width="720" height="397" alt="vid_readme" src="https://github.com/user-attachments/assets/fa0cea26-17d4-475c-9544-a695d3ff43f8" />



# Earth View

Earth View is an open-source satellite imagery explorer built with React, Vite, Three.js, Tailwind CSS, and Zustand. It starts with a 3D NASA GIBS globe, lets you zoom into a detailed regional pass, and opens a modal workspace for higher-resolution inspection, Sentinel imagery, time lapses, and Google Maps handoff.

## Download for Windows

Not a developer? Grab the desktop app — no setup required:

**[⬇ Download Earth View for Windows](https://github.com/colincode0/earth-view/releases/latest/download/Earth-View-Setup.exe)**

Prefer not to install anything? Use the [portable version](https://github.com/colincode0/earth-view/releases/latest/download/Earth-View-Portable.exe), a single file you can run from any folder.

Run the file you downloaded (on first launch Windows may show a SmartScreen warning — click **More info → Run anyway**). The NASA globe works right away. To unlock Sentinel imagery, add your own free [Copernicus](https://shapps.dataspace.copernicus.eu/dashboard/) keys in the app's **Settings** window. Build details: [desktop/README.md](desktop/README.md).

This README is focused on getting a new copy running from scratch. For deeper architecture notes and feature details, see [README-extended.md](README-extended.md).

## What Works Without API Keys

You can run the app immediately with no credentials. The no-key mode includes:

- NASA GIBS global globe imagery
- MODIS and VIIRS base layers
- GIBS analytic overlays
- borders, graticule, city labels, and activity overlays
- detailed max-zoom regional GIBS imagery
- 30 m close-ups from HLS (Landsat + Sentinel-2) and OPERA Sentinel-1 radar
- nightly city lights
- modal pan/zoom, date/layer controls, GIBS time lapses, and Google Maps links

Without keys, close-ups open on HLS, and the Sentinel layers stay hidden. Optional Copernicus credentials unlock:

- 10 m Copernicus Sentinel-2 and Sentinel-1 regional imagery, scene lists, Sentinel time lapses, and GIF export

## Requirements

- Node.js 18 or newer
- npm
- A modern browser with WebGL support

## Quick Start

Clone the repo:

```bash
git clone <your-fork-or-repo-url>
cd earth-view
```

Install dependencies:

```bash
npm install
```

Create a local environment file:

```bash
cp .env.example .env
```

On Windows PowerShell:

```powershell
Copy-Item .env.example .env
```

Start the dev server:

```bash
npm run dev
```

Open the app at:

```text
http://127.0.0.1:5173
```

If you add or change `.env` values while the dev server is running, stop it and restart `npm run dev`.

## Environment Variables

`.env.example` contains all supported local variables:

```bash
COPERNICUS_CLIENT_ID=
COPERNICUS_CLIENT_SECRET=
```

All of these are optional for basic NASA GIBS usage. Do not prefix them with `VITE_`; they are read by the local/API server layer and should not be exposed to browser code.

Older Sentinel Hub variable names are still accepted:

```bash
SENTINELHUB_CLIENT_ID=
SENTINELHUB_CLIENT_SECRET=
```

Prefer `COPERNICUS_CLIENT_ID` and `COPERNICUS_CLIENT_SECRET` for new setups.

## Copernicus Sentinel Setup

Sentinel support is optional, but it unlocks regional Sentinel-2 and Sentinel-1 imagery in the modal.

1. Create a Copernicus Data Space Ecosystem account.
2. Open the [Copernicus Data Space Sentinel Hub Dashboard](https://shapps.dataspace.copernicus.eu/dashboard/).
3. Go to user settings and find the OAuth clients section.
4. Create an OAuth client.
5. Copy the client ID and client secret immediately. The secret may not be shown again after the dialog closes.
6. Add them to `.env`:

```bash
COPERNICUS_CLIENT_ID=your_client_id
COPERNICUS_CLIENT_SECRET=your_client_secret
```

The app uses these credentials server-side to request access tokens from the Copernicus Data Space token endpoint, then calls the Sentinel Hub Process and Catalog APIs. The official authentication guide is here: [Sentinel Hub API authentication](https://documentation.dataspace.copernicus.eu/APIs/SentinelHub/Overview/Authentication.html).

After saving `.env`, restart the dev server.

## How To Use The App

On the globe:

- Drag to orbit Earth.
- Scroll or pinch to zoom around the cursor.
- Use the imagery panel to switch base layers and manage overlays.
- Toggle boundaries, labels, and activity overlays.
- Zoom close to enter the detailed regional view.
- Shift-click or right-click the globe or detailed view to open the modal.

In the modal:

- Drag to pan.
- Scroll to cursor-zoom.
- Shift-click to recenter.
- Change the date or imagery layer from the sidebar.
- Open Google Maps for the selected coordinate.
- Build GIBS or Sentinel time lapses.

## Available Scripts

```bash
npm run dev      # Start Vite with local API middleware
npm run build    # Type-check and build the production bundle
npm run preview  # Preview the production build locally
npm run lint     # Run ESLint
```

## Data Sources

- [NASA GIBS](https://www.earthdata.nasa.gov/technology/gibs): global and regional MODIS/VIIRS imagery, 30 m HLS and OPERA close-ups, plus analytic overlays. No API key is required.
- [Copernicus Data Space Ecosystem / Sentinel Hub APIs](https://documentation.dataspace.copernicus.eu/APIs/SentinelHub.html): optional Sentinel-2 and Sentinel-1 regional imagery. OAuth client credentials are required.
- [USGS Earthquake Hazards Program](https://earthquake.usgs.gov/earthquakes/feed/): recent earthquake overlay.
- [NASA EONET](https://eonet.gsfc.nasa.gov/): volcano and severe-storm event overlays.
- [Natural Earth](https://www.naturalearthdata.com/): boundary context.

## Deployment

The app is a Vite SPA with serverless-style API handlers in `api/`.

For a hosted deployment:

1. Install dependencies with `npm install`.
2. Build with `npm run build`.
3. Serve the generated `dist/` directory.
4. Leave the Copernicus credentials unset on a public site. Everything else works without them, and the Sentinel layers stay hidden.

> **Do not add Copernicus credentials to a public deployment.** The Sentinel API routes have no login or rate limit, so anyone who can reach the site could use up your Copernicus quota. Only add them on a private site that sits behind your own access control. Running locally is fine: the dev server only accepts connections from your own computer.

To use Sentinel on a private site, set the same environment variables on the host and make sure it supports the API routes in `api/`, or adapt them to your server/runtime.

## Troubleshooting

**Sentinel layers are missing or fail**

Check that `COPERNICUS_CLIENT_ID` and `COPERNICUS_CLIENT_SECRET` are set in `.env`, then restart the dev server. Also confirm the OAuth client is active in the Copernicus Data Space Sentinel Hub Dashboard.

**Environment variables are not being picked up**

Restart `npm run dev`. Vite and the local API middleware read `.env` at server startup.

**Imagery appears stale for the current day**

Some public satellite products lag behind real time. The app intentionally defaults to a recent likely complete VIIRS day to avoid requesting incomplete current-day true-color imagery.

**The browser is sluggish**

The globe uses large WebGL textures and can be demanding on older hardware. Try closing other GPU-heavy tabs or reducing browser zoom.

## Project Notes

The concise setup guide lives here in `README.md`. The fuller technical document is preserved as [README-extended.md](README-extended.md), including architecture notes, provider details, and implementation-oriented guidance.
