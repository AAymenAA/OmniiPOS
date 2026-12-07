import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const rootDir = process.cwd();
const buildDir = path.join(rootDir, 'build');
const outPngPath = path.join(buildDir, 'icon.png');
const outIcoPath = path.join(buildDir, 'icon.ico');

const candidates = [
  path.join(rootDir, 'public', 'pwa-512x512.png'),
  path.join(rootDir, 'public', 'assets', 'aistudio', 'OmniPOS_Dynamic_Shopping_Cart_Logo_f6fea460.png'),
];

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodeRgbaToPng(rgba, width, height) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePngRgba(pngBuf) {
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 6;
  const idatChunks = [];
  while (offset + 8 <= pngBuf.length) {
    const len = pngBuf.readUInt32BE(offset);
    const type = pngBuf.toString('ascii', offset + 4, offset + 8);
    const data = pngBuf.subarray(offset + 8, offset + 8 + len);
    offset += 12 + len;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }
  if (!width || !height || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`Unsupported PNG format (${width}x${height}, colorType=${colorType})`);
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
  const rawRgba = Buffer.alloc(width * height * 4);
  const prevRow = Buffer.alloc(stride);
  const curRow = Buffer.alloc(stride);

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    const filter = inflated[rowStart];
    for (let x = 0; x < stride; x += 1) {
      const val = inflated[rowStart + 1 + x];
      const a = x >= bpp ? curRow[x - bpp] : 0;
      const b = prevRow[x];
      const c = x >= bpp ? prevRow[x - bpp] : 0;
      let recon = val;
      if (filter === 1) recon = (val + a) & 0xff;
      else if (filter === 2) recon = (val + b) & 0xff;
      else if (filter === 3) recon = (val + Math.floor((a + b) / 2)) & 0xff;
      else if (filter === 4) recon = (val + paethPredictor(a, b, c)) & 0xff;
      curRow[x] = recon;
    }
    curRow.copy(prevRow);
    for (let px = 0; px < width; px += 1) {
      const dst = (y * width + px) * 4;
      const src = px * bpp;
      rawRgba[dst] = curRow[src];
      rawRgba[dst + 1] = curRow[src + 1];
      rawRgba[dst + 2] = curRow[src + 2];
      rawRgba[dst + 3] = bpp === 4 ? curRow[src + 3] : 255;
    }
  }
  return { width, height, rgba: rawRgba };
}

function resizeSquareContainRgba(src, targetSize) {
  const dst = Buffer.alloc(targetSize * targetSize * 4);
  const scale = Math.min(targetSize / src.width, targetSize / src.height);
  const drawW = src.width * scale;
  const drawH = src.height * scale;
  const offsetX = (targetSize - drawW) / 2;
  const offsetY = (targetSize - drawH) / 2;

  for (let dy = 0; dy < targetSize; dy += 1) {
    for (let dx = 0; dx < targetSize; dx += 1) {
      const sx = (dx + 0.5 - offsetX) / scale - 0.5;
      const sy = (dy + 0.5 - offsetY) / scale - 0.5;
      if (sx < -0.5 || sy < -0.5 || sx > src.width - 0.5 || sy > src.height - 0.5) continue;

      const x0 = Math.max(0, Math.min(src.width - 1, Math.floor(sx)));
      const y0 = Math.max(0, Math.min(src.height - 1, Math.floor(sy)));
      const x1 = Math.max(0, Math.min(src.width - 1, x0 + 1));
      const y1 = Math.max(0, Math.min(src.height - 1, y0 + 1));
      const fx = Math.max(0, Math.min(1, sx - x0));
      const fy = Math.max(0, Math.min(1, sy - y0));

      const idx00 = (y0 * src.width + x0) * 4;
      const idx10 = (y0 * src.width + x1) * 4;
      const idx01 = (y1 * src.width + x0) * 4;
      const idx11 = (y1 * src.width + x1) * 4;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      // Premultiply alpha to avoid dark halos
      const a00 = src.rgba[idx00 + 3] / 255;
      const a10 = src.rgba[idx10 + 3] / 255;
      const a01 = src.rgba[idx01 + 3] / 255;
      const a11 = src.rgba[idx11 + 3] / 255;

      const alpha = a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11;
      const dstIdx = (dy * targetSize + dx) * 4;
      if (alpha > 0.001) {
        for (let c = 0; c < 3; c += 1) {
          const premul =
            src.rgba[idx00 + c] * a00 * w00 +
            src.rgba[idx10 + c] * a10 * w10 +
            src.rgba[idx01 + c] * a01 * w01 +
            src.rgba[idx11 + c] * a11 * w11;
          dst[dstIdx + c] = Math.max(0, Math.min(255, Math.round(premul / alpha)));
        }
        dst[dstIdx + 3] = Math.max(0, Math.min(255, Math.round(alpha * 255)));
      }
    }
  }
  return dst;
}

