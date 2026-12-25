// 生成单个离线网页：所有代码和工程数据都写在一个文件里，没有外部请求。
import fs from 'node:fs';
import { encodePng } from './png.js';
import { synthPhoto } from './synth.js';

const read = f => fs.readFileSync(new URL(f, import.meta.url), 'utf8');
const inline = src => src.replace(/^import .*;$/gm, '').replace(/^export (?=const|function|async)/gm, '');
const esc = s => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);

/**
 * photo 是附带的示例照片。result 是提前算好的核对结果 { H, results }，有它网页一打开就能看到结果。
 * home 用来做公开的首页：{ repo, credit }，工程和照片都由访客自己放。
 * plugin 用来做嘉立创EDA 插件里的窗口：board 传 null，打开后自己去读编辑器里的工程。
 */
export function buildPage(board, { title = board?.title, photo, demoMissing, result, home, plugin } = {}) {
  const demo = photo ?? (demoMissing ? encodePng(synthPhoto(board, { missing: demoMissing }).image) : null);
  const { tracks, padNets, ...slim } = board ?? {}; // 走线和网络表网页用不到，不写进去
  const data = JSON.stringify({ title, board: board && slim, plugin, demo: demo && demo.toString('base64'), result, home }).replaceAll('<', '\\u003c');
  const parts = { __TITLE__: esc(home ? '拍板：焊完拍张照，找出漏焊的元件' : `拍板 · ${title}`), __DATA__: data, __LIB__: ['geom', 'color', 'raster', 'inspect', 'align', 'closeup', 'jpeg', 'photo', 'project', 'board'].map(f => inline(read(`./${f}.js`))).join('').replaceAll('</script', '<\\/script') };
  return read('./app.html').replace(/__(TITLE|DATA|LIB)__/g, m => parts[m]);
}
