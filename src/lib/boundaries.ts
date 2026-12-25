import boundariesUrl from "@/assets/boundaries.bin?url";

const UNITS_PER_DEGREE = 1000;
const RADIANS_PER_UNIT = Math.PI / 180 / UNITS_PER_DEGREE;

export type BoundaryPositions = {
  countries: Float32Array;
  admin1: Float32Array;
};

// Reads one layer of the format written by scripts/build-boundaries.mjs into
// line segment vertices on a sphere (same projection as latLonToVector).
function readLayer(buffer: ArrayBuffer, startOffset: number, radius: number) {
  let offset = startOffset;
  const [lineCount, pointCount] = new Uint32Array(buffer, offset, 2);
  offset += 8;
  const counts = new Uint32Array(buffer, offset, lineCount);
  offset += counts.byteLength;
  const starts = new Int32Array(buffer, offset, lineCount * 2);
  offset += starts.byteLength;
  const steps = new Int16Array(buffer, offset, (pointCount - lineCount) * 2);
  offset += steps.byteLength;

  const positions = new Float32Array((pointCount - lineCount) * 6);
  let step = 0;
  let write = 0;

  for (let line = 0; line < lineCount; line += 1) {
    let lon = starts[line * 2];
    let lat = starts[line * 2 + 1];
    let x = 0;
    let y = 0;
    let z = 0;

    for (let point = 0; point < counts[line]; point += 1) {
      if (point > 0) {
        positions[write++] = x;
        positions[write++] = y;
        positions[write++] = z;
        lon += steps[step++];
        lat += steps[step++];
      }

      const latRad = lat * RADIANS_PER_UNIT;
      const lonRad = lon * RADIANS_PER_UNIT;
      const ringRadius = radius * Math.cos(latRad);
      x = -ringRadius * Math.cos(lonRad);
      y = radius * Math.sin(latRad);
      z = ringRadius * Math.sin(lonRad);

      if (point > 0) {
        positions[write++] = x;
        positions[write++] = y;
        positions[write++] = z;
      }
    }
  }

  return { positions, offset };
}

let request: Promise<BoundaryPositions> | null = null;

export function loadBoundaries(countryRadius: number, admin1Radius: number) {
  request ??= fetch(boundariesUrl)
    .then(async (response) => {
      if (!response.ok) {
        throw new Error("Unable to load boundary data.");
      }

      const buffer = await response.arrayBuffer();
      const countries = readLayer(buffer, 0, countryRadius);
      const admin1 = readLayer(buffer, countries.offset, admin1Radius);

      return { countries: countries.positions, admin1: admin1.positions };
    })
    .catch((error: unknown) => {
      request = null;
      throw error;
    });

  return request;
}
