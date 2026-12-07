// 좌표계(모두 mm): 도면(REF) 좌표 = 구역 모서리 4점으로 정의. x=도면 오른쪽, y=도면 위쪽, z=지면 위.
// 카메라 포즈 = T_cam_ref {R, t}: P_cam = R·P_ref + t.  내부 파라미터: f(px), 주점 = 영상 중심.
import {
  rodrigues, rodriguesInv, matMul, matVec, transpose, vadd, vsub, vscale, dot, norm, normalize,
  cross, rotZ, rad, deg, eigSym, inverse, nearestRotation, levenbergMarquardt,
} from './linalg.js';

export function project(pose, cam, P) {
  const c = vadd(matVec(pose.R, P), pose.t);
  return [cam.f * c[0] / c[2] + cam.cx, cam.f * c[1] / c[2] + cam.cy, c[2]];
}

/** 정규화 DLT 호모그래피 (지면 xy → 영상 uv), 4점 이상 */
export function homography(src, dst) {
  const nz = (pts) => {
    const m = pts.reduce((s, p) => [s[0] + p[0] / pts.length, s[1] + p[1] / pts.length], [0, 0]);
    const d = pts.reduce((s, p) => s + Math.hypot(p[0] - m[0], p[1] - m[1]), 0) / pts.length || 1;
    const k = Math.SQRT2 / d;
    return [[k, 0, -k * m[0]], [0, k, -k * m[1]], [0, 0, 1]];
  };
  const T1 = nz(src), T2 = nz(dst);
  const A = [];
  for (let i = 0; i < src.length; i++) {
    const [x, y] = [T1[0][0] * src[i][0] + T1[0][2], T1[1][1] * src[i][1] + T1[1][2]];
    const [u, v] = [T2[0][0] * dst[i][0] + T2[0][2], T2[1][1] * dst[i][1] + T2[1][2]];
    A.push([-x, -y, -1, 0, 0, 0, u * x, u * y, u]);
    A.push([0, 0, 0, -x, -y, -1, v * x, v * y, v]);
  }
  const AtA = Array.from({ length: 9 }, (_, i) => Array.from({ length: 9 }, (_, j) => A.reduce((s, r) => s + r[i] * r[j], 0)));
  const { values, vectors } = eigSym(AtA);
  let k = 0;
  for (let i = 1; i < 9; i++) if (values[i] < values[k]) k = i;
  const h = vectors.map((r) => r[k]);
  const Hn = [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], h[8]]];
  const H = matMul(matMul(inverse(T2), Hn), T1);
  const s = H[2][2];
  return H.map((r) => r.map((v) => v / s));
}

export function applyH(H, x, y) {
  const z = H[2][0] * x + H[2][1] * y + H[2][2];
  return [(H[0][0] * x + H[0][1] * y + H[0][2]) / z, (H[1][0] * x + H[1][1] * y + H[1][2]) / z];
}

/** 주점을 알 때 호모그래피 하나로 초점거리 추정 (Zhang). 정면 촬영이면 불안정 → null */
export function focalFromHomography(H, cx, cy) {
  const Hc = H.map((r, i) => r.map((v, j) => v - (i === 0 ? cx : i === 1 ? cy : 0) * H[2][j]));
  const [a1, b1, c1] = [Hc[0][0], Hc[1][0], Hc[2][0]];
  const [a2, b2, c2] = [Hc[0][1], Hc[1][1], Hc[2][1]];
  const est = [];
  const den1 = c1 * c2;
  if (Math.abs(den1) > 1e-12) { const f2 = -(a1 * a2 + b1 * b2) / den1; if (f2 > 0) est.push([f2, Math.abs(den1)]); }
  const den2 = c1 * c1 - c2 * c2;
  if (Math.abs(den2) > 1e-12) { const f2 = -(a1 * a1 + b1 * b1 - a2 * a2 - b2 * b2) / den2; if (f2 > 0) est.push([f2, Math.abs(den2)]); }
  if (!est.length) return null;
  const wsum = est.reduce((s, e) => s + e[1], 0);
  return Math.sqrt(est.reduce((s, e) => s + e[0] * e[1], 0) / wsum);
}

