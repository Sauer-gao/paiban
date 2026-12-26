// 把 PCB 文档整理成核对要用的板子模型。坐标单位 mil，Y 轴向上。
import { bbox, flattenPath, rotate } from './geom.js';

const LAYER = { TOP: 1, BOTTOM: 2, TOP_SILK: 3, BOTTOM_SILK: 4, OUTLINE: 11, MULTI: 12, BODY: 48, MARK: 49 };

function padPolygon(p) {
  const d = p.defaultPad ?? {};
  if (d.padType === 'POLYGON') { // 异形焊盘：path 直接写的是封装里的坐标，不用再按中心点平移
    const [outline] = flattenPath(d.path);
    if (outline?.length > 2) return outline;
  }
  const w = (d.width ?? 0) / 2, h = (d.height ?? 0) / 2;
  let pts;
  if (/ELLIPSE|OVAL|ROUND$/.test(d.padType ?? '')) {
    const r = Math.min(w, h); // 椭圆焊盘按跑道形处理，长宽相等时就是圆
    pts = Array.from({ length: 24 }, (_, i) => {
      const a = 2 * Math.PI * (i + 0.5) / 24, c = Math.cos(a), s = Math.sin(a);
      return [c * r + Math.sign(c) * (w - r), s * r + Math.sign(s) * (h - r)];
    });
  } else pts = [[-w, -h], [w, -h], [w, h], [-w, h]];
  return pts.map(q => rotate([q[0] + (p.padOffsetX ?? 0), q[1] + (p.padOffsetY ?? 0)], p.padAngle ?? 0))
    .map(([x, y]) => [x + p.centerX, y + p.centerY]);
}

/** 值里写了“这个不焊”：DNP、DNI、NC、不贴等。NC 也可能是常闭触点，所以只在它单独写或写在括号里时才算。 */
const DNP = /(^|[^A-Za-z0-9])(DNP|DNI|DNF|DNM)(?![A-Za-z0-9])|不焊|不贴|不装|空贴|^NC(?![A-Za-z0-9])|[(（]NC[)）]/i;
export const notFitted = value => DNP.test(value);

/** 不需要焊元件的封装：定位孔、光学定位点、焊接跳线、测试点。 */
function skipReason(title, pads, pick) {
  if (pads.every(p => p.hole && !p.plated) || /mounting.?hole|mouse.?bite|安装孔|定位孔|邮票孔/i.test(title)) return '安装孔';
  if (/fiducial|mark.?point/i.test(title)) return '光学定位点';
  if (/test.?(point|pad)/i.test(title)) return '测试点';
  if (/solder.?(jumper|bridge)|jumper:|^jumper_/i.test(title) && (!pads.some(p => p.hole) || /smd|trace|[-_]n[co]\b/i.test(title))) return '焊接跳线';
  if (pick('Add into BOM') === 'no') return '不在物料清单里';
  return '';
}

/** 字符串在板上大致占的范围。字体渲染结果不可预知，所以只用来划出“不确定”的区域。 */
function textBox(b) {
  const w = Math.max(1, String(b.value ?? b.text ?? '').length) * (b.fontSize ?? 45) * 0.75, h = (b.fontSize ?? 45) * 1.2, o = String(b.origin ?? '');
  const x0 = /RIGHT/.test(o) ? -w : /CENTER_|^CENTER$/.test(o) ? -w / 2 : 0, y0 = /TOP/.test(o) ? -h : /BOTTOM/.test(o) ? 0 : -h / 2;
  const flip = b.mirror ? -1 : 1;
  return [[x0, y0], [x0 + w, y0], [x0 + w, y0 + h], [x0, y0 + h]].map(([x, y]) => rotate([x * flip, y], b.angle ?? 0)).map(([x, y]) => [x + b.x, y + b.y]);
}

function footprintShapes(doc) {
  const fp = { pads: [], silk: [], body: [], mark: [] };
  for (const { type, body: b } of doc?.records ?? []) {
    if (type === 'PAD') fp.pads.push({ num: String(b.num), layer: b.layerId, center: [b.centerX, b.centerY], poly: padPolygon(b), hole: b.hole ? Math.max(b.hole.width ?? 0, b.hole.height ?? 0) / 2 : 0, plated: b.plated !== false });
    else if ((type === 'POLY' || type === 'FILL') && b.path) {
      const lines = flattenPath(b.path);
      if (b.layerId === LAYER.TOP_SILK) lines.forEach(points => fp.silk.push({ points, width: b.width ?? 6 }));
      else if (b.layerId === LAYER.BODY) fp.body.push(...lines);
      else if (b.layerId === LAYER.MARK) fp.mark.push(...lines);
    }
  }
  return fp;
}

