import assert from 'node:assert/strict';
import test from 'node:test';
import { buildBoard } from '../src/board.js';
import { loadPcb, openProject } from '../src/eprj3.js';
import { cornerPoints, inspectWithPoints } from '../src/inspect.js';
import { synthPhoto } from '../src/synth.js';

const sampleDir = new URL('../examples/rc-board', import.meta.url).pathname.replace(/^\/(\w:)/, '$1');
const board = buildBoard(loadPcb(openProject(sampleDir)));
const run = (o = {}, b = board, move = p => p) => {
  const { image, corners } = synthPhoto(b, { width: 800, height: 600, corners: [[100, 80], [700, 60], [727, 533], [73, 513]], ...o });
  const r = inspectWithPoints(image, b, cornerPoints(b, o.side), corners.map(move), o.side);
  return { get: k => r.filter(x => x.result === k).map(x => x.designator), r };
};

test('案例一：全部焊好，不误报', () => { const { get } = run(); assert.deepEqual(get('missing'), []); assert.equal(get('present').length, 6); });
test('案例二：少焊 R2 和 C2，正好查出这两个', () => assert.deepEqual(run({ missing: ['R2', 'C2'] }).get('missing'), ['C2', 'R2']));
test('案例三：黑色板子看不准时不下结论', () => { const { get } = run({ mask: 'black', missing: ['R2'] }); assert.deepEqual(get('missing'), []); assert.ok(get('unsure').includes('R2')); });
test('换板色、噪点和打光，结果不变', () => {
  for (const [i, o] of [{ mask: 'blue' }, { mask: 'red' }, { noise: 12 }, { light: 0.45 }].entries()) assert.deepEqual(run({ ...o, seed: i + 2, missing: ['R4'] }).get('missing'), ['R4'], JSON.stringify(o));
});
test('四角各点偏 4 像素仍然正确', () => { let i = 0; assert.deepEqual(run({ missing: ['R1'] }, board, ([x, y]) => [x + (i++ % 2 ? 4 : -4), y + (i % 3 ? 4 : -4)]).get('missing'), ['R1']); });
test('照片太小时要求重拍', () => { const { r } = run({ width: 160, height: 120, corners: [[20, 16], [140, 12], [145, 107], [15, 103]] }); assert.ok(r.every(x => x.result === 'unsure' && /太小/.test(x.reason))); });
test('背面照片左右翻转后仍能对上', () => {
  const back = { ...board, components: board.components.map(c => ({ ...c, side: 'bottom' })), tracks: board.tracks.map(t => ({ ...t, layer: 2 })) };
  assert.deepEqual(run({ side: 'bottom', missing: ['R1'] }, back).get('missing'), ['R1']);
});