export function poseFromHomography(H, cam) {
  const Kinv = [[1 / cam.f, 0, -cam.cx / cam.f], [0, 1 / cam.f, -cam.cy / cam.f], [0, 0, 1]];
  const M = matMul(Kinv, H);
  const c1 = M.map((r) => r[0]), c2 = M.map((r) => r[1]), c3 = M.map((r) => r[2]);
  let lam = 2 / (norm(c1) + norm(c2));
  if (c3[2] * lam < 0) lam = -lam; // 카메라 앞쪽
  const r1 = vscale(c1, lam), r2 = vscale(c2, lam);
  const R0 = transpose([r1, r2, cross(r1, r2)]);
  return { R: nearestRotation(R0), t: vscale(c3, lam) };
}

function sq(size) {
  const h = size / 2;
  return [[-h, h], [h, h], [h, -h], [-h, -h]];
}

/** 구역 모서리 마커의 지면 위 꼭짓점: 중심 + 회전 θ (회전은 미지수로 추정) */
function refCorners(center, size, theta) {
  const c = Math.cos(theta), s = Math.sin(theta);
  return sq(size).map(([x, y]) => [center[0] + c * x - s * y, center[1] + s * x + c * y, 0]);
}

const poseFromParams = (p) => ({ R: rodrigues([p[0], p[1], p[2]]), t: [p[3], p[4], p[5]] });

/**
 * 기준(구역) 포즈 추정.
 * zone: {corners:[{x,y}*4], mode:'markers'|'tap', markerIds:[..4], markerSize, tapPoints:[[u,v]*4]|null}
 * cam: {w,h,f|null}  autoF: f 도 함께 추정
 * cache: 프레임 간 유지 객체 {thetas:{id:θ}, pose}
 */
export function estimateReference(dets, zone, cam, { autoF = false, cache = {} } = {}) {
  const cx = cam.cx ?? (cam.w - 1) / 2, cy = cam.cy ?? (cam.h - 1) / 2;
  const centers = zone.corners.map((c) => [c.x, c.y]);
  const obs = [];
  let H = null;
  if (zone.mode === 'tap') {
    if (!zone.tapPoints || zone.tapPoints.length !== 4) return { ok: false, reason: '모서리 4점을 화면에서 지정하세요' };
    H = homography(centers, zone.tapPoints);
    zone.tapPoints.forEach((uv, i) => obs.push({ P: [centers[i][0], centers[i][1], 0], uv }));
  } else {
    const found = [];
    zone.markerIds.forEach((id, i) => {
      const d = dets.find((m) => m.id === id);
      if (d) found.push({ i, id, d, center: centers[i] });
    });
    if (found.length < 2) return { ok: false, reason: `모서리 마커 부족 (${found.length}/4)` };
    const thetas = cache.thetas || {};
    if (found.length === 4) {
      const ctr = found.map((m) => quadCenter(m.d.corners));
      H = homography(found.map((m) => m.center), ctr);
      // 각 마커 회전 θ 초기값: 영상 꼭짓점을 지면으로 역투영
      const Hi = inverse(H);
      for (const m of found) {
        const g = m.d.corners.map(([u, v]) => applyH(Hi, u, v));
        const v = vadd(vsub(g[1], g[0]), vsub(g[2], g[3]));
        if (thetas[m.id] === undefined) thetas[m.id] = Math.atan2(v[1], v[0]);
      }
    } else if (found.every((m) => thetas[m.id] !== undefined)) {
      const src = [], dst = [];
      for (const m of found) refCorners(m.center, zone.markerSize, thetas[m.id]).forEach((P, j) => { src.push(P); dst.push(m.d.corners[j]); });
      H = homography(src, dst);
    } else {
      return { ok: false, reason: '처음에는 모서리 마커 4개가 모두 보여야 합니다' };
    }
    cache.thetas = thetas;
    for (const m of found) obs.push({ marker: m });
  }

  // 초점거리
  let f = cam.f;
  if (!f || autoF) {
    const fe = focalFromHomography(H, cx, cy);
    f = fe && fe > 0.3 * cam.w && fe < 5 * cam.w ? fe : f || 0.8 * Math.max(cam.w, cam.h);
  }
  const init = cache.pose && !autoF ? cache.pose : poseFromHomography(H, { f, cx, cy });
  const markerObs = obs.filter((o) => o.marker);
  const nTh = markerObs.length;
  const p0 = [...rodriguesInv(init.R), ...init.t];
  if (autoF) p0.push(Math.log(f));
  markerObs.forEach((o) => p0.push(cache.thetas[o.marker.id]));
  const thOff = autoF ? 7 : 6;
  const resid = (p) => {
    const pose = poseFromParams(p);
    const c = { f: autoF ? Math.exp(p[6]) : f, cx, cy };
    const r = [];
    for (const o of obs) {
      if (o.uv) {
        const q = project(pose, c, o.P);
        r.push(q[0] - o.uv[0], q[1] - o.uv[1]);
      }
    }
    markerObs.forEach((o, k) => {
      const P = refCorners(o.marker.center, zone.markerSize, p[thOff + k]);
      P.forEach((X, j) => {
        const q = project(pose, c, X);
        r.push(q[0] - o.marker.d.corners[j][0], q[1] - o.marker.d.corners[j][1]);
      });
    });
    return r;
  };
  const steps = p0.map((_, i) => (i < 3 ? 1e-6 : i < 6 ? 1e-3 : 1e-6));
  const sol = levenbergMarquardt(resid, p0, { steps, iters: 40 });
  const pose = poseFromParams(sol.p);
  const fOut = autoF ? Math.exp(sol.p[6]) : f;
  markerObs.forEach((o, k) => { cache.thetas[o.marker.id] = sol.p[thOff + k]; });
  const nRes = sol.r.length / 2;
  const rms = Math.sqrt(dot(sol.r, sol.r) / Math.max(1, nRes));
  if (!(pose.t[2] > 0) || rms > 4) return { ok: false, reason: `기준 계산 불안정 (오차 ${rms.toFixed(1)}px)` };
  cache.pose = pose;
  return { ok: true, pose, cam: { f: fOut, cx, cy }, rms, nRef: zone.mode === 'tap' ? 4 : nTh, H };
}