function encodeIcoBmpFrame(rgba, size) {
  const headerSize = 40;
  const xorBytes = size * size * 4;
  const andRowBytes = Math.ceil(size / 32) * 4;
  const andBytes = andRowBytes * size;
  const buf = Buffer.alloc(headerSize + xorBytes + andBytes);

  buf.writeUInt32LE(headerSize, 0);
  buf.writeInt32LE(size, 4);
  buf.writeInt32LE(size * 2, 8);
  buf.writeUInt16LE(1, 12);
  buf.writeUInt16LE(32, 14);
  buf.writeUInt32LE(0, 16);
  buf.writeUInt32LE(xorBytes + andBytes, 20);

  for (let y = 0; y < size; y += 1) {
    const srcY = size - 1 - y;
    for (let x = 0; x < size; x += 1) {
      const srcIdx = (srcY * size + x) * 4;
      const dstIdx = headerSize + (y * size + x) * 4;
      buf[dstIdx] = rgba[srcIdx + 2]; // B
      buf[dstIdx + 1] = rgba[srcIdx + 1]; // G
      buf[dstIdx + 2] = rgba[srcIdx]; // R
      buf[dstIdx + 3] = rgba[srcIdx + 3]; // A
      if (rgba[srcIdx + 3] === 0) {
        const maskByte = headerSize + xorBytes + y * andRowBytes + (x >> 3);
        buf[maskByte] |= 1 << (7 - (x & 7));
      }
    }
  }
  return buf;
}

function buildMultiResIco(srcImage) {
  const sizes = [256, 128, 64, 48, 32, 16];
  const entries = sizes.map((size) => {
    const rgba = resizeSquareContainRgba(srcImage, size);
    const data = size === 256 ? encodeRgbaToPng(rgba, size, size) : encodeIcoBmpFrame(rgba, size);
    return { size, data };
  });

  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);

  const dir = Buffer.alloc(16 * entries.length);
  let dataOffset = 6 + dir.length;
  entries.forEach((entry, i) => {
    const off = i * 16;
    dir[off] = entry.size === 256 ? 0 : entry.size;
    dir[off + 1] = entry.size === 256 ? 0 : entry.size;
    dir[off + 2] = 0;
    dir[off + 3] = 0;
    dir.writeUInt16LE(1, off + 4);
    dir.writeUInt16LE(32, off + 6);
    dir.writeUInt32LE(entry.data.length, off + 8);
    dir.writeUInt32LE(dataOffset, off + 12);
    dataOffset += entry.data.length;
  });

  return Buffer.concat([header, dir, ...entries.map((e) => e.data)]);
}

fs.mkdirSync(buildDir, { recursive: true });
const sourcePath = candidates.find((p) => fs.existsSync(p));
if (!sourcePath) {
  throw new Error('No source OmniPOS icon PNG found in public/');
}

const decoded = decodePngRgba(fs.readFileSync(sourcePath));

if (!fs.existsSync(outPngPath)) {
  const png512 =
    decoded.width === 512 && decoded.height === 512
      ? fs.readFileSync(sourcePath)
      : encodeRgbaToPng(resizeSquareContainRgba(decoded, 512), 512, 512);
  fs.writeFileSync(outPngPath, png512);
  console.log(`Generated ${path.relative(rootDir, outPngPath)}`);
}

if (!fs.existsSync(outIcoPath)) {
  const icoBuf = buildMultiResIco(decoded);
  fs.writeFileSync(outIcoPath, icoBuf);
  console.log(`Generated ${path.relative(rootDir, outIcoPath)}`);
}
