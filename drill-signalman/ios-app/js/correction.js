// 도면(설계) 좌표 ↔ 실측(현장) 좌표 보정
// 구역 모서리 4점: zone.design = 도면 값, zone.corners = 실측 값(마커가 실제로 놓인 위치)
// 천공점은 도면 좌표로 저장하고, 안내/카메라 표시는 보정된 실측 좌표를 사용한다.
import { homography, applyH } from './geometry.js';
import { inverse } from './linalg.js';

export const METHODS = {
  homography: '4점 정확 맞춤 (비례 보정, 모서리가 정확히 일치)',
  affine: '어파인 (평행사변형 맞춤, 최소제곱)',
  similarity: '축척 유지 (회전·이동만, 도면 치수 그대로)',
};

const mean = (P) => P.reduce((s, p) => [s[0] + p[0] / P.length, s[1] + p[1] / P.length], [0, 0]);

/** 최소제곱 강체(+선택적 축척) 맞춤: dst ≈ s·R·src + t */
export function fitSimilarity(src, dst, allowScale = false) {
  const ms = mean(src), md = mean(dst);
  let a = 0, b = 0, ss = 0;
  for (let i = 0; i < src.length; i++) {
    const x = src[i][0] - ms[0], y = src[i][1] - ms[1];
    const u = dst[i][0] - md[0], v = dst[i][1] - md[1];
    a += x * u + y * v; b += x * v - y * u; ss += x * x + y * y;
  }
  const th = Math.atan2(b, a);
  const s = allowScale ? Math.hypot(a, b) / ss : 1;
  const c = Math.cos(th) * s, si = Math.sin(th) * s;
  return [[c, -si, md[0] - (c * ms[0] - si * ms[1])], [si, c, md[1] - (si * ms[0] + c * ms[1])], [0, 0, 1]];
}

/** 최소제곱 어파인 */
export function fitAffine(src, dst) {
  // [x y 1] · P = [u v]
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], bu = [0, 0, 0], bv = [0, 0, 0];
  for (let i = 0; i < src.length; i++) {
    const r = [src[i][0], src[i][1], 1];
    for (let j = 0; j < 3; j++) { for (let k = 0; k < 3; k++) A[j][k] += r[j] * r[k]; bu[j] += r[j] * dst[i][0]; bv[j] += r[j] * dst[i][1]; }
  }
  const Ai = inverse(A);
  const pu = Ai.map((row) => row.reduce((s, v, k) => s + v * bu[k], 0));
  const pv = Ai.map((row) => row.reduce((s, v, k) => s + v * bv[k], 0));
  return [pu, pv, [0, 0, 1]];
}

/**
 * 구역의 보정 변환 생성.
 * 반환 {fwd(x,y)→[x,y] 도면→실측, inv 실측→도면, measured, method, residuals[mm], deviations[mm], scale}
 */
export function buildCorrection(zone) {
  const design = (zone.design || zone.corners).map((c) => [c.x, c.y]);
  const actual = zone.corners.map((c) => [c.x, c.y]);
  const measured = !!zone.measured;
  const ident = { fwd: (x, y) => [x, y], inv: (x, y) => [x, y], measured: false, method: 'none', residuals: [0, 0, 0, 0], deviations: [0, 0, 0, 0], rigid: null };
  if (!measured) return ident;
  const method = zone.method || 'homography';
  let H;
  try {
    H = method === 'similarity' ? fitSimilarity(design, actual)
      : method === 'affine' ? fitAffine(design, actual)
        : homography(design, actual);
  } catch { return ident; }
  const Hi = inverse(H);
  if (!Hi) return ident;
  const fwd = (x, y) => applyH(H, x, y);
  const inv = (x, y) => applyH(Hi, x, y);
  // 잔차: 변환된 도면 모서리 vs 실측 모서리 (4점 맞춤이면 0)
  const residuals = design.map((p, i) => { const q = fwd(p[0], p[1]); return Math.hypot(q[0] - actual[i][0], q[1] - actual[i][1]); });
  // 편차: 회전·이동만 맞췄을 때 각 모서리가 도면과 얼마나 다른지 (현장 설치 오차 지표)
  const rigid = fitSimilarity(design, actual);
  const rigidInv = inverse(rigid);
  const deviations = design.map((p, i) => { const q = applyH(rigid, p[0], p[1]); return Math.hypot(q[0] - actual[i][0], q[1] - actual[i][1]); });
  // 실측 모서리를 도면 좌표계로 옮긴 위치 (도면 위 가상 표시용)
  const actualInDesign = actual.map((p) => applyH(rigidInv, p[0], p[1]));
  // 실측 좌표 → 도면 화면 표시용(회전·이동만 되돌림)
  const toDesignView = (x, y) => applyH(rigidInv, x, y);
  return { fwd, inv, measured, method, residuals, deviations, actualInDesign, toDesignView };
}

/**
 * 줄자 측정값 → 실측 모서리 좌표.
 * d = {L12, L23, L34, L41, L13, L24} (mm). 모서리 순서는 도면과 같은 방향(반시계)으로.
 * 계산 후 도면 좌표계에 회전·이동만으로 맞춰서 반환. check = L34 계산값과 측정값 차이.
 */
export function cornersFromTape(d, design) {
  const tri = (p1, p2, r1, r2) => {
    const D = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const a = (r1 * r1 - r2 * r2 + D * D) / (2 * D);
    const h2 = r1 * r1 - a * a;
    if (h2 < 0) return null;
    const h = Math.sqrt(h2);
    const ex = [(p2[0] - p1[0]) / D, (p2[1] - p1[1]) / D];
    return [p1[0] + a * ex[0] - h * ex[1], p1[1] + a * ex[1] + h * ex[0]]; // 왼쪽(반시계) 해
  };
  const c1 = [0, 0], c2 = [d.L12, 0];
  const c3 = tri(c1, c2, d.L13, d.L23);
  const c4 = tri(c1, c2, d.L41, d.L24);
  if (!c3 || !c4) throw new Error('삼각형이 성립하지 않습니다. 길이를 확인하세요.');
  const tape = [c1, c2, c3, c4];
  const check = Math.hypot(c3[0] - c4[0], c3[1] - c4[1]) - d.L34;
  const dsg = design.map((c) => [c.x, c.y]);
  const T = fitSimilarity(tape, dsg);
  const corners = tape.map((p) => { const q = applyH(T, p[0], p[1]); return { x: +q[0].toFixed(1), y: +q[1].toFixed(1) }; });
  return { corners, check };
}

/** 도면 좌표의 천공점 → 실측(안내용) 좌표 */
export function actualOf(corr, h) {
  const [x, y] = corr.fwd(h.x, h.y);
  return { ...h, x, y, designX: h.x, designY: h.y };
}