export function quadCenter(q) {
  // 대각선 교점 (투영 불변)
  const [a, b, c, d] = q;
  const d1 = vsub(c, a), d2 = vsub(d, b);
  const den = d1[0] * d2[1] - d1[1] * d2[0];
  const t = ((b[0] - a[0]) * d2[1] - (b[1] - a[1]) * d2[0]) / den;
  return [a[0] + t * d1[0], a[1] + t * d1[1]];
}

// ---------------- 로드 (지면 접지 모델) ----------------
export function upFromTilt(tx, ty) {
  return normalize([Math.tan(rad(tx)), Math.tan(rad(ty)), 1]);
}

export function rotFromZTo(u) {
  const z = [0, 0, 1];
  const v = cross(z, u), s = norm(v), c = dot(z, u);
  if (s < 1e-12) return c > 0 ? rodrigues([0, 0, 0]) : [[1, 0, 0], [0, -1, 0], [0, 0, -1]];
  return rodrigues(vscale(v, Math.atan2(s, c) / s));
}

// 마커를 로드에 똑바로 세워 붙임(마커 y = 로드 위쪽, 마커 법선 = 로드 x).
// R_rod_marker: 마커 x→로드 y, 마커 y→로드 z, 마커 z→로드 x
const R_ROD_MARKER = [[0, 0, 1], [1, 0, 0], [0, 1, 0]];

/** 상태 s=[x,y,tiltX,tiltY,yaw(deg)] → 로드 마커의 REF 포즈 */
export function rodMarkerPose(s, spec, groundZ = 0) {
  const Rrod = matMul(rotFromZTo(upFromTilt(s[2], s[3])), rotZ(s[4]));
  const R = matMul(matMul(Rrod, rotZ(spec.yaw || 0)), R_ROD_MARKER);
  const axisPt = vadd([s[0], s[1], groundZ], matVec(Rrod, [0, 0, spec.height]));
  // 축 위 점 = 마커 좌표 [0,0,-offset]
  const center = vsub(axisPt, matVec(R, [0, 0, -spec.offset]));
  return { R, t: center };
}

