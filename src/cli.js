#!/usr/bin/env node
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import path from 'node:path';
import { align } from './align.js';
import { buildBoard } from './board.js';
import { addCloseup, closeupBase, suggest, whereabouts } from './closeup.js';
import { drawPart, drawResult } from './draw.js';
import { loadPcb, openProject } from './eprj3.js';
import { homography, project as toPhoto } from './geom.js';
import { advice, cornerPoints, inspect } from './inspect.js';
import { buildPage } from './page.js';
import { fitPhoto, readJpeg } from './photo.js';
import { decodePng, encodePng } from './png.js';
import { synthPhoto } from './synth.js';

const HELP = `拍板 PaiBan：焊完拍张照，对着嘉立创EDA 工程逐个核对

<工程> 可以是 .eprj3 工程文件夹，或“导出工程”得到的 .epro2 文件。

用法：
  paiban info  <工程>                         列出元件
  paiban build <工程> -o 核对.html            生成离线核对网页，手机和电脑都能打开
  paiban check <工程> --photo 照片.jpg        命令行核对，自动在照片里找板子（JPG 或 PNG）
  paiban synth <工程> -o 模拟.png             按工程画一张模拟照片，用来测试

选项：
  --pcb 名称       工程里有多块 PCB 时指定一块，默认取元件最多的
  --side bottom    核对背面，默认正面
  --json           check 输出 JSON
  -o 结果.png      check：另存一张摆正的照片，框出每个元件
  --crops 文件夹   check：把疑似漏焊和要人工看的元件各存一张“照片 | 工程图”小图
  --all            和 --crops 一起用，每个元件都存，方便核对方向
  --points "x,y x,y x,y x,y"
                   check：自动找不准时手动给四个点，是板框在照片里的
                   左上、右上、右下、左下角（像素，按工程里的方向）
  --closeup 特写   check：补一张靠近拍的照片，自动对上位置，更新那一片的结论；可以写多次
  --missing R1,C2  synth：假装这些元件没焊
  --mask black     synth：板子颜色 green / blue / red / black / white
  --photo 照片     build：把这张照片附在网页里当示例
  --demo R1,C2     build：没有照片时附带一张模拟照片，假装这些元件没焊

check 的退出码：0 没发现漏焊，1 有疑似漏焊，2 出错，3 没把握找准板子所以没有核对。
“要人工看”的元件不算通过，请留意输出里的数量。`;

const readPhoto = f => { const b = fs.readFileSync(f); return b[0] === 0xff && b[1] === 0xd8 ? readJpeg(b) : b[0] === 0x89 ? fitPhoto(decodePng(b)) : (() => { throw new Error('照片只支持 JPG 和 PNG'); })(); };
const parsePoints = s => { const p = s.trim().split(/\s+/).map(q => q.split(',').map(Number)); if (p.length !== 4 || p.some(q => q.length !== 2 || q.some(v => !Number.isFinite(v)))) throw new Error('--points 要写成 "x,y x,y x,y x,y"'); return p; };
const list = s => s ? s.split(',').map(x => x.trim()).filter(Boolean) : [];

