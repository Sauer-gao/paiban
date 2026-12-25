// 最小的 JPG 解码，命令行和网页共用，所以只用 Uint8Array，不用 Node 的 Buffer。支持基线和渐进式（手机和修图软件存的基本都是这两种），
// 并按 EXIF 里的方向把照片转正。

const be16 = (b, o) => b[o] << 8 | b[o + 1];
const ascii = (b, from, to) => String.fromCharCode(...b.subarray(from, to));

const ZIGZAG = new Uint8Array([
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63]);
const COS = Float32Array.from({ length: 64 }, (_, i) => {
  const x = i >> 3, u = i & 7;
  return (u ? 1 : Math.SQRT1_2) * Math.cos((2 * x + 1) * u * Math.PI / 16) / 2;
});

function buildHuffman(counts, symbols) {
  // 按码长查表：每个长度记录首个码值和对应的符号起点
  const first = new Int32Array(17), last = new Int32Array(17).fill(-1), start = new Int32Array(17);
  for (let len = 1, code = 0, k = 0; len <= 16; len++) {
    first[len] = code; start[len] = k; code += counts[len - 1]; k += counts[len - 1];
    if (counts[len - 1]) last[len] = code - 1;
    code <<= 1;
  }
  return { first, last, start, symbols };
}

class BitReader {
  constructor(buf, pos) { this.buf = buf; this.pos = pos; this.bits = 0; this.count = 0; }
  bit() {
    if (!this.count) {
      let b = this.buf[this.pos] ?? 0xff;
      if (b === 0xff) {
        if (this.buf[this.pos + 1] === 0) this.pos += 2;
        else b = 0; // 遇到标记：数据到头了，后面按 0 补
      } else this.pos++;
      this.bits = b; this.count = 8;
    }
    return (this.bits >> --this.count) & 1;
  }
  read(n) { let v = 0; while (n--) v = v << 1 | this.bit(); return v; }
  signed(n) { if (!n) return 0; const v = this.read(n); return v < 1 << (n - 1) ? v - (1 << n) + 1 : v; }
  symbol(t) {
    for (let len = 1, code = 0; len <= 16; len++) {
      code = code << 1 | this.bit();
      if (code <= t.last[len]) return t.symbols[t.start[len] + code - t.first[len]];
    }
    throw new Error('JPG 数据损坏');
  }
  restart() {
    this.count = 0;
    while (this.pos < this.buf.length && !(this.buf[this.pos] === 0xff && this.buf[this.pos + 1] >= 0xd0 && this.buf[this.pos + 1] <= 0xd7)) {
      if (this.buf[this.pos] === 0xff && this.buf[this.pos + 1] > 0 && this.buf[this.pos + 1] !== 0xff) return; // 其他标记，交给外层
      this.pos++;
    }
    this.pos += 2;
  }
}

function decodeScan(reader, frame, comps, { ss, se, ah, al }, restartEvery) {
  let eobRun = 0;
  const p1 = 1 << al, m1 = -1 << al;
  const block = (c, z) => {
    const q = c.coef, bits = reader;
    if (!frame.progressive) {
      c.pred += bits.signed(bits.symbol(c.dc)); q[z] = c.pred;
      for (let k = 1; k < 64;) {
        const rs = bits.symbol(c.ac), r = rs >> 4, s = rs & 15;
        if (!s) { if (r < 15) break; k += 16; continue; }
        k += r; q[z + ZIGZAG[k & 63]] = bits.signed(s); k++;
      }
    } else if (ss === 0) {
      if (ah === 0) { c.pred += bits.signed(bits.symbol(c.dc)); q[z] = c.pred * p1; } else if (bits.bit()) q[z] |= p1;
    } else if (ah === 0) {
      if (eobRun) { eobRun--; return; }
      for (let k = ss; k <= se;) {
        const rs = bits.symbol(c.ac), r = rs >> 4, s = rs & 15;
        if (!s) { if (r < 15) { eobRun = (1 << r) - 1 + bits.read(r); break; } k += 16; continue; }
        k += r; q[z + ZIGZAG[k & 63]] = bits.signed(s) * p1; k++;
      }
    } else {
      const refine = i => { if (bits.bit() && !(q[i] & p1)) q[i] += q[i] >= 0 ? p1 : m1; };
      let k = ss;
      if (!eobRun) {
        for (; k <= se; k++) {
          const rs = bits.symbol(c.ac); let r = rs >> 4, v = 0;
          if (rs & 15) v = bits.bit() ? p1 : m1;
          else if (r < 15) { eobRun = (1 << r) + bits.read(r); break; }
          for (; k <= se; k++) {
            const i = z + ZIGZAG[k];
            if (q[i]) refine(i); else if (--r < 0) { if (v) q[i] = v; break; }
          }
        }
      }
      if (eobRun) {
        for (; k <= se; k++) { const i = z + ZIGZAG[k]; if (q[i]) refine(i); }
        eobRun--;
      }
    }
  };
  const single = comps.length === 1, c0 = comps[0];
  const total = single ? c0.blocksX * c0.blocksY : frame.mcusX * frame.mcusY;
  for (let n = 0; n < total; n++) {
    if (restartEvery && n && n % restartEvery === 0) { reader.restart(); comps.forEach(c => { c.pred = 0; }); eobRun = 0; }
    if (single) block(c0, (((n / c0.blocksX) | 0) * c0.stride + n % c0.blocksX) * 64);
    else {
      const mx = n % frame.mcusX, my = (n / frame.mcusX) | 0;
      for (const c of comps) for (let v = 0; v < c.v; v++) for (let h = 0; h < c.h; h++) block(c, ((my * c.v + v) * c.stride + mx * c.h + h) * 64);
    }
  }
}

