import { getLatestCompleteDate, daysBefore } from "./dates";

const CELL_SIZE = 8;
// JPEG noise around a gap's edge can reach this brightness.
const EDGE_BRIGHTNESS = 12;
const GAP_BRIGHTNESS = 3;
const GAP_CELL_SHARE = 0.9;
const EDGE_TRIM = 3;

/** The date, then the earlier days that fill in what it has not covered yet. */
export function daysToCompose(date: string) {
  const complete = getLatestCompleteDate();
  const dates = [date];

  while (dates[dates.length - 1] > complete) {
    dates.push(daysBefore(dates[dates.length - 1], 1));
  }

  return dates;
}

// GIBS paints areas the satellite has not reached yet solid black. Works on
// blocks, so dark water inside a pass isn't mistaken for a gap. Returns 1 for
// each pixel in a gap, or null if there are none.
function findGaps(context: CanvasRenderingContext2D, width: number, height: number) {
  const pixels = context.getImageData(0, 0, width, height).data;
  const columns = Math.ceil(width / CELL_SIZE);
  const rows = Math.ceil(height / CELL_SIZE);
  const darkCounts = new Uint8Array(columns * rows);
  const brightness = (index: number) =>
    Math.max(pixels[index * 4], pixels[index * 4 + 1], pixels[index * 4 + 2]);

  for (let y = 0; y < height; y += 1) {
    const rowStart = Math.floor(y / CELL_SIZE) * columns;

    for (let x = 0; x < width; x += 1) {
      if (brightness(y * width + x) <= GAP_BRIGHTNESS) {
        darkCounts[rowStart + Math.floor(x / CELL_SIZE)] += 1;
      }
    }
  }

  const nearGap = new Uint8Array(columns * rows);
  let hasGaps = false;

  for (let row = 0; row < rows; row += 1) {
    const cellHeight = Math.min(CELL_SIZE, height - row * CELL_SIZE);

    for (let column = 0; column < columns; column += 1) {
      const cellWidth = Math.min(CELL_SIZE, width - column * CELL_SIZE);
      if (darkCounts[row * columns + column] < cellWidth * cellHeight * GAP_CELL_SHARE) continue;

      hasGaps = true;

      for (let r = Math.max(0, row - 1); r <= Math.min(rows - 1, row + 1); r += 1) {
        for (let c = Math.max(0, column - 1); c <= Math.min(columns - 1, column + 1); c += 1) {
          nearGap[r * columns + c] = 1;
        }
      }
    }
  }

  if (!hasGaps) return null;

  const gaps = new Uint8Array(width * height);

  for (let y = 0; y < height; y += 1) {
    const rowStart = Math.floor(y / CELL_SIZE) * columns;

    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;

      if (nearGap[rowStart + Math.floor(x / CELL_SIZE)] && brightness(index) <= EDGE_BRIGHTNESS) {
        gaps[index] = 1;
      }
    }
  }

  return gaps;
}

// Trims a little past each gap too, where the pass fades into the black.
function clearGaps(
  context: CanvasRenderingContext2D,
  gaps: Uint8Array,
  width: number,
  height: number,
) {
  const image = context.getImageData(0, 0, width, height);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      if (!gaps[index]) continue;

      image.data[index * 4 + 3] = 0;

      for (let step = 1; step <= EDGE_TRIM; step += 1) {
        if (x >= step) image.data[(index - step) * 4 + 3] = 0;
        if (x + step < width) image.data[(index + step) * 4 + 3] = 0;
        if (y >= step) image.data[(index - step * width) * 4 + 3] = 0;
        if (y + step < height) image.data[(index + step * width) * 4 + 3] = 0;
      }
    }
  }

  context.putImageData(image, 0, 0);
}

function createCanvas(width: number, height: number, willReadFrequently: boolean) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently });

  if (!context) {
    throw new Error("This browser could not compose the imagery.");
  }

  return { canvas, context };
}

/**
 * Draws the newest day on top and older days only where it has gaps. Layers in
 * which clear water is also black need `fetchGapMask`: another layer from the
 * same satellite that shows where the real gaps are.
 */
export async function composeDays(
  dates: string[],
  { width, height }: { width: number; height: number },
  fetchDay: (date: string) => Promise<ImageBitmap>,
  options: {
    signal?: AbortSignal;
    fetchGapMask?: (date: string) => Promise<ImageBitmap>;
  } = {},
) {
  const { signal, fetchGapMask } = options;
  const { canvas, context } = createCanvas(width, height, dates.length > 1);

  // Each older day lands underneath what is already there.
  context.globalCompositeOperation = "destination-over";

  for (const [index, date] of dates.entries()) {
    const isLast = index === dates.length - 1;
    let bitmap: ImageBitmap;

    try {
      bitmap = await fetchDay(date);
    } catch (error) {
      signal?.throwIfAborted();
      // Nothing published for the newest day yet.
      if (!isLast) continue;
      throw error;
    }

    signal?.throwIfAborted();
    context.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    if (isLast) break;

    let gaps = findGaps(context, width, height);

    if (gaps && fetchGapMask) {
      const mask = await fetchGapMask(date).catch(() => null);
      signal?.throwIfAborted();

      if (mask) {
        const { context: maskContext } = createCanvas(width, height, true);
        maskContext.drawImage(mask, 0, 0, width, height);
        mask.close();
        gaps = findGaps(maskContext, width, height);
      }
    }

    if (!gaps) break;
    clearGaps(context, gaps, width, height);
  }

  return canvas;
}
