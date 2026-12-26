import assert from 'node:assert/strict';
import test from 'node:test';
import { buildBoard, notFitted } from '../src/board.js';
import { loadPcb, openProject } from '../src/eprj3.js';
import { arcPoints, flattenPath, homography, project } from '../src/geom.js';
import { parseContainer, parseLine } from '../src/project.js';

const sampleDir = new URL('../examples/rc-board', import.meta.url).pathname.replace(/^\/(\w:)/, '$1');

test('字符串里带 || 也能正确切分', () => {
  assert.deepEqual(parseLine('{"type":"T","id":"a||b"}||{"v":"x||y}"}|').body, { v: 'x||y}' });
  assert.equal(parseLine('{"type":"T","id":"a"}|||').body, null);
});
test('同一记录取时钟大的，空内容算删除', () => {
  const [d] = parseContainer('{"type":"DOCHEAD"}||{"docType":"PCB"}|\n{"type":"A","ticket":5,"id":"1"}||{"v":2}|\n{"type":"A","ticket":3,"id":"1"}||{"v":1}|\n{"type":"A","ticket":1,"id":"2"}||{"v":1}|\n{"type":"A","ticket":2,"id":"2"}|||');
  assert.deepEqual(d.records.map(r => r.body.v), [2]);
});
test('坏行报出文件名和行号', () => assert.throws(() => parseContainer('{"type":"DOCHEAD"}||{}|\n坏的', 'P.epcb2'), /P\.epcb2 第 2 行/));
test('从 KiCad 转来的工程，值写在封装里也读得到；写着不焊的认得出', () => {
  const c = buildBoard(loadPcb(openProject(sampleDir + '/../powermux54'))).components, v = d => c.find(x => x.designator === d).value;
  assert.equal(v('C4'), 'DNP opt. 22uF 100V'); assert.equal(v('C1'), '100nF 100V'); assert.deepEqual(c.filter(x => x.dnp).map(x => x.designator), ['C4']);
  for (const s of ['DNP', '10k/DNP', 'NC', 'NC/0603', '0.1uF(NC)', '不贴']) assert.ok(notFitted(s), s); for (const s of ['', 'NC7SZ00', 'NCP1117', 'SYNC', '10nF', 'SW_NC']) assert.ok(!notFitted(s), s);
});
test('官方样例：每个焊盘都落在同一网络的走线端点上', () => {
  const b = buildBoard(loadPcb(openProject(sampleDir)));
  assert.deepEqual(b.components.map(c => c.designator), ['C1', 'C2', 'R1', 'R2', 'R3', 'R4']);
  let n = 0;
  for (const { comp, num, net } of b.padNets) {
    const pad = b.components.find(c => c.id === comp).pads.find(p => p.num === num), ends = b.tracks.filter(t => t.net === net).flatMap(t => [t.a, t.b]);
    assert.ok(ends.some(e => Math.hypot(e[0] - pad.center[0], e[1] - pad.center[1]) < 20), `${num} ${net}`); n++;
  }
  assert.equal(n, 12);
});
test('矩形锚点在左上角；圆弧经过正确的一侧', () => {
  assert.deepEqual(flattenPath(['R', 0, 10, 20, 10, 0, 0])[0], [[0, 10], [20, 10], [20, 0], [0, 0]]);
  const mid = arcPoints([1, 0], [-1, 0], 180)[8]; // 逆时针半圆应当从上方经过
  assert.ok(Math.abs(mid[0]) < 1e-9 && Math.abs(mid[1] - 1) < 1e-9);
});
test('单应矩阵能还原定位点，共线时报错', () => {
  const a = [[0, 0], [100, 0], [100, 50], [0, 50]], b = [[10, 20], [400, 5], [420, 260], [30, 240]], H = homography(a, b);
  a.forEach((p, i) => project(H, p).forEach((v, k) => assert.ok(Math.abs(v - b[i][k]) < 1e-6)));
  assert.throws(() => homography(a, [[0, 0], [1, 1], [2, 2], [3, 3]]), /定位点/);
});
