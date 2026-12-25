// 嘉立创EDA 里直接画的工程才有的写法，转换来的工程里碰不到。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { align } from '../src/align.js';
import { buildBoard } from '../src/board.js';
import { loadPcb, openProject } from '../src/eprj3.js';
import { parseContainer } from '../src/project.js';
import { homography, project } from '../src/geom.js';
import { cornerPoints, inspect, inspectWithPoints } from '../src/inspect.js';
import { buildPage } from '../src/page.js';
import { readJpeg } from '../src/photo.js';
import { synthPhoto } from '../src/synth.js';

const sampleDir = new URL('../examples/rc-board', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'), text = fs.readFileSync(path.join(sampleDir, 'pcb', 'PCB1.epcb2'), 'utf8');
const fresh = () => parseContainer(text, 'PCB1.epcb2'), names = b => b.components.map(c => c.designator);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'paiban-')); test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** 只装一个文件的 zip，够测试用。 */
function zip(name, content) {
  const n = Buffer.from(name), raw = zlib.deflateRawSync(content), local = Buffer.alloc(30), dir = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(raw.length, 18); local.writeUInt32LE(content.length, 22); local.writeUInt16LE(n.length, 26);
  dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(8, 10); dir.writeUInt32LE(raw.length, 20); dir.writeUInt32LE(content.length, 24); dir.writeUInt16LE(n.length, 28);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + n.length, 12); end.writeUInt32LE(30 + n.length + raw.length, 16);
  return Buffer.concat([local, n, raw, dir, n, end]);
}

test('元件自己没写封装时，用器件的默认封装', () => {
  const docs = fresh(), main = docs.at(-1), before = main.records.length;
  main.records = main.records.filter(r => !(r.type === 'ATTR' && r.body.key === 'Footprint'));
  assert.ok(main.records.length < before, '样例里应当有写在元件身上的封装');
  const b = buildBoard({ title: 'PCB1', docs }); assert.deepEqual(names(b), ['C1', 'C2', 'R1', 'R2', 'R3', 'R4']); assert.deepEqual(b.warnings, []);
});
test('异形焊盘按轮廓画，不会变成一个点', () => {
  const docs = fresh(), pad = docs.find(d => d.head.docType === 'FOOTPRINT').records.find(r => r.type === 'PAD').body, { centerX: x, centerY: y } = pad;
  pad.defaultPad = { padType: 'POLYGON', path: [x - 10, y - 20, 'L', x + 10, y - 20, x + 10, y + 20, x - 10, y + 20, x - 10, y - 20] };
  const size = buildBoard({ title: 'PCB1', docs }).components.flatMap(c => c.pads).map(p => Math.max(...p.poly.map(q => Math.hypot(q[0] - p.center[0], q[1] - p.center[1]))));
  assert.ok(size.some(r => Math.abs(r - Math.hypot(10, 20)) < 1e-6)); assert.ok(size.every(r => r > 5));
});
test('.epro2 导出文件和 .eprj3 文件夹读出来一样', () => {
  const f = path.join(tmp, '板子.epro2'); fs.writeFileSync(f, zip('板子.epru', Buffer.from(text)));
  const a = buildBoard(loadPcb(openProject(f))), b = buildBoard(loadPcb(openProject(sampleDir))); assert.equal(a.title, 'PCB1');
  assert.deepEqual(a.components, b.components); assert.deepEqual(a.box, b.box);
});
test('打不开的工程说清楚怎么办', () => {
  const put = (n, c) => { const f = path.join(tmp, n); fs.writeFileSync(f, c); return f; };
  assert.throws(() => openProject(put('旧.epro', 'x')), /另存为 \.eprj3/);
  assert.throws(() => openProject(put('空.epro2', zip('a.txt', Buffer.from('x')))), /没有找到工程内容/);
  assert.throws(() => openProject(put('坏.eprj3', '不是 JSON')), /不是有效的/);
  assert.throws(() => openProject(put('缺.eprj3', JSON.stringify({ format: 'folder', profile: { pcbs: { a: { title: 'PCB1' } } } }))), /PCB1.*没有对应的 \.epcb2/);
});

