/**
 * Generated channel artwork and addon brand images.
 *
 * Famelack's directory carries no logos, so every channel gets a
 * deterministic pixel-style card built from its id, name, country and
 * languages. Everything is drawn into RGBA bitmaps and encoded as PNG.
 */
import crypto from 'node:crypto';
import { encodePng } from './png.js';
import { glyphRows, GLYPH_WIDTH, GLYPH_HEIGHT, GLYPH_SPACING } from './font.js';
import { toAsciiText } from './text.js';

const WHITE = [255, 255, 255];
const INK = [10, 12, 28];
const LIVE_RED = [239, 68, 68];

const PALETTES = Object.freeze([
  { top: [18, 22, 56], bottom: [66, 32, 128], accent: [139, 108, 255] },
  { top: [7, 38, 64], bottom: [10, 94, 128], accent: [56, 189, 248] },
  { top: [52, 10, 38], bottom: [136, 28, 78], accent: [255, 128, 171] },
  { top: [10, 38, 32], bottom: [18, 86, 58], accent: [74, 222, 128] },
  { top: [50, 26, 8], bottom: [134, 64, 10], accent: [251, 191, 36] },
  { top: [24, 30, 42], bottom: [60, 70, 88], accent: [148, 163, 184] },
  { top: [38, 10, 78], bottom: [98, 32, 158], accent: [192, 132, 252] },
  { top: [56, 8, 24], bottom: [144, 20, 52], accent: [251, 113, 133] },
  { top: [6, 40, 52], bottom: [14, 74, 92], accent: [45, 212, 191] },
  { top: [16, 18, 28], bottom: [54, 44, 80], accent: [244, 114, 182] },
  { top: [12, 30, 86], bottom: [24, 68, 158], accent: [96, 165, 250] },
  { top: [28, 36, 12], bottom: [64, 82, 26], accent: [163, 230, 53] },
  { top: [44, 20, 14], bottom: [112, 52, 32], accent: [251, 146, 60] },
  { top: [34, 12, 50], bottom: [86, 32, 104], accent: [232, 121, 249] }
]);

function clamp(value, min = 0, max = 1) {
  return Math.min(max, Math.max(min, value));
}

function mix(a, b, t) {
  return Math.round(a + (b - a) * t);
}

function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