function toSamples(c) {
  const w = c.stride * 8, h = c.rows * 8, out = new Uint8ClampedArray(w * h), tmp = new Float32Array(64), F = new Float32Array(64);
  for (let by = 0; by < c.rows; by++) for (let bx = 0; bx < c.stride; bx++) {
    const z = (by * c.stride + bx) * 64;
    let us = 1, vs = 1; // 高频大多是 0，只算到最后一个非 0 的，结果不变
    for (let i = 0; i < 64; i++) if ((F[i] = c.coef[z + i] * c.quant[i])) { us = Math.max(us, (i & 7) + 1); vs = (i >> 3) + 1; }
    for (let v = 0; v < vs; v++) for (let x = 0; x < 8; x++) {
      let s = 0; for (let u = 0; u < us; u++) s += F[v * 8 + u] * COS[x * 8 + u];
      tmp[v * 8 + x] = s;
    }
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      let s = 0; for (let v = 0; v < vs; v++) s += tmp[v * 8 + x] * COS[y * 8 + v];
      out[(by * 8 + y) * w + bx * 8 + x] = s + 128;
    }
  }
  return { data: out, width: w, height: h };
}

function exifOrientation(d) {
  if (ascii(d, 0, 6) !== 'Exif\0\0') return 1;
  try {
    const t = new DataView(d.buffer, d.byteOffset + 6, d.length - 6), le = ascii(d, 6, 8) === 'II', u16 = o => t.getUint16(o, le), u32 = o => t.getUint32(o, le);
    const ifd = u32(4);
    for (let i = 0, n = u16(ifd); i < n; i++) if (u16(ifd + 2 + i * 12) === 0x0112) return u16(ifd + 10 + i * 12);
  } catch { /* EXIF 不完整，按不旋转处理 */ }
  return 1;
}

/** 按 EXIF 方向（1–8）转正。 */
export function orient(img, o) {
  if (!(o >= 2 && o <= 8)) return img;
  const { width: w, height: h, data } = img, swap = o >= 5, W = swap ? h : w, H = swap ? w : h, out = new Uint32Array(W * H);
  const src = new Uint32Array(data.buffer, data.byteOffset, w * h);
  const from = { 2: (x, y) => [w - 1 - x, y], 3: (x, y) => [w - 1 - x, h - 1 - y], 4: (x, y) => [x, h - 1 - y], 5: (x, y) => [y, x],
    6: (x, y) => [y, h - 1 - x], 7: (x, y) => [w - 1 - y, h - 1 - x], 8: (x, y) => [w - 1 - y, x] }[o];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const [a, b] = from(x, y); out[y * W + x] = src[b * w + a]; }
  return { data: new Uint8ClampedArray(out.buffer), width: W, height: H };
}

