import fs from 'node:fs';
export function readPGM(path) {
  const buf = fs.readFileSync(path);
  let pos = 0;
  const tok = () => {
    while (/\s/.test(String.fromCharCode(buf[pos]))) pos++;
    if (buf[pos] === 35) { while (buf[pos] !== 10) pos++; return tok(); }
    let s = '';
    while (!/\s/.test(String.fromCharCode(buf[pos]))) s += String.fromCharCode(buf[pos++]);
    return s;
  };
  if (tok() !== 'P5') throw new Error('not P5');
  const w = +tok(), h = +tok(); tok(); pos++;
  return { gray: new Uint8Array(buf.buffer, buf.byteOffset + pos, w * h), w, h };
}
export const cornerErr = (a, b) => Math.max(...a.map((p, i) => Math.hypot(p[0] - b[i][0], p[1] - b[i][1])));
