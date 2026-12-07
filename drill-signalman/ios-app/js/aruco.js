// 순수 JavaScript ArUco 마커 검출기 (OpenCV ArUco 사전과 호환)
// 1) 축소 영상에서 적응 이진화 → 연결요소 → 볼록껍질 → 사각형 후보
// 2) 원본 해상도에서 각 변의 경계를 서브픽셀로 찾아 직선 맞춤 → 꼭짓점 = 직선 교점
// 3) 7x7 셀 샘플링 → 테두리 검사 → 사전 매칭(회전 4방향)
import { DICT } from './aruco-dict.js';

function popcount(x) {
  let c = 0;
  while (x) { x &= x - 1; c++; }
  return c;
}
// 25비트 정수는 JS 비트연산(32비트)으로 안전
function hamming(a, b) { return popcount((a ^ b) >>> 0); }

/** RGBA → 회색 (Uint8Array) */
export function toGray(rgba, w, h) {
  const g = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
  return g;
}

function downscale(gray, w, h, s) {
  const W = Math.floor(w / s), H = Math.floor(h / s);
  const out = new Uint8Array(W * H);
  const n = s * s;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let sum = 0;
      for (let dy = 0; dy < s; dy++) {
        const row = (y * s + dy) * w + x * s;
        for (let dx = 0; dx < s; dx++) sum += gray[row + dx];
      }
      out[y * W + x] = (sum / n) | 0;
    }
  }
  return { img: out, w: W, h: H };
}

/** 적응 이진화: 주변 평균보다 C 이상 어두우면 1 */
function adaptiveThreshold(img, w, h, r, C) {
  const W1 = w + 1;
  const integ = new Float64Array(W1 * (h + 1));
  for (let y = 0; y < h; y++) {
    let rs = 0;
    for (let x = 0; x < w; x++) {
      rs += img[y * w + x];
      integ[(y + 1) * W1 + x + 1] = integ[y * W1 + x + 1] + rs;
    }
  }
  const bin = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const s = integ[y1 * W1 + x1] - integ[y0 * W1 + x1] - integ[y1 * W1 + x0] + integ[y0 * W1 + x0];
      const mean = s / ((y1 - y0) * (x1 - x0));
      bin[y * w + x] = img[y * w + x] < mean - C ? 1 : 0;
    }
  }
  return bin;
}

/** 4-연결 요소 라벨링 (union-find) */
function label(bin, w, h) {
  const lab = new Int32Array(w * h);
  const parent = [0];
  const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  let next = 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!bin[i]) continue;
      const up = y > 0 ? lab[i - w] : 0, left = x > 0 ? lab[i - 1] : 0;
      if (!up && !left) { lab[i] = next; parent.push(next); next++; }
      else if (up && left) {
        const a = find(up), b = find(left);
        lab[i] = Math.min(a, b);
        if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
      } else lab[i] = up || left;
    }
  }
  const comps = new Map();
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!lab[i]) continue;
      const r = find(lab[i]);
      lab[i] = r;
      let c = comps.get(r);
      if (!c) { c = { id: r, n: 0, minx: x, maxx: x, miny: y, maxy: y }; comps.set(r, c); }
      c.n++;
      if (x < c.minx) c.minx = x; if (x > c.maxx) c.maxx = x;
      if (y < c.miny) c.miny = y; if (y > c.maxy) c.maxy = y;
    }
  }
  return { lab, comps: [...comps.values()] };
}

function convexHull(pts) {
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const p of pts) { while (lower.length >= 2 && cr(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop(); lower.push(p); }
  for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (upper.length >= 2 && cr(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop(); upper.push(p); }
  upper.pop(); lower.pop();
  return lower.concat(upper);
}

const polyArea = (P) => { let s = 0; for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length]; s += a[0] * b[1] - b[0] * a[1]; } return s / 2; };
const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
function lineDist(p, a, b) { return ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / Math.sqrt(d2(a, b)); }

