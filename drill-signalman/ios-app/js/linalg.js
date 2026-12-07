// 작은 행렬 연산 (외부 라이브러리 없음). 행렬 = 행 우선 배열의 배열.

export const vsub = (a, b) => a.map((v, i) => v - b[i]);
export const vadd = (a, b) => a.map((v, i) => v + b[i]);
export const vscale = (a, s) => a.map((v) => v * s);
export const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
export const norm = (a) => Math.sqrt(dot(a, a));
export const normalize = (a) => vscale(a, 1 / norm(a));
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

export const matMul = (A, B) => A.map((row) => B[0].map((_, j) => row.reduce((s, v, k) => s + v * B[k][j], 0)));
export const matVec = (A, v) => A.map((row) => dot(row, v));
export const transpose = (A) => A[0].map((_, j) => A.map((row) => row[j]));
export const eye = (n) => Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
export const deg = (r) => (r * 180) / Math.PI;
export const rad = (d) => (d * Math.PI) / 180;

export function rotZ(degA) {
  const a = rad(degA), c = Math.cos(a), s = Math.sin(a);
  return [[c, -s, 0], [s, c, 0], [0, 0, 1]];
}

/** Rodrigues 벡터 → 회전행렬 */
export function rodrigues(r) {
  const th = norm(r);
  if (th < 1e-12) return eye(3);
  const [x, y, z] = vscale(r, 1 / th);
  const c = Math.cos(th), s = Math.sin(th), C = 1 - c;
  return [
    [c + x * x * C, x * y * C - z * s, x * z * C + y * s],
    [y * x * C + z * s, c + y * y * C, y * z * C - x * s],
    [z * x * C - y * s, z * y * C + x * s, c + z * z * C],
  ];
}

/** 회전행렬 → Rodrigues 벡터 */
export function rodriguesInv(R) {
  const tr = R[0][0] + R[1][1] + R[2][2];
  const c = Math.min(1, Math.max(-1, (tr - 1) / 2));
  const th = Math.acos(c);
  if (th < 1e-9) return [0, 0, 0];
  if (Math.PI - th < 1e-6) {
    // 180° 근처
    const xx = Math.sqrt(Math.max(0, (R[0][0] + 1) / 2));
    const yy = Math.sqrt(Math.max(0, (R[1][1] + 1) / 2)) * (R[0][1] >= 0 ? 1 : -1);
    const zz = Math.sqrt(Math.max(0, (R[2][2] + 1) / 2)) * (R[0][2] >= 0 ? 1 : -1);
    return vscale(normalize([xx, yy, zz]), th);
  }
  const k = th / (2 * Math.sin(th));
  return [(R[2][1] - R[1][2]) * k, (R[0][2] - R[2][0]) * k, (R[1][0] - R[0][1]) * k];
}

/** 가우스 소거(부분 피벗) Ax=b */
export function solve(A, b) {
  const n = A.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-300) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      if (f !== 0) for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x;
}

export function inverse(A) {
  const n = A.length, cols = [];
  for (let j = 0; j < n; j++) {
    const e = new Array(n).fill(0);
    e[j] = 1;
    const x = solve(A, e);
    if (!x) return null;
    cols.push(x);
  }
  return transpose(cols);
}

/** 대칭행렬 고유분해 (Jacobi). 반환 {values, vectors(열=고유벡터)} */
export function eigSym(S) {
  const n = S.length;
  const A = S.map((r) => r.slice());
  const V = eye(n);
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) off += A[i][j] * A[i][j];
    if (off < 1e-22) break;
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        if (Math.abs(A[p][q]) < 1e-300) continue;
        const theta = (A[q][q] - A[p][p]) / (2 * A[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < n; k++) {
          const akp = A[k][p], akq = A[k][q];
          A[k][p] = c * akp - s * akq;
          A[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = A[p][k], aqk = A[q][k];
          A[p][k] = c * apk - s * aqk;
          A[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = V[k][p], vkq = V[k][q];
          V[k][p] = c * vkp - s * vkq;
          V[k][q] = s * vkp + c * vkq;
        }
      }
    }
  }
  return { values: A.map((r, i) => r[i]), vectors: V };
}

/** 3x3 행렬의 가장 가까운 회전행렬 (극분해: R = M (MᵀM)^-1/2) */
export function nearestRotation(M) {
  const { values, vectors } = eigSym(matMul(transpose(M), M));
  const D = values.map((v) => 1 / Math.sqrt(Math.max(v, 1e-300)));
  const Sinv = matMul(matMul(vectors, D.map((d, i) => D.map((_, j) => (i === j ? d : 0)))), transpose(vectors));
  return matMul(M, Sinv);
}

/**
 * Levenberg–Marquardt (수치 야코비안). fn(p) → 잔차 배열.
 * 반환 {p, r, cost, JtJ}
 */
export function levenbergMarquardt(fn, p0, { steps, iters = 30, tol } = {}) {
  let p = p0.slice();
  let r = fn(p);
  let cost = dot(r, r);
  const n = p.length;
  steps = steps || p.map(() => 1e-6);
  let lam = 1e-3, JtJ = null;
  for (let it = 0; it < iters; it++) {
    const J = [];
    for (let k = 0; k < n; k++) {
      const pp = p.slice(), pm = p.slice();
      pp[k] += steps[k];
      pm[k] -= steps[k];
      const rp = fn(pp), rm = fn(pm);
      J.push(rp.map((v, i) => (v - rm[i]) / (2 * steps[k])));
    }
    // J 는 열 단위 저장 (J[k] = ∂r/∂p_k)
    JtJ = J.map((a) => J.map((b) => dot(a, b)));
    const g = J.map((a) => dot(a, r));
    let improved = false, delta = null;
    for (let t = 0; t < 10; t++) {
      const A = JtJ.map((row, i) => row.map((v, j) => (i === j ? v + lam * (v + 1e-12) : v)));
      delta = solve(A, g.map((v) => -v));
      if (!delta) { lam *= 10; continue; }
      const pn = vadd(p, delta);
      const rn = fn(pn);
      const cn = dot(rn, rn);
      if (cn < cost) {
        p = pn; r = rn; cost = cn;
        lam = Math.max(lam / 5, 1e-9);
        improved = true;
        break;
      }
      lam *= 10;
    }
    if (!improved) break;
    if (tol && delta.every((d, i) => Math.abs(d) < tol[i])) break;
  }
  return { p, r, cost, JtJ };
}
