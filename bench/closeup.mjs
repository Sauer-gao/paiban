// 补拍特写测试。先跑过 bench/run.mjs，照片和工程才在。
// 用法：node bench/closeup.mjs --set tune|hold   高清原图缩小当整板照（板子长边 350 和 600 像素），抹掉五分之一的元件，按建议模拟补拍，看结论变好还是变错
//       node bench/closeup.mjs --set real        同一块板子另外拍的真照片，看能不能对上；把工程里的焊盘画在照片上，存到 out/bench/closeup.png，由人来看
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { align, shrink } from '../src/align.js';
import { buildBoard } from '../src/board.js';
import { addCloseup, alignCloseup, closeupBase, suggest } from '../src/closeup.js';
import { loadPcb, openProject } from '../src/eprj3.js';
import { bbox, inverse, project } from '../src/geom.js';
import { inspect, sample } from '../src/inspect.js';
import { decodeJpeg } from '../src/jpeg.js';
import { fitPhoto, readJpeg } from '../src/photo.js';
import { encodePng } from '../src/png.js';
import { cropped } from './crop.mjs';
import { eraser, random } from './erase.mjs';
import { shoot } from './shot.mjs';

const self = fileURLToPath(import.meta.url), here = path.dirname(self), read = f => JSON.parse(fs.readFileSync(path.join(here, f), 'utf8')), boards = [...read('boards.json'), ...read('native.json')], sets = read('closeup.json');
const { values: o } = parseArgs({ options: { set: { type: 'string', default: 'hold' }, dir: { type: 'string', default: path.join(here, '..', 'out', 'bench') }, lanes: { type: 'string', default: '8' }, one: { type: 'string' } } });
try { os.setPriority(os.constants.priority.PRIORITY_LOW); } catch { /* 不让改就算了 */ }
const near = i => path.join(o.dir, sets.real[i].name, `near-${i}.jpg`);
function load(name, side) {
  const b = boards.find(x => x.name === name), p = b.photos.find(x => x.side === side), D = path.join(o.dir, name), whole = decodeJpeg(fs.readFileSync(path.join(D, side + '.jpg')));
  const board = buildBoard(loadPcb(openProject(path.join(D, b.project ? path.basename(b.project[0]) : 'eprj3')))), photo = fitPhoto(p.crop ? cropped(whole, p.crop) : whole), { minX, minY, maxX, maxY } = board.box, t = align(photo, board, side);
  return { p, board, photo, H: t?.sure ? t.H : null, frame: H => bbox([[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]].map(q => project(H, q))) };
}

function simulate(name, side) {
  const { p, board, photo, H, frame } = load(name, side), rows = []; if (!H) return rows;
  const e = eraser(photo, board, H, side, p.empty ?? [], name), rnd = random('分批|' + name + side), can = e.parts.filter(c => !e.why(c)).map(c => [rnd(), c]).sort((x, y) => x[0] - y[0]).map(x => x[1]), made = e.erase(can.filter((_, i) => i % 5 === 0)), src = made.done.length ? made.photo : photo, b = frame(H);
  const skip = d => typeof p.ignore === 'string' ? new RegExp(p.ignore.slice(1)).test(d) : p.ignore?.includes(d), gone = new Set([...made.done, ...p.empty ?? []]);
  const tally = l => { const t = { hit: 0, good: 0, unsure: 0, miss: [], wrong: [] }; for (const r of l) if (!skip(r.designator)) { if (r.result === 'unsure') t.unsure++; else if (gone.has(r.designator)) r.result === 'missing' ? t.hit++ : t.miss.push(r.designator); else r.result === 'present' ? t.good++ : t.wrong.push(r.designator); } return t; };
  for (const size of [350, 600]) {
    const k = size / Math.max(b.maxX - b.minX, b.maxY - b.minY); if (k > 0.7) continue; // 原图不够大，模拟不了特写
    const small = shrink(src, Math.round(k * Math.max(photo.width, photo.height))), f = align(small, board, side); if (!f?.sure) { rows.push({ name, side, size, lost: true }); continue; }
    const first = inspect(small, board, f.H, side), spots = suggest(board, first, side), base = spots.length ? closeupBase(small, board, f.H) : null; let now = first, ok = 0;
    spots.forEach((s, i) => { const r = addCloseup(base, shoot(src, H, s.box, name + side + size + i).img, board, side, now); if (r.sure) ok++; now = r.results; });
    rows.push({ name, side, size, shots: spots.length, ok, before: tally(first), after: tally(now) });
  }
  return rows;
}

