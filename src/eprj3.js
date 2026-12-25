// 读取 .eprj3 文件夹工程。只读，不写回。
import fs from 'node:fs';
import path from 'node:path';

/** 解析一行记录：{head}||{body}| 。不能按 "||" 直接切，字符串值里可能出现 "||"。 */
export function parseLine(line) {
  let depth = 0, inStr = false, esc = false, end = -1;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) { end = i + 1; break; }
  }
  if (end < 0 || line.slice(end, end + 2) !== '||') throw new Error('记录格式不对');
  const rest = line.slice(end + 2).replace(/\|\s*$/, '');
  return { ...JSON.parse(line.slice(0, end)), body: rest ? JSON.parse(rest) : null };
}

/** 解析一个容器文件（.epcb2 / .esch2），返回其中的各个文档。 */
export function parseContainer(text, name = '') {
  const docs = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    let rec;
    try { rec = parseLine(line); } catch (e) { throw new Error(`${name} 第 ${i + 1} 行读不懂：${e.message}`); }
    if (rec.type === 'DOCHEAD') { docs.push({ head: rec.body ?? {}, map: new Map() }); return; }
    if (!docs.length) throw new Error(`${name} 第 ${i + 1} 行之前没有 DOCHEAD`);
    // 同一条记录可能出现多次，时钟（ticket）大的为准；body 为空表示已删除。
    const map = docs.at(-1).map, key = `${rec.type}\0${rec.id}`, old = map.get(key);
    if (!old || (rec.ticket ?? 0) >= (old.ticket ?? 0)) map.set(key, rec);
  });
  return docs.map(d => ({ head: d.head, records: [...d.map.values()].filter(r => r.body) }));
}

/** 打开工程。target 可以是工程文件夹或 .eprj3 索引文件。 */
export function openProject(target) {
  const stat = fs.statSync(target, { throwIfNoEntry: false });
  if (!stat) throw new Error(`找不到 ${target}`);
  let index = target;
  if (stat.isDirectory()) {
    const found = fs.readdirSync(target).filter(f => f.endsWith('.eprj3'));
    if (found.length !== 1) throw new Error(`${target} 里应当正好有一个 .eprj3 文件，实际有 ${found.length} 个`);
    index = path.join(target, found[0]);
  }
  const root = path.dirname(index);
  const meta = JSON.parse(fs.readFileSync(index, 'utf8'));
  if (meta.format !== 'folder') throw new Error('只支持文件夹格式的 .eprj3 工程');
  const pcbs = Object.values(meta.profile?.pcbs ?? {}).map(p => ({
    title: p.title, file: path.join(root, 'pcb', `${p.title}.epcb2`),
  }));
  return { name: meta.name, root, pcbs };
}

/** 读出工程里某块 PCB 的全部文档。不指定名称时，取元件最多的那块。 */
export function loadPcb(project, title) {
  const wanted = title ? project.pcbs.filter(p => p.title === title) : project.pcbs;
  if (!wanted.length) throw new Error(title ? `工程里没有叫 ${title} 的 PCB` : '工程里没有 PCB');
  const loaded = wanted.map(p => ({ title: p.title, docs: parseContainer(fs.readFileSync(p.file, 'utf8'), path.basename(p.file)) }));
  const count = l => l.docs.at(-1)?.records.filter(r => r.type === 'COMPONENT').length ?? 0;
  return loaded.sort((a, b) => count(b) - count(a))[0];
}
