// 合成漏焊测试：把真实照片里的元件逐个抹成空焊盘，看拍板能不能查出来。先跑过 bench/run.mjs，照片和工程才在。
// 每张照片的元件随机分成 5 批，一次抹掉一批，然后从头跑：自动定位 → 核对。没抹的元件用来数误报。
// 用法：node bench/missing.mjs --set tune|final|fresh [--cond 原图,偏暗] [--only 名字,名字] [--dir out/bench] [--out 明细.json]
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { align } from '../src/align.js';
import { buildBoard } from '../src/board.js';
import { loadPcb, openProject } from '../src/eprj3.js';
import { homography, project } from '../src/geom.js';
import { cornerPoints, inspect } from '../src/inspect.js';
import { decodeJpeg } from '../src/jpeg.js';
import { fitPhoto } from '../src/photo.js';
import { componentBox } from '../src/raster.js';
import { cropped } from './crop.mjs';
import { CONDITIONS, eraser, random } from './erase.mjs';

const self = fileURLToPath(import.meta.url), here = path.dirname(self), BATCHES = 5, SOME = 2; // 原图每个元件都抹一次；其他拍摄条件只跑前 2 批
const { values: o } = parseArgs({ options: { set: { type: 'string', default: 'tune' }, cond: { type: 'string' }, only: { type: 'string' }, dir: { type: 'string', default: path.join(here, '..', 'out', 'bench') }, out: { type: 'string' }, one: { type: 'string' }, lanes: { type: 'string', default: '20' } } });
const read = f => JSON.parse(fs.readFileSync(path.join(here, f), 'utf8')), boards = [...read('boards.json'), ...read('native.json')], sets = read('missing.json');
try { os.setPriority(os.constants.priority.PRIORITY_LOW); } catch { /* 不让改就算了 */ }

function one(name, side, ks, conds) {
  const b = boards.find(x => x.name === name), p = b.photos.find(x => x.side === side), D = path.join(o.dir, name), board = buildBoard(loadPcb(openProject(path.join(D, b.project ? path.basename(b.project[0]) : 'eprj3'))));
  const whole = decodeJpeg(fs.readFileSync(path.join(D, side + '.jpg'))), photo = fitPhoto(p.crop ? cropped(whole, p.crop) : whole), hint = p.points ? homography(cornerPoints(board, side), p.points) : null;
  const first = align(photo, board, side, hint); if (!first?.sure) return { rows: [], tries: {}, cannot: {} };
  const e = eraser(photo, board, first.H, side, p.empty ?? [], name), cannot = {}, can = [];
  for (const c of e.parts) { const w = e.why(c); if (w) cannot[w] = (cannot[w] ?? 0) + 1; else can.push(c); }
  const rnd = random('分批|' + name + side), order = can.map(c => [rnd(), c]).sort((x, y) => x[0] - y[0]).map(x => x[1]), rows = [], tries = {};
  const skip = d => typeof p.ignore === 'string' ? new RegExp(p.ignore.slice(1)).test(d) : p.ignore?.includes(d);
  const sizeOf = c => { const q = componentBox(c), w = q.maxX - q.minX, h = q.maxY - q.minY, s = [[q.minX, q.minY], [q.maxX, q.minY], [q.minX, q.maxY]].map(v => project(first.H, v)), px = Math.min(Math.hypot(s[1][0] - s[0][0], s[1][1] - s[0][1]), Math.hypot(s[2][0] - s[0][0], s[2][1] - s[0][1])); return { mil: Math.round(Math.max(w, h)), px: Math.round(px) }; };
  for (const k of ks) {
    const { photo: made, done, failed } = e.erase(order.filter((_, i) => i % BATCHES === k)); if (!done.length) continue;
    for (const [, w] of failed) cannot[w] = (cannot[w] ?? 0) + 1;
    for (const cond of conds) {
    const img = CONDITIONS[cond](made, `${name}${side}${k}`), r = align(img, board, side, hint); (tries[cond] ??= []).push(!!r?.sure);
    const got = r?.sure ? new Map(inspect(img, board, r.H, side).map(x => [x.designator, x])) : null;
    for (const c of board.components.filter(c => c.side === side && !c.skip)) { const gone = done.includes(c.designator); if (skip(c.designator) || (!gone && (p.empty ?? []).includes(c.designator))) continue; const x = got?.get(c.designator); if (!gone && !got) continue; rows.push({ name, side, cond, k, d: c.designator, gone, result: x?.result ?? 'lost', reason: x?.reason, score: x?.score, hole: c.pads.some(q => q.hole), ...sizeOf(c) }); }
    }
  }
  return { rows, tries, cannot };
}
if (o.one) { console.log(JSON.stringify(one(...JSON.parse(o.one)))); process.exit(); }

