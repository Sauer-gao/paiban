// 打包嘉立创EDA 专业版插件。用法：node src/plugin.js [输出文件]，默认 out/paiban_v版本号.eext
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPage } from './page.js';
import { zipFiles } from './zip.js';

const at = f => new URL(`../plugin/${f}`, import.meta.url), text = f => fs.readFileSync(at(f), 'utf8').replaceAll('\r\n', '\n');
export const manifest = () => JSON.parse(text('extension.json'));

/** 入口脚本。编辑器要从全局变量 edaEsbuildExportName 里按名字取菜单要调用的函数，这是官方开发包定的。 */
export function buildEntry() {
  const src = text('index.js'), names = [...src.matchAll(/^export (?:async )?function (\w+)/gm)].map(m => m[1]);
  return `"use strict";\nvar edaEsbuildExportName = (() => {\nconst VERSION = ${JSON.stringify(manifest().version)};\n${src.replace(/^export /gm, '')}\nreturn { ${names.join(', ')} };\n})();\n`;
}

/** 返回包里的所有文件：[[路径, Buffer]]。 */
export function pluginFiles() {
  return [['extension.json', JSON.stringify(manifest(), null, 2) + '\n'], ['dist/index.js', buildEntry()], ['iframe/index.html', buildPage(null, { title: '用照片找漏焊', plugin: true })],
    ['images/logo.png', fs.readFileSync(at('images/logo.png'))], ['README.md', text('README.md')], ['CHANGELOG.md', text('CHANGELOG.md')], ['LICENSE', fs.readFileSync(new URL('../LICENSE', import.meta.url), 'utf8').replaceAll('\r\n', '\n')]].map(([n, d]) => [n, Buffer.from(d)]);
}
export const buildPlugin = () => zipFiles(pluginFiles());

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = process.argv[2] ?? `out/paiban_v${manifest().version}.eext`, data = buildPlugin(); fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, data); console.log(`已生成 ${out}，${Math.round(data.length / 1024)} KB`);
}
