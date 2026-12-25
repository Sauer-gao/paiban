// 检查大量工程读得对不对：焊盘上应当有同一网络的走线端点。这是和照片无关的独立证据。
// 用法：node bench/parse-check.mjs <文件夹>，会找出里面所有的 .eprj3 和 .epro2。
import fs from 'node:fs';
import path from 'node:path';
import { buildBoard } from '../src/board.js';
import { loadPcb, openProject } from '../src/eprj3.js';
import { distToSegment } from '../src/geom.js';

const files = []; (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== '.git') walk(p); } else if (/\.(eprj3|epro2)$/.test(e.name)) files.push(p); } })(process.argv[2] ?? '.');
const seen = new Set(), why = {}; let boards = 0, comps = 0, tested = 0, lost = 0;
for (const f of files) {
  let list = []; try { const p = openProject(f); list = p.pcbs.map(q => ({ p, title: q.title })); } catch (e) { const k = e.message.replaceAll(path.basename(f), '').slice(0, 40); why[k] = (why[k] ?? 0) + 1; }
  for (const { p, title } of list) {
    let b; try { b = buildBoard(loadPcb(p, title)); } catch (e) { const k = e.message.slice(0, 40); why[k] = (why[k] ?? 0) + 1; continue; }
    const key = JSON.stringify([b.box, b.components.map(c => [c.designator, c.x, c.y])]); if (!b.components.length || seen.has(key)) continue; // 同一块板只算一次
    seen.add(key); boards++; comps += b.components.length;
    const net = new Map(b.padNets.map(q => [`${q.comp}|${q.num}`, q.net])), byNet = Map.groupBy ? Map.groupBy(b.tracks, t => t.net) : b.tracks.reduce((m, t) => m.set(t.net, [...(m.get(t.net) ?? []), t]), new Map());
    for (const c of b.components) {
      const pads = c.pads.map(q => ({ q, ts: (byNet.get(net.get(`${c.id}|${q.num}`)) ?? []).filter(t => net.get(`${c.id}|${q.num}`) && (q.through || t.layer === (c.side === 'bottom' ? 2 : 1))) })).filter(x => x.ts.length);
      if (pads.length < 2) continue;
      tested++; if (!pads.some(({ q, ts }) => { const r = Math.max(...q.poly.map(v => Math.hypot(v[0] - q.center[0], v[1] - q.center[1]))); return ts.some(t => distToSegment(q.center, t.a, t.b) < r + 6); })) lost++;
    }
  }
}
console.log(`工程 ${files.length} 个，去掉重复的有 ${boards} 块板，${comps} 个元件。\n有走线可以核对的元件 ${tested} 个，其中一个焊盘都碰不到走线的 ${lost} 个。`);
for (const [k, n] of Object.entries(why).sort((a, b) => b[1] - a[1])) console.log(`没读 ${n} 个：${k}`);
