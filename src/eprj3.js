// 从硬盘读嘉立创EDA 工程：.eprj3 文件夹工程，或者“导出工程”得到的 .epro2 单文件。只读，不写回。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { brokenZip, byParts, epro2Pcbs, isZip, noBoards, noEpru, parseContainer, readIndex, rejectOld, utf8, zipEntries } from './project.js';

function openEpro2(file, data) {
  const base = path.basename(file); let text;
  try { const e = zipEntries(data).find(f => f.path.endsWith('.epru')); text = e && utf8(e.deflated ? zlib.inflateRawSync(e.raw) : e.raw); } catch { throw brokenZip(base); }
  if (text == null) throw noEpru(base);
  return { name: path.basename(file, path.extname(file)), root: path.dirname(file), pcbs: epro2Pcbs(text, base) };
}

/** 打开工程。target 可以是工程文件夹、.eprj3 索引文件，或 .epro2 导出文件。 */
export function openProject(target) {
  const stat = fs.statSync(target, { throwIfNoEntry: false });
  if (!stat) throw new Error(`找不到 ${target}`);
  let index = target;
  if (stat.isDirectory()) {
    const all = fs.readdirSync(target), found = ['.eprj3', '.epro2'].map(e => all.filter(f => f.endsWith(e))).find(l => l.length) ?? [];
    if (found.length !== 1) throw new Error(`${target} 里应当正好有一个 .eprj3 或 .epro2 文件，实际有 ${found.length} 个`);
    index = path.join(target, found[0]);
  }
  const base = path.basename(index); rejectOld(base);
  const data = fs.readFileSync(index); if (isZip(data)) return openEpro2(index, data);
  const { name, titles } = readIndex(utf8(data), base), root = path.dirname(index);
  const pcbs = titles.map(title => ({ title, file: path.join(root, 'pcb', `${title}.epcb2`) })).filter(p => fs.existsSync(p.file));
  if (titles.length && !pcbs.length) throw noBoards(titles);
  return { name, root, pcbs };
}

/** 读出工程里某块 PCB 的全部文档。不指定名称时，取元件最多的那块。 */
export function loadPcb(project, title) {
  const wanted = title ? project.pcbs.filter(p => p.title === title) : project.pcbs;
  if (!wanted.length) throw new Error(title ? `工程里没有叫 ${title} 的 PCB，现有：${project.pcbs.map(p => p.title).join('、') || '无'}` : '工程里没有 PCB');
  return byParts(wanted.map(p => ({ title: p.title, docs: p.docs ?? parseContainer(utf8(fs.readFileSync(p.file)), path.basename(p.file)) })))[0];
}
