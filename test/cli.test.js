import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url)), sample = path.join(root, 'examples', 'rc-board'), real = path.join(root, 'examples', 'powermux54');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'paiban-'));
const cli = (...a) => spawnSync(process.execPath, [path.join(root, 'src', 'cli.js'), ...a], { encoding: 'utf8' });
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('先画模拟照片再核对，退出码为 1 并指出漏焊', () => {
  const png = path.join(tmp, 'a.png'), s = cli('synth', sample, '--missing', 'R3', '-o', png);
  assert.equal(s.status, 0, s.stderr);
  const pts = s.stdout.match(/--points "(.+)"/)[1], c = cli('check', sample, '--photo', png, '--points', pts, '--json');
  assert.equal(c.status, 1, c.stderr);
  assert.deepEqual(JSON.parse(c.stdout).results.filter(r => r.result === 'missing').map(r => r.designator), ['R3']);
});
test('真实 JPG 照片不用给坐标：输出 JSON、标注图和小图', () => {
  const out = path.join(tmp, 'r.png'), crops = path.join(tmp, 'crops'), c = cli('check', real, '--photo', path.join(real, 'photo-top.jpg'), '--json', '-o', out, '--crops', crops);
  assert.equal(c.status, 1, c.stderr);
  const j = JSON.parse(c.stdout), bad = j.results.filter(r => r.result === 'missing');
  assert.equal(j.located.by, 'auto'); assert.deepEqual(bad.map(r => r.designator), ['C4', 'J3']); assert.match(bad[0].reason, /DNP opt.*不用焊/); assert.doesNotMatch(bad[1].reason, /不用焊/); assert.equal(j.summary.missing, 2);
  assert.ok(bad.every(r => fs.statSync(r.crop).size > 1000)); assert.ok(fs.statSync(out).size > 100000);
  assert.equal(fs.readdirSync(crops).length, j.summary.missing + j.summary.unsure);
});
test('照片和工程对不上时退出码为 3，不给结论', () => {
  const c = cli('check', sample, '--photo', path.join(real, 'photo-top.jpg'), '--json');
  assert.equal(c.status, 3, c.stderr); const j = JSON.parse(c.stdout); assert.equal(j.located.sure, false); assert.deepEqual(j.results, []);
});
test('网页是单文件，没有外部请求，占位符都替换掉了', () => {
  const f = path.join(tmp, 'p.html'), b = cli('build', sample, '-o', f);
  assert.equal(b.status, 0, b.stderr);
  const h = fs.readFileSync(f, 'utf8');
  assert.doesNotMatch(h, /https?:\/\/|__(TITLE|DATA|LIB)__|^import |^export /m);
  assert.equal(JSON.parse(h.match(/id="data">(.*?)<\/script>/s)[1]).board.components.length, 6);
  const parts = [...h.matchAll(/<script(?: id="lib"| type="module")>(.*?)<\/script>/gs)].map(m => m[1]); assert.equal(parts.length, 2);
  parts.forEach((code, i) => { const p = path.join(tmp, i ? 'page.mjs' : 'lib.cjs'); fs.writeFileSync(p, code); const k = spawnSync(process.execPath, ['--check', p], { encoding: 'utf8' }); assert.equal(k.status, 0, k.stderr); }); // 各模块拼在一起不能重名
});
test('网页能附带真实照片当示例', () => {
  const f = path.join(tmp, 'q.html'), jpg = path.join(real, 'photo-top.jpg'); assert.equal(cli('build', real, '--photo', jpg, '-o', f).status, 0);
  assert.equal(JSON.parse(fs.readFileSync(f, 'utf8').match(/id="data">(.*?)<\/script>/s)[1]).demo, fs.readFileSync(jpg).toString('base64'));
});
test('出错时说人话，退出码为 2', () => {
  assert.match(cli('info', path.join(tmp, '没有')).stderr, /找不到/);
  assert.equal(cli('synth', sample, '--missing', 'R99', '-o', path.join(tmp, 'x.png')).status, 2);
  fs.writeFileSync(path.join(tmp, 'x.jpg'), 'abcdefghij');
  assert.match(cli('check', sample, '--photo', path.join(tmp, 'x.jpg')).stderr, /JPG 和 PNG/);
});