class Bitmap {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.data = Buffer.alloc(width * height * 4);
  }

  /** Alpha-composite one pixel (straight alpha, RGBA). */
  blend(x, y, color, alpha = 1) {
    if (alpha <= 0 || x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const index = (y * this.width + x) * 4;
    const data = this.data;
    if (alpha >= 1) {
      data[index] = color[0];
      data[index + 1] = color[1];
      data[index + 2] = color[2];
      data[index + 3] = 255;
      return;
    }
    const sa = clamp(alpha);
    const da = data[index + 3] / 255;
    const outA = sa + da * (1 - sa);
    if (outA <= 0) return;
    const keep = da * (1 - sa);
    data[index] = Math.round((color[0] * sa + data[index] * keep) / outA);
    data[index + 1] = Math.round((color[1] * sa + data[index + 1] * keep) / outA);
    data[index + 2] = Math.round((color[2] * sa + data[index + 2] * keep) / outA);
    data[index + 3] = Math.round(outA * 255);
  }

  fillRect(x, y, w, h, color, alpha = 1) {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.ceil(x + w));
    const y1 = Math.min(this.height, Math.ceil(y + h));
    for (let py = y0; py < y1; py += 1) {
      for (let px = x0; px < x1; px += 1) {
        this.blend(px, py, color, alpha);
      }
    }
  }

  fillCircle(cx, cy, radius, color, alpha = 1) {
    if (radius <= 0) return;
    const x0 = Math.max(0, Math.floor(cx - radius - 1));
    const y0 = Math.max(0, Math.floor(cy - radius - 1));
    const x1 = Math.min(this.width, Math.ceil(cx + radius + 1));
    const y1 = Math.min(this.height, Math.ceil(cy + radius + 1));
    for (let py = y0; py < y1; py += 1) {
      for (let px = x0; px < x1; px += 1) {
        const dist = Math.hypot(px + 0.5 - cx, py + 0.5 - cy);
        const coverage = clamp(radius + 0.5 - dist);
        if (coverage > 0) this.blend(px, py, color, alpha * coverage);
      }
    }
  }

  fillRing(cx, cy, outer, inner, color, alpha = 1) {
    if (outer <= 0) return;
    const x0 = Math.max(0, Math.floor(cx - outer - 1));
    const y0 = Math.max(0, Math.floor(cy - outer - 1));
    const x1 = Math.min(this.width, Math.ceil(cx + outer + 1));
    const y1 = Math.min(this.height, Math.ceil(cy + outer + 1));
    for (let py = y0; py < y1; py += 1) {
      for (let px = x0; px < x1; px += 1) {
        const dist = Math.hypot(px + 0.5 - cx, py + 0.5 - cy);
        const coverage = clamp(outer + 0.5 - dist) * clamp(dist - (inner - 0.5));
        if (coverage > 0) this.blend(px, py, color, alpha * coverage);
      }
    }
  }

  static roundedRectSdf(px, py, x, y, w, h, r) {
    const qx = Math.abs(px - (x + w / 2)) - (w / 2 - r);
    const qy = Math.abs(py - (y + h / 2)) - (h / 2 - r);
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  }

  fillRoundedRect(x, y, w, h, radius, color, alpha = 1) {
    if (w <= 0 || h <= 0) return;
    const r = Math.min(radius, w / 2, h / 2);
    const x0 = Math.max(0, Math.floor(x - 1));
    const y0 = Math.max(0, Math.floor(y - 1));
    const x1 = Math.min(this.width, Math.ceil(x + w + 1));
    const y1 = Math.min(this.height, Math.ceil(y + h + 1));
    for (let py = y0; py < y1; py += 1) {
      for (let px = x0; px < x1; px += 1) {
        const d = Bitmap.roundedRectSdf(px + 0.5, py + 0.5, x, y, w, h, r);
        const coverage = clamp(0.5 - d);
        if (coverage > 0) this.blend(px, py, color, alpha * coverage);
      }
    }
  }

  strokeRoundedRect(x, y, w, h, radius, thickness, color, alpha = 1) {
    const r = Math.min(radius, w / 2, h / 2);
    const x0 = Math.max(0, Math.floor(x - 1));
    const y0 = Math.max(0, Math.floor(y - 1));
    const x1 = Math.min(this.width, Math.ceil(x + w + 1));
    const y1 = Math.min(this.height, Math.ceil(y + h + 1));
    for (let py = y0; py < y1; py += 1) {
      for (let px = x0; px < x1; px += 1) {
        const d = Bitmap.roundedRectSdf(px + 0.5, py + 0.5, x, y, w, h, r);
        const coverage = clamp(0.5 - d) - clamp(0.5 - (d + thickness));
        if (coverage > 0) this.blend(px, py, color, alpha * coverage);
      }
    }
  }

  fillTriangle(p0, p1, p2, color, alpha = 1) {
    const minX = Math.max(0, Math.floor(Math.min(p0[0], p1[0], p2[0])));
    const maxX = Math.min(this.width - 1, Math.ceil(Math.max(p0[0], p1[0], p2[0])));
    const minY = Math.max(0, Math.floor(Math.min(p0[1], p1[1], p2[1])));
    const maxY = Math.min(this.height - 1, Math.ceil(Math.max(p0[1], p1[1], p2[1])));
    const area = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (p1[1] - p0[1]);
    if (area === 0) return;
    const sign = Math.sign(area);
    for (let py = minY; py <= maxY; py += 1) {
      for (let px = minX; px <= maxX; px += 1) {
        const x = px + 0.5;
        const y = py + 0.5;
        const w0 = ((p1[0] - p0[0]) * (y - p0[1]) - (x - p0[0]) * (p1[1] - p0[1])) * sign;
        const w1 = ((p2[0] - p1[0]) * (y - p1[1]) - (x - p1[0]) * (p2[1] - p1[1])) * sign;
        const w2 = ((p0[0] - p2[0]) * (y - p2[1]) - (x - p2[0]) * (p0[1] - p2[1])) * sign;
        if (w0 >= 0 && w1 >= 0 && w2 >= 0) this.blend(px, py, color, alpha);
      }
    }
  }

  strokeLine(x0, y0, x1, y1, thickness, color, alpha = 1) {
    const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / Math.max(1, thickness / 3)));
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      this.fillCircle(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, thickness / 2, color, alpha);
    }
  }

  /** Multiply alpha by a rounded-rect mask, used to round the corners of a full-bleed image. */
  roundCorners(radius) {
    for (let py = 0; py < this.height; py += 1) {
      for (let px = 0; px < this.width; px += 1) {
        const d = Bitmap.roundedRectSdf(px + 0.5, py + 0.5, 0, 0, this.width, this.height, radius);
        const coverage = clamp(0.5 - d);
        const index = (py * this.width + px) * 4 + 3;
        this.data[index] = Math.round(this.data[index] * coverage);
      }
    }
  }

  toPng() {
    return encodePng(this.width, this.height, this.data);
  }
}

