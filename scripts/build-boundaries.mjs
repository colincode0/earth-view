// Regenerates src/assets/boundaries.bin from Natural Earth 10m data.
//   node scripts/build-boundaries.mjs
//
// The source GeoJSON is ~34 MB. Points closer than the globe can show are
// dropped and the rest are packed, so the app loads a small file instead.
//
// Layout (little endian), once per layer (countries, then states/provinces):
//   uint32 lineCount, uint32 pointCount
//   uint32[lineCount] points per line
//   int32[lineCount * 2] first lon, lat of each line, in 1/SCALE degrees
//   int16[(pointCount - lineCount) * 2] lon, lat steps, in 1/SCALE degrees
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const SOURCE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson";
const LAYERS = ["ne_10m_admin_0_countries", "ne_10m_admin_1_states_provinces_lines"];
const SCALE = 1000;
const TOLERANCE_DEGREES = 0.005;
const MAX_STEP = 32767;

function simplify(points) {
  if (points.length < 3) return points;

  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];

  while (stack.length > 0) {
    const [start, end] = stack.pop();
    const [ax, ay] = points[start];
    const dx = points[end][0] - ax;
    const dy = points[end][1] - ay;
    const lengthSquared = dx * dx + dy * dy;
    let farthest = -1;
    let farthestDistance = TOLERANCE_DEGREES ** 2;

    for (let index = start + 1; index < end; index += 1) {
      const px = points[index][0] - ax;
      const py = points[index][1] - ay;
      const t = lengthSquared ? Math.min(1, Math.max(0, (px * dx + py * dy) / lengthSquared)) : 0;
      const distance = (px - t * dx) ** 2 + (py - t * dy) ** 2;

      if (distance > farthestDistance) {
        farthest = index;
        farthestDistance = distance;
      }
    }

    if (farthest > 0) {
      keep[farthest] = 1;
      stack.push([start, farthest], [farthest, end]);
    }
  }

  return points.filter((_, index) => keep[index]);
}

function linesFrom(geometry) {
  switch (geometry?.type) {
    case "LineString":
      return [geometry.coordinates];
    case "MultiLineString":
    case "Polygon":
      return geometry.coordinates;
    case "MultiPolygon":
      return geometry.coordinates.flat();
    default:
      return [];
  }
}

// Splits at the antimeridian and at any step too long for an int16.
function quantize(points) {
  const lines = [];
  let line = [];

  for (const [lon, lat] of points) {
    const next = [Math.round(lon * SCALE), Math.round(lat * SCALE)];
    const previous = line.at(-1);

    if (previous) {
      const dx = next[0] - previous[0];
      const dy = next[1] - previous[1];

      if (dx === 0 && dy === 0) continue;

      if (Math.abs(dx) > 180 * SCALE) {
        lines.push(line);
        line = [];
      } else {
        const steps = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / MAX_STEP);
        for (let step = 1; step < steps; step += 1) {
          line.push([
            Math.round(previous[0] + (dx * step) / steps),
            Math.round(previous[1] + (dy * step) / steps),
          ]);
        }
      }
    }

    line.push(next);
  }

  lines.push(line);
  return lines.filter((entry) => entry.length > 1);
}

function encode(lines) {
  const pointCount = lines.reduce((total, line) => total + line.length, 0);
  const steps = Int16Array.from(
    lines.flatMap((line) =>
      line.slice(1).flatMap(([x, y], index) => [x - line[index][0], y - line[index][1]]),
    ),
  );

  return [
    Uint32Array.of(lines.length, pointCount),
    Uint32Array.from(lines, (line) => line.length),
    Int32Array.from(lines.flatMap((line) => line[0])),
    steps,
  ].map((array) => Buffer.from(array.buffer));
}

const layers = await Promise.all(
  LAYERS.map(async (name) => {
    const response = await fetch(`${SOURCE}/${name}.geojson`);
    if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);

    const { features } = await response.json();
    const lines = features
      .flatMap((feature) => linesFrom(feature.geometry))
      .flatMap((line) => quantize(simplify(line)));
    console.log(name, lines.length, "lines", lines.reduce((n, line) => n + line.length, 0), "points");
    return encode(lines);
  }),
);

const output = Buffer.concat(layers.flat());
await writeFile(fileURLToPath(new URL("../src/assets/boundaries.bin", import.meta.url)), output);
console.log(`${(output.length / 1024).toFixed(0)} KB`);
