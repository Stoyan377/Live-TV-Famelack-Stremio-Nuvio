/**
 * Minimal PNG encoder (RGBA, 8-bit) with adaptive row filters and zlib
 * compression. Kept dependency-free so channel art works anywhere Node runs.
 */
import zlib from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuffer = Buffer.from(type, 'ascii');
  const length = Buffer.allocUnsafe(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.allocUnsafe(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function rowScore(row) {
  let score = 0;
  for (let i = 0; i < row.length; i += 1) {
    const value = row[i];
    score += value < 128 ? value : 256 - value;
  }
  return score;
}

/**
 * Apply PNG filters 0 (None), 1 (Sub), 2 (Up) to one scanline and keep the
 * one with the smallest absolute-sum score. Simple, but cuts file size a lot
 * on the gradients used by the artwork.
 */
function filterRow(row, previous, stride, candidates) {
  let bestScore = Infinity;
  let best = 0;
  for (let type = 0; type <= 2; type += 1) {
    const target = candidates[type];
    if (type === 0) {
      row.copy(target, 0);
    } else if (type === 1) {
      for (let i = 0; i < stride; i += 1) {
        const left = i >= 4 ? row[i - 4] : 0;
        target[i] = (row[i] - left) & 0xff;
      }
    } else {
      for (let i = 0; i < stride; i += 1) {
        const above = previous ? previous[i] : 0;
        target[i] = (row[i] - above) & 0xff;
      }
    }
    const score = rowScore(target);
    if (score < bestScore) {
      bestScore = score;
      best = type;
    }
  }
  return best;
}

/**
 * Encode an RGBA buffer (width * height * 4 bytes) as a PNG.
 * @param {number} width
 * @param {number} height
 * @param {Buffer} rgba
 * @returns {Buffer}
 */
export function encodePng(width, height, rgba) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new TypeError('PNG dimensions must be positive integers');
  }
  const stride = width * 4;
  if (!Buffer.isBuffer(rgba) || rgba.length !== stride * height) {
    throw new TypeError('RGBA buffer size does not match dimensions');
  }

  const filtered = Buffer.allocUnsafe((stride + 1) * height);
  const candidates = [Buffer.allocUnsafe(stride), Buffer.allocUnsafe(stride), Buffer.allocUnsafe(stride)];
  const previous = Buffer.alloc(stride);

  for (let y = 0; y < height; y += 1) {
    const row = rgba.subarray(y * stride, (y + 1) * stride);
    const type = filterRow(row, y === 0 ? null : previous, stride, candidates);
    const offset = y * (stride + 1);
    filtered[offset] = type;
    candidates[type].copy(filtered, offset + 1);
    row.copy(previous, 0);
  }

  const header = Buffer.allocUnsafe(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // colour type: RGBA
  header[10] = 0; // compression
  header[11] = 0; // filter method
  header[12] = 0; // no interlacing

  const idat = zlib.deflateSync(filtered, { level: 9 });
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', header),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0))
  ]);
}