/** 一大片等距排列的元件，像 LED 点阵。 */
function matrix() {
  const b = buildBoard({ title: 'PCB1', docs: fresh() }), r = b.components.find(c => c.designator === 'R1'), move = (list, dx, dy) => list.map(([x, y]) => [x + dx, y + dy]), components = [];
  for (let i = 0; i < 20; i++) for (let j = 0; j < 7; j++) {
    const dx = 100 + i * 120 - r.x, dy = 700 + j * 90 - r.y; // 只占上半块板
    components.push({ ...r, id: `${i}-${j}`, designator: `R${i * 7 + j + 1}`, x: r.x + dx, y: r.y + dy, pads: r.pads.map(p => ({ ...p, center: move([p.center], dx, dy)[0], poly: move(p.poly, dx, dy) })), silk: r.silk.map(s => ({ ...s, points: move(s.points, dx, dy) })), body: r.body.map(l => move(l, dx, dy)), mark: [] });
  }
  return { ...b, components, tracks: [], vias: [], freePads: [], art: { top: [], bottom: [] }, texts: { top: [], bottom: [] }, box: { minX: 0, minY: 0, maxX: 2480, maxY: 1300 }, edges: [[[0, 0], [2480, 0], [2480, 1300], [0, 1300], [0, 0]]] };
}
test('图案重复的板子，手动点的四角不会被带偏', () => {
  const b = matrix(), { image, corners } = synthPhoto(b, { mask: 'black', width: 825, height: 509, corners: [[43, 101], [737, 32], [769, 360], [112, 479]] }), c = cornerPoints(b);
  const { H, sure } = align(image, b, 'top', homography(c, corners.map(([x, y], i) => [x + (i % 2 ? 4 : -4), y + (i > 1 ? 4 : -4)])));
  assert.ok(sure); c.forEach((p, i) => { const q = project(H, p); assert.ok(Math.hypot(q[0] - corners[i][0], q[1] - corners[i][1]) < 8, `第 ${i + 1} 个角偏了`); });
});
test('浏览器给的图片对象也能自动认板子，大小照片都行', () => {
  class ImageData { #i; constructor(i) { this.#i = i; } get data() { return this.#i.data; } get width() { return this.#i.width; } get height() { return this.#i.height; } } // 属性在原型上，和浏览器一样
  const b = buildBoard({ title: 'PCB1', docs: fresh() });
  for (const [width, height] of [[240, 180], [800, 600]]) {
    const { image } = synthPhoto(b, { width, height, corners: [[0.125, 0.13], [0.875, 0.1], [0.9, 0.89], [0.1, 0.86]].map(([x, y]) => [x * width, y * height]) });
    const plain = align(image, b, 'top'), web = align(new ImageData(image), b, 'top');
    assert.ok(plain, '普通对象应当有结果'); assert.deepEqual(web, plain);
  }
});
test('暗处被彩色灯光照着的黑板子，不把黑芯片说成漏焊', () => {
  const b = buildBoard({ title: 'PCB1', docs: fresh() }), { image, corners } = synthPhoto(b, { mask: 'black' });
  for (let i = 0; i < image.data.length; i += 4) { image.data[i] *= 1.7; image.data[i + 1] *= 0.7; image.data[i + 2] *= 0.6; } // 红光
  assert.deepEqual(inspectWithPoints(image, b, cornerPoints(b), corners).filter(r => r.result === 'missing').map(r => r.designator), []);
});
test('网页里的代码离开 Node 也能跑，读照片、找板子、核对都和命令行一样', () => {
  const real = path.join(sampleDir, '..', 'powermux54'), jpg = fs.readFileSync(path.join(real, 'photo-top.jpg')), b = buildBoard(loadPcb(openProject(real)));
  const lib = buildPage(b, { photo: jpg }).match(/<script id="lib">(.*?)<\/script>/s)[1], ctx = vm.createContext({ board: JSON.parse(JSON.stringify(b)), file: Uint8Array.from(jpg) }); // 里面没有 Buffer、fs 这些
  // 隔离环境里每次取全局名字都很慢，先取成局部变量：100 秒变几秒
  const web = JSON.parse(vm.runInContext(`(() => { const { Math, Array, Object, Number, Map, Uint8Array, Uint16Array, Int32Array, Float32Array, Uint8ClampedArray } = globalThis; ${lib}; const p = readJpeg(file), r = align(p, board, 'top'); return JSON.stringify([r.score, inspect(p, board, r.H, 'top')]); })()`, ctx));
  const photo = readJpeg(jpg), r = align(photo, b, 'top'); assert.ok(r.sure); assert.deepEqual(web, JSON.parse(JSON.stringify([r.score, inspect(photo, b, r.H, 'top')])));
});