function paintGradient(bitmap, top, bottom) {
  const { width, height, data } = bitmap;
  for (let y = 0; y < height; y += 1) {
    const t = height <= 1 ? 0 : y / (height - 1);
    const r = mix(top[0], bottom[0], t);
    const g = mix(top[1], bottom[1], t);
    const b = mix(top[2], bottom[2], t);
    let index = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      data[index] = r;
      data[index + 1] = g;
      data[index + 2] = b;
      data[index + 3] = 255;
      index += 4;
    }
  }
}

function paintDotGrid(bitmap, step, size, alpha) {
  for (let y = Math.floor(step / 2); y < bitmap.height; y += step) {
    for (let x = Math.floor(step / 2); x < bitmap.width; x += step) {
      bitmap.fillRect(x, y, size, size, WHITE, alpha);
    }
  }
}

function textCells(text) {
  return text.length * GLYPH_WIDTH + Math.max(0, text.length - 1) * GLYPH_SPACING;
}

function drawText(bitmap, text, x, y, scale, color, alpha = 1) {
  let cursor = Math.round(x);
  const top = Math.round(y);
  for (const char of text) {
    const glyph = glyphRows(char);
    if (glyph) {
      for (let row = 0; row < GLYPH_HEIGHT; row += 1) {
        const line = glyph[row];
        let start = -1;
        for (let col = 0; col <= GLYPH_WIDTH; col += 1) {
          const ink = col < GLYPH_WIDTH && line[col] === '#';
          if (ink && start < 0) start = col;
          if (!ink && start >= 0) {
            bitmap.fillRect(cursor + start * scale, top + row * scale, (col - start) * scale, scale, color, alpha);
            start = -1;
          }
        }
      }
    }
    cursor += (GLYPH_WIDTH + GLYPH_SPACING) * scale;
  }
}

function textWidth(text, scale) {
  return textCells(text) * scale;
}

/** Split a single over-long word into pieces that each fit on one line. */
function splitLongWord(word, maxChars) {
  const pieces = [];
  for (let i = 0; i < word.length; i += maxChars) {
    pieces.push(word.slice(i, i + maxChars));
  }
  return pieces;
}

/**
 * Choose the largest pixel scale at which the text wraps into the given box.
 * Falls back to the smallest scale with an ellipsis if nothing fits.
 */