export function buildBoard({ title, docs }) {
  const main = docs.at(-1);
  if (main?.head.docType !== 'PCB') throw new Error('这个文件里没有 PCB 文档');
  const byUuid = type => new Map(docs.filter(d => d.head.docType === type).map(d => [d.head.uuid, d]));
  const footprints = byUuid('FOOTPRINT'), devices = byUuid('DEVICE');
  const of = type => main.records.filter(r => r.type === type);

  const attrs = new Map();
  for (const { body } of of('ATTR')) {
    if (!attrs.has(body.parentId)) attrs.set(body.parentId, {});
    if (body.value != null) attrs.get(body.parentId)[body.key] = body.value;
  }

  const warnings = [], art = { top: [], bottom: [] }, texts = { top: [], bottom: [] };
  const silkSide = l => l === LAYER.TOP_SILK ? 'top' : l === LAYER.BOTTOM_SILK ? 'bottom' : null;
  const components = of('COMPONENT').map(({ id, body }) => {
    const own = attrs.get(id) ?? {}, dev = devices.get(own.Device)?.records.find(r => r.type === 'META')?.body;
    const pick = k => own[k] ?? dev?.attributes?.[k] ?? '';
    // 元件换过封装才会写在自己身上，否则用器件的默认封装。
    const fpDoc = footprints.get(pick('Footprint')), fp = footprintShapes(fpDoc);
    const bottom = body.layerId === LAYER.BOTTOM;
    // 底面元件：封装先沿 X 轴翻转（y 取反），再旋转。用双面板上“焊盘应落在同网络走线端点”验证过。
    const place = p => { const [x, y] = rotate(bottom ? [p[0], -p[1]] : p, body.angle ?? 0); return [x + body.x, y + body.y]; };
    // 从 KiCad 等软件转来的工程，值写在封装里，编辑器也会这样一层层往下找
    const value = String(pick('Value') || fpDoc?.records.find(r => r.type === 'ATTR' && r.body.key === 'Value')?.body.value || (String(pick('Name')).startsWith('=') ? '' : pick('Name')) || dev?.title || '');
    const pads = fp.pads.map(p => ({ num: p.num, through: p.layer === LAYER.MULTI, hole: p.hole, plated: p.plated, center: place(p.center), poly: p.poly.map(place) }));
    const designator = own.Designator || id;
    if (!pads.length) art[bottom ? 'bottom' : 'top'].push(...fp.silk.map(s => ({ width: s.width, points: s.points.map(place) }))); // 纯丝印的图标和文字
    if (!fpDoc) warnings.push(`${designator} 找不到封装，跳过`);
    const footprint = fpDoc?.records.find(r => r.type === 'META')?.body.title ?? '';
    return {
      id, designator, side: bottom ? 'bottom' : 'top', x: body.x, y: body.y, angle: body.angle ?? 0,
      value, dnp: notFitted(value), footprint, skip: pads.length ? skipReason(footprint, pads, pick) : '', pads,
      silk: fp.silk.map(s => ({ width: s.width, points: s.points.map(place) })),
      body: fp.body.map(l => l.map(place)), mark: fp.mark.map(l => l.map(place)),
    };
  });
  const real = components.filter(c => c.pads.length), drawing = new Set(components.filter(c => !c.pads.length).map(c => c.id));
  // 框里还装着别的元件：是插座、扩展板外框之类，不是实心的本体。
  for (const c of real) {
    const b = bbox([...c.pads.flatMap(p => p.poly), ...c.body.flat()]);
    c.frame = real.filter(o => o !== c && o.side === c.side && !o.skip && o.x > b.minX && o.x < b.maxX && o.y > b.minY && o.y < b.maxY).length > 1;
  }

  for (const { type, body: b } of main.records) {
    const side = silkSide(b.layerId); if (!side) continue;
    if (type === 'LINE') art[side].push({ width: b.width ?? 6, points: [[b.startX, b.startY], [b.endX, b.endY]] });
    else if ((type === 'POLY' || type === 'FILL') && b.path) flattenPath(b.path).forEach(points => art[side].push({ width: b.width ?? 6, points }));
    else if ((type === 'STRING' || (type === 'ATTR' && (b.valueVisible || b.keyVisible) && !drawing.has(b.parentId))) && Number.isFinite(b.x) && Number.isFinite(b.y)) texts[side].push(textBox(b));
  }

  const outline = main.records.filter(r => r.body.layerId === LAYER.OUTLINE);
  let edges = outline.filter(r => r.type === 'POLY').flatMap(r => flattenPath(r.body.path));
  if (!edges.length) edges = outline.filter(r => r.type === 'LINE').map(({ body: b }) => [[b.startX, b.startY], [b.endX, b.endY]]);
  let box;
  if (edges.length) box = bbox(edges.flat());
  else {
    if (!real.length) throw new Error('这块 PCB 没有板框也没有元件，没法核对');
    warnings.push('没有板框，按元件范围估算');
    box = bbox(real.flatMap(c => c.pads.flatMap(p => p.poly)));
  }
  real.sort((a, b) => a.designator.localeCompare(b.designator, 'en', { numeric: true }));
  return {
    title, edges, box, warnings, components: real, art, texts,
    tracks: of('LINE').filter(r => r.body.layerId <= 2).map(({ body: b }) => ({ layer: b.layerId, net: b.netName, width: b.width, a: [b.startX, b.startY], b: [b.endX, b.endY] })),
    vias: of('VIA').map(({ body: b }) => ({ center: [b.centerX, b.centerY], r: b.viaDiameter / 2 })),
    freePads: of('PAD').map(({ body: b }) => ({ side: b.layerId === LAYER.TOP ? 'top' : b.layerId === LAYER.BOTTOM ? 'bottom' : null, poly: padPolygon(b) })), // 不属于任何元件的焊盘，例如单独放的安装孔
    padNets: of('PAD_NET').map(r => { const [, comp, num] = JSON.parse(r.id); return { comp, num, net: r.body.padNet }; }),
  };
}
