/** 从大图里裁出一块：产品介绍图里常常好几张照片拼在一起。 */
export function cropped(img, [x, y, w, h]) {
  const data = new Uint8ClampedArray(w * h * 4); for (let r = 0; r < h; r++) data.set(img.data.subarray(((y + r) * img.width + x) * 4, ((y + r) * img.width + x + w) * 4), r * w * 4);
  return { data, width: w, height: h };
}