export function layoutText(text, maxWidth, maxHeight, { maxLines = 4, maxScale = 22, minScale = 7 } = {}) {
  const words = String(text || '').split(' ').filter(Boolean);
  if (words.length === 0) words.push('LIVE TV');

  const wrap = (scale, maxChars) => {
    const lines = [];
    let current = '';
    const push = () => {
      if (current) {
        lines.push(current);
        current = '';
      }
    };
    for (const word of words) {
      const pieces = word.length > maxChars ? splitLongWord(word, maxChars) : [word];
      for (let p = 0; p < pieces.length; p += 1) {
        const piece = pieces[p];
        if (!current) {
          current = piece;
        } else if ((current + ' ' + piece).length <= maxChars) {
          current += ' ' + piece;
        } else {
          push();
          current = piece;
        }
        // A hard-split word always ends its line, so "CHANNEL" cannot glue "L" onto the next word.
        if (pieces.length > 1 && p < pieces.length - 1) push();
      }
    }
    push();
    return lines;
  };

  const metrics = (scale, lines) => {
    const lineHeight = GLYPH_HEIGHT * scale + Math.round(scale * 2);
    const totalHeight = lines.length * GLYPH_HEIGHT * scale + (lines.length - 1) * Math.round(scale * 2);
    const widest = Math.max(...lines.map((line) => textWidth(line, scale)));
    return { lineHeight, totalHeight, widest };
  };

  for (let scale = maxScale; scale >= minScale; scale -= 1) {
    const maxChars = Math.floor((maxWidth + scale) / ((GLYPH_WIDTH + GLYPH_SPACING) * scale));
    if (maxChars < 2) continue;
    const lines = wrap(scale, maxChars);
    if (lines.length > maxLines) continue;
    const m = metrics(scale, lines);
    if (m.widest <= maxWidth && m.totalHeight <= maxHeight) {
      return { scale, lines, ...m };
    }
  }

  // Smallest scale and prune to the line budget with an ellipsis.
  const scale = minScale;
  const maxChars = Math.max(2, Math.floor((maxWidth + scale) / ((GLYPH_WIDTH + GLYPH_SPACING) * scale)));
  let lines = wrap(scale, maxChars);
  if (lines.length > maxLines) {
    lines = lines.slice(0, maxLines);
    const last = lines[maxLines - 1];
    const room = Math.max(1, maxChars - 3);
    lines[maxLines - 1] = `${last.slice(0, Math.min(last.length, room))}...`;
  }
  // Last resort for very small boxes: drop lines until the height fits.
  while (lines.length > 1 && metrics(scale, lines).totalHeight > maxHeight) {
    lines = lines.slice(0, -1);
  }
  return { scale, lines, ...metrics(scale, lines) };
}

function drawTextBlock(bitmap, layout, centerX, topY, { color = WHITE, shadow = true, alpha = 1 } = {}) {
  let y = Math.round(topY);
  for (const line of layout.lines) {
    const width = textWidth(line, layout.scale);
    const x = Math.round(centerX - width / 2);
    if (shadow) {
      const offset = Math.max(2, Math.round(layout.scale * 0.18));
      drawText(bitmap, line, x + offset, y + offset, layout.scale, [0, 0, 0], 0.32);
    }
    drawText(bitmap, line, x, y, layout.scale, color, alpha);
    y += layout.lineHeight;
  }
}

/** Text shown on a card: the name if it has Latin letters/digits, otherwise the country name. */
export function posterTitle(name, fallbackName) {
  const direct = toAsciiText(name);
  const usable = direct.replace(/[^A-Z0-9]+/g, '');
  if (usable.length >= 1) return direct;
  const fallback = toAsciiText(fallbackName);
  return fallback || 'LIVE TV';
}

function languageLabel(languages) {
  const codes = (languages || []).map((code) => String(code).toUpperCase()).filter(Boolean);
  if (codes.length === 0) return 'LIVE TV';
  const shown = codes.slice(0, 3);
  const extra = codes.length - shown.length;
  return extra > 0 ? `${shown.join(' / ')} +${extra}` : shown.join(' / ');
}

/**
 * Render a 512x512 channel poster and return the PNG plus a content ETag.
 */
