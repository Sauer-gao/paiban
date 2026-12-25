import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url)), sample = path.join(root, 'examples', 'rc-board');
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
test('网页是单文件，没有外部请求，占位符都替换掉了', () => {
  const f = path.join(tmp, 'p.html'), b = cli('build', sample, '-o', f);
  assert.equal(b.status, 0, b.stderr);
  const h = fs.readFileSync(f, 'utf8');
  assert.doesNotMatch(h, /https?:\/\/|__(TITLE|DATA|LIB)__|^import |^export /m);
  assert.equal(JSON.parse(h.match(/id="data">(.*?)<\/script>/s)[1]).board.components.length, 6);
});
test('出错时说人话，退出码为 2', () => {
  assert.match(cli('info', path.join(tmp, '没有')).stderr, /找不到/);
  assert.equal(cli('synth', sample, '--missing', 'R99', '-o', path.join(tmp, 'x.png')).status, 2);
  fs.writeFileSync(path.join(tmp, 'x.jpg'), 'abcdefghij');
  assert.match(cli('check', sample, '--photo', path.join(tmp, 'x.jpg'), '--points', '1,1 2,1 2,2 1,2').stderr, /PNG/);
});
