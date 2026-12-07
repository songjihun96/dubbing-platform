import fs from 'node:fs';
import path from 'node:path';
import { detectMarkers } from '../../ios-app/js/aruco.js';
import { estimateReference, estimateRod, project } from '../../ios-app/js/geometry.js';
import { readPGM } from './util.mjs';

const dir = process.argv[2] || 'tests/fixtures';
const meta = JSON.parse(fs.readFileSync(path.join(dir, 'fixtures.json')));
let fail = 0;
const check = (cond, msg) => { if (!cond) { fail++; console.log('  ✗', msg); } };

for (const m of meta) {
  const { gray, w, h } = readPGM(path.join(dir, m.file));
  const dets = detectMarkers(gray, w, h);
  const zone = {
    mode: 'markers', markerIds: m.ref_markers.map((r) => r.id), markerSize: m.ref_markers[0].size_mm,
    corners: m.ref_markers.map((r) => ({ x: r.center_mm[0], y: r.center_mm[1] })),
  };
  const rodCfg = { markers: m.rod_cfg.markers.map((r) => ({ id: r.id, size: r.size_mm, height: r.height_mm, offset: -r.axis_point_in_marker_mm[2], yaw: r.yaw_deg })) };
  const truth = m.rod;
  for (const autoF of [false, true]) {
    const cam = { w, h, f: autoF ? null : m.K[0][0], cx: m.K[0][2], cy: m.K[1][2] };
    const t0 = performance.now();
    const ref = estimateReference(dets, zone, cam, { autoF, cache: {} });
    const rod = ref.ok ? estimateRod(dets, rodCfg, ref) : { ok: false };
    const ms = performance.now() - t0;
    if (!ref.ok || !rod.ok) { fail++; console.log(m.file, 'FAILED', ref.reason, rod.reason); continue; }
    const ex = rod.collar[0] - truth[0], ey = rod.collar[1] - truth[1];
    const e = Math.hypot(ex, ey);
    const et = Math.max(Math.abs(rod.tilt[0] - truth[2]), Math.abs(rod.tilt[1] - truth[3]));
    console.log(`${m.file} ${autoF ? 'autoF' : 'fixedF'}: f=${ref.cam.f.toFixed(1)} (true ${m.K[0][0]}) refRms=${ref.rms.toFixed(3)} ` +
      `collar err=${e.toFixed(2)}mm (dx ${ex.toFixed(2)}, dy ${ey.toFixed(2)}) tilt err=${et.toFixed(3)}° σ=${rod.sigma.toFixed(2)}mm rodRms=${rod.rms.toFixed(3)} n=${rod.n} ${ms.toFixed(0)}ms`);
    check(e < (autoF ? 3 : 1.5), `collar error ${e.toFixed(2)}mm`);
    check(et < 0.25, `tilt error ${et.toFixed(3)}°`);
    if (rod.n === 1) check(rod.sigma > 5, '마커 1개일 때 정밀도 경고(σ>5mm)가 나와야 함');
    else check(rod.sigma < 3, '마커 2개일 때 σ<3mm');
  }
  // 탭 모드: 모서리 마커 중심을 사람이 ±1px 오차로 찍었다고 가정
  const camT = { w, h, f: m.K[0][0], cx: m.K[0][2], cy: m.K[1][2] };
  const pose = { R: m.cam_ref.R, t: m.cam_ref.t };
  const taps = zone.corners.map((c, i) => { const q = project(pose, { f: camT.f, cx: camT.cx, cy: camT.cy }, [c.x, c.y, 0]); return [q[0] + (i % 2 ? 0.8 : -0.8), q[1] + (i < 2 ? 0.6 : -0.6)]; });
  const refT = estimateReference(dets, { ...zone, mode: 'tap', tapPoints: taps }, camT, { cache: {} });
  const rodT = estimateRod(dets, rodCfg, refT);
  const eT = Math.hypot(rodT.collar[0] - truth[0], rodT.collar[1] - truth[1]);
  console.log(`${m.file} tap(±1px): collar err=${eT.toFixed(2)}mm`);
  check(eT < 6, `tap collar error ${eT.toFixed(2)}`);
}
console.log(fail ? `FAIL (${fail})` : 'PASS');
process.exit(fail ? 1 : 0);
