// 补拍特写：能对上位置、只更新拍到的那一片、别的板子不收。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { align, shrink } from '../src/align.js';
import { buildBoard } from '../src/board.js';
import { addCloseup, alignCloseup, closeupBase, suggest, whereabouts } from '../src/closeup.js';
import { loadPcb, openProject } from '../src/eprj3.js';
import { bbox, inverse, project } from '../src/geom.js';
import { inspect } from '../src/inspect.js';
import { readJpeg } from '../src/photo.js';
import { encodePng } from '../src/png.js';
import { synthPhoto } from '../src/synth.js';
import { shoot } from '../bench/shot.mjs';

const root = fileURLToPath(new URL('../examples', import.meta.url)), dir = path.join(root, 'powermux54'), board = buildBoard(loadPcb(openProject(dir))), photo = readJpeg(fs.readFileSync(path.join(dir, 'photo-top.jpg'))), H = align(photo, board).H;
const small = shrink(photo, 450), at = align(small, board), first = inspect(small, board, at.H), base = closeupBase(small, board, at.H), n = (l, k) => l.filter(r => r.result === k).length;

test('照片小的时候会建议补拍，每块都写明能看清哪些元件', () => {
  const s = suggest(board, first); assert.ok(at.sure); assert.ok(s.length >= 1 && s.length <= 4);
  const ids = s.flatMap(x => x.ids); assert.equal(new Set(ids).size, ids.length); for (const i of ids) assert.equal(first.find(r => r.id === i).result, 'unsure');
  assert.match(whereabouts(board, s[0].box), /^(左|右|上|下)/); assert.equal(whereabouts(board, board.box), '中间');
});
test('特写自动对上位置，误差不到 8 mil；补拍后拿不准的变少，没有说错的', () => {
  let now = first; const spots = suggest(board, first);
  spots.forEach((s, i) => {
    const c = shoot(photo, H, s.box, 'test' + i), r = alignCloseup(base, c.img, board); assert.ok(r?.sure, `第 ${i + 1} 张没对上`);
    for (const p of [[300, 200], [900, 200], [600, 450], [300, 700], [900, 700]]) { const a = project(inverse(r.H), p), b = project(inverse(c.H), p); assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 8, `差了 ${Math.hypot(a[0] - b[0], a[1] - b[1]).toFixed(1)} mil`); }
    now = addCloseup(base, c.img, board, 'top', now).results;
  });
  assert.ok(n(now, 'unsure') < 0.6 * n(first, 'unsure'), `${n(first, 'unsure')} → ${n(now, 'unsure')}`);
  assert.deepEqual(now.filter(r => r.result === 'missing').map(r => r.designator), ['C4', 'J3']); assert.ok(now.some(r => r.closeup));
});
test('别的板子的照片不收，结论原样不动', () => {
  const other = buildBoard(loadPcb(openProject(path.join(root, 'rc-board')))), r = addCloseup(base, synthPhoto(other).image, board, 'top', first); assert.equal(r.sure, false); assert.deepEqual(r.results, first); assert.deepEqual(r.changed, []);
});
test('特写拍得不够近时，说出哪些元件还是看不清', () => {
  const r = addCloseup(base, shrink(photo, 520), board, 'top', first), unsure = new Set(r.results.filter(x => x.result === 'unsure').map(x => x.id)); assert.ok(r.sure);
  assert.ok(r.far.length > 0); for (const i of r.far) assert.ok(unsure.has(i));
  const near = addCloseup(base, shoot(photo, H, suggest(board, first)[0].box, 'near').img, board, 'top', first); assert.ok(near.far.length < r.far.length);
});
test('手指挡住空焊盘：说法相反就交给人看，再来一张也不能改口说有元件', () => {
  const part = first.find(r => r.result === 'missing'), c = board.components.find(x => x.id === part.id), big = shrink(photo, 1100), h = align(big, board).H, b = bbox(c.pads.flatMap(p => p.poly).map(q => project(h, q))), m = 0.4 * Math.max(b.maxX - b.minX, b.maxY - b.minY);
  for (let y = Math.round(b.minY - m); y < b.maxY + m; y++) for (let x = Math.round(b.minX - m); x < b.maxX + m; x++) big.data.set([205, 160, 135, 255], (y * big.width + x) * 4);
  let now = first; for (let i = 0; i < 3; i++) { const r = addCloseup(base, big, board, 'top', now); assert.ok(r.sure); now = r.results; assert.equal(now.find(r => r.id === part.id).result, 'unsure', `第 ${i + 1} 张`); }
});
test('命令行：--closeup 更新结论，没对上的会说明', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'paiban-')), f = x => path.join(tmp, x), spot = suggest(board, first)[0];
  fs.writeFileSync(f('整板.png'), encodePng(small)); fs.writeFileSync(f('特写.png'), encodePng(shoot(photo, H, spot.box, 'cli').img)); fs.writeFileSync(f('空白.png'), encodePng({ width: 300, height: 200, data: new Uint8ClampedArray(240000).fill(255) }));
  const run = (...a) => { try { return execFileSync(process.execPath, [fileURLToPath(new URL('../src/cli.js', import.meta.url)), 'check', dir, '--photo', f('整板.png'), ...a], { encoding: 'utf8' }); } catch (e) { return e.stdout; } };
  const d = JSON.parse(run('--json', '--closeup', f('特写.png'), '--closeup', f('空白.png'))); assert.deepEqual(d.closeups.map(c => c.sure), [true, false]); assert.ok(d.closeups[0].changed.length > 0); assert.ok(d.summary.unsure < n(first, 'unsure')); assert.ok(Array.isArray(d.suggest));
  assert.match(run(), /靠近补拍这 \d 处/); fs.rmSync(tmp, { recursive: true });
});
