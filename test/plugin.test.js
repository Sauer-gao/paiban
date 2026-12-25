// 嘉立创EDA 插件：包的内容、配置、菜单和入口脚本。窗口里的操作见 test/plugin-host.mjs，要用浏览器看。
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { buildEntry, buildPlugin, manifest } from '../src/plugin.js';
import { decodePng } from '../src/png.js';
import { zipEntries } from '../src/project.js';

const files = new Map(zipEntries(buildPlugin()).map(e => [e.path, zlib.inflateRawSync(e.raw)])), m = JSON.parse(files.get('extension.json'));
/** 按官方开发包的约定装入入口脚本，返回它交出来的函数。 */
const load = eda => vm.runInNewContext(buildEntry() + ';edaEsbuildExportName', { eda });

test('包里该有的都有，没有多余的；同样的内容打两次，结果一样', () => {
  assert.deepEqual([...files.keys()].sort(), ['CHANGELOG.md', 'LICENSE', 'README.md', 'dist/index.js', 'extension.json', 'iframe/index.html', 'images/logo.png']); assert.ok(buildPlugin().equals(buildPlugin()));
});
test('配置符合官方要求：名字、编号、版本、分类、图标', () => {
  assert.match(m.name, /^[a-z0-9-]{5,30}$/); assert.match(m.uuid, /^[a-z0-9]{32}$/); assert.match(m.version, /^\d+\.\d+\.\d+$/);
  assert.ok(['Schematic', 'Symbol', 'PCB', 'Footprint', 'Panel', 'Library', 'Project', 'Other'].includes(m.categories)); assert.ok(m.displayName && m.description && m.license);
  assert.ok(files.has(m.entry.slice(2) + '.js')); const logo = decodePng(files.get(m.images.logo.slice(2))); assert.equal(logo.width, logo.height); assert.ok(logo.width >= 500);
  assert.ok(files.get('CHANGELOG.md').toString().includes(m.version));
});
test('每个菜单都接着一个真的函数，同一级里不同时写子菜单和函数', () => {
  const api = load({}), walk = (l, deep) => { assert.ok(deep <= 3); for (const i of l) { assert.ok(i.id && i.title); assert.equal(!!i.menuItems, !i.registerFn); if (i.registerFn) assert.equal(typeof api[i.registerFn], 'function', i.registerFn); else walk(i.menuItems, deep + 1); } };
  for (const l of Object.values(m.headerMenus)) walk(l, 1); assert.equal(typeof api.activate, 'function');
});
test('点菜单打开窗口，网页在包里；已经开着就不重开；旧版编辑器和打不开时也不出错', async () => {
  const calls = [], sys_Dialog = { showInformationMessage: t => calls.push('提示 ' + t) }, make = (more = {}) => load({ sys_Dialog, sys_IFrame: { openIFrame: async f => { calls.push('打开 ' + f); return true; }, showIFrame: async () => { calls.push('显示'); return true; }, ...more } });
  await make({ isIFrameAlreadyExist: async () => false }).check(); assert.ok(files.has(calls[0].slice(4))); assert.equal(calls.length, 1);
  await make({ isIFrameAlreadyExist: async () => true }).check(); assert.deepEqual(calls.splice(0), ['打开 /iframe/index.html', '显示']);
  await make().check(); assert.deepEqual(calls.splice(0), ['打开 /iframe/index.html']); // 4.2 以前没有 isIFrameAlreadyExist
  await make({ openIFrame: async () => false }).check(); assert.match(calls.splice(0).join(), /^提示 核对窗口打不开/);
  make().about(); assert.ok(calls[0].includes(manifest().version));
});
test('窗口网页不带示例工程，除了源代码地址没有别的网址', () => {
  const h = files.get('iframe/index.html').toString(), d = JSON.parse(h.match(/id="data">(.*?)<\/script>/s)[1]); assert.equal(d.plugin, true); assert.equal(d.board, null);
  assert.deepEqual([...h.matchAll(/https?:\/\/[^\s'"`<]+/g)].map(x => x[0]).filter(u => !u.startsWith('http://www.w3.org/')), []);
});
