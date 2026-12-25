// 打包成 zip。插件的 .eext 就是 zip。时间固定写 1980 年，同样的内容打出来的包一模一样，方便核对。
import zlib from 'node:zlib';

/** files 是 [[路径, Buffer]]，路径用正斜杠。 */
export function zipFiles(files) {
  const body = [], dir = []; let at = 0;
  for (const [name, data] of files) {
    const n = Buffer.from(name), z = zlib.deflateRawSync(data, { level: 9 }), same = Buffer.alloc(26), h = Buffer.alloc(4), c = Buffer.alloc(6), t = Buffer.alloc(14);
    same.writeUInt16LE(20, 0); same.writeUInt16LE(0x800, 2); same.writeUInt16LE(8, 4); same.writeUInt16LE(0x21, 8); same.writeUInt32LE(zlib.crc32(data), 10); same.writeUInt32LE(z.length, 14); same.writeUInt32LE(data.length, 18); same.writeUInt16LE(n.length, 22);
    h.write('PK\x03\x04', 'latin1'); c.write('PK\x01\x02', 'latin1'); c.writeUInt16LE(20, 4); t.writeUInt32LE(at, 10);
    body.push(h, same, n, z); dir.push(c, same, t, n); at += 30 + n.length + z.length;
  }
  const d = Buffer.concat(dir), end = Buffer.alloc(22); end.write('PK\x05\x06', 'latin1'); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(d.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...body, d, end]);
}
