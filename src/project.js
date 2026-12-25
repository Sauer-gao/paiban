// 解析嘉立创EDA 工程的内容。不碰文件系统和解压库，命令行和网页共用这一份，读出来才会一样。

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

const OLD_FORMAT = '请在嘉立创EDA 专业版里打开它，另存为 .eprj3 工程，或者导出成 .epro2';
const isOld = base => /\.(epro|eprj2?|json)$/i.test(base);
export const isZip = b => b[0] === 0x50 && b[1] === 0x4b;
export const utf8 = b => new TextDecoder().decode(b);

/** 列出 zip 里的文件。raw 还没解压，deflated 说明要不要解压：Node 和浏览器解压的办法不同，由调用方做。 */
export function zipEntries(b) {
  const u16 = i => b[i] | b[i + 1] << 8, u32 = i => (u16(i) | u16(i + 2) << 16) >>> 0, out = [];
  for (let i = b.indexOf(0x50); i >= 0 && i + 46 <= b.length; i = b.indexOf(0x50, i + 1)) {
    if (b[i + 1] !== 0x4b || b[i + 2] !== 1 || b[i + 3] !== 2) continue;
    const at = u32(i + 42), from = at + 30 + u16(at + 26) + u16(at + 28);
    out.push({ path: utf8(b.subarray(i + 46, i + 46 + u16(i + 28))), deflated: u16(i + 10) !== 0, raw: b.subarray(from, from + u32(i + 20)) });
  }
  return out;
}

/** .epro2 里的 .epru 文本，拆成一块块 PCB。 */
export function epro2Pcbs(text, base) {
  const docs = parseContainer(text, base), shared = docs.filter(d => d.head.docType !== 'PCB');
  return docs.filter(d => d.head.docType === 'PCB').map((d, i) => ({ title: d.records.find(r => r.type === 'META')?.body.title || `PCB${i + 1}`, docs: [...shared, d] }));
}
export const noEpru = base => new Error(`${base} 里没有找到工程内容。${OLD_FORMAT}`);
export const brokenZip = base => new Error(`${base} 打不开，文件可能不完整`);

export function rejectOld(base) { if (isOld(base)) throw new Error(`${base} 是别的工程格式。${OLD_FORMAT}`); }

/** 读 .eprj3 索引，返回工程名和登记的 PCB 名称。 */
export function readIndex(text, base) {
  let meta;
  try { meta = JSON.parse(text); } catch { throw new Error(`${base} 不是有效的 .eprj3 工程索引`); }
  if (meta.format !== 'folder') throw new Error(`${base} 不是文件夹格式的 .eprj3 工程。${OLD_FORMAT}`);
  return { name: meta.name, titles: Object.values(meta.profile?.pcbs ?? {}).map(p => p.title) };
}
export const noBoards = titles => new Error(`工程里登记了 ${titles.join('、')}，但 pcb 文件夹里没有对应的 .epcb2 文件，请把整个工程文件夹一起拿过来`);

/** 一个工程有几块 PCB 时，元件多的排前面。 */
export function byParts(pcbs) {
  const count = p => p.docs.at(-1)?.records.filter(r => r.type === 'COMPONENT').length ?? 0;
  return pcbs.map(p => [count(p), p]).sort((a, b) => b[0] - a[0]).map(p => p[1]);
}

const useful = pcbs => pcbs.filter((p, i) => !i || p.docs.at(-1).records.some(r => r.type === 'COMPONENT')); // 复用模块之类的空板不用让人选

/**
 * 网页用：从拖进来或选中的一堆文件里认出工程。files 是 [{ path, read() }]，read 返回 Uint8Array，inflate 负责解压。
 * 认 .epro2、.eprj3 文件夹、单独的 .epcb2，也认把这些打成的 .zip。里面没有工程文件时返回 null。
 */
export async function openFiles(files, inflate) {
  const ends = (...e) => files.filter(f => e.some(x => f.path.toLowerCase().endsWith(x))), base = f => f.path.split(/[\\/]/).at(-1), stem = f => base(f).replace(/\.[^.]+$/, '');
  const [zip, ...more] = ends('.epro2', '.zip'), index = ends('.eprj3'), boards = ends('.epcb2');
  if (more.length) throw new Error('一次放一个工程就好，这里有好几个：' + [zip, ...more].map(base).join('、'));
  if (zip) {
    const b = await zip.read(); if (!isZip(b)) throw brokenZip(base(zip));
    const list = zipEntries(b), read = async e => { try { return e.deflated ? await inflate(e.raw) : e.raw; } catch { throw brokenZip(base(zip)); } };
    const epru = list.find(e => e.path.endsWith('.epru')); if (epru) return { name: stem(zip), pcbs: useful(byParts(epro2Pcbs(utf8(await read(epru)), base(zip)))) };
    const inner = await openFiles(list.filter(e => !/\.(zip|epro2)$/i.test(e.path)).map(e => ({ path: e.path, read: () => read(e) })), inflate); if (inner) return inner;
    throw noEpru(base(zip));
  }
  if (index.length > 1) throw new Error('一次放一个工程就好，这里有好几个：' + index.map(base).join('、'));
  if (!index.length && !boards.length) { files.forEach(f => { if (/\.(epro|eprj2?)$/i.test(f.path)) rejectOld(base(f)); }); return null; }
  const info = index.length ? readIndex(utf8(await index[0].read()), base(index[0])) : null, listed = info ? boards.filter(f => info.titles.includes(stem(f))) : [], use = listed.length ? listed : boards;
  if (!use.length) throw noBoards(info.titles);
  return { name: info?.name ?? stem(use[0]), pcbs: useful(byParts(await Promise.all(use.map(async f => ({ title: stem(f), docs: parseContainer(utf8(await f.read()), base(f)) }))))) };
}
