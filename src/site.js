// 生成公开网站的首页：示例板先按同一份代码算好结果写进去，访客打开就能看到。用法：node src/site.js [输出文件]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { align } from './align.js';
import { buildBoard } from './board.js';
import { loadPcb, openProject } from './eprj3.js';
import { inspect } from './inspect.js';
import { buildPage } from './page.js';
import { readJpeg } from './photo.js';

export function buildSite() {
  const dir = fileURLToPath(new URL('../examples/powermux54', import.meta.url)), project = openProject(dir), board = buildBoard(loadPcb(project)), photo = fs.readFileSync(path.join(dir, 'photo-top.jpg')), img = readJpeg(photo);
  const found = align(img, board, 'top'); if (!found?.sure) throw new Error('示例照片没有对准，首页不能用');
  return buildPage(board, { title: project.name, photo, result: { H: found.H, results: inspect(img, board, found.H, 'top') }, home: { repo: 'https://github.com/Sauer-gao/paiban', credit: '示例板和照片：PowerMUX-54，作者 DMD486，CERN-OHL-W-2.0 许可。' } });
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = process.argv[2] ?? 'out/site/index.html'; fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, buildSite()); console.log(`已生成 ${out}`);
}
