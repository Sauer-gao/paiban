// 生成单个离线网页：所有代码和工程数据都写在一个文件里，没有外部请求。
import fs from 'node:fs';
import { encodePng } from './png.js';
import { synthPhoto } from './synth.js';

const read = f => fs.readFileSync(new URL(f, import.meta.url), 'utf8');
const inline = src => src.replace(/^import .*;$/gm, '').replace(/^export (?=const|function)/gm, '');
const esc = s => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);

export function buildPage(board, { title = board.title, photo, demoMissing } = {}) {
  const demo = photo ?? (demoMissing ? encodePng(synthPhoto(board, { missing: demoMissing }).image) : null);
  const { tracks, padNets, ...slim } = board; // 走线和网络表网页用不到，不写进去
  const data = JSON.stringify({ board: slim, demo: demo && demo.toString('base64') }).replaceAll('<', '\\u003c');
  const parts = { __TITLE__: esc(title), __DATA__: data, __LIB__: ['geom', 'color', 'raster', 'inspect', 'align', 'jpeg', 'photo'].map(f => inline(read(`./${f}.js`))).join('').replaceAll('</script', '<\\/script') };
  return read('./app.html').replace(/__(TITLE|DATA|LIB)__/g, m => parts[m]);
}
