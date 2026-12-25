// 颜色计算。浏览器和 Node 共用。

const LIN = Array.from({ length: 256 }, (_, i) => { const v = i / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
export function toLab(rgb) {
  const [r, g, b] = rgb.map(v => LIN[Math.max(0, Math.min(255, Math.round(v)))]);
  const f = t => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505), y = f(0.2126 * r + 0.7152 * g + 0.0722 * b), z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
// 明暗受打光影响大，颜色更可靠，所以亮度差打折。
export const colorDist = (p, q) => Math.hypot(0.6 * (p[0] - q[0]), p[1] - q[1], p[2] - q[2]);

/**
 * 颜色 p 和板面颜色 c 差多少，允许明暗不同。同一种材料照度变化时，(L+16, a, b) 近似整体乘一个系数，
 * 所以先把 c 缩放到最接近 p 的亮度，再比较剩下的差别；缩放得越多，扣分越多。lo、hi 是允许的明暗范围。
 */
export function shadeDist(p, c, lo = 0.72, hi = 1.3) {
  const x = p[0] + 16, y = c[0] + 16, k = Math.max(lo, Math.min(hi, (x * y + p[1] * c[1] + p[2] * c[2]) / (y * y + c[1] * c[1] + c[2] * c[2])));
  return Math.hypot(x - k * y, p[1] - k * c[1], p[2] - k * c[2], 18 * Math.log(k));
}

/** 离黑白灰有多远。黑色塑料、银色焊盘都接近 0。 */
export const chroma = p => Math.hypot(p[1], p[2]);

/** 逐个分量取中位数。 */
export const middle = labs => [0, 1, 2].map(i => labs.map(p => p[i]).sort((a, b) => a - b)[labs.length >> 1]);

/**
 * p 和板面颜色 c 的色调差多少，0 是一样，1 是完全没有板子的颜色。和明暗无关：
 * 阻焊在阴影里会变暗，但还带着板子的颜色；黑色元件同样暗，颜色却是灰的。
 */
export function tintDist(p, c) {
  const x = p[0] + 16, y = c[0] + 16;
  return Math.hypot(p[1] / x - c[1] / y, p[2] / x - c[2] / y) / (Math.hypot(c[1], c[2]) / y || 1);
}

/** 照片发糊时，焊盘的颜色会渗进旁边的板面。把板面颜色 c 朝焊盘颜色 pad 混一点（最多 most），看能不能得到 p。 */
export function blendDist(p, c, pad, most) {
  const v = [0, 1, 2].map(i => pad[i] - c[i]), len = v.reduce((s, x) => s + x * x, 0) || 1;
  const t = Math.max(0, Math.min(most, v.reduce((s, x, i) => s + x * (p[i] - c[i]), 0) / len));
  return shadeDist(p, [0, 1, 2].map(i => c[i] + t * v[i]));
}

/** 把一组颜色分成几类，返回占比够大的类中心。 */
export function mainColors(labs, k = 3, minShare = 0.2) {
  const sorted = [...labs].sort((a, b) => a[0] - b[0]);
  let centers = Array.from({ length: k }, (_, i) => sorted[Math.floor((i + 0.5) * sorted.length / k)]), groups = [];
  for (let it = 0; it < 12; it++) {
    groups = centers.map(() => []);
    for (const p of labs) {
      let best = 0;
      for (let i = 1; i < k; i++) if (colorDist(p, centers[i]) < colorDist(p, centers[best])) best = i;
      groups[best].push(p);
    }
    centers = groups.map((g, i) => g.length ? [0, 1, 2].map(a => g.reduce((s, p) => s + p[a], 0) / g.length) : centers[i]);
  }
  return centers.map((c, i) => ({
    lab: c, share: groups[i].length / labs.length,
    spread: groups[i].length ? groups[i].reduce((s, p) => s + colorDist(p, c), 0) / groups[i].length : 0,
  })).filter(c => c.share >= minShare);
}