/** 볼록껍질 → 사각형 (꼭짓점 4개) */
function quadFromHull(H) {
  if (H.length < 4) return null;
  const c = H.reduce((s, p) => [s[0] + p[0] / H.length, s[1] + p[1] / H.length], [0, 0]);
  let p0 = H[0];
  for (const p of H) if (d2(p, c) > d2(p0, c)) p0 = p;
  let p2 = H[0];
  for (const p of H) if (d2(p, p0) > d2(p2, p0)) p2 = p;
  let p1 = null, p3 = null, m1 = 0, m3 = 0;
  for (const p of H) {
    const d = lineDist(p, p0, p2);
    if (d > m1) { m1 = d; p1 = p; }
    if (-d > m3) { m3 = -d; p3 = p; }
  }
  if (!p1 || !p3) return null;
  let q = [p0, p1, p2, p3];
  // 껍질이 사각형을 잘 채우는지 확인
  const ha = Math.abs(polyArea(H)), qa = Math.abs(polyArea(q));
  if (qa < 0.88 * ha) return null;
  return q;
}

/** 쌍선형 보간 */
function sample(gray, w, h, x, y) {
  if (x < 0 || y < 0 || x >= w - 1 || y >= h - 1) return -1;
  const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, i = y0 * w + x0;
  return (gray[i] * (1 - fx) + gray[i + 1] * fx) * (1 - fy) + (gray[i + w] * (1 - fx) + gray[i + w + 1] * fx) * fy;
}

/** 직선 교점. 직선 = {p(점), d(방향)} */
function intersect(L1, L2) {
  const det = L1.d[0] * -L2.d[1] - L1.d[1] * -L2.d[0];
  if (Math.abs(det) < 1e-9) return null;
  const rx = L2.p[0] - L1.p[0], ry = L2.p[1] - L1.p[1];
  const t = (rx * -L2.d[1] - ry * -L2.d[0]) / det;
  return [L1.p[0] + t * L1.d[0], L1.p[1] + t * L1.d[1]];
}

/** 각 변의 경계를 원본 해상도에서 서브픽셀로 찾아 직선 맞춤 → 꼭짓점 재계산 */
export function refineQuad(gray, w, h, q) {
  const lines = [];
  for (let k = 0; k < 4; k++) {
    const a = q[k], b = q[(k + 1) % 4];
    const len = Math.sqrt(d2(a, b));
    const dir = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    // 시계방향(화면) 사각형에서 바깥쪽 법선 = (dir.y, -dir.x)
    const nrm = [dir[1], -dir[0]];
    const range = Math.max(2.5, Math.min(8, len * 0.06));
    const step = 0.25;
    const nS = Math.max(8, Math.min(60, Math.round(len / 2)));
    const pts = [];
    for (let i = 0; i < nS; i++) {
      const t = 0.12 + (0.76 * i) / (nS - 1);
      const cx = a[0] + dir[0] * len * t, cy = a[1] + dir[1] * len * t;
      const prof = [];
      for (let s = -range; s <= range + 1e-9; s += step) {
        const v = sample(gray, w, h, cx + nrm[0] * s, cy + nrm[1] * s);
        if (v < 0) { prof.length = 0; break; }
        prof.push(v);
      }
      if (prof.length < 5) continue;
      // 안쪽(검정) → 바깥(흰색): 미분 최대 위치
      let best = -1, bi = -1;
      for (let j = 1; j < prof.length - 1; j++) {
        const g = prof[j + 1] - prof[j - 1];
        if (g > best) { best = g; bi = j; }
      }
      // 안쪽/바깥쪽 평탄부 밝기 → 중간 밝기 교차점 = 경계 (블러에 대해 대칭·무편향)
      const lo = (prof[0] + prof[1] + prof[2]) / 3;
      const L = prof.length;
      const hi = (prof[L - 1] + prof[L - 2] + prof[L - 3]) / 3;
      if (bi < 1 || hi - lo < 25 || best < (hi - lo) * 0.15) continue;
      const mid = (lo + hi) / 2;
      let bestJ = -1, bestS = 0;
      for (let j = 0; j < L - 1; j++) {
        if (prof[j] < mid && prof[j + 1] >= mid) {
          const sj = j + (mid - prof[j]) / (prof[j + 1] - prof[j]);
          if (bestJ < 0 || Math.abs(sj - bi) < Math.abs(bestS - bi)) { bestJ = j; bestS = sj; }
        }
      }
      if (bestJ < 0) continue;
      const s = -range + bestS * step;
      pts.push([cx + nrm[0] * s, cy + nrm[1] * s, best]);
    }
    if (pts.length < 4) return null;
    let L = fitLine(pts);
    // 이상치 제거 후 재적합
    const nn = [-L.d[1], L.d[0]];
    const inl = pts.filter((p) => Math.abs((p[0] - L.p[0]) * nn[0] + (p[1] - L.p[1]) * nn[1]) < 0.7);
    if (inl.length >= 4) L = fitLine(inl);
    lines.push(L);
  }
  const out = [];
  for (let k = 0; k < 4; k++) {
    const c = intersect(lines[(k + 3) % 4], lines[k]);
    if (!c || d2(c, q[k]) > 0.04 * d2(q[k], q[(k + 2) % 4])) return null;
    out.push(c);
  }
  return out;
}

