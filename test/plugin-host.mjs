// 假的嘉立创EDA：按官方接口的写法应答，把插件包里的入口脚本和窗口跑起来看。只在本机开一个网页，不是真的编辑器。
// 用法：node test/plugin-host.mjs 工程.epro2 照片.jpg [端口]，然后打开它打印的网址。网址后面加 ?deny 模拟没给权限，?strict 模拟窗口被限制得很严。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { buildPlugin } from '../src/plugin.js';
import { zipEntries } from '../src/project.js';

const [file, photo, port = 8792] = process.argv.slice(2);
const files = () => new Map(zipEntries(buildPlugin()).map(e => [e.path, e.deflated ? zlib.inflateRawSync(e.raw) : Buffer.from(e.raw)]));
/** 编辑器给插件用的接口，两边（入口脚本和窗口）都看得到。每次调用都记下来。 */
const MOCK = `(deny, name, log) => { const say = (k, ...a) => log(k + '(' + a.map(x => typeof x === 'object' && x ? (x.size ? x.size + ' 字节' : JSON.stringify(x)) : String(x)).join(', ') + ')'); return {
  dmt_Project: { getCurrentProjectInfo: async () => ({ friendlyName: name }) },
  dmt_Pcb: { getCurrentPcbInfo: async () => ({ uuid: '不一样的编号', name: 'PCB1' }) },
  sys_FileManager: { getProjectFile: async (n, p, t) => { say('getProjectFile', n, p, t); if (deny) throw new Error('no permission'); const r = await fetch(location.origin === 'null' ? 'http://127.0.0.1:${port}/project' : '/project'); return new File([await r.blob()], n + '.epro2'); } },
  sys_FileSystem: { saveFile: async (b, n) => say('saveFile', b, n) },
  pcb_SelectControl: { doCrossProbeSelect: async (...a) => { say('doCrossProbeSelect', ...a); return true; } },
  pcb_Document: { navigateToCoordinates: async (x, y) => { say('navigateToCoordinates', x, y); return true; } },
}; }`;
const page = q => `<!doctype html><meta charset="utf-8"><title>假编辑器</title><style>body{margin:0;font:14px system-ui;background:#dfe3e6}nav{background:#2b3a42;color:#fff;padding:8px 14px;display:flex;gap:10px}nav button{font:inherit}#win{position:absolute;left:30px;top:60px;background:#fff;box-shadow:0 8px 30px #0006;border-radius:6px;overflow:hidden}#win header{padding:8px 12px;font-weight:600}#win iframe{display:block;border:0}#log{position:fixed;right:8px;bottom:8px;margin:0;max-width:520px;max-height:160px;overflow:auto;background:#111c;color:#9f9;padding:8px;font-size:12px;z-index:9}</style>
<nav>假编辑器：</nav><pre id="log"></pre><script src="/ext/dist/index.js"></script><script>
const log = t => { document.getElementById('log').textContent += t + '\\n'; }, wins = {}; addEventListener('message', e => { if (typeof e.data === 'string') log(e.data); });
var eda = { ...(${MOCK})(${q.has('deny')}, '示例工程', log), sys_Dialog: { showInformationMessage: (t, h) => log('提示：' + h + '：' + t) }, sys_IFrame: {
  isIFrameAlreadyExist: async id => id in wins, showIFrame: async id => { log('showIFrame(' + id + ')'); return true; },
  openIFrame: async (f, w, h, id, props) => { log('openIFrame(' + [f, w, h, id, JSON.stringify(props)].join(', ') + ')'); const d = document.createElement('div'); d.id = 'win'; d.innerHTML = '<header></header><iframe id="frame" width="' + w + '" height="' + h + '"></iframe>'; d.firstChild.textContent = props.title; if (${q.has('strict')}) d.lastChild.sandbox = 'allow-scripts'; d.lastChild.src = '/win' + f + location.search; document.body.append(d); wins[id] = d; return true; } } };
fetch('/ext/extension.json').then(r => r.json()).then(m => { for (const top of m.headerMenus.pcb) for (const i of top.menuItems) { const b = document.createElement('button'); b.textContent = top.title + ' > ' + i.title; b.id = i.registerFn; b.onclick = () => edaEsbuildExportName[i.registerFn](); document.querySelector('nav').append(b); } });
</script>`;
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), send = (type, d, more = {}) => { res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', ...more }); res.end(d); };
  if (u.pathname === '/') return send('text/html; charset=utf-8', page(u.searchParams));
  if (u.pathname === '/project') return send('application/octet-stream', fs.readFileSync(file), { 'access-control-allow-origin': '*' });
  if (u.pathname === '/photo') return send('image/jpeg', fs.readFileSync(photo), { 'access-control-allow-origin': '*' });
  const m = u.pathname.match(/^\/(ext|win)\/(.+)$/), d = m && files().get(m[2]); if (!d) { res.writeHead(404); return res.end(); }
  if (m[1] === 'ext') return send(path.extname(m[2]) === '.js' ? 'text/javascript; charset=utf-8' : 'application/json', d);
  const strict = u.searchParams.has('strict') ? { 'content-security-policy': "worker-src 'none'" } : {};
  send('text/html; charset=utf-8', `<script>var eda = (${MOCK})(${u.searchParams.has('deny')}, '示例工程', t => parent.postMessage(t, '*'));</script>` + d, strict);
}).listen(+port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/`));