export function renderPosterPng(channel, { countryName = '' } = {}) {
  const size = 512;
  const bitmap = new Bitmap(size, size);
  const hash = fnv1a(String(channel.id || channel.name || 'channel'));
  const palette = PALETTES[hash % PALETTES.length];
  const { top, bottom, accent } = palette;

  paintGradient(bitmap, top, bottom);

  // Soft shapes that keep the cards from looking flat.
  bitmap.fillRing(size * 0.9, size * 0.06, size * 0.46, size * 0.39, accent, 0.2);
  bitmap.fillCircle(size * 0.02, size * 1.02, size * 0.34, accent, 0.13);
  bitmap.fillRing(size * 0.06, size * 0.94, size * 0.21, size * 0.19, accent, 0.16);
  paintDotGrid(bitmap, 32, 2, 0.05);

  // Center panel.
  const panelX = 28;
  const panelY = 100;
  const panelW = size - panelX * 2;
  const panelH = 304;
  bitmap.fillRoundedRect(panelX, panelY, panelW, panelH, 28, INK, 0.36);
  bitmap.strokeRoundedRect(panelX + 1, panelY + 1, panelW - 2, panelH - 2, 27, 2, accent, 0.65);

  // Channel name.
  const title = posterTitle(channel.name, countryName || channel.country || 'Live TV');
  const layout = layoutText(title, panelW - 48, panelH - 56, { maxLines: 4, maxScale: 22, minScale: 7 });
  const textTop = panelY + (panelH - layout.totalHeight) / 2 - (layout.totalHeight < panelH - 80 ? 6 : 0);
  drawTextBlock(bitmap, layout, size / 2, textTop);

  // Accent underline when there is room below the title.
  const underlineY = Math.round(textTop + layout.totalHeight + 14);
  if (underlineY + 6 <= panelY + panelH - 20) {
    bitmap.fillRoundedRect(size / 2 - 28, underlineY, 56, 6, 3, accent, 0.95);
  }

  // LIVE badge (top-left).
  const badgeX = 30;
  const badgeY = 30;
  const badgeH = 40;
  const liveScale = 3;
  const liveW = textWidth('LIVE', liveScale);
  const badgeW = 14 + 10 + 10 + liveW + 16;
  bitmap.fillRoundedRect(badgeX, badgeY, badgeW, badgeH, 12, INK, 0.62);
  bitmap.strokeRoundedRect(badgeX + 0.5, badgeY + 0.5, badgeW - 1, badgeH - 1, 12, 1.5, WHITE, 0.16);
  bitmap.fillCircle(badgeX + 14 + 5, badgeY + badgeH / 2, 5, LIVE_RED, 1);
  drawText(bitmap, 'LIVE', badgeX + 14 + 10 + 10, badgeY + (badgeH - GLYPH_HEIGHT * liveScale) / 2, liveScale, WHITE, 0.96);

  // Country badge (top-right).
  const countryCode = toAsciiText(channel.country || '').replace(/[^A-Z]/g, '').slice(0, 3) || 'TV';
  const countryScale = 3;
  const countryW = textWidth(countryCode, countryScale);
  const pillW = countryW + 28;
  const pillX = size - 30 - pillW;
  bitmap.fillRoundedRect(pillX, badgeY, pillW, badgeH, 12, INK, 0.5);
  bitmap.strokeRoundedRect(pillX + 0.75, badgeY + 0.75, pillW - 1.5, badgeH - 1.5, 12, 1.5, accent, 0.9);
  drawText(bitmap, countryCode, pillX + 14, badgeY + (badgeH - GLYPH_HEIGHT * countryScale) / 2, countryScale, WHITE, 0.96);

  // Bottom strip.
  const stripY = size - 64;
  bitmap.fillRect(0, stripY, size, 64, INK, 0.58);
  bitmap.fillRect(0, stripY, size, 2, accent, 0.4);
  const stripScale = 3;
  const stripTextY = stripY + (64 - GLYPH_HEIGHT * stripScale) / 2;
  const langText = toAsciiText(languageLabel(channel.languages)) || 'LIVE TV';
  drawText(bitmap, langText, 30, stripTextY, stripScale, WHITE, 0.86);
  const brand = 'FAMELACK';
  const brandW = textWidth(brand, stripScale);
  drawText(bitmap, brand, size - 30 - brandW, stripTextY, stripScale, WHITE, 0.6);

  const png = bitmap.toPng();
  const etagSource = `${channel.id}|${channel.name}|${channel.country}|${(channel.languages || []).join(',')}|${countryName}|v1`;
  const etag = `"${crypto.createHash('sha1').update(etagSource).digest('base64url').slice(0, 16)}"`;
  return { png, etag };
}

function drawTvIcon(bitmap, cx, cy, size, { color = WHITE, alpha = 1, liveDot = true } = {}) {
  const w = size;
  const h = size * 0.68;
  const radius = size * 0.13;
  const thickness = Math.max(2, size * 0.07);
  const x = cx - w / 2;
  const y = cy - h / 2 + size * 0.04;

  // Antennae.
  bitmap.strokeLine(cx, y - size * 0.02, cx - size * 0.2, y - size * 0.2, thickness * 0.85, color, alpha);
  bitmap.strokeLine(cx, y - size * 0.02, cx + size * 0.2, y - size * 0.2, thickness * 0.85, color, alpha);
  // Screen.
  bitmap.fillRoundedRect(x, y, w, h, radius, color, alpha * 0.14);
  bitmap.strokeRoundedRect(x, y, w, h, radius, thickness, color, alpha);
  // Play triangle.
  const p = size * 0.15;
  const pcx = cx + size * 0.015;
  const pcy = y + h / 2;
  bitmap.fillTriangle([pcx - p * 0.55, pcy - p * 0.75], [pcx - p * 0.55, pcy + p * 0.75], [pcx + p * 0.8, pcy], color, alpha);
  if (liveDot) {
    bitmap.fillCircle(x + w - size * 0.02, y + size * 0.02, size * 0.065, LIVE_RED, 1);
  }
}

