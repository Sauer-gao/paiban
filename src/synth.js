// 按工程画一张模拟照片，带透视、明暗不均、噪点和模糊。只用于测试和演示，不能代替真实照片。
import { bbox, distToSegment, homography, inPolygon, project } from './geom.js';
import { cornerPoints } from './inspect.js';
import { componentBox } from './raster.js';

const MASKS = { green: [22, 98, 58], blue: [24, 62, 140], red: [150, 30, 34], black: [26, 27, 29], white: [226, 228, 226] };

function rng(seed) { return () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function bodyColor(c) {
  const k = c.designator.replace(/[^A-Za-z].*$/, '').toUpperCase();
  if (k === 'C') return [176, 138, 98];
  if (/^LED/.test(k)) return [232, 226, 196];
  if (/^(J|CN|USB|P|H)/.test(k)) return [188, 190, 194];
  return [38, 38, 42];
}

export function synthPhoto(board, { side = 'top', missing = [], mask = 'green', corners, width = 1200, height = 900, seed = 1, noise = 5, light = 0.25 } = {}) {
  corners ??= [[150, 120], [1050, 90], [1090, 800], [110, 770]];
  const inv = homography(corners, cornerPoints(board, side)), rand = rng(seed), out = new Float32Array(width * height * 3);
  const base = MASKS[mask], trackColor = base.map(v => Math.min(255, v * 1.25 + 12)), silkColor = mask === 'white' ? [30, 30, 30] : [235, 236, 232];
  const comps = board.components.filter(c => c.side === side).map(c => {
    const body = c.body.flat().length >= 3 ? c.body : [c.pads.flatMap(p => p.poly)];
    const bb = bbox(body.flat());
    return { c, box: bbox([...c.pads.flatMap(p => p.poly), ...c.silk.flatMap(s => s.points), ...body.flat()]), bb, fitted: !missing.includes(c.designator), color: bodyColor(c) };
  });
  const layer = side === 'bottom' ? 2 : 1, tracks = board.tracks.filter(t => t.layer === layer);
  const colorAt = p => {
    const { minX, minY, maxX, maxY } = board.box;
    if (p[0] < minX || p[0] > maxX || p[1] < minY || p[1] > maxY) return [168, 160, 150];
    for (const m of comps) {
      if (p[0] < m.box.minX - 6 || p[0] > m.box.maxX + 6 || p[1] < m.box.minY - 6 || p[1] > m.box.maxY + 6) continue;
      const pad = m.c.pads.find(q => inPolygon(p, q.poly));
      if (m.fitted && p[0] >= m.bb.minX && p[0] <= m.bb.maxX && p[1] >= m.bb.minY && p[1] <= m.bb.maxY) return pad ? [196, 198, 200] : m.color;
      if (pad) return [205, 200, 186];
      if (m.c.silk.some(s => s.points.some((q, i) => i && distToSegment(p, s.points[i - 1], q) < s.width / 2))) return silkColor;
    }
    if (tracks.some(t => distToSegment(p, t.a, t.b) < t.width / 2)) return trackColor;
    return base;
  };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const col = colorAt(project(inv, [x, y])), g = 1 - light + 2 * light * (0.6 * x / width + 0.4 * y / height);
    for (let c = 0; c < 3; c++) out[(y * width + x) * 3 + c] = col[c] * g;
  }
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const n = (rand() + rand() + rand() - 1.5) * 2 * noise;
    for (let c = 0; c < 3; c++) {
      let s = 0, k = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const yy = y + dy, xx = x + dx;
        if (yy >= 0 && yy < height && xx >= 0 && xx < width) { s += out[(yy * width + xx) * 3 + c]; k++; }
      }
      data[(y * width + x) * 4 + c] = s / k + n;
    }
    data[(y * width + x) * 4 + 3] = 255;
  }
  return { image: { data, width, height }, corners };
}