function fitLine(pts) {
  let sw = 0, mx = 0, my = 0;
  for (const [x, y, wgt] of pts) { sw += wgt; mx += x * wgt; my += y * wgt; }
  mx /= sw; my /= sw;
  let sxx = 0, sxy = 0, syy = 0;
  for (const [x, y, wgt] of pts) { const dx = x - mx, dy = y - my; sxx += wgt * dx * dx; sxy += wgt * dx * dy; syy += wgt * dy * dy; }
  const th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return { p: [mx, my], d: [Math.cos(th), Math.sin(th)] };
}

/** 단위 사각형(0..1) → 이미지 사각형 호모그래피 (4점 정확해) */
export function squareToQuad(q) {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q;
  const dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2;
  const sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3;
  let g = 0, h = 0;
  const den = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(sx) > 1e-12 || Math.abs(sy) > 1e-12) {
    g = (sx * dy2 - dx2 * sy) / den;
    h = (dx1 * sy - sx * dy1) / den;
  }
  return [
    [x1 - x0 + g * x1, x3 - x0 + h * x3, x0],
    [y1 - y0 + g * y1, y3 - y0 + h * y3, y0],
    [g, h, 1],
  ];
}

const applyH = (H, u, v) => {
  const z = H[2][0] * u + H[2][1] * v + H[2][2];
  return [(H[0][0] * u + H[0][1] * v + H[0][2]) / z, (H[1][0] * u + H[1][1] * v + H[1][2]) / z];
};

/** 마커 셀 읽기. corners[0] = 마커 좌상단 가정. 반환 {code, borderErr, contrast} */
function readBits(gray, w, h, corners, n) {
  const cells = n + 2;
  const H = squareToQuad(corners);
  const vals = new Float64Array(cells * cells);
  for (let r = 0; r < cells; r++) {
    for (let c = 0; c < cells; c++) {
      let s = 0, k = 0;
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) {
        const u = (c + 0.3 + 0.2 * b) / cells, v = (r + 0.3 + 0.2 * a) / cells;
        const [x, y] = applyH(H, u, v);
        const val = sample(gray, w, h, x, y);
        if (val < 0) return null;
        s += val; k++;
      }
      vals[r * cells + c] = s / k;
    }
  }
  // 2-평균 군집으로 임계값
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (hi - lo < 30) return null;
  let thr = (lo + hi) / 2;
  for (let it = 0; it < 5; it++) {
    let s0 = 0, n0 = 0, s1 = 0, n1 = 0;
    for (const v of vals) { if (v < thr) { s0 += v; n0++; } else { s1 += v; n1++; } }
    if (!n0 || !n1) break;
    thr = (s0 / n0 + s1 / n1) / 2;
  }
  let borderErr = 0;
  for (let r = 0; r < cells; r++) for (let c = 0; c < cells; c++) {
    if (r === 0 || c === 0 || r === cells - 1 || c === cells - 1) if (vals[r * cells + c] >= thr) borderErr++;
  }
  let code = 0;
  for (let r = 1; r <= n; r++) for (let c = 1; c <= n; c++) code = code * 2 + (vals[r * cells + c] >= thr ? 1 : 0);
  return { code, borderErr };
}

