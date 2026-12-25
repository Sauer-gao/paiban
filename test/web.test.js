// 网页自己读工程、公开首页：结果要和命令行一样。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { buildBoard } from '../src/board.js';
import { loadPcb, openProject } from '../src/eprj3.js';
import { openFiles } from '../src/project.js';
import { buildSite } from '../src/site.js';

const root = fileURLToPath(new URL('../examples', import.meta.url)), inflate = async raw => new Uint8Array(zlib.inflateRawSync(raw));
const folder = (dir, base = path.dirname(dir)) => fs.readdirSync(dir, { recursive: true }).map(f => path.join(dir, f)).filter(f => fs.statSync(f).isFile()).map(f => ({ path: path.relative(base, f), read: async () => new Uint8Array(fs.readFileSync(f)) }));
const mem = (name, data) => ({ path: name, read: async () => new Uint8Array(Buffer.from(data)) });
/** 拼一个够用的 zip：只有读的时候会看的那些字段。 */
function zip(files) {
  const body = [], dir = []; let at = 0;
  for (const [name, text, deflate = true] of files) {
    const n = Buffer.from(name), raw = Buffer.from(text), z = deflate ? zlib.deflateRawSync(raw) : raw, h = Buffer.alloc(30), c = Buffer.alloc(46);
    h.write('PK\x03\x04', 'latin1'); h.writeUInt16LE(n.length, 26); c.write('PK\x01\x02', 'latin1'); c.writeUInt16LE(deflate ? 8 : 0, 10); c.writeUInt32LE(z.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    body.push(h, n, z); dir.push(c, n); at += 30 + n.length + z.length;
  }
  return Buffer.concat([...body, ...dir]);
}
const pcbText = fs.readFileSync(path.join(root, 'rc-board', 'pcb', 'PCB1.epcb2'), 'utf8'), want = buildBoard(loadPcb(openProject(path.join(root, 'rc-board')))), only = b => ({ ...b, title: '' });

test('网页读工程文件夹，和命令行读出来的板子一模一样', async () => {
  for (const name of ['rc-board', 'powermux54']) {
    const got = await openFiles(folder(path.join(root, name)), inflate), cli = openProject(path.join(root, name));
    assert.equal(got.name, cli.name); assert.equal(got.pcbs.length, 1); assert.deepEqual(buildBoard(got.pcbs[0]), buildBoard(loadPcb(cli)));
  }
});
test('网页也认 .epro2、打成 zip 的工程文件夹、单独的 .epcb2', async () => {
  const forms = [mem('板子.epro2', zip([['说明.txt', 'x', false], ['project.epru', pcbText]])), mem('整个工程.zip', zip(folder(path.join(root, 'rc-board')).map(f => [f.path.replaceAll('\\', '/'), fs.readFileSync(path.join(root, f.path))]))), mem('PCB1.epcb2', pcbText)];
  for (const f of forms) assert.deepEqual(only(buildBoard((await openFiles([f], inflate)).pcbs[0])), only(want), f.path);
});
test('放错文件时说得清楚，不是工程的返回 null', async () => {
  assert.equal(await openFiles([mem('a.pdf', 'x')], inflate), null);
  await assert.rejects(openFiles([mem('老工程.epro', 'x')], inflate), /老工程\.epro 是别的工程格式/);
  await assert.rejects(openFiles([mem('坏的.epro2', 'x')], inflate), /打不开/);
  await assert.rejects(openFiles([mem('空的.zip', zip([['a.txt', 'x']]))], inflate), /没有找到工程内容/);
  await assert.rejects(openFiles([mem('a.epro2', 'x'), mem('b.epro2', 'x')], inflate), /一次放一个/);
  await assert.rejects(openFiles(folder(path.join(root, 'rc-board')).filter(f => f.path.endsWith('.eprj3')), inflate), /整个工程文件夹/);
});
test('首页带着提前算好的结果，正好是 C4 和 J3 没焊，除了源代码链接没有别的网址', () => {
  const h = buildSite(), d = JSON.parse(h.match(/id="data">(.*?)<\/script>/s)[1]);
  assert.deepEqual(d.result.results.filter(r => r.result === 'missing').map(r => r.designator), ['C4', 'J3']); assert.equal(d.result.results.length, 75);
  assert.deepEqual([...new Set(h.match(/https?:\/\/[^"'\s)]+/g))], ['https://github.com/Sauer-gao/paiban']);
});