export function decodeJpeg(buf) {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error('不是 JPG 文件');
  const quant = [], dc = [], ac = []; let frame, restartEvery = 0, orientation = 1, adobe = -1;
  for (let pos = 2; pos < buf.length;) {
    if (buf[pos] !== 0xff) { pos++; continue; }
    const marker = buf[pos + 1];
    if (marker === 0xff) { pos++; continue; }
    if (marker === 0 || marker === 1 || (marker >= 0xd0 && marker <= 0xd8)) { pos += 2; continue; }
    if (marker === 0xd9) break;
    const len = be16(buf, pos + 2), d = buf.subarray(pos + 4, pos + 2 + len); pos += 2 + len;
    if (marker === 0xe1) orientation = orientation === 1 ? exifOrientation(d) : orientation;
    else if (marker === 0xee && ascii(d, 0, 5) === 'Adobe') adobe = d[11];
    else if (marker === 0xdb) {
      for (let o = 0; o < d.length;) {
        const wide = d[o] >> 4, t = quant[d[o++] & 15] = new Uint16Array(64);
        for (let i = 0; i < 64; i++) { t[ZIGZAG[i]] = wide ? be16(d, o) : d[o]; o += wide ? 2 : 1; }
      }
    } else if (marker === 0xc4) {
      for (let o = 0; o < d.length;) {
        const id = d[o], counts = d.subarray(o + 1, o + 17), n = counts.reduce((s, v) => s + v, 0);
        (id >> 4 ? ac : dc)[id & 15] = buildHuffman(counts, d.subarray(o + 17, o + 17 + n)); o += 17 + n;
      }
    } else if (marker === 0xdd) restartEvery = be16(d, 0);
    else if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (d[0] !== 8) throw new Error('只支持 8 位的 JPG');
      frame = { progressive: marker === 0xc2, height: be16(d, 1), width: be16(d, 3), comps: [] };
      for (let i = 0; i < d[5]; i++) frame.comps.push({ id: d[6 + i * 3], h: d[7 + i * 3] >> 4, v: d[7 + i * 3] & 15, tq: d[8 + i * 3], pred: 0 });
      if (!frame.width || !frame.height) throw new Error('JPG 尺寸不对');
      if (frame.width * frame.height > 120e6) throw new Error('照片太大，请缩小到 1.2 亿像素以内');
      const hm = Math.max(...frame.comps.map(c => c.h)), vm = Math.max(...frame.comps.map(c => c.v));
      frame.hm = hm; frame.vm = vm;
      frame.mcusX = Math.ceil(frame.width / 8 / hm); frame.mcusY = Math.ceil(frame.height / 8 / vm);
      for (const c of frame.comps) {
        c.blocksX = Math.ceil(Math.ceil(frame.width * c.h / hm) / 8); c.blocksY = Math.ceil(Math.ceil(frame.height * c.v / vm) / 8);
        c.stride = frame.mcusX * c.h; c.rows = frame.mcusY * c.v; c.coef = new Int16Array(c.stride * c.rows * 64);
      }
    } else if (marker >= 0xc3 && marker <= 0xcf && marker !== 0xc8 && marker !== 0xcc) throw new Error('不支持这种 JPG（无损或算术编码），请另存为普通 JPG');
    else if (marker === 0xda) {
      if (!frame) throw new Error('JPG 数据损坏');
      const n = d[0], comps = [];
      for (let i = 0; i < n; i++) {
        const c = frame.comps.find(k => k.id === d[1 + i * 2]);
        c.dc = dc[d[2 + i * 2] >> 4]; c.ac = ac[d[2 + i * 2] & 15]; c.pred = 0; comps.push(c);
      }
      const reader = new BitReader(buf, pos);
      decodeScan(reader, frame, comps, { ss: d[1 + n * 2], se: d[2 + n * 2], ah: d[3 + n * 2] >> 4, al: d[3 + n * 2] & 15 }, restartEvery);
      pos = reader.pos;
    }
  }
  if (!frame) throw new Error('JPG 数据损坏');
  const { width, height } = frame;
  const planes = frame.comps.map(c => { c.quant = quant[c.tq]; const s = toSamples(c); c.coef = null; return { ...s, fx: c.h / frame.hm, fy: c.v / frame.vm }; });
  const data = new Uint8ClampedArray(width * height * 4), ycc = planes.length >= 3 && adobe !== 0;
  const at = (p, x, y) => {
    if (p.fx === 1 && p.fy === 1) return p.data[y * p.width + x];
    // 色度分辨率较低时做双线性放大，避免颜色边缘出现锯齿
    const u = Math.max(0, (x + 0.5) * p.fx - 0.5), v = Math.max(0, (y + 0.5) * p.fy - 0.5);
    const x0 = u | 0, y0 = v | 0, x1 = Math.min(p.width - 1, x0 + 1), y1 = Math.min(p.height - 1, y0 + 1), a = u - x0, b = v - y0, d = p.data, w = p.width;
    return (d[y0 * w + x0] * (1 - a) + d[y0 * w + x1] * a) * (1 - b) + (d[y1 * w + x0] * (1 - a) + d[y1 * w + x1] * a) * b;
  };
  for (let y = 0, o = 0; y < height; y++) for (let x = 0; x < width; x++, o += 4) {
    const Y = at(planes[0], x, y);
    if (planes.length < 3) data[o] = data[o + 1] = data[o + 2] = Y;
    else {
      const a = at(planes[1], x, y), b = at(planes[2], x, y);
      if (ycc) { data[o] = Y + 1.402 * (b - 128); data[o + 1] = Y - 0.344136 * (a - 128) - 0.714136 * (b - 128); data[o + 2] = Y + 1.772 * (a - 128); }
      else { data[o] = Y; data[o + 1] = a; data[o + 2] = b; }
    }
    data[o + 3] = 255;
  }
  return orient({ data, width, height }, orientation);
}
