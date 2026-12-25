// 用公开的真实照片测准确率：下载工程和照片 → 转成 .eprj3 → 自动定位 → 核对 → 和人工看照片得到的答案比。
// 用法：node bench/run.mjs --converter <kicad-to-easyeda-eprj3 文件夹> [--dir out/bench] [--only 名字,名字]
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { align } from '../src/align.js';
import { buildBoard } from '../src/board.js';
import { loadPcb, openProject } from '../src/eprj3.js';
import { homography } from '../src/geom.js';
import { cornerPoints, inspect } from '../src/inspect.js';
import { decodeJpeg } from '../src/jpeg.js';

const run = promisify(execFile), self = fileURLToPath(import.meta.url), here = path.dirname(self);
const { values: o } = parseArgs({ options: { converter: { type: 'string' }, dir: { type: 'string', default: path.join(here, '..', 'out', 'bench') }, only: { type: 'string' }, one: { type: 'string' } } });
const read = f => JSON.parse(fs.readFileSync(path.join(here, f), 'utf8')), boards = [...read('boards.json'), ...read('native.json')]; // native.json 是嘉立创EDA 里直接画的工程，不用转换

async function fetchTo(b, file, to) {
  if (fs.existsSync(to)) return;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const url = /^https:/.test(file) ? file : `https://raw.githubusercontent.com/${b.repo}/${b.commit}/${file.split('/').map(encodeURIComponent).join('/')}`;
  for (let i = 0; ; i++) try { const r = await fetch(url, { signal: AbortSignal.timeout(60000) }); if (!r.ok) throw new Error('HTTP ' + r.status); fs.writeFileSync(to, Buffer.from(await r.arrayBuffer())); return; } catch (e) { if (i === 2) throw new Error(`${file} 下载失败：${e.message}`); }
}
/** 从大图里裁出一块：产品介绍图里常常好几张照片拼在一起。 */
function cropped(img, [x, y, w, h]) {
  const data = new Uint8ClampedArray(w * h * 4); for (let r = 0; r < h; r++) data.set(img.data.subarray(((y + r) * img.width + x) * 4, ((y + r) * img.width + x + w) * 4), r * w * 4);
  return { data, width: w, height: h };
}
async function native(b) {
  const D = path.join(o.dir, b.name); await Promise.all([...b.project.map(f => fetchTo(b, f, path.join(D, path.relative(path.posix.dirname(b.project[0]), f)))), ...b.photos.map(p => fetchTo(b, p.url ?? p.file, path.join(D, p.side + '.jpg')))]);
  return path.join(D, path.basename(b.project[0]));
}
async function convert(b) {
  const D = path.join(o.dir, b.name), K = path.join(D, 'kicad'), pcb = path.join(K, b.name + '.kicad_pcb'), E = path.join(D, 'eprj3'); fs.mkdirSync(K, { recursive: true });
  await Promise.all([fetchTo(b, b.pcb, pcb), ...b.photos.map(p => fetchTo(b, p.file, path.join(D, p.side + '.jpg')))]);
  if (!fs.existsSync(E)) {
    fs.writeFileSync(path.join(K, b.name + '.kicad_pro'), '{}');
    fs.writeFileSync(pcb, fs.readFileSync(pcb, 'utf8').replaceAll('(module ', '(footprint ')); // 旧版 KiCad 的写法，转换器不认
    await run(process.execPath, [path.join(o.converter, 'scripts', 'convert-kicad.js'), 'convert', K, E, '--pour-fineness', '1'], { timeout: 100000 });
  }
  return E;
}
/** 一块板：在单独的进程里跑，互不影响。 */
async function one(b) {
  const board = buildBoard(loadPcb(openProject(await (b.project ? native(b) : convert(b)))));
  return b.photos.map(p => {
    const whole = decodeJpeg(fs.readFileSync(path.join(o.dir, b.name, p.side + '.jpg'))), photo = p.crop ? cropped(whole, p.crop) : whole;
    const r = align(photo, board, p.side, p.points ? homography(cornerPoints(board, p.side), p.points) : null), row = { name: b.name, side: p.side, batch: b.batch, note: p.points ? '手动给角' : p.render ? '渲染图' : '', located: !!r?.sure, score: r?.score ?? 0 };
    if (!row.located || !p.empty) return row;
    const skip = d => typeof p.ignore === 'string' ? new RegExp(p.ignore.slice(1)).test(d) : p.ignore?.includes(d);
    const res = inspect(photo, board, r.H, p.side).filter(x => !skip(x.designator)), empty = x => p.empty.includes(x.designator), pick = f => res.filter(f).map(x => x.designator);
    return { ...row, total: res.length, empty: pick(empty).length, found: pick(x => empty(x) && x.result === 'missing').length, unsure: pick(x => x.result === 'unsure').length,
      falseAlarm: pick(x => !empty(x) && x.result === 'missing'), missed: pick(x => empty(x) && x.result === 'present') };
  });
}

if (o.one) console.log(JSON.stringify(await one(boards.find(b => b.name === o.one))));
else {
  if (!o.converter) { console.error('先下载转换器：git clone https://github.com/easyeda/kicad-to-easyeda-eprj3\n再运行：node bench/run.mjs --converter kicad-to-easyeda-eprj3'); process.exit(2); }
  const todo = boards.filter(b => !o.only || o.only.split(',').includes(b.name)), rows = [], broken = [];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let b; (b = todo.shift());) try { rows.push(...JSON.parse((await run(process.execPath, [self, '--one', b.name, '--dir', o.dir, '--converter', o.converter], { timeout: 180000 })).stdout)); } catch (e) { broken.push(`${b.name}：${(e.stderr || e.message).trim().split('\n').find(l => /Error|失败/.test(l)) ?? '出错'}`); }
  }));
  const at = r => boards.findIndex(b => b.name === r.name); rows.sort((a, b) => at(a) - at(b));
  for (const r of rows) console.log([r.batch, `${r.name} ${r.side === 'top' ? '正面' : '背面'}`, (r.note && r.note + ' ') + (r.located ? `已对准 ${r.score}` : '没把握，不下结论'), ...(r.total === undefined ? [] : [`元件 ${r.total}`, `空着 ${r.empty}`, `报出 ${r.found}`, `要人工看 ${r.unsure}`, `误报 ${r.falseAlarm.join(',') || 0}`, `漏报 ${r.missed.join(',') || 0}`])].join('\t'));
  for (const [title, rs] of [['转换来的工程', rows.filter(r => r.batch !== 'EDA工程')], ['嘉立创EDA 里直接画的工程', rows.filter(r => r.batch === 'EDA工程')]]) {
  const sum = k => rs.reduce((s, r) => s + (Array.isArray(r[k]) ? r[k].length : r[k] ?? 0), 0);
  if (rs.length) console.log(`\n${title}：照片 ${rs.length} 张，对准 ${rs.filter(r => r.located).length} 张。核对元件 ${sum('total')} 个，其中空着 ${sum('empty')} 个：报出 ${sum('found')}，误报 ${sum('falseAlarm')}，漏报 ${sum('missed')}，要人工看 ${sum('unsure')}。`);
  }
  if (broken.length) { console.error('没跑成的：\n' + broken.join('\n')); process.exitCode = 1; }
}
