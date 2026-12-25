// 最小的 PNG 读写，只给命令行和测试用。浏览器里直接用画布解码，支持 JPG。
import zlib from 'node:zlib';

const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function decodePng(buf) {
  if (!buf.subarray(0, 8).equals(SIG)) throw new Error('命令行只支持 PNG 照片；JPG 请用网页版，或先转成 PNG');
  let width, height, type, palette; const idat = [];
  for (let o = 8; o < buf.length;) {
    const len = buf.readUInt32BE(o), kind = buf.toString('latin1', o + 4, o + 8), d = buf.subarray(o + 8, o + 8 + len);
    if (kind === 'IHDR') {
      width = d.readUInt32BE(0); height = d.readUInt32BE(4); type = d[9];
      if (d[8] !== 8 || d[12] !== 0) throw new Error('只支持 8 位、非隔行的 PNG');
    } else if (kind === 'PLTE') palette = d;
    else if (kind === 'IDAT') idat.push(d);
    else if (kind === 'IEND') break;
    o += 12 + len;
  }
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type], raw = zlib.inflateSync(Buffer.concat(idat)), stride = width * ch;
  const px = Buffer.alloc(stride * height), data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x, a = x >= ch ? px[i - ch] : 0, b = y ? px[i - stride] : 0, c = x >= ch && y ? px[i - stride - ch] : 0;
      let p = 0;
      if (f === 1) p = a; else if (f === 2) p = b; else if (f === 3) p = (a + b) >> 1;
      else if (f === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[i] = raw[y * (stride + 1) + 1 + x] + p;
    }
  }
  for (let i = 0; i < width * height; i++) {
    const s = i * ch, t = i * 4;
    if (type === 3) { data[t] = palette[px[s] * 3]; data[t + 1] = palette[px[s] * 3 + 1]; data[t + 2] = palette[px[s] * 3 + 2]; }
    else if (ch < 3) data[t] = data[t + 1] = data[t + 2] = px[s];
    else { data[t] = px[s]; data[t + 1] = px[s + 1]; data[t + 2] = px[s + 2]; }
    data[t + 3] = 255;
  }
  return { data, width, height };
}

export function encodePng({ data, width, height }) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let c = 0; c < 3; c++) raw[y * (width * 3 + 1) + 1 + x * 3 + c] = data[(y * width + x) * 4 + c];
  const chunk = (kind, d) => {
    const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length, 0); b.write(kind, 4, 'latin1'); d.copy(b, 8);
    b.writeUInt32BE(zlib.crc32(b.subarray(4, 8 + d.length)), 8 + d.length); return b;
  };
  const h = Buffer.alloc(13); h.writeUInt32BE(width, 0); h.writeUInt32BE(height, 4); h[8] = 8; h[9] = 2;
  return Buffer.concat([SIG, chunk('IHDR', h), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
