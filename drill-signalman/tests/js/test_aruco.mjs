import fs from 'node:fs';
import path from 'node:path';
import { detectMarkers } from '../../ios-app/js/aruco.js';
import { readPGM, cornerErr } from './util.mjs';
const dir = process.argv[2] || 'tests/fixtures';
const meta = JSON.parse(fs.readFileSync(path.join(dir, 'fixtures.json')));
let fail = 0;
for (const m of meta) {
  const { gray, w, h } = readPGM(path.join(dir, m.file));
  const t0 = performance.now();
  const det = detectMarkers(gray, w, h);
  const ms = performance.now() - t0;
  const ids = det.map((d) => d.id).sort((a, b) => a - b);
  console.log(`${m.file}: ${ms.toFixed(0)}ms ids=${ids}`);
  for (const id of Object.keys(m.truth)) {
    const d = det.find((x) => x.id === +id);
    const ocv = m.opencv[id];
    const inside = m.truth[id].every(([x, y]) => x > 2 && y > 2 && x < w - 3 && y < h - 3);
    if (!d) { console.log(`  id ${id}: MISSING${inside ? '' : ' (화면 밖 - 정상)'}`); if (inside) fail++; continue; }
    const ej = cornerErr(d.corners, m.truth[id]);
    const eo = ocv ? cornerErr(ocv, m.truth[id]) : NaN;
    console.log(`  id ${id}: js err ${ej.toFixed(3)}px   opencv err ${eo.toFixed(3)}px`);
    if (ej > 0.35) fail++;
  }
  for (const d of det) if (!(d.id in m.truth)) { console.log('  FALSE POSITIVE', d.id); fail++; }
}
console.log(fail ? `FAIL (${fail})` : 'PASS');
process.exit(fail ? 1 : 0);
