// 把 PCB 文档整理成核对要用的板子模型。坐标单位 mil，Y 轴向上。
import { bbox, flattenPath, rotate } from './geom.js';

const LAYER = { TOP: 1, BOTTOM: 2, TOP_SILK: 3, BOTTOM_SILK: 4, OUTLINE: 11, MULTI: 12, BODY: 48, MARK: 49 };

function padPolygon(p) {
  const d = p.defaultPad ?? {}, w = (d.width ?? 0) / 2, h = (d.height ?? 0) / 2;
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

function footprintShapes(doc) {
  const fp = { pads: [], silk: [], body: [], mark: [] };
  for (const { type, body: b } of doc?.records ?? []) {
    if (type === 'PAD') fp.pads.push({ num: String(b.num), layer: b.layerId, center: [b.centerX, b.centerY], poly: padPolygon(b) });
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

  const warnings = [];
  const components = of('COMPONENT').map(({ id, body }) => {
    const own = attrs.get(id) ?? {}, dev = devices.get(own.Device)?.records.find(r => r.type === 'META')?.body;
    const pick = k => own[k] ?? dev?.attributes?.[k] ?? '';
    const fpDoc = footprints.get(own.Footprint), fp = footprintShapes(fpDoc);
    const bottom = body.layerId === LAYER.BOTTOM;
    // 底面元件：封装先左右翻转，再旋转。
    const place = p => { const [x, y] = rotate(bottom ? [-p[0], p[1]] : p, body.angle ?? 0); return [x + body.x, y + body.y]; };
    const pads = fp.pads.map(p => ({ num: p.num, through: p.layer === LAYER.MULTI, center: place(p.center), poly: p.poly.map(place) }));
    const designator = own.Designator || id;
    if (!fpDoc) warnings.push(`${designator} 找不到封装，跳过`);
    const name = String(pick('Name'));
    return {
      id, designator, side: bottom ? 'bottom' : 'top', x: body.x, y: body.y, angle: body.angle ?? 0,
      value: String(pick('Value') || (name.startsWith('=') ? '' : name) || dev?.title || ''),
      footprint: fpDoc?.records.find(r => r.type === 'META')?.body.title ?? '',
      inBom: pick('Add into BOM') !== 'no', pads,
      silk: fp.silk.map(s => ({ width: s.width, points: s.points.map(place) })),
      body: fp.body.map(l => l.map(place)), mark: fp.mark.map(l => l.map(place)),
    };
  }).filter(c => c.pads.length);

  const outline = main.records.filter(r => r.body.layerId === LAYER.OUTLINE);
  let edges = outline.filter(r => r.type === 'POLY').flatMap(r => flattenPath(r.body.path));
  if (!edges.length) edges = outline.filter(r => r.type === 'LINE').map(({ body: b }) => [[b.startX, b.startY], [b.endX, b.endY]]);
  let box;
  if (edges.length) box = bbox(edges.flat());
  else {
    if (!components.length) throw new Error('这块 PCB 没有板框也没有元件，没法核对');
    warnings.push('没有板框，按元件范围估算');
    box = bbox(components.flatMap(c => c.pads.flatMap(p => p.poly)));
  }
  components.sort((a, b) => a.designator.localeCompare(b.designator, 'en', { numeric: true }));
  return {
    title, edges, box, warnings, components,
    tracks: of('LINE').filter(r => r.body.layerId <= 2).map(({ body: b }) => ({ layer: b.layerId, net: b.netName, width: b.width, a: [b.startX, b.startY], b: [b.endX, b.endY] })),
    vias: of('VIA').map(({ body: b }) => ({ center: [b.centerX, b.centerY], r: b.viaDiameter / 2 })),
    padNets: of('PAD_NET').map(r => { const [, comp, num] = JSON.parse(r.id); return { comp, num, net: r.body.padNet }; }),
  };
}
