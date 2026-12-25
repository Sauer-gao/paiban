// 在真浏览器里把测试照片逐张过一遍，看网页的结论和命令行是不是一样。先跑过 bench/run.mjs，照片和工程才在。
// 用法：node bench/web.mjs [--browser chrome.exe 的位置] [--dir out/bench] [--only 名字,名字]；不给 --browser 就自己用浏览器打开显示的网址。
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { align } from '../src/align.js';
import { buildBoard } from '../src/board.js';
import { loadPcb, openProject } from '../src/eprj3.js';
import { inspect } from '../src/inspect.js';
import { decodeJpeg } from '../src/jpeg.js';
import { buildPage } from '../src/page.js';
import { fitPhoto } from '../src/photo.js';
import { encodePng } from '../src/png.js';
import { cropped } from './crop.mjs';

const self = fileURLToPath(import.meta.url), here = path.dirname(self), TAG = { missing: '疑似漏焊', unsure: '要人工看', present: '有元件' };
const { values: o } = parseArgs({ options: { browser: { type: 'string' }, dir: { type: 'string', default: path.join(here, '..', 'out', 'bench') }, only: { type: 'string' }, one: { type: 'string' } } });
const jobs = ['boards.json', 'native.json'].flatMap(f => JSON.parse(fs.readFileSync(path.join(here, f), 'utf8'))).filter(b => !o.only || o.only.split(',').includes(b.name)).flatMap(b => b.photos.filter(p => !p.points).map(p => ({ b, p })));
const load = ({ b, p }) => {
  const D = path.join(o.dir, b.name), file = fs.readFileSync(path.join(D, p.side + '.jpg'));
  return { board: buildBoard(loadPcb(openProject(path.join(D, b.project ? path.basename(b.project[0]) : 'eprj3')))), file: p.crop ? encodePng(cropped(decodeJpeg(file), p.crop)) : file, photo: () => fitPhoto(p.crop ? cropped(decodeJpeg(file), p.crop) : decodeJpeg(file)) };
};
if (o.one) { // 命令行这边的结论，单独一个进程算
  const { p } = jobs[+o.one], { board, photo } = load(jobs[+o.one]), img = photo(), r = align(img, board, p.side);
  console.log(JSON.stringify(r?.sure ? inspect(img, board, r.H, p.side).map(x => x.designator + ' ' + TAG[x.result]).sort() : null)); process.exit();
}
const LANES = 6, web = [], took = [], queue = jobs.map((_, i) => i), drive = i => `<script type="module">
const $ = id => document.getElementById(id), until = f => new Promise(r => { const t = setInterval(() => { if (f()) { clearInterval(t); r(); } }, 50); });
const back = ${JSON.stringify(jobs[i].p.side)} === 'bottom', none = back && $('flip').hidden; let rows = []; // 工程背面没有元件时，网页不提供查背面
if (!none) {
if (back && /背面/.test($('flip').textContent)) $('flip').click();
$('demo').click(); await until(() => !$('side').hidden || $('turn') || /请点电路板|没有要核对/.test($('hint').textContent));
rows = /没有要核对/.test($('hint').textContent) ? [] : $('side').hidden ? null : [...document.querySelectorAll('#list button')].map(b => b.children[0].textContent + ' ' + b.children[2].textContent).sort();
}
await fetch('/done?i=${i}', { method: 'POST', body: JSON.stringify(rows) }); location = '/page?again';
</script>`;
let finish; const all = new Promise(r => { finish = r; });
const server = http.createServer((q, s) => {
  const u = new URL(q.url, 'http://127.0.0.1'), i = +u.searchParams.get('i');
  if (u.pathname === '/done') { let t = ''; q.on('data', d => { t += d; }); q.on('end', () => { web[i] = JSON.parse(t); took[i] += Date.now(); s.end(); if (Object.keys(web).length === jobs.length) finish(); }); return; }
  s.setHeader('content-type', 'text/html; charset=utf-8');
  if (u.pathname === '/') s.end(Array.from({ length: LANES }, (_, k) => `<iframe src="/page?${k}" width="600" height="400"></iframe>`).join('')); // 几张照片同时跑
  else if (u.pathname === '/page' && queue.length) { const i = queue.shift(); took[i] = -Date.now(); const { board, file } = load(jobs[i]); s.end(buildPage(board, { title: jobs[i].b.name, photo: file }).replace('</body>', () => drive(i) + '</body>')); } else s.end('<p>这一路跑完了</p>');
}).listen(0, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${server.address().port}/`;
  if (!o.browser) { console.log('请在浏览器里打开，跑完会自动出结果：' + url); return; }
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'paiban-web-')); chrome = spawn(o.browser, ['--headless=new', '--no-first-run', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--remote-debugging-port=0', `--user-data-dir=${profile}`, url], { stdio: 'ignore' });
  gone = new Promise(r => chrome.once('exit', r)); gone.then(finish); // 浏览器自己退出就别干等
});
let chrome, profile, gone; const cli = [], todo = jobs.map((_, i) => i), run = promisify(execFile);
const late = setTimeout(() => { console.error('等太久，没跑完的：' + jobs.filter((_, i) => web[i] === undefined).map(j => j.b.name + ' ' + j.p.side).join('、')); finish(); }, 150000);
await Promise.all([all, ...Array.from({ length: 4 }, async () => { for (let i; (i = todo.shift()) !== undefined;) cli[i] = JSON.parse((await run(process.execPath, [self, '--one', String(i), '--dir', o.dir, ...(o.only ? ['--only', o.only] : [])], { maxBuffer: 1e8 })).stdout); })]);
clearTimeout(late); server.close(); server.closeAllConnections();
if (chrome) {
  // Chrome 有时会换一个进程重新启动，只结束最初那个关不掉它，所以先请它自己退出。
  try { const port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0], ws = new WebSocket((await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; }); ws.send('{"id":1,"method":"Browser.close"}'); await new Promise(r => { ws.onclose = r; setTimeout(r, 5000); }); } catch { /* 旧版 Node 没有 WebSocket，直接结束 */ }
  chrome.kill(); await gone; try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* 临时文件夹删不掉不影响结果 */ } }
let bad = 0, parts = 0, sure = 0;
jobs.forEach(({ b, p }, i) => {
  if (cli[i]) { sure++; parts += cli[i].length; }
  if (JSON.stringify(web[i]) === JSON.stringify(cli[i])) return;
  bad++; const only = (x, y) => x && y ? x.filter(v => !y.includes(v)).join('，') : x ? `认出板子，${x.length} 个元件` : x === null ? '没认出板子' : '没有结果';
  console.log(`${b.name} ${p.side} 不一样：网页 ${only(web[i], cli[i])}；命令行 ${only(cli[i], web[i])}`);
});
console.log(`照片 ${jobs.length} 张，两边都对准的有 ${sure} 张、${parts} 个元件。结论不一样的照片：${bad} 张。\n网页里最慢的 ${(Math.max(...took) / 1000).toFixed(1)} 秒，中间的 ${(took.toSorted((a, b) => a - b)[took.length >> 1] / 1000).toFixed(1)} 秒（${LANES} 张同时跑）。`); process.exitCode = bad ? 1 : 0;