function main() {
  const { values: o, positionals: [cmd, target] } = parseArgs({ allowPositionals: true, options: {
    out: { type: 'string', short: 'o' }, pcb: { type: 'string' }, side: { type: 'string', default: 'top' }, photo: { type: 'string' }, points: { type: 'string' }, closeup: { type: 'string', multiple: true },
    json: { type: 'boolean' }, crops: { type: 'string' }, all: { type: 'boolean' }, missing: { type: 'string' }, mask: { type: 'string', default: 'green' }, demo: { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
  if (o.help || !cmd) { console.log(HELP); return cmd || o.help ? 0 : 2; }
  if (!['info', 'build', 'check', 'synth'].includes(cmd)) throw new Error(`没有 ${cmd} 这个命令，用 --help 看用法`);
  if (!target) throw new Error('请给出工程：.eprj3 工程文件夹或 .epro2 文件');
  if (!['top', 'bottom'].includes(o.side)) throw new Error('--side 只能是 top 或 bottom');
  const project = openProject(target), board = buildBoard(loadPcb(project, o.pcb));
  board.warnings.forEach(w => console.error('注意：' + w));
  const known = names => { const bad = names.filter(n => !board.components.some(c => c.designator === n)); if (bad.length) throw new Error(`工程里没有 ${bad.join('、')}`); return names; };
  const needOut = () => { if (!o.out) throw new Error('请用 -o 指定输出文件'); return o.out; };

  if (cmd === 'info') {
    console.log(`${project.name} / ${board.title}：${board.components.length} 个元件`);
    board.components.forEach(c => console.log([c.designator, c.value, c.footprint, c.side === 'top' ? '正面' : '背面'].join('\t')));
  } else if (cmd === 'build') {
    fs.writeFileSync(needOut(), buildPage(board, { title: `${project.name} / ${board.title}`, photo: o.photo && fs.readFileSync(o.photo), demoMissing: o.demo === undefined ? undefined : known(list(o.demo)) }));
    console.log(`已生成 ${o.out}，直接双击就能用`);
  } else if (cmd === 'synth') {
    const { image, corners } = synthPhoto(board, { side: o.side, missing: known(list(o.missing)), mask: o.mask });
    fs.writeFileSync(needOut(), encodePng(image));
    console.log(`已生成 ${o.out}\n--points "${corners.map(p => p.join(',')).join(' ')}"`);
  } else {
    if (!o.photo) throw new Error('check 需要 --photo');
    const photo = readPhoto(o.photo), corners = cornerPoints(board, o.side), hint = o.points && homography(corners, parsePoints(o.points).map(p => p.map(v => v * photo.k)));
    const found = align(photo, board, o.side, hint || null), H = found?.H;
    const located = { by: hint ? 'points' : 'auto', sure: !!(hint || found?.sure), fits: !!found?.sure, score: found?.score ?? 0, corners: H ? corners.map(p => toPhoto(H, p).map(v => Math.round(v / photo.k))) : null };
    const head = { project: project.name, pcb: board.title, side: o.side, photo: { width: Math.round(photo.width / photo.k), height: Math.round(photo.height / photo.k) }, located };
    if (!located.sure) {
      if (o.json) console.log(JSON.stringify({ ...head, results: [] }, null, 2));
      else console.error('没把握找准板子，没有核对。请换一张四角都拍到的照片，或用 --points 指出四个角。' + (located.corners ? `猜的位置是 --points "${located.corners.join(' ')}"，请先对着照片确认。` : ''));
      return 3;
    }
    if (hint && !found.sure) console.error('注意：你给的四个角和工程对得不太上，下面的结论可能不准。请用 -o 存一张图，看框有没有落在元件上。');
    const by = new Map(board.components.map(c => [c.id, c])), shots = []; let res = inspect(photo, board, H, o.side);
    if (o.closeup) {
      const base = closeupBase(photo, board, H);
      for (const f of o.closeup) { const img = readPhoto(f), r = addCloseup(base, img, board, o.side, res); res = r.results; shots.push({ file: f, sure: r.sure, score: r.score, changed: r.changed.map(i => by.get(i).designator), far: r.far.map(i => by.get(i).designator), img, H: r.H }); }
    }
    res = res.map(r => ({ ...r, value: by.get(r.id).value, footprint: by.get(r.id).footprint })); const spots = suggest(board, res, o.side);
    const closest = c => shots.filter(s => s.H && [c.pads[0], c.pads.at(-1)].every(p => { const [x, y] = toPhoto(s.H, p.center); return x > 0 && y > 0 && x < s.img.width && y < s.img.height; })).at(-1);
    const n = k => res.filter(r => r.result === k).length;
    if (o.out) fs.writeFileSync(o.out, encodePng(drawResult(photo, board, H, o.side, res, spots)));
    if (o.crops) {
      fs.mkdirSync(o.crops, { recursive: true });
      for (const r of res) if (o.all || r.result !== 'present') { r.crop = path.join(o.crops, r.designator.replace(/[^\w.+-]/g, '_') + '.png'); const c = by.get(r.id), s = closest(c); fs.writeFileSync(r.crop, encodePng(drawPart(s?.img ?? photo, board, s?.H ?? H, o.side, c))); }
    }
    if (o.json) console.log(JSON.stringify({ ...head, summary: { total: res.length, missing: n('missing'), unsure: n('unsure'), present: n('present') }, advice: advice(res), closeups: shots.map(({ img, H: _, ...s }) => s), suggest: spots.map(s => ({ where: whereabouts(board, s.box, o.side), parts: s.ids.map(i => by.get(i).designator) })), results: res }, null, 2));
    else {
      const T = { missing: '疑似漏焊', unsure: '要人工看', present: '有元件' };
      const tip = advice(res); if (tip) console.log('注意：' + tip + '\n');
      for (const s of shots) console.log(s.sure ? `特写 ${s.file}：对上了，${s.changed.length ? '更新了 ' + s.changed.join(' ') : '没有元件因此改结论'}。` + (s.far.length ? `但还不够近，这些还是看不清：${s.far.join(' ')}。请再靠近拍。` : '') : `特写 ${s.file}：没对上，没有用。请拍清楚一点，让周围的字和元件也拍进来，别用手挡住。`);
      if (shots.length) console.log('');
      res.forEach(r => console.log([r.designator, T[r.result], r.reason].join('\t')));
      console.log(`\n共 ${res.length} 个：疑似漏焊 ${n('missing')}，要人工看 ${n('unsure')}，有元件 ${n('present')}。方向和虚焊请用网页人工核对。`);
      if (spots.length) console.log(`\n靠近补拍这 ${spots.length} 处，能看清更多（加上 --closeup 照片 再跑一次）：\n` + spots.map((s, i) => `${i + 1}. ${whereabouts(board, s.box, o.side)}：${s.ids.map(i => by.get(i).designator).join(' ')}`).join('\n'));
    }
    return n('missing') ? 1 : 0;
  }
  return 0;
}

try { process.exitCode = main(); } catch (e) { console.error('出错：' + e.message); process.exitCode = 2; }