const S = 480;
function real(i) {
  const { name, side } = sets.real[i], { board, photo, H, frame } = load(name, side), other = readJpeg(fs.readFileSync(near(i))), r = alignCloseup(closeupBase(photo, board, H), other, board, side), alone = align(other, board, side), img = new Uint8ClampedArray(S * S * 4).fill(255);
  if (r?.sure) {
    const b = frame(r.H), h = Math.max(b.maxX - b.minX, b.maxY - b.minY) * 0.55, cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2, I = inverse(r.H), pads = board.components.filter(c => c.side === side || c.pads.some(p => p.hole)).flatMap(c => c.pads.map(p => bbox(p.poly)));
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const u = cx + (x / S * 2 - 1) * h, v = cy + (y / S * 2 - 1) * h, c = sample(other, u, v) ?? [255, 255, 255], p = project(I, [u, v]), q = project(I, [u + 2 * h / S, v]), w = Math.abs(q[0] - p[0]) + Math.abs(q[1] - p[1]), into = (z, m) => p[0] > z.minX - m && p[0] < z.maxX + m && p[1] > z.minY - m && p[1] < z.maxY + m;
      img.set(pads.some(z => into(z, w) && !into(z, 0)) ? [0, 255, 255] : c.slice(0, 3), (y * S + x) * 4);
    }
  }
  return [{ i, pairs: r?.pairs ?? 0, score: r?.score ?? 0, sure: !!r?.sure, alone: !!alone?.sure, img: Buffer.from(img).toString('base64') }];
}
if (o.one) { const [k, ...a] = JSON.parse(o.one); console.log(JSON.stringify(k === 'real' ? real(...a) : simulate(...a))); process.exit(); }

if (o.set === 'real') await Promise.all(sets.real.map(async (r, i) => { // 照片版权归原作者，不进仓库，用到时再下载
  if (fs.existsSync(near(i))) return; const b = boards.find(x => x.name === r.name), url = `https://raw.githubusercontent.com/${b.repo}/${b.commit}/${r.file.split('/').map(encodeURIComponent).join('/')}`;
  for (let k = 0; ; k++) try { const q = await fetch(url); if (!q.ok) throw new Error(q.status); fs.writeFileSync(near(i), Buffer.from(await q.arrayBuffer())); return; } catch (e) { if (k > 4) throw new Error(`下载不了 ${url}：${e.message}`); await new Promise(z => setTimeout(z, 800 * (k + 1))); }
}));
const jobs = o.set === 'real' ? sets.real.map((_, i) => ['real', i]) : sets[o.set].flatMap(n => boards.find(b => b.name === n).photos.filter(p => p.empty && !p.points).map(p => ['sim', n, p.side])), todo = [...jobs], all = [], run = promisify(execFile);
await Promise.all(Array.from({ length: +o.lanes }, async () => { for (let j; (j = todo.shift());) all.push(...JSON.parse((await run(process.execPath, [self, '--one', JSON.stringify(j), '--dir', o.dir], { maxBuffer: 1e9 })).stdout)); }));
if (o.set === 'real') {
  const C = 4, out = { width: C * S, height: Math.ceil(all.length / C) * S, data: new Uint8ClampedArray(C * S * Math.ceil(all.length / C) * S * 4).fill(255) };
  for (const a of all.sort((x, y) => x.i - y.i)) { console.log([a.i + 1, path.basename(sets.real[a.i].file), a.sure ? '对上了' : '没对上', `${a.pairs} 对`, `吻合 ${a.score}`, a.alone ? '不靠整板照也认得出' : '不靠整板照认不出'].join('\t')); const d = Buffer.from(a.img, 'base64'); for (let y = 0; y < S; y++) out.data.set(d.subarray(y * S * 4, (y + 1) * S * 4), ((Math.floor(a.i / C) * S + y) * out.width + (a.i % C) * S) * 4); }
  fs.writeFileSync(path.join(o.dir, 'closeup.png'), encodePng(out)); console.log(`\n${all.length} 张里对上 ${all.filter(a => a.sure).length} 张。准不准请看 ${path.join(o.dir, 'closeup.png')}`);
} else {
  const t = x => `报出 ${x.hit}，有元件 ${x.good}，要人工看 ${x.unsure}` + (x.miss.length ? `，漏报 ${x.miss.join(' ')}` : '') + (x.wrong.length ? `，误报 ${x.wrong.join(' ')}` : '');
  for (const r of all.sort((a, b) => a.size - b.size || (a.name + a.side).localeCompare(b.name + b.side))) console.log(`${r.size}\t${r.name} ${r.side === 'top' ? '正面' : '背面'}\t` + (r.lost ? '整板照没认出板子' : `补拍 ${r.shots} 张，对上 ${r.ok}\t前：${t(r.before)}\t后：${t(r.after)}`));
  console.log('\n| 整板照里板子长边 | 照片 | 补拍（对上） | 要人工看 | 报出漏焊 | 漏报 | 误报 |\n| --- | --- | --- | --- | --- | --- | --- |');
  for (const size of [350, 600]) { const l = all.filter(r => r.size === size && !r.lost), n = f => l.reduce((a, r) => a + f(r), 0), move = f => `${n(r => f(r.before))} → ${n(r => f(r.after))}`; console.log(`| ${size} 像素 | ${l.length}（另有 ${all.filter(r => r.size === size && r.lost).length} 张没认出板子） | ${n(r => r.shots)}（${n(r => r.ok)}） | ${move(x => x.unsure)} | ${move(x => x.hit)} | ${move(x => x.miss.length)} | ${move(x => x.wrong.length)} |`); }
}
