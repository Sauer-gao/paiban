#!/usr/bin/env node
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { buildBoard } from './board.js';
import { loadPcb, openProject } from './eprj3.js';
import { cornerPoints, inspectWithPoints } from './inspect.js';
import { buildPage } from './page.js';
import { decodePng, encodePng } from './png.js';
import { synthPhoto } from './synth.js';

const HELP = `拍板 PaiBan：焊完拍张照，对着 .eprj3 工程逐个核对

用法：
  paiban info  <工程>                         列出元件
  paiban build <工程> -o 核对.html            生成离线核对网页，手机和电脑都能打开
  paiban check <工程> --photo 照片.png --points "x,y x,y x,y x,y"
                                              命令行核对；四个点是板框在照片里的
                                              左上、右上、右下、左下角（像素）
  paiban synth <工程> -o 模拟.png             按工程画一张模拟照片，用来测试

选项：
  --pcb 名称       工程里有多块 PCB 时指定一块，默认取元件最多的
  --side bottom    核对背面，默认正面
  --json           check 输出 JSON
  --missing R1,C2  synth：假装这些元件没焊
  --mask black     synth：板子颜色 green / blue / red / black / white
  --demo R1,C2     build：附带一张模拟照片，假装这些元件没焊

check 的退出码：0 没发现漏焊，1 有疑似漏焊，2 出错。
“要人工看”的元件不算通过，请留意输出里的数量。`;

const list = s => s ? s.split(',').map(x => x.trim()).filter(Boolean) : [];

function main() {
  const { values: o, positionals: [cmd, target] } = parseArgs({ allowPositionals: true, options: {
    out: { type: 'string', short: 'o' }, pcb: { type: 'string' }, side: { type: 'string', default: 'top' }, photo: { type: 'string' }, points: { type: 'string' },
    json: { type: 'boolean' }, missing: { type: 'string' }, mask: { type: 'string', default: 'green' }, demo: { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
  if (o.help || !cmd) { console.log(HELP); return cmd || o.help ? 0 : 2; }
  if (!['info', 'build', 'check', 'synth'].includes(cmd)) throw new Error(`没有 ${cmd} 这个命令，用 --help 看用法`);
  if (!target) throw new Error('请给出工程文件夹');
  if (!['top', 'bottom'].includes(o.side)) throw new Error('--side 只能是 top 或 bottom');
  const project = openProject(target), board = buildBoard(loadPcb(project, o.pcb));
  board.warnings.forEach(w => console.error('注意：' + w));
  const known = names => { const bad = names.filter(n => !board.components.some(c => c.designator === n)); if (bad.length) throw new Error(`工程里没有 ${bad.join('、')}`); return names; };
  const needOut = () => { if (!o.out) throw new Error('请用 -o 指定输出文件'); return o.out; };

  if (cmd === 'info') {
    console.log(`${project.name} / ${board.title}：${board.components.length} 个元件`);
    board.components.forEach(c => console.log([c.designator, c.value, c.footprint, c.side === 'top' ? '正面' : '背面'].join('\t')));
  } else if (cmd === 'build') {
    fs.writeFileSync(needOut(), buildPage(board, { title: `${project.name} / ${board.title}`, demoMissing: o.demo === undefined ? undefined : known(list(o.demo)) }));
    console.log(`已生成 ${o.out}，直接双击就能用`);
  } else if (cmd === 'synth') {
    const { image, corners } = synthPhoto(board, { side: o.side, missing: known(list(o.missing)), mask: o.mask });
    fs.writeFileSync(needOut(), encodePng(image));
    console.log(`已生成 ${o.out}\n--points "${corners.map(p => p.join(',')).join(' ')}"`);
  } else {
    if (!o.photo || !o.points) throw new Error('check 需要 --photo 和 --points');
    const pts = o.points.trim().split(/\s+/).map(p => p.split(',').map(Number));
    if (pts.length !== 4 || pts.some(p => p.length !== 2 || p.some(v => !Number.isFinite(v)))) throw new Error('--points 要写成 "x,y x,y x,y x,y"');
    const res = inspectWithPoints(decodePng(fs.readFileSync(o.photo)), board, cornerPoints(board, o.side), pts, o.side);
    const n = k => res.filter(r => r.result === k).length;
    if (o.json) console.log(JSON.stringify({ project: project.name, pcb: board.title, side: o.side, results: res }, null, 2));
    else {
      const T = { missing: '疑似漏焊', unsure: '要人工看', present: '有元件' };
      res.forEach(r => console.log([r.designator, T[r.result], r.reason].join('\t')));
      console.log(`\n共 ${res.length} 个：疑似漏焊 ${n('missing')}，要人工看 ${n('unsure')}，有元件 ${n('present')}。方向和虚焊请用网页人工核对。`);
    }
    return n('missing') ? 1 : 0;
  }
  return 0;
}

try { process.exitCode = main(); } catch (e) { console.error('出错：' + e.message); process.exitCode = 2; }