function composePose(camRef, refObj) {
  return { R: matMul(camRef.R, refObj.R), t: vadd(matVec(camRef.R, refObj.t), camRef.t) };
}

function squareCorners3(size) {
  return sq(size).map(([x, y]) => [x, y, 0]);
}

/**
 * 로드 위치 추정. rodCfg.markers = [{id,size,height,offset,yaw}]
 * 반환 {ok, state, collar:[x,y,z], tilt:[tx,ty], rms, sigma, n}
 */
export function estimateRod(dets, rodCfg, ref, { prev = null, groundZ = 0 } = {}) {
  const obs = [];
  for (const spec of rodCfg.markers) {
    const d = dets.find((m) => m.id === spec.id);
    if (d) obs.push({ spec, d });
  }
  if (!obs.length) return { ok: false, reason: '로드 마커 안보임', n: 0 };
  const resid = (s) => {
    const r = [];
    for (const { spec, d } of obs) {
      const cp = composePose(ref.pose, rodMarkerPose(s, spec, groundZ));
      squareCorners3(spec.size).forEach((X, j) => {
        const q = project(cp, ref.cam, X);
        r.push(q[0] - d.corners[j][0], q[1] - d.corners[j][1]);
      });
    }
    return r;
  };
  const cost = (s) => { const r = resid(s); return dot(r, r); };
  const steps = [0.05, 0.05, 1e-3, 1e-3, 1e-2];

  let s0 = null;
  if (prev && prev.length === 5 && cost(prev) / (obs.length * 4) < 25) s0 = prev;
  if (!s0) {
    // 초기값: 마커 중심 광선과 높이 평면(z = height) 교점 → 천공점 근사, yaw 는 탐색
    const { spec, d } = obs[0];
    const c = quadCenter(d.corners);
    const ray = matVec(transpose(ref.pose.R), [(c[0] - ref.cam.cx) / ref.cam.f, (c[1] - ref.cam.cy) / ref.cam.f, 1]);
    const camPos = vscale(matVec(transpose(ref.pose.R), ref.pose.t), -1);
    const k = (groundZ + spec.height - camPos[2]) / ray[2];
    const P = vadd(camPos, vscale(ray, k));
    let best = null;
    for (let yaw = -180; yaw < 180; yaw += 30) {
      const sol = levenbergMarquardt(resid, [P[0], P[1], 0, 0, yaw], { steps, iters: 6 });
      if (!best || sol.cost < best.cost) best = sol;
    }
    s0 = best.p;
  }
  const sol = levenbergMarquardt(resid, s0, { steps, iters: 30, tol: [1e-3, 1e-3, 1e-5, 1e-5, 1e-4] });
  const s = sol.p;
  s[4] = ((s[4] + 540) % 360) - 180;
  const rms = Math.sqrt(sol.cost / (obs.length * 4));
  let sigma = NaN;
  const cov = inverse(sol.JtJ);
  if (cov) sigma = 0.2 * Math.sqrt(Math.max(0, cov[0][0] + cov[1][1]));
  if (rms > 3) return { ok: false, reason: `로드 계산 불안정 (${rms.toFixed(1)}px)`, n: obs.length };
  const up = upFromTilt(s[2], s[3]);
  return { ok: true, state: s, collar: [s[0], s[1], groundZ], tilt: [s[2], s[3]], up, rms, sigma, n: obs.length };
}

/** 영상 좌표 → 지면(z=gz) 위 도면 좌표 */
export function imageToGround(ref, u, v, gz = 0) {
  const Rt = transpose(ref.pose.R);
  const ray = matVec(Rt, [(u - ref.cam.cx) / ref.cam.f, (v - ref.cam.cy) / ref.cam.f, 1]);
  const C = vscale(matVec(Rt, ref.pose.t), -1);
  if (Math.abs(ray[2]) < 1e-9) return null;
  const k = (gz - C[2]) / ray[2];
  if (k <= 0) return null;
  return vadd(C, vscale(ray, k));
}

export { deg };
