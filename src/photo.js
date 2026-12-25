// 读照片。命令行、测试和网页都走这里，同一张照片才会得到同一个结论：
// 浏览器自带的解码器放大颜色的算法不同，差一点点，拿不准的元件就会变。
import { shrink } from './align.js';
import { decodeJpeg } from './jpeg.js';

/** 特别大的照片先缩小，免得手机内存不够。返回值里的 k 是新尺寸 / 原尺寸。 */
export const fitPhoto = img => shrink(img, 4096);
export const readJpeg = bytes => fitPhoto(decodeJpeg(bytes));