const names = o.only?.split(',') ?? sets[o.set], conds = o.cond?.split(',') ?? Object.keys(CONDITIONS), jobs = [];
for (const n of names) for (const p of boards.find(b => b.name === n).photos) {
  if (!p.empty) continue; const rest = conds.filter(c => c !== '原图' && !(p.points && c.startsWith('斜拍'))); // 四个角是手动给的，歪过以后就不对了
  if (rest.length) for (let k = 0; k < SOME; k++) jobs.push([n, p.side, [k], rest]);
  if (conds.includes('原图')) jobs.push([n, p.side, Array.from({ length: BATCHES }, (_, k) => k), ['原图']]);
}
const rows = [], cannot = {}, tries = {}, broken = [], todo = [...jobs], run = promisify(execFile);
await Promise.all(Array.from({ length: +o.lanes }, async () => { for (let j; (j = todo.shift());) try { const r = JSON.parse((await run(process.execPath, [self, '--one', JSON.stringify(j), '--dir', o.dir], { maxBuffer: 1e9 })).stdout); rows.push(...r.rows); for (const [c, l] of Object.entries(r.tries)) (tries[c] ??= []).push(...l); if (j[2].length === BATCHES) for (const [w, n] of Object.entries(r.cannot)) cannot[w] = (cannot[w] ?? 0) + n; } catch (e) { broken.push(j.slice(0, 3).join(' ') + '：' + (e.stderr || e.message).split('\n').find(l => /Error/.test(l))); } }));
if (o.out) fs.writeFileSync(o.out, JSON.stringify({ rows, tries, cannot }));

const pct = (a, b) => b ? `${a}（${(100 * a / b).toFixed(1)}%）` : '0';
function line(title, list) {
  const g = list.filter(r => r.gone && r.result !== 'lost'), lost = list.filter(r => r.gone && r.result === 'lost').length, stay = list.filter(r => !r.gone), n = v => g.filter(r => r.result === v).length;
  console.log(['', title, g.length, pct(n('missing'), g.length), pct(n('unsure'), g.length), pct(n('present'), g.length), stay.length, stay.filter(r => r.result === 'missing').length, lost, ''].join(' | ').trim());
}
const table = (title, groups) => { console.log(`\n${title}\n\n| | 抹掉的元件 | 报出漏焊 | 交给人看 | 漏报 | 没抹的（看了几次） | 误报 | 没认出板子 |\n| --- | --- | --- | --- | --- | --- | --- | --- |`); groups.forEach(([t, l]) => line(t, l)); };
const by = f => l => f.map(([t, q]) => [t, l.filter(q)]).filter(x => x[1].length), base = rows.filter(r => r.cond === '原图');
if (base.length) {
  table('原图', [['合计', base], ...by([['贴片，不超过 2.5 毫米', r => !r.hole && r.mil <= 100], ['贴片，2.5 到 5 毫米', r => !r.hole && r.mil > 100 && r.mil <= 200], ['贴片，大于 5 毫米', r => !r.hole && r.mil > 200], ['插件', r => r.hole]])(base)]);
  table('元件在照片里有多大（短边）', by([['不到 12 像素', r => r.px < 12], ['12 到 24 像素', r => r.px >= 12 && r.px < 24], ['24 到 48 像素', r => r.px >= 24 && r.px < 48], ['48 像素以上', r => r.px >= 48]])(base));
  table('按板子', [...new Set(base.map(r => r.name))].sort((a, b) => names.indexOf(a) - names.indexOf(b)).map(n => [n, base.filter(r => r.name === n)]));
}
if (conds.length > 1) table('拍摄条件', conds.map(c => [`${c}（认出 ${tries[c]?.filter(Boolean).length ?? 0}/${tries[c]?.length ?? 0} 次）`, rows.filter(r => r.cond === c && r.k < SOME)]));
console.log('\n漏报：' + (rows.filter(r => r.gone && r.result === 'present').map(r => `${r.cond} ${r.name} ${r.d}`).join('、') || '没有') + '\n误报：' + (rows.filter(r => !r.gone && r.result === 'missing').map(r => `${r.cond} ${r.name} ${r.d}`).join('、') || '没有'));
const why = {}; for (const r of base) if (r.gone && r.result === 'unsure') why[r.reason] = (why[r.reason] ?? 0) + 1;
console.log('\n交给人看的原因：' + JSON.stringify(why) + '\n抹不了、没有算进来的：' + JSON.stringify(cannot)); if (broken.length) { console.error('没跑成的：\n' + broken.join('\n')); process.exitCode = 1; }
