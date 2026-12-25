// 读取嘉立创EDA 工程：.eprj3 文件夹工程，或者“导出工程”得到的 .epro2 单文件。只读，不写回。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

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

/** 从 zip 里取出一个文件的内容，pick 按文件名挑。找不到返回 null。 */
function readZip(buf, pick) {
  for (let i = buf.indexOf('PK\x01\x02', 0, 'latin1'); i >= 0; i = buf.indexOf('PK\x01\x02', i + 4, 'latin1')) {
    if (i + 46 > buf.length) break;
    const name = buf.toString('utf8', i + 46, i + 46 + buf.readUInt16LE(i + 28));
    if (!pick(name)) continue;
    const at = buf.readUInt32LE(i + 42), from = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28), raw = buf.subarray(from, from + buf.readUInt32LE(i + 20));
    return (buf.readUInt16LE(i + 10) ? zlib.inflateRawSync(raw) : raw).toString('utf8');
  }
  return null;
}

const OLD = '请在嘉立创EDA 专业版里打开它，另存为 .eprj3 工程，或者导出成 .epro2';

function openEpro2(file) {
  let text;
  try { text = readZip(fs.readFileSync(file), n => n.endsWith('.epru')); } catch { throw new Error(`${path.basename(file)} 打不开，文件可能不完整`); }
  if (text == null) throw new Error(`${path.basename(file)} 里没有找到工程内容。${OLD}`);
  const docs = parseContainer(text, path.basename(file)), shared = docs.filter(d => d.head.docType !== 'PCB');
  const pcbs = docs.filter(d => d.head.docType === 'PCB').map((d, i) => ({ title: d.records.find(r => r.type === 'META')?.body.title || `PCB${i + 1}`, docs: [...shared, d] }));
  return { name: path.basename(file, path.extname(file)), root: path.dirname(file), pcbs };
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
  const base = path.basename(index);
  if (/\.(epro|eprj2?|json)$/i.test(base)) throw new Error(`${base} 是别的工程格式。${OLD}`);
  const data = fs.readFileSync(index);
  if (data.toString('latin1', 0, 2) === 'PK') return openEpro2(index);
  let meta;
  try { meta = JSON.parse(data.toString('utf8')); } catch { throw new Error(`${base} 不是有效的 .eprj3 工程索引`); }
  if (meta.format !== 'folder') throw new Error(`${base} 不是文件夹格式的 .eprj3 工程。${OLD}`);
  const root = path.dirname(index), listed = Object.values(meta.profile?.pcbs ?? {}).map(p => p.title);
  const pcbs = listed.map(title => ({ title, file: path.join(root, 'pcb', `${title}.epcb2`) })).filter(p => fs.existsSync(p.file));
  if (listed.length && !pcbs.length) throw new Error(`工程里登记了 ${listed.join('、')}，但 pcb 文件夹里没有对应的 .epcb2 文件，请把整个工程文件夹一起拿过来`);
  return { name: meta.name, root, pcbs };
}

/** 读出工程里某块 PCB 的全部文档。不指定名称时，取元件最多的那块。 */
export function loadPcb(project, title) {
  const wanted = title ? project.pcbs.filter(p => p.title === title) : project.pcbs;
  if (!wanted.length) throw new Error(title ? `工程里没有叫 ${title} 的 PCB，现有：${project.pcbs.map(p => p.title).join('、') || '无'}` : '工程里没有 PCB');
  const loaded = wanted.map(p => ({ title: p.title, docs: p.docs ?? parseContainer(fs.readFileSync(p.file, 'utf8'), path.basename(p.file)) }));
  const count = l => l.docs.at(-1)?.records.filter(r => r.type === 'COMPONENT').length ?? 0;
  return loaded.sort((a, b) => count(b) - count(a))[0];
}
