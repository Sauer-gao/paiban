// 从高清照片里模拟一张手机补拍的特写：位置、远近、角度、亮度都和建议的不完全一样，还带一点噪点。
import { homography, inverse, mul, project } from '../src/geom.js';
import { sample } from '../src/inspect.js';
import { random } from './erase.mjs';

/** box 是想拍的那一块（板子坐标），H 是板子坐标 → photo 像素。返回 { img, H }，H 是正确答案：板子坐标 → 特写像素。 */
export function shoot(photo, H, box, seed) {
  const r = random('补拍|' + seed), w = (box.maxX - box.minX) / 2, h = (box.maxY - box.minY) / 2, far = 1.1 + 0.4 * r(), cx = (box.minX + box.maxX) / 2 + (r() - 0.5) * 0.3 * w, cy = (box.minY + box.maxY) / 2 + (r() - 0.5) * 0.3 * h, c = project(H, [cx, cy]);
  const k = far * Math.max(...[[w, 0], [0, h]].map(d => { const q = project(H, [cx + d[0], cy + d[1]]); return Math.hypot(q[0] - c[0], q[1] - c[1]); })), a = (r() - 0.5) * 30 * Math.PI / 180, tilt = r() * 0.2, to = r() * 2 * Math.PI, W = 1200, T = 900;
  const back = ([x, y]) => { const u = (x / W * 2 - 1) * k, v = (y / T * 2 - 1) * k * T / W, z = 1 + tilt * (u * Math.cos(to) + v * Math.sin(to)) / k; return [c[0] + (u * Math.cos(a) - v * Math.sin(a)) / z, c[1] + (u * Math.sin(a) + v * Math.cos(a)) / z]; };
  const corners = [[0, 0], [W, 0], [W, T], [0, T]], M = homography(corners, corners.map(back)), img = { width: W, height: T, data: new Uint8ClampedArray(W * T * 4) }, gain = 0.8 + r() * 0.4, tone = [0.94 + r() * 0.12, 1, 0.94 + r() * 0.12];
  for (let y = 0, i = 0; y < T; y++) for (let x = 0; x < W; x++, i += 4) { const v = sample(photo, ...project(M, [x + 0.5, y + 0.5])); for (let z = 0; z < 3; z++) img.data[i + z] = v ? v[z] * gain * tone[z] + (r() - 0.5) * 8 : 0; img.data[i + 3] = 255; }
  return { img, H: mul(inverse(M), H) };
}