/**
 * 마커 검출.
 * @returns [{id, corners:[[x,y]*4] (OpenCV 순서: 좌상,우상,우하,좌하), hamming}]
 */
export function detectMarkers(gray, w, h, opts = {}) {
  const dict = opts.dict || DICT;
  const n = dict.size;
  const s = opts.scale || (w >= 1600 ? 2 : 1);
  const small = s > 1 ? downscale(gray, w, h, s) : { img: gray, w, h };
  const r = opts.threshRadius || Math.max(7, Math.round(small.w / 70));
  const bin = adaptiveThreshold(small.img, small.w, small.h, r, opts.threshC ?? 7);
  const { lab, comps } = label(bin, small.w, small.h);
  const minSide = opts.minSide || 10;
  const results = [];
  const maxCorr = Math.min(opts.maxCorrection ?? 1, dict.maxCorrection);
  for (const c of comps) {
    const bw = c.maxx - c.minx + 1, bh = c.maxy - c.miny + 1;
    if (bw < minSide || bh < minSide || bw > small.w * 0.9 || bh > small.h * 0.9) continue;
    if (c.minx <= 1 || c.miny <= 1 || c.maxx >= small.w - 2 || c.maxy >= small.h - 2) continue;
    if (c.n < 0.15 * bw * bh || c.n < 4 * minSide) continue;
    const ar = bw / bh;
    if (ar > 6 || ar < 1 / 6) continue;
    // 행별 좌우 끝점 → 볼록껍질 (픽셀 바깥 경계 사용)
    const pts = [];
    for (let y = c.miny; y <= c.maxy; y++) {
      let l = -1, rr = -1;
      const row = y * small.w;
      for (let x = c.minx; x <= c.maxx; x++) if (lab[row + x] === c.id) { if (l < 0) l = x; rr = x; }
      if (l >= 0) { pts.push([l - 0.5, y - 0.5], [l - 0.5, y + 0.5], [rr + 0.5, y - 0.5], [rr + 0.5, y + 0.5]); }
    }
    const hull = convexHull(pts);
    let q = quadFromHull(hull);
    if (!q) continue;
    if (polyArea(q) < 0) q = [q[0], q[3], q[2], q[1]];
    // 원본 해상도 좌표
    q = q.map(([x, y]) => [(x + 0.5) * s - 0.5, (y + 0.5) * s - 0.5]);
    const sides = q.map((p, i) => Math.sqrt(d2(p, q[(i + 1) % 4])));
    if (Math.min(...sides) < minSide * s * 0.8 || Math.min(...sides) < 0.25 * Math.max(...sides)) continue;
    const ref = refineQuad(gray, w, h, q);
    if (!ref) continue;
    let best = null;
    for (let rot = 0; rot < 4; rot++) {
      const cq = [0, 1, 2, 3].map((k) => ref[(k + rot) % 4]);
      const rb = readBits(gray, w, h, cq, n);
      if (!rb || rb.borderErr > 2) continue;
      for (let id = 0; id < dict.codes.length; id++) {
        const hd = hamming(rb.code, dict.codes[id]);
        if (hd <= maxCorr && (!best || hd < best.hamming)) best = { id, corners: cq, hamming: hd };
      }
    }
    if (best) results.push(best);
  }
  // 같은 id 중복 시 큰 것 유지
  const byId = new Map();
  for (const m of results) {
    const a = Math.abs(polyArea(m.corners));
    const o = byId.get(m.id);
    if (!o || a > o.a) byId.set(m.id, { ...m, a });
  }
  return [...byId.values()].map(({ a, ...m }) => m);
}

/** 마커 비트 → 인쇄용 7x7 행렬 (1=흰색) */
export function markerMatrix(id, dict = DICT) {
  const n = dict.size, cells = n + 2;
  const code = dict.codes[id];
  const M = Array.from({ length: cells }, () => new Array(cells).fill(0));
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    const bit = Math.floor(code / 2 ** (n * n - 1 - (r * n + c))) % 2;
    M[r + 1][c + 1] = bit;
  }
  return M;
}
