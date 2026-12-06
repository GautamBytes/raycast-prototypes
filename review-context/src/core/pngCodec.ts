import zlib from "node:zlib";

export interface RgbaImage {
  width: number;
  height: number;
  /** Tightly packed RGBA bytes (length = width * height * 4). */
  data: Buffer;
}

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Decodes an 8-bit RGB (colorType=2) or RGBA (colorType=6) non-interlaced PNG into an RGBA buffer.
 */
export function decodePng(buf: Buffer): RgbaImage {
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error("Invalid PNG signature.");
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatChunks: Buffer[] = [];

  let offset = 8;
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) {
      throw new Error(`Truncated PNG chunk "${type}".`);
    }
    const chunkData = buf.subarray(dataStart, dataEnd);
    if (type === "IHDR") {
      width = chunkData.readUInt32BE(0);
      height = chunkData.readUInt32BE(4);
      bitDepth = chunkData[8];
      colorType = chunkData[9];
      interlace = chunkData[12];
    } else if (type === "IDAT") {
      idatChunks.push(chunkData);
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }

  if (width <= 0 || height <= 0) {
    throw new Error("PNG missing valid IHDR dimensions.");
  }
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2) || interlace !== 0) {
    throw new Error(
      `Unsupported PNG format (bitDepth=${bitDepth}, colorType=${colorType}, interlace=${interlace}). Expected non-interlaced 8-bit RGB or RGBA PNG.`,
    );
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
  if (inflated.length < height * (stride + 1)) {
    throw new Error("Decompressed PNG IDAT is shorter than expected.");
  }

  const unfiltered = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = inflated[y * (stride + 1)];
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    for (let x = 0; x < stride; x++) {
      const raw = inflated[rowIn + x];
      const left = x >= bpp ? unfiltered[rowOut + x - bpp] : 0;
      const up = y > 0 ? unfiltered[rowOut - stride + x] : 0;
      const upLeft = y > 0 && x >= bpp ? unfiltered[rowOut - stride + x - bpp] : 0;

      let recon = raw;
      if (filter === 0) recon = raw;
      else if (filter === 1) recon = (raw + left) & 0xff;
      else if (filter === 2) recon = (raw + up) & 0xff;
      else if (filter === 3) recon = (raw + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) recon = (raw + paethPredictor(left, up, upLeft)) & 0xff;
      else throw new Error(`Unsupported PNG filter type ${filter}.`);

      unfiltered[rowOut + x] = recon;
    }
  }

  if (bpp === 4) {
    return { width, height, data: unfiltered };
  }

  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0, j = 0; i < unfiltered.length; i += 3, j += 4) {
    rgba[j] = unfiltered[i];
    rgba[j + 1] = unfiltered[i + 1];
    rgba[j + 2] = unfiltered[i + 2];
    rgba[j + 3] = 255;
  }
  return { width, height, data: rgba };
}

export function encodePng(img: RgbaImage): Buffer {
  const { width, height, data } = img;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0;
    data.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    PNG_SIGNATURE,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

export const MASK_FILL_RGBA: readonly [number, number, number, number] = [0x15, 0x15, 0x15, 0xff];
export const MASK_BORDER_RGBA: readonly [number, number, number, number] = [0xff, 0x63, 0x63, 0xff];

/**
 * Overwrites every pixel inside each target bounding rectangle with an opaque charcoal
 * mask (#151515) framed by a 2px Raycast coral border (#FF6363), destroying the underlying
 * secret glyph pixels completely while leaving all outside pixels untouched.
 */
export function applyOpaqueMasksToPng(pngBuffer: Buffer, rects: PixelRect[]): Buffer {
  const img = decodePng(pngBuffer);
  const out = Buffer.from(img.data);

  for (const rect of rects) {
    const x0 = Math.max(0, Math.floor(rect.x));
    const y0 = Math.max(0, Math.floor(rect.y));
    const x1 = Math.min(img.width, Math.ceil(rect.x + rect.width));
    const y1 = Math.min(img.height, Math.ceil(rect.y + rect.height));
    const border = 2;

    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const isBorder =
          x < x0 + border || x >= x1 - border || y < y0 + border || y >= y1 - border;
        const color = isBorder ? MASK_BORDER_RGBA : MASK_FILL_RGBA;
        const idx = (y * img.width + x) * 4;
        out[idx] = color[0];
        out[idx + 1] = color[1];
        out[idx + 2] = color[2];
        out[idx + 3] = color[3];
      }
    }
  }

  return encodePng({ width: img.width, height: img.height, data: out });
}

/**
 * Verifies that every single pixel inside `rect` equals either the opaque mask fill
 * or mask border color (proving zero original secret glyph pixels survive).
 */
export function verifyRectIsOpaqueMask(pngBuffer: Buffer, rect: PixelRect): boolean {
  const img = decodePng(pngBuffer);
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(img.width, Math.ceil(rect.x + rect.width));
  const y1 = Math.min(img.height, Math.ceil(rect.y + rect.height));
  if (x1 <= x0 || y1 <= y0) return false;

  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * img.width + x) * 4;
      const r = img.data[idx];
      const g = img.data[idx + 1];
      const b = img.data[idx + 2];
      const a = img.data[idx + 3];
      const matchesFill =
        r === MASK_FILL_RGBA[0] &&
        g === MASK_FILL_RGBA[1] &&
        b === MASK_FILL_RGBA[2] &&
        a === MASK_FILL_RGBA[3];
      const matchesBorder =
        r === MASK_BORDER_RGBA[0] &&
        g === MASK_BORDER_RGBA[1] &&
        b === MASK_BORDER_RGBA[2] &&
        a === MASK_BORDER_RGBA[3];
      if (!matchesFill && !matchesBorder) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Verifies that a debugging-context region outside the masked area remained pixel-identical
 * to the original screenshot.
 */
export function verifyRegionPixelsIdentical(
  originalPng: Buffer,
  redactedPng: Buffer,
  region: PixelRect,
): boolean {
  const a = decodePng(originalPng);
  const b = decodePng(redactedPng);
  if (a.width !== b.width || a.height !== b.height) return false;

  const x0 = Math.max(0, Math.floor(region.x));
  const y0 = Math.max(0, Math.floor(region.y));
  const x1 = Math.min(a.width, Math.ceil(region.x + region.width));
  const y1 = Math.min(a.height, Math.ceil(region.y + region.height));
  if (x1 <= x0 || y1 <= y0) return false;

  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * a.width + x) * 4;
      if (
        a.data[idx] !== b.data[idx] ||
        a.data[idx + 1] !== b.data[idx + 1] ||
        a.data[idx + 2] !== b.data[idx + 2] ||
        a.data[idx + 3] !== b.data[idx + 3]
      ) {
        return false;
      }
    }
  }
  return true;
}