function renderLogoSized(size) {
  const bitmap = new Bitmap(size, size);
  paintGradient(bitmap, [38, 26, 104], [104, 54, 190]);
  bitmap.fillCircle(size * 0.85, size * 0.1, size * 0.5, PALETTES[0].accent, 0.28);
  bitmap.fillCircle(size * 0.05, size * 1.0, size * 0.42, PALETTES[8].accent, 0.18);
  paintDotGrid(bitmap, Math.max(8, Math.round(size / 8)), Math.max(1, Math.round(size / 128)), 0.065);
  bitmap.roundCorners(size * 0.22);

  drawTvIcon(bitmap, size * 0.5, size * 0.52, size * 0.56, { color: WHITE, alpha: 0.97 });
  return bitmap.toPng();
}

function renderBackgroundPng() {
  const width = 1024;
  const height = 786;
  const bitmap = new Bitmap(width, height);
  paintGradient(bitmap, [10, 13, 34], [34, 20, 82]);
  bitmap.fillCircle(width * 0.84, height * 0.16, height * 0.44, PALETTES[0].accent, 0.2);
  bitmap.fillRing(width * 0.86, height * 0.14, height * 0.52, height * 0.44, PALETTES[0].accent, 0.2);
  bitmap.fillCircle(width * 0.08, height * 0.94, height * 0.4, PALETTES[8].accent, 0.12);
  bitmap.fillRing(width * 0.1, height * 0.9, height * 0.3, height * 0.265, PALETTES[8].accent, 0.14);
  paintDotGrid(bitmap, 48, 3, 0.05);

  drawTvIcon(bitmap, width * 0.5, height * 0.4, 330, { color: WHITE, alpha: 0.92 });

  const layout = layoutText('FAMELACK LIVE TV', width - 160, 140, { maxLines: 1, maxScale: 13, minScale: 6 });
  drawTextBlock(bitmap, layout, width / 2, height * 0.71, { shadow: true, alpha: 0.96 });

  // Thin accent rule under the title.
  const ruleY = Math.round(height * 0.71 + layout.totalHeight + 22);
  bitmap.fillRoundedRect(width / 2 - 60, ruleY, 120, 8, 4, PALETTES[0].accent, 0.95);
  return bitmap.toPng();
}

const ASSET_RENDERERS = {
  logo: () => renderLogoSized(256),
  background: () => renderBackgroundPng(),
  favicon: () => renderLogoSized(64)
};

/**
 * Caches generated PNGs. Posters are kept in a small LRU; brand assets are
 * rendered once per process.
 */
export class ArtworkService {
  constructor({ logger, maxPosters = 400 } = {}) {
    this.logger = logger;
    this.maxPosters = maxPosters;
    this.assets = new Map();
    this.posters = new Map();
    this.misses = 0;
  }

  getAsset(name) {
    if (!Object.prototype.hasOwnProperty.call(ASSET_RENDERERS, name)) return null;
    if (!this.assets.has(name)) {
      const started = Date.now();
      this.assets.set(name, ASSET_RENDERERS[name]());
      this.logger?.debug?.(`[artwork] rendered asset ${name} in ${Date.now() - started}ms`);
    }
    return this.assets.get(name);
  }

  getPoster(channel, { countryName = '' } = {}) {
    const key = [channel.id, channel.name, channel.country, (channel.languages || []).join(','), countryName].join('\u0000');
    const cached = this.posters.get(key);
    if (cached) {
      this.posters.delete(key);
      this.posters.set(key, cached);
      return cached;
    }
    const started = Date.now();
    const entry = renderPosterPng(channel, { countryName });
    this.misses += 1;
    this.logger?.debug?.(`[artwork] rendered poster ${channel.id} in ${Date.now() - started}ms`);
    this.posters.set(key, entry);
    while (this.posters.size > this.maxPosters) {
      this.posters.delete(this.posters.keys().next().value);
    }
    return entry;
  }
}
