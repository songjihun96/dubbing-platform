import { buildCorrection, cornersFromTape, actualOf } from '../../ios-app/js/correction.js';
let fail = 0;
const near = (a, b, tol, m) => { if (!(Math.abs(a - b) <= tol)) { fail++; console.log('✗', m, a, b); } };
const design = [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }];
// 현장: 구역이 1° 회전, 원점 이동, 3번 모서리가 12mm 밀려 설치됨
const rot = (p, deg, t) => { const a = deg * Math.PI / 180; return { x: Math.cos(a) * p.x - Math.sin(a) * p.y + t[0], y: Math.sin(a) * p.x + Math.cos(a) * p.y + t[1] }; };
const actual = design.map((p) => rot(p, 1, [100, 50]));
actual[2].x += 12;
for (const method of ['homography', 'affine', 'similarity']) {
  const c = buildCorrection({ design, corners: actual, measured: true, method });
  const r = c.fwd(0, 0); const back = c.inv(r[0], r[1]);
  near(back[0], 0, 1e-6, `${method} inverse`); near(back[1], 0, 1e-6, `${method} inverse y`);
  if (method === 'homography') c.residuals.forEach((e, i) => near(e, 0, 1e-6, `homography corner ${i}`));
  if (method === 'similarity') {
    const a = c.fwd(0, 0), b = c.fwd(4000, 0);
    near(Math.hypot(b[0] - a[0], b[1] - a[1]), 4000, 1e-6, 'similarity keeps scale');
  }
  console.log(method, 'deviations', c.deviations.map((d) => d.toFixed(1)).join(','), 'residuals', c.residuals.map((d) => d.toFixed(1)).join(','),
    'center ->', actualOf(c, { x: 2000, y: 1500 }).x.toFixed(1), actualOf(c, { x: 2000, y: 1500 }).y.toFixed(1));
}
// 측정 안 함 → 항등
const id = buildCorrection({ design, corners: design, measured: false });
near(id.fwd(123, 456)[0], 123, 0, 'identity');
// 줄자: 4003 x 2998 직사각형 (+ 약간 평행사변형)
const real = [[0, 0], [4003, 0], [4010, 2998], [5, 2998]];
const L = (i, j) => Math.hypot(real[i][0] - real[j][0], real[i][1] - real[j][1]);
const t = cornersFromTape({ L12: L(0, 1), L23: L(1, 2), L34: L(2, 3), L41: L(3, 0), L13: L(0, 2), L24: L(1, 3) }, design);
near(t.check, 0, 1e-6, 'tape check');
const P = t.corners.map((c) => [c.x, c.y]);
for (const [i, j] of [[0, 1], [1, 2], [2, 3], [3, 0], [0, 2], [1, 3]]) near(Math.hypot(P[i][0] - P[j][0], P[i][1] - P[j][1]), L(i, j), 0.2, `tape dist ${i}${j}`);
near(P[0][0], 0, 10, 'tape aligned to design'); near(P[2][1], 3000, 10, 'tape aligned y');
console.log('tape corners', JSON.stringify(t.corners));
console.log(fail ? `FAIL (${fail})` : 'PASS');
process.exit(fail ? 1 : 0);
