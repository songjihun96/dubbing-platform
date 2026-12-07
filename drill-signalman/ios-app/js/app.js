// 천공 신호수 - 메인 (카메라 → 마커 검출 → 구역/로드 포즈 → 안내)
import { toGray, detectMarkers } from './aruco.js';
import { estimateReference, estimateRod, project, imageToGround } from './geometry.js';
import { Guide, VecFilter, ST, ST_COLOR, fmtMM } from './guidance.js';
import { load, save, newId, gridHoles, parseCSV, toCSV } from './store.js';
import { PlanEditor } from './plan.js';
import { buildCorrection, cornersFromTape, METHODS, actualOf } from './correction.js';

const $ = (s) => document.querySelector(s);
let S = load();
const guide = new Guide(S);
const filt = new VecFilter(5, 0.4, 150);
const refCache = {};
let prevRodState = null;
let running = false, busy = false;
let last = { meas: null, sig: null, ref: null, rod: null, dets: [] };
let fps = 0, lastT = performance.now();
let spoken = { state: null, text: '' };
let tapSetup = null;          // 탭 모드 모서리 지정 중 {pts: []}
let boardOn = false;
const procCanvas = document.createElement('canvas');
const procCtx = procCanvas.getContext('2d', { willReadFrequently: true });
const cam = $('#cam'), camCtx = cam.getContext('2d');
const video = $('#video');
window.__signalman = { get state() { return S; }, get last() { return last; } };

const persist = () => save(S);
let corr = buildCorrection(S.zone);
function updateCorr() {
  if (!S.zone.measured) S.zone.corners = JSON.parse(JSON.stringify(S.zone.design));
  corr = buildCorrection(S.zone);
}
updateCorr();
/** 천공점의 실측(안내) 좌표 */
const act = (h) => corr.fwd(h.x, h.y);
const holeById = (id) => S.holes.find((h) => h.id === id);
const currentHole = () => holeById(S.currentId) || null;

function ensureCurrent() {
  const h = currentHole();
  if (h && !h.done) return;
  const next = S.holes.find((x) => !x.done);
  S.currentId = next ? next.id : (h ? h.id : null);
}
ensureCurrent();

// ====================== 카메라 ======================
async function startCamera() {
  const err = $('#startErr');
  err.textContent = '';
  if (!navigator.mediaDevices?.getUserMedia) {
    err.textContent = '이 브라우저에서 카메라를 쓸 수 없습니다.\nSafari 로 https 주소에 접속하세요.';
    return;
  }
  try {
    const w = +S.camera.width, h = Math.round(w * 9 / 16);
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: w }, height: { ideal: h }, frameRate: { ideal: 30 } },
    });
    video.srcObject = stream;
    await video.play();
    $('#start').classList.add('hidden');
    running = true;
    speak('신호수 시작', true);
    try { await navigator.wakeLock?.request('screen'); } catch { /* 무시 */ }
    requestAnimationFrame(loop);
  } catch (e) {
    err.textContent = `카메라를 열 수 없습니다: ${e.message}\n설정 > Safari > 카메라 권한을 확인하세요.`;
  }
}

function loop() {
  if (!running) return;
  if (!busy && video.readyState >= 2 && video.videoWidth) {
    busy = true;
    try { processFrame(); } catch (e) { console.error(e); }
    busy = false;
  }
  requestAnimationFrame(loop);
}

function processFrame() {
  const w = video.videoWidth, h = video.videoHeight;
  if (procCanvas.width !== w || procCanvas.height !== h) {
    procCanvas.width = w; procCanvas.height = h;
    cam.width = w; cam.height = h;
    const key = `${w}x${h}`;
    if (S.camera.fRes !== key) { S.camera.fRes = key; if (S.camera.focalMode === 'auto') { S.camera.f = null; S.camera.fSamples = []; } }
  }
  procCtx.drawImage(video, 0, 0, w, h);
  const frame = procCtx.getImageData(0, 0, w, h);
  const gray = toGray(frame.data, w, h);
  const dets = detectMarkers(gray, w, h);

  // 1) 구역(기준) 포즈
  const autoF = S.camera.focalMode === 'auto' && !S.camera.f && S.zone.mode === 'markers';
  const camInfo = { w, h, f: S.camera.f || null };
  const ref = tapSetup ? { ok: false, reason: '모서리 지정 중' } : estimateReference(dets, S.zone, camInfo, { autoF, cache: refCache });
  if (ref.ok && autoF && ref.nRef === 4 && ref.rms < 1.0) {
    S.camera.fSamples.push(ref.cam.f);
    if (S.camera.fSamples.length >= 40) {
      const a = [...S.camera.fSamples].sort((p, q) => p - q);
      S.camera.f = +a[a.length >> 1].toFixed(1);
      S.camera.fSamples = [];
      persist();
      speak('카메라 보정 완료', true);
    }
  }
  // 2) 로드
  let rod = null, meas = null;
  if (ref.ok) {
    rod = estimateRod(dets, S.rod, ref, { prev: prevRodState, groundZ: S.zone.groundZ || 0 });
    if (rod.ok) {
      prevRodState = rod.state;
      const v = filt.update([rod.collar[0], rod.collar[1], rod.tilt[0], rod.tilt[1]]);
      meas = { x: v[0], y: v[1], tx: v[2], ty: v[3], sigma: rod.sigma, raw: rod };
    } else { prevRodState = null; filt.reset(); }
  } else filt.reset();

  const hole = currentHole();
  const sig = guide.update(meas, hole && !hole.done ? actualOf(corr, hole) : null);
  last = { meas, sig, ref, rod, dets };

  const now = performance.now();
  fps = 0.9 * fps + 0.1 * (1000 / Math.max(1, now - lastT));
  lastT = now;

  drawCamera(frame, dets, ref, rod, meas, sig);
  renderSignal(sig, ref, rod, meas);
  if (sig.state !== spoken.state || sig.speech !== spoken.text) {
    speak(sig.speech, sig.state !== spoken.state);
    spoken = { state: sig.state, text: sig.speech };
  }
}

// ====================== 카메라 화면 그리기 ======================
function drawCamera(frame, dets, ref, rod, meas, sig) {
  camCtx.putImageData(frame, 0, 0);
  const k = cam.width / Math.max(1, cam.clientWidth); // CSS px → 영상 px
  const lw = (v) => Math.max(1, v * k);
  // 마커
  for (const d of dets) {
    camCtx.strokeStyle = S.zone.markerIds.includes(d.id) ? '#00e5ff' : '#ff4081';
    camCtx.lineWidth = lw(2);
    camCtx.beginPath();
    d.corners.forEach(([x, y], i) => (i ? camCtx.lineTo(x, y) : camCtx.moveTo(x, y)));
    camCtx.closePath();
    camCtx.stroke();
    camCtx.fillStyle = camCtx.strokeStyle;
    camCtx.font = `bold ${lw(13)}px sans-serif`;
    camCtx.fillText(`#${d.id}`, d.corners[0][0], d.corners[0][1] - lw(4));
  }
  // 탭 모드 지정 중
  if (tapSetup || (S.zone.mode === 'tap' && S.zone.tapPoints)) {
    const pts = tapSetup ? tapSetup.pts : S.zone.tapPoints;
    pts.forEach(([x, y], i) => {
      camCtx.strokeStyle = '#ffeb3b'; camCtx.lineWidth = lw(2);
      camCtx.beginPath(); camCtx.arc(x, y, lw(10), 0, 7); camCtx.stroke();
      camCtx.beginPath(); camCtx.moveTo(x - lw(16), y); camCtx.lineTo(x + lw(16), y); camCtx.moveTo(x, y - lw(16)); camCtx.lineTo(x, y + lw(16)); camCtx.stroke();
      camCtx.fillStyle = '#ffeb3b'; camCtx.font = `bold ${lw(16)}px sans-serif`;
      camCtx.fillText(String(i + 1), x + lw(12), y - lw(12));
    });
  }
  if (!ref.ok) return;
  const gz = S.zone.groundZ || 0;
  const P = (x, y, z = gz) => project(ref.pose, ref.cam, [x, y, z]);
  // 구역 외곽
  camCtx.strokeStyle = 'rgba(10,132,255,0.9)';
  camCtx.lineWidth = lw(2);
  camCtx.beginPath();
  S.zone.corners.forEach((c, i) => { const q = P(c.x, c.y); i ? camCtx.lineTo(q[0], q[1]) : camCtx.moveTo(q[0], q[1]); });
  camCtx.closePath();
  camCtx.stroke();
  // 천공점
  const tol = S.tolerance.positionMM;
  const ring = (x, y, r, color, width) => {
    camCtx.strokeStyle = color; camCtx.lineWidth = width;
    camCtx.beginPath();
    for (let a = 0; a <= 48; a++) {
      const t = (a / 48) * Math.PI * 2;
      const q = P(x + r * Math.cos(t), y + r * Math.sin(t));
      a ? camCtx.lineTo(q[0], q[1]) : camCtx.moveTo(q[0], q[1]);
    }
    camCtx.stroke();
  };
  for (const h of S.holes) {
    const [hx, hy] = act(h);
    const q = P(hx, hy);
    if (q[2] <= 0) continue;
    const cur = h.id === S.currentId;
    if (h.done) {
      camCtx.fillStyle = 'rgba(46,157,58,0.85)';
      camCtx.beginPath(); camCtx.arc(q[0], q[1], lw(9), 0, 7); camCtx.fill();
      camCtx.fillStyle = '#fff'; camCtx.font = `bold ${lw(12)}px sans-serif`; camCtx.textAlign = 'center'; camCtx.textBaseline = 'middle';
      camCtx.fillText('✓', q[0], q[1]);
    } else if (cur) {
      ring(hx, hy, S.tolerance.nearMM, '#f39c00', lw(2));
      ring(hx, hy, tol, '#00e676', lw(2.5));
      const a = P(hx - 150, hy), b = P(hx + 150, hy), c = P(hx, hy - 150), d = P(hx, hy + 150);
      camCtx.strokeStyle = '#ffeb3b'; camCtx.lineWidth = lw(2);
      camCtx.beginPath(); camCtx.moveTo(a[0], a[1]); camCtx.lineTo(b[0], b[1]); camCtx.moveTo(c[0], c[1]); camCtx.lineTo(d[0], d[1]); camCtx.stroke();
    } else {
      camCtx.strokeStyle = '#fff'; camCtx.lineWidth = lw(2);
      camCtx.beginPath(); camCtx.arc(q[0], q[1], lw(6), 0, 7); camCtx.stroke();
    }
    camCtx.textAlign = 'left'; camCtx.textBaseline = 'alphabetic';
    camCtx.fillStyle = cur ? '#ffeb3b' : h.done ? '#7ddc8b' : '#fff';
    camCtx.font = `bold ${lw(cur ? 15 : 12)}px sans-serif`;
    camCtx.fillText(h.name, q[0] + lw(10), q[1] - lw(10));
  }
  // 로드 축 + 현재 천공점 + 오차 화살표
  if (rod && rod.ok && meas) {
    const col = ST_COLOR[sig.state];
    const c0 = P(meas.x, meas.y);
    const top = project(ref.pose, ref.cam, [rod.collar[0] + rod.up[0] * 2000, rod.collar[1] + rod.up[1] * 2000, gz + rod.up[2] * 2000]);
    camCtx.strokeStyle = col; camCtx.lineWidth = lw(3);
    camCtx.beginPath(); camCtx.moveTo(c0[0], c0[1]); camCtx.lineTo(top[0], top[1]); camCtx.stroke();
    const hole = currentHole();
    if (hole && !hole.done) {
      const t = P(...act(hole));
      arrow(camCtx, c0, t, col, lw(3));
    }
    camCtx.fillStyle = col;
    camCtx.beginPath(); camCtx.arc(c0[0], c0[1], lw(7), 0, 7); camCtx.fill();
    camCtx.strokeStyle = '#fff'; camCtx.lineWidth = lw(1.5); camCtx.stroke();
  }
  drawZoom(ref, meas);
}

function arrow(ctx, a, b, col, w) {
  const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
  if (L < 2) return;
  ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = w;
  ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
  const ux = dx / L, uy = dy / L, hl = Math.min(L * 0.4, w * 6);
  ctx.beginPath();
  ctx.moveTo(b[0], b[1]);
  ctx.lineTo(b[0] - ux * hl - uy * hl * 0.5, b[1] - uy * hl + ux * hl * 0.5);
  ctx.lineTo(b[0] - ux * hl + uy * hl * 0.5, b[1] - uy * hl - ux * hl * 0.5);
  ctx.closePath(); ctx.fill();
}

/** 목표 주변 확대 화면 (핀포인트 확인용): 원본 영상 + 목표 십자/허용원 + 현재 천공점 */
function drawZoom(ref, meas) {
  const z = $('#zoom');
  const hole0 = currentHole();
  const hole = hole0 && actualOf(corr, hole0);
  if (!hole || hole.done) { z.classList.add('hidden'); return; }
  z.classList.remove('hidden');
  const size = z.width = z.height = 300;
  const zc = z.getContext('2d');
  const gz = S.zone.groundZ || 0;
  const span = Math.max(S.tolerance.nearMM * 2, meas ? Math.min(400, Math.hypot(hole.x - meas.x, hole.y - meas.y) * 1.3) : 0);
  const t = project(ref.pose, ref.cam, [hole.x, hole.y, gz]);
  const e = project(ref.pose, ref.cam, [hole.x + span, hole.y, gz]);
  const half = Math.max(16, Math.hypot(e[0] - t[0], e[1] - t[1]));
  const k = size / (2 * half);
  const toZ = (q) => [(q[0] - t[0]) * k + size / 2, (q[1] - t[1]) * k + size / 2];
  zc.fillStyle = '#000'; zc.fillRect(0, 0, size, size);
  zc.imageSmoothingEnabled = true;
  zc.drawImage(procCanvas, t[0] - half, t[1] - half, half * 2, half * 2, 0, 0, size, size);
  const ringZ = (r, col) => {
    zc.strokeStyle = col; zc.lineWidth = 2; zc.beginPath();
    for (let a = 0; a <= 40; a++) { const th = a / 40 * Math.PI * 2; const q = toZ(project(ref.pose, ref.cam, [hole.x + r * Math.cos(th), hole.y + r * Math.sin(th), gz])); a ? zc.lineTo(q[0], q[1]) : zc.moveTo(q[0], q[1]); }
    zc.stroke();
  };
  ringZ(S.tolerance.positionMM, '#00e676');
  zc.strokeStyle = '#ffeb3b'; zc.lineWidth = 1;
  zc.beginPath(); zc.moveTo(size / 2, 0); zc.lineTo(size / 2, size); zc.moveTo(0, size / 2); zc.lineTo(size, size / 2); zc.stroke();
  if (meas) {
    const c = toZ(project(ref.pose, ref.cam, [meas.x, meas.y, gz]));
    zc.strokeStyle = ST_COLOR[last.sig?.state] || '#f00'; zc.lineWidth = 3;
    zc.beginPath(); zc.arc(c[0], c[1], 7, 0, 7); zc.moveTo(c[0] - 14, c[1]); zc.lineTo(c[0] + 14, c[1]); zc.moveTo(c[0], c[1] - 14); zc.lineTo(c[0], c[1] + 14); zc.stroke();
  }
  zc.fillStyle = '#fff'; zc.font = 'bold 18px sans-serif';
  zc.fillText(`확대 ±${Math.round(span)}mm`, 8, size - 10);
}

// ====================== 신호 표시 ======================
function arrowAngle(sig) {
  // 화면 위쪽 = 전진. 시계방향 회전각
  return (Math.atan2(sig.dx, sig.dy) * 180) / Math.PI;
}

function renderSignal(sig, ref, rod, meas) {
  const col = ST_COLOR[sig.state];
  $('#signal').style.background = col;
  const moving = sig.state === ST.FAR || sig.state === ST.NEAR;
  $('#sigArrow').style.display = moving ? 'block' : 'none';
  $('#sigStop').style.display = moving ? 'none' : 'flex';
  $('#sigStop').textContent = sig.state === ST.DONE ? '✓' : sig.state === ST.TILT ? '⟂' : sig.state === ST.WEAK ? '?' : '■';
  if (moving) $('#sigArrow').style.transform = `rotate(${arrowAngle(sig)}deg)`;
  $('#sigL1').textContent = sig.lines[0] || '';
  $('#sigL2').textContent = sig.lines[1] || '';
  $('#sigL3').textContent = sig.lines[2] || '';
  const prog = sig.state === ST.OK ? sig.stable / S.tolerance.stableFrames : sig.state === ST.LOCKED ? 1 : 0;
  $('#lockBar div').style.width = `${Math.min(100, prog * 100)}%`;
  const hole = currentHole();
  const done = S.holes.filter((h) => h.done).length;
  $('#holeName').textContent = hole ? `${hole.name}  (${done}/${S.holes.length})` : '천공점 없음';

  let nums = '';
  if (sig.dist !== undefined) {
    nums += `<b>${fmtMM(sig.dist)}</b> 남음<br>좌우 ${sig.dx >= 0 ? '+' : ''}${sig.dx.toFixed(1)} mm<br>전후 ${sig.dy >= 0 ? '+' : ''}${sig.dy.toFixed(1)} mm<br>`;
    nums += `기울기 ${meas.tx.toFixed(2)}° / ${meas.ty.toFixed(2)}°<br>`;
  }
  if (rod && rod.ok) nums += `<span style="color:#aaa">추정정밀도 ±${(isFinite(rod.sigma) ? rod.sigma : 0).toFixed(1)}mm</span>`;
  $('#numbers').innerHTML = nums;

  const fTxt = S.camera.f ? `f=${S.camera.f.toFixed(0)}` : S.zone.mode === 'markers' ? `초점 보정 ${S.camera.fSamples.length}/40` : 'f 자동';
  const refTxt = ref.ok ? `구역 OK ${ref.rms.toFixed(2)}px` : ref.reason;
  const rodTxt = rod ? (rod.ok ? `로드 ${rod.n}개 ${rod.rms.toFixed(2)}px` : rod.reason) : '';
  $('#status').textContent = `${refTxt} · ${rodTxt} · ${fTxt} · ${fps.toFixed(0)}fps`;

  drawRadar(sig);
  if (boardOn) renderBoard(sig);
  $('#retapBtn').classList.toggle('hidden', S.zone.mode !== 'tap');
  updateTapHint();
}

function drawRadar(sig) {
  const c = $('#radar'), ctx = c.getContext('2d');
  const W = c.width, R = W / 2 - 22, cx = W / 2, cy = W / 2;
  ctx.clearRect(0, 0, W, W);
  const tol = S.tolerance.positionMM, maxr = 3000;
  const rr = (d) => (d <= tol ? R * 0.25 * d / tol : R * Math.min(1, 0.25 + 0.75 * Math.log(d / tol) / Math.log(maxr / tol)));
  ctx.lineWidth = 2;
  [[tol, '#2ecc71'], [S.tolerance.nearMM, '#f39c00'], [100, '#555'], [1000, '#444']].forEach(([d, col]) => {
    ctx.strokeStyle = col; ctx.beginPath(); ctx.arc(cx, cy, rr(d), 0, 7); ctx.stroke();
  });
  ctx.strokeStyle = '#444'; ctx.beginPath(); ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy); ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R); ctx.stroke();
  ctx.fillStyle = '#ccc'; ctx.font = 'bold 20px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(S.labels.fwd, cx, 11); ctx.fillText(S.labels.back, cx, W - 11);
  ctx.fillText(S.labels.left[0], 10, cy); ctx.fillText(S.labels.right[0], W - 10, cy);
  if (sig.dist === undefined) return;
  const r = rr(sig.dist), ux = sig.dist ? -sig.dx / sig.dist : 0, uy = sig.dist ? -sig.dy / sig.dist : 0;
  const p = [cx + ux * r, cy - uy * r];
  if (sig.dist > tol) arrow(ctx, p, [cx, cy], ST_COLOR[sig.state], 5);
  ctx.fillStyle = ST_COLOR[sig.state];
  ctx.beginPath(); ctx.arc(p[0], p[1], 12, 0, 7); ctx.fill();
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke();
  ctx.strokeStyle = '#fff'; ctx.beginPath(); ctx.moveTo(cx - 12, cy); ctx.lineTo(cx + 12, cy); ctx.moveTo(cx, cy - 12); ctx.lineTo(cx, cy + 12); ctx.stroke();
}

function renderBoard(sig) {
  const b = $('#board');
  b.style.background = ST_COLOR[sig.state];
  const moving = sig.state === ST.FAR || sig.state === ST.NEAR;
  $('#boardArrow').style.display = moving ? 'block' : 'none';
  $('#boardStop').style.display = moving ? 'none' : 'block';
  $('#boardStop').textContent = sig.state === ST.LOCKED ? '확정' : sig.state === ST.DONE ? '완료' : sig.state === ST.TILT ? '기울기' : sig.state === ST.WEAK ? '확인불가' : '정지';
  if (moving) $('#boardArrow').style.transform = `rotate(${arrowAngle(sig)}deg)`;
  $('#boardL1').textContent = moving ? fmtMM(sig.dist) : sig.lines[0];
  $('#boardL2').textContent = sig.lines.slice(1).join('  /  ');
  const h = currentHole();
  $('#boardHole').textContent = h ? `목표 ${h.name}` : '';
}

// ====================== 음성 ======================
let lastSpeak = 0;
function speak(text, force = false) {
  if (!S.voice || !text || !window.speechSynthesis) return;
  const now = performance.now();
  if (!force && now - lastSpeak < 2500) return;
  lastSpeak = now;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'ko-KR';
  u.rate = 1.1;
  speechSynthesis.speak(u);
}

// ====================== 천공점 완료/선택 ======================
function markDone(hole, done = true) {
  hole.done = done;
  if (done) {
    hole.doneAt = new Date().toISOString();
    const m = last.meas;
    const [ax, ay] = act(hole);
    if (m && hole.id === S.currentId) {
      hole.meas = { x: +m.x.toFixed(1), y: +m.y.toFixed(1), err: +Math.hypot(ax - m.x, ay - m.y).toFixed(1), tx: +m.tx.toFixed(2), ty: +m.ty.toFixed(2) };
    }
    S.log.push({ time: hole.doneAt, name: hole.name, x: hole.x, y: hole.y, ax: +ax.toFixed(1), ay: +ay.toFixed(1), ...(hole.meas ? { mx: hole.meas.x, my: hole.meas.y, err: hole.meas.err, tx: hole.meas.tx, ty: hole.meas.ty } : {}), state: last.sig?.state || '' });
    // 다음 목표: 가장 가까운 미완료 점
    if (hole.id === S.currentId) {
      let best = null, bd = Infinity;
      for (const h of S.holes) if (!h.done) { const d = Math.hypot(h.x - hole.x, h.y - hole.y); if (d < bd) { bd = d; best = h; } }
      S.currentId = best ? best.id : S.currentId;
    }
    speak(`${hole.name} 완료`, true);
  } else {
    delete hole.doneAt; delete hole.meas;
  }
  guide.reset(); filt.reset();
  persist();
  refreshAll();
}

function setCurrent(hole) {
  S.currentId = hole.id;
  guide.reset();
  persist();
  refreshAll();
  speak(`목표 ${hole.name}`, true);
}

function stepHole(dir) {
  if (!S.holes.length) return;
  const list = S.holes.filter((h) => !h.done);
  const arr = list.length ? list : S.holes;
  let i = arr.findIndex((h) => h.id === S.currentId);
  i = (i + dir + arr.length) % arr.length;
  setCurrent(arr[i]);
}

function holeSheet(hole) {
  const cur = hole.id === S.currentId;
  const [hax, hay] = act(hole);
  sheet(`${hole.name}  도면 (${hole.x}, ${hole.y})${corr.measured ? ` → 실측 (${hax.toFixed(1)}, ${hay.toFixed(1)})` : ''}`, `
    <div class="actions">
      ${cur ? '' : '<button data-a="target" class="primary">이 점을 목표로</button>'}
      <button data-a="done">${hole.done ? '완료 취소' : '완료 표시 ✓'}</button>
      <button data-a="edit">좌표·이름 수정</button>
      <button data-a="del" class="danger">삭제</button>
      <button data-a="close">닫기</button>
    </div>${hole.meas ? `<p class="note">기록: 실제 (${hole.meas.x}, ${hole.meas.y}) 오차 ${hole.meas.err}mm</p>` : ''}`, {
    target: () => { setCurrent(hole); closeSheet(); },
    done: () => { markDone(hole, !hole.done); closeSheet(); },
    edit: () => editHole(hole),
    del: () => { if (confirm(`${hole.name} 삭제?`)) { S.holes = S.holes.filter((h) => h !== hole); ensureCurrent(); persist(); refreshAll(); closeSheet(); } },
    close: closeSheet,
  });
}

function editHole(hole) {
  sheet(`${hole.name} 수정`, `
    <label>이름 <input id="eName" value="${esc(hole.name)}"></label>
    <label>X (mm) <input id="eX" type="number" step="0.1" value="${hole.x}"></label>
    <label>Y (mm) <input id="eY" type="number" step="0.1" value="${hole.y}"></label>
    <div class="actions" style="margin-top:10px"><button data-a="ok" class="primary">저장</button><button data-a="close">취소</button></div>`, {
    ok: () => { hole.name = $('#eName').value || hole.name; hole.x = +$('#eX').value; hole.y = +$('#eY').value; persist(); refreshAll(); closeSheet(); },
    close: closeSheet,
  });
}

// 카메라 화면 터치: 탭 모드 모서리 지정 / 천공점 선택
const camPt = (e) => { const r = cam.getBoundingClientRect(); return [(e.clientX - r.left) * cam.width / r.width, (e.clientY - r.top) * cam.height / r.height]; };
cam.addEventListener('pointerdown', (e) => { if (tapSetup) { cam.setPointerCapture(e.pointerId); showLoupe(e); } });
cam.addEventListener('pointermove', (e) => { if (tapSetup && e.buttons) showLoupe(e); });
cam.addEventListener('pointerup', (e) => {
  const [x, y] = camPt(e);
  if (tapSetup) {
    $('#loupe').classList.add('hidden');
    const pt = loupePoint(e);
    tapSetup.pts.push(pt);
    if (tapSetup.pts.length === 4) {
      S.zone.tapPoints = tapSetup.pts;
      tapSetup = null;
      Object.keys(refCache).forEach((k) => delete refCache[k]);
      persist();
      speak('모서리 지정 완료', true);
    }
    updateTapHint();
    return;
  }
  const ref = last.ref;
  if (!ref || !ref.ok) return;
  const k = cam.width / cam.getBoundingClientRect().width;
  let best = null, bd = 40 * k;
  for (const h of S.holes) {
    const q = project(ref.pose, ref.cam, [...act(h), S.zone.groundZ || 0]);
    const d = Math.hypot(q[0] - x, q[1] - y);
    if (d < bd) { bd = d; best = h; }
  }
  if (best) holeSheet(best);
  else {
    const g = imageToGround(ref, x, y, S.zone.groundZ || 0);
    const gd = g && corr.inv(g[0], g[1]);
    if (g) sheet('이 위치', `<p>실측 (${g[0].toFixed(0)}, ${g[1].toFixed(0)}) mm · 도면 (${gd[0].toFixed(0)}, ${gd[1].toFixed(0)}) mm</p>
      <div class="actions"><button data-a="add" class="primary">여기에 천공점 추가</button><button data-a="close">닫기</button></div>`, {
      add: () => { const h = { id: newId(), name: `P${S.holes.length + 1}`, x: Math.round(gd[0]), y: Math.round(gd[1]), done: false }; S.holes.push(h); ensureCurrent(); persist(); refreshAll(); closeSheet(); },
      close: closeSheet,
    });
  }
});

// 돋보기: 손가락 위쪽에 확대 표시, 손가락 끝보다 위의 점을 찍도록(가림 방지)
const LOUPE_OFFSET = 70; // CSS px
function loupePoint(e) {
  const r = cam.getBoundingClientRect();
  return [(e.clientX - r.left) * cam.width / r.width, (e.clientY - LOUPE_OFFSET - r.top) * cam.height / r.height];
}
function showLoupe(e) {
  const l = $('#loupe'), st = $('#stage').getBoundingClientRect();
  l.classList.remove('hidden');
  l.width = l.height = 300;
  const [x, y] = loupePoint(e);
  l.style.left = `${e.clientX - st.left - 75}px`;
  l.style.top = `${e.clientY - st.top - LOUPE_OFFSET - 170}px`;
  const c = l.getContext('2d');
  const half = 24 * cam.width / cam.getBoundingClientRect().width;
  c.imageSmoothingEnabled = false;
  c.drawImage(cam, x - half, y - half, half * 2, half * 2, 0, 0, 300, 300);
  c.strokeStyle = '#ff1744'; c.lineWidth = 2;
  c.beginPath(); c.moveTo(150, 0); c.lineTo(150, 300); c.moveTo(0, 150); c.lineTo(300, 150); c.stroke();
}
function updateTapHint() {
  const hint = $('#hint');
  if (tapSetup) {
    const c = S.zone.corners[tapSetup.pts.length];
    hint.textContent = `구역 모서리 ${tapSetup.pts.length + 1}번 (실측 ${c.x}, ${c.y}) 을 터치하세요 — 손가락 위 돋보기 중심이 찍힙니다`;
    hint.classList.remove('hidden');
  } else if (S.zone.mode === 'tap' && !S.zone.tapPoints) {
    tapSetup = { pts: [] };
    updateTapHint();
  } else hint.classList.add('hidden');
}

// ====================== 시트(팝업) ======================
function sheet(title, html, actions = {}) {
  const s = $('#sheet');
  s.innerHTML = `<h3>${esc(title)}</h3>${html}`;
  s.classList.remove('hidden'); $('#sheetBg').classList.remove('hidden');
  s.querySelectorAll('[data-a]').forEach((b) => b.addEventListener('click', () => actions[b.dataset.a]?.()));
}
function closeSheet() { $('#sheet').classList.add('hidden'); $('#sheetBg').classList.add('hidden'); }
$('#sheetBg').addEventListener('click', closeSheet);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ====================== 도면 화면 ======================
const plan = new PlanEditor($('#plan'), $('#planHint'), {
  getState: () => S,
  getCorr: () => corr,
  onTapHole: (h) => holeSheet(h),
  onAdd: (x, y) => {
    S.holes.push({ id: newId(), name: nextName(), x, y, done: false });
    ensureCurrent(); persist(); refreshAll();
  },
  onChange: (patch) => { Object.assign(S, patch); persist(); refreshAll(); },
});
function nextName() {
  let n = S.holes.length + 1;
  const names = new Set(S.holes.map((h) => h.name));
  while (names.has(`H${n}`)) n++;
  return `H${n}`;
}
document.querySelectorAll('#planMode button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('#planMode button').forEach((x) => x.classList.toggle('on', x === b));
  plan.setMode(b.dataset.mode);
}));
$('#fitBtn').addEventListener('click', () => plan.fit());
$('#drawingBtn').addEventListener('click', () => {
  sheet('도면 이미지', `<p class="note">도면 사진/캡처(PDF는 화면 캡처)를 불러온 뒤, 이미지 위에서 구역 모서리 1→4번 위치를 차례로 터치하면 도면이 구역에 맞게 펴져서 배경으로 깔립니다.</p>
    <div class="actions"><button data-a="pick" class="primary">이미지 선택</button>${S.drawing ? '<button data-a="realign">모서리 다시 맞추기</button><button data-a="remove" class="danger">도면 제거</button>' : ''}<button data-a="close">닫기</button></div>`, {
    pick: () => { closeSheet(); $('#drawingFile').click(); },
    realign: async () => { closeSheet(); const r = await fetch(S.drawing.dataUrl); const blob = await r.blob(); plan.loadDrawingFile(blob); },
    remove: () => { S.drawing = null; plan.restoreDrawing(null); persist(); closeSheet(); },
    close: closeSheet,
  });
});
$('#drawingFile').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) plan.loadDrawingFile(f); e.target.value = ''; });
$('#gridBtn').addEventListener('click', () => {
  sheet('격자 패턴 생성', `
    <label>가로 개수 <input id="gC" type="number" value="4"></label>
    <label>세로 개수 <input id="gR" type="number" value="3"></label>
    <label>이름 접두어 <input id="gP" value="H"></label>
    <p class="note">구역 안을 균등 분할해 각 칸의 중앙에 천공점을 만듭니다.</p>
    <div class="actions"><button data-a="add" class="primary">추가</button><button data-a="rep" class="danger">기존 점 지우고 생성</button><button data-a="close">취소</button></div>`, {
    add: () => gen(false), rep: () => gen(true), close: closeSheet,
  });
  const gen = (replace) => {
    const pts = gridHoles(S.zone, +$('#gC').value, +$('#gR').value, $('#gP').value, replace ? 1 : S.holes.length + 1);
    S.holes = replace ? pts : S.holes.concat(pts);
    S.currentId = null; ensureCurrent(); persist(); refreshAll(); closeSheet();
  };
});
$('#csvBtn').addEventListener('click', () => {
  sheet('CSV 가져오기 / 내보내기', `
    <p class="note">한 줄에 하나: <code>이름,X,Y</code> (mm, 도면 좌표). 엑셀에서 복사해 붙여넣어도 됩니다.</p>
    <textarea id="csvText" placeholder="H1,500,500&#10;H2,1500,500"></textarea>
    <div class="actions" style="margin-top:8px"><button data-a="add" class="primary">추가</button><button data-a="rep" class="danger">기존 점 지우고 가져오기</button><button data-a="exp">현재 점 CSV 저장</button><button data-a="close">닫기</button></div>`, {
    add: () => imp(false), rep: () => imp(true),
    exp: () => download('holes.csv', toCSV(S.holes.map((h) => { const [ax, ay] = act(h); return { ...h, ax: +ax.toFixed(1), ay: +ay.toFixed(1), done: h.done ? 1 : 0 }; }), ['name', 'x', 'y', 'ax', 'ay', 'done'])),
    close: closeSheet,
  });
  const imp = (replace) => {
    const pts = parseCSV($('#csvText').value);
    if (!pts.length) return alert('읽을 수 있는 줄이 없습니다 (이름,X,Y)');
    S.holes = replace ? pts : S.holes.concat(pts);
    S.currentId = null; ensureCurrent(); persist(); refreshAll(); closeSheet();
  };
});

// ---------- 구역·보정 ----------
function zoneSheet() {
  const z = S.zone;
  const rows = (arr, key) => arr.map((c, i) => `<span>${i + 1}</span>
    <input data-z="${key}" data-i="${i}" data-k="x" type="number" step="0.1" value="${c.x}">
    <input data-z="${key}" data-i="${i}" data-k="y" type="number" step="0.1" value="${c.y}">`).join('');
  const rep = corr.measured ? `<p class="note">모서리 편차(회전·이동 맞춤 후): ${corr.deviations.map((d, i) => `${i + 1}번 ${d.toFixed(1)}mm`).join(' · ')}<br>
    ${z.method !== 'homography' ? `보정 후 잔차: ${corr.residuals.map((d, i) => `${i + 1}번 ${d.toFixed(1)}mm`).join(' · ')}` : '4점 맞춤: 모서리 잔차 0'}</p>` : '';
  sheet('구역 · 실측 보정', `
    <p class="note">모서리 순서 1→2→3→4 는 구역을 <b>반시계</b>로 한 바퀴 (예: 좌하→우하→우상→좌상).</p>
    <h4>도면(설계) 좌표 (mm)</h4>
    <div class="grid4"><span>#</span><span>X</span><span>Y</span>${rows(z.design, 'design')}</div>
    <label class="row" style="margin-top:12px"><input id="zMeasured" type="checkbox" ${z.measured ? 'checked' : ''}> 현장 실측값 입력 (도면 값을 실측에 맞춰 보정)</label>
    <div id="zActual" class="${z.measured ? '' : 'hidden'}">
      <h4>실측(현장) 좌표 (mm) — 마커가 실제로 놓인 위치</h4>
      <div class="grid4"><span>#</span><span>X</span><span>Y</span>${rows(z.corners, 'corners')}</div>
      <button data-a="tape" type="button" style="margin-top:8px;width:100%">📏 줄자 측정값으로 계산</button>
      <label>보정 방식 <select id="zMethod">${Object.entries(METHODS).map(([k, v]) => `<option value="${k}" ${z.method === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      ${rep}
    </div>
    <div class="actions" style="margin-top:10px"><button data-a="ok" class="primary">적용</button><button data-a="close">취소</button></div>`, {
    tape: () => tapeSheet(),
    ok: () => {
      const before = JSON.stringify(z.corners);
      document.querySelectorAll('#sheet [data-z]').forEach((el) => { z[el.dataset.z][+el.dataset.i][el.dataset.k] = +el.value; });
      z.measured = $('#zMeasured').checked;
      z.method = $('#zMethod').value;
      updateCorr();
      if (JSON.stringify(z.corners) !== before) { z.tapPoints = null; Object.keys(refCache).forEach((k) => delete refCache[k]); }
      guide.reset(); filt.reset(); prevRodState = null;
      persist(); plan.fit(); if (S.drawing) plan.restoreDrawing(S.drawing); refreshAll();
      closeSheet();
      if (corr.measured) {
        const mx = Math.max(...corr.deviations);
        if (mx > 20) alert(`주의: 실측 모서리가 도면과 최대 ${mx.toFixed(0)}mm 다릅니다. 입력값/모서리 순서를 확인하세요.`);
      }
    },
    close: closeSheet,
  });
  $('#zMeasured').addEventListener('change', (e) => $('#zActual').classList.toggle('hidden', !e.target.checked));
}

function tapeSheet() {
  const d = S.zone.design.map((c) => [c.x, c.y]);
  const L = (i, j) => Math.hypot(d[i][0] - d[j][0], d[i][1] - d[j][1]).toFixed(0);
  const f = (id, label, def) => `<label>${label} <input id="${id}" type="number" step="0.5" placeholder="도면 ${def}"></label>`;
  sheet('줄자 측정 → 실측 좌표', `
    <p class="note">모서리 사이 거리를 줄자로 재서 입력하세요 (mm). 빈칸은 도면 값으로 계산합니다.</p>
    ${f('t12', '1↔2 변', L(0, 1))}${f('t23', '2↔3 변', L(1, 2))}${f('t34', '3↔4 변 (검산용)', L(2, 3))}${f('t41', '4↔1 변', L(3, 0))}
    ${f('t13', '1↔3 대각선', L(0, 2))}${f('t24', '2↔4 대각선', L(1, 3))}
    <div class="actions" style="margin-top:10px"><button data-a="calc" class="primary">계산해서 실측 좌표에 넣기</button><button data-a="back">뒤로</button></div>`, {
    calc: () => {
      const v = (id, i, j) => { const x = $(`#${id}`).value; return x === '' ? +L(i, j) : +x; };
      try {
        const r = cornersFromTape({ L12: v('t12', 0, 1), L23: v('t23', 1, 2), L34: v('t34', 2, 3), L41: v('t41', 3, 0), L13: v('t13', 0, 2), L24: v('t24', 1, 3) }, S.zone.design);
        S.zone.corners = r.corners;
        S.zone.measured = true;
        updateCorr();
        persist(); refreshAll();
        zoneSheet();
        alert(`계산 완료. 3↔4 변 검산 차이: ${r.check.toFixed(1)}mm${Math.abs(r.check) > 10 ? '\n(차이가 큽니다. 측정값을 다시 확인하세요)' : ''}`);
      } catch (e) { alert(e.message); }
    },
    back: () => zoneSheet(),
  });
}
$('#zoneBtn').addEventListener('click', zoneSheet);

function renderHoleList() {
  const done = S.holes.filter((h) => h.done).length;
  $('#planSummary').textContent = `천공점 ${S.holes.length}개 · 완료 ${done} · 남음 ${S.holes.length - done}  (점을 터치하면 목표 지정/완료 표시)`;
  const M = corr.measured;
  $('#holeList').innerHTML = `<table><tr><th>✓</th><th>이름</th><th>도면 X</th><th>도면 Y</th>${M ? '<th>보정 X</th><th>보정 Y</th>' : ''}<th>오차</th></tr>${S.holes.map((h) => {
    const [ax, ay] = act(h);
    return `<tr class="${h.done ? 'done' : ''} ${h.id === S.currentId ? 'cur' : ''}" data-id="${h.id}">
      <td><input type="checkbox" ${h.done ? 'checked' : ''} data-done></td>
      <td>${esc(h.name)}</td><td>${h.x}</td><td>${h.y}</td>${M ? `<td class="corr">${ax.toFixed(1)}</td><td class="corr">${ay.toFixed(1)}</td>` : ''}<td>${h.meas ? h.meas.err + 'mm' : ''}</td></tr>`;
  }).join('')}</table>`;
  $('#holeList').querySelectorAll('tr[data-id]').forEach((tr) => {
    const h = holeById(tr.dataset.id);
    tr.querySelector('[data-done]').addEventListener('click', (e) => { e.stopPropagation(); markDone(h, e.target.checked); });
    tr.addEventListener('click', () => holeSheet(h));
  });
}

// ====================== 기록 ======================
function renderLog() {
  $('#logList').innerHTML = S.log.length ? `<table><tr><th>시간</th><th>점</th><th>오차</th><th>기울기</th></tr>${[...S.log].reverse().map((r) => `
    <tr><td>${new Date(r.time).toLocaleString('ko-KR')}</td><td>${esc(r.name)}</td><td>${r.err !== undefined ? r.err + 'mm' : '-'}</td><td>${r.tx !== undefined ? `${r.tx}° / ${r.ty}°` : '-'}</td></tr>`).join('')}</table>` : '<p class="note" style="padding:10px">아직 기록이 없습니다.</p>';
}
$('#exportLog').addEventListener('click', () => download(`천공기록_${new Date().toISOString().slice(0, 10)}.csv`,
  toCSV(S.log, ['time', 'name', 'x', 'y', 'ax', 'ay', 'mx', 'my', 'err', 'tx', 'ty', 'state'])));
$('#clearDone').addEventListener('click', () => {
  if (!confirm('모든 천공점의 완료 표시를 지울까요? (기록은 유지)')) return;
  S.holes.forEach((h) => { h.done = false; delete h.meas; delete h.doneAt; });
  S.currentId = null; ensureCurrent(); persist(); refreshAll();
});

async function download(name, text, type = 'text/csv') {
  const blob = new Blob([text], { type });
  const file = new File([blob], name, { type });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch { /* 취소 */ }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ====================== 설정 ======================
const getPath = (o, p) => p.split('.').reduce((a, k) => a?.[k], o);
const setPath = (o, p, v) => { const ks = p.split('.'); const last = ks.pop(); ks.reduce((a, k) => a[k], o)[last] = v; };
function fillSettings() {
  const f = $('#settingsForm');
  f.querySelectorAll('[name]').forEach((el) => {
    const v = getPath(S, el.name);
    if (el.type === 'checkbox') el.checked = !!v;
    else if (el.name === 'zone.markerIds') el.value = v.join(',');
    else el.value = v ?? '';
  });
  $('#rodInputs').innerHTML = S.rod.markers.map((m, i) => `<div class="rodrow" data-r="${i}">
    <label>번호<input data-k="id" type="number" value="${m.id}"></label>
    <label>크기mm<input data-k="size" type="number" step="0.1" value="${m.size}"></label>
    <label>높이mm<input data-k="height" type="number" step="1" value="${m.height}"></label>
    <label>축거리mm<input data-k="offset" type="number" step="0.5" value="${m.offset}"></label>
    <label>회전°<input data-k="yaw" type="number" step="1" value="${m.yaw || 0}"></label>
    <button type="button" data-del="${i}">✕</button></div>`).join('') +
    '<button type="button" id="addRod">+ 로드 마커 추가</button><p class="note">높이 = 마스트 하단(지면 접촉점)부터 로드 축을 따라 마커 중심 높이까지. 축거리 = 마커 면에서 로드 중심축까지 거리.</p>';
  $('#rodInputs').querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => { S.rod.markers.splice(+b.dataset.del, 1); fillSettings(); }));
  $('#addRod').addEventListener('click', () => { const ids = S.rod.markers.map((m) => m.id); S.rod.markers.push({ id: Math.max(9, ...ids) + 1, size: 100, height: 1800, offset: 45, yaw: 0 }); fillSettings(); });
}
$('#saveSettings').addEventListener('click', () => {
  const f = $('#settingsForm');
  const oldMode = S.zone.mode;
  f.querySelectorAll('[name]').forEach((el) => {
    let v = el.type === 'checkbox' ? el.checked : el.value;
    if (el.name === 'zone.markerIds') v = v.split(/[ ,]+/).filter(Boolean).map(Number);
    else if (el.type === 'number' || el.name === 'camera.width') v = v === '' ? null : +v;
    setPath(S, el.name, v);
  });
  document.querySelectorAll('#rodInputs .rodrow').forEach((row) => {
    const m = S.rod.markers[+row.dataset.r];
    row.querySelectorAll('input').forEach((el) => { m[el.dataset.k] = +el.value; });
  });
  if (S.zone.markerIds.length !== 4) { alert('모서리 마커 번호는 4개여야 합니다'); return; }
  if (S.zone.mode !== oldMode) {
    S.zone.tapPoints = null;
    Object.keys(refCache).forEach((k) => delete refCache[k]);
  }
  if (S.camera.focalMode === 'auto' && !S.camera.f) S.camera.fSamples = [];
  guide.set(S); guide.reset(); filt.reset(); prevRodState = null;
  persist();
  plan.fit();
  if (S.drawing) plan.restoreDrawing(S.drawing);
  refreshAll();
  alert('저장했습니다');
});
$('#resetFocal').addEventListener('click', () => { S.camera.f = null; S.camera.fSamples = []; S.camera.focalMode = 'auto'; persist(); fillSettings(); alert('측정 화면에서 모서리 마커 4개를 비추면 자동으로 다시 추정합니다.'); });
$('#backupBtn').addEventListener('click', () => download(`천공신호수_백업_${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(S, null, 1), 'application/json'));
$('#restoreBtn').addEventListener('click', () => $('#restoreFile').click());
$('#restoreFile').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const obj = JSON.parse(await f.text());
    localStorage.setItem('drill-signalman-v1', JSON.stringify(obj));
    S = load(); guide.set(S); updateCorr();
    fillSettings(); plan.fit(); plan.restoreDrawing(S.drawing); refreshAll();
    alert('복원했습니다');
  } catch (err) { alert(`복원 실패: ${err.message}`); }
});

// ====================== 공통 ======================
function refreshAll() {
  plan.draw();
  renderHoleList();
  renderLog();
  const h = currentHole();
  $('#holeName').textContent = h ? h.name : '천공점 없음';
}

document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('on', x === b));
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${b.dataset.view}`));
  if (b.dataset.view === 'plan') { plan.resize(); }
  if (b.dataset.view === 'settings') fillSettings();
}));

$('#startBtn').addEventListener('click', startCamera);
$('#planOnlyBtn').addEventListener('click', () => { $('#start').classList.add('hidden'); document.querySelector('#tabs [data-view=plan]').click(); });
$('#prevHole').addEventListener('click', () => stepHole(-1));
$('#nextHole').addEventListener('click', () => stepHole(1));
$('#doneBtn').addEventListener('click', () => {
  const h = currentHole();
  if (!h) return;
  const st = last.sig?.state;
  if (st !== ST.LOCKED && st !== ST.OK && !confirm(`아직 위치가 확정되지 않았습니다 (${last.sig?.lines?.[0] || '-'}).\n그래도 ${h.name} 을 완료로 표시할까요?`)) return;
  markDone(h, true);
});
$('#voiceBtn').addEventListener('click', () => { S.voice = !S.voice; $('#voiceBtn').textContent = S.voice ? '🔊' : '🔇'; persist(); if (S.voice) speak('음성 안내 켬', true); });
$('#voiceBtn').textContent = S.voice ? '🔊' : '🔇';
$('#retapBtn').addEventListener('click', () => { tapSetup = { pts: [] }; S.zone.tapPoints = null; updateTapHint(); });
$('#boardBtn').addEventListener('click', async () => {
  boardOn = true;
  $('#board').classList.remove('hidden');
  try { await document.documentElement.requestFullscreen?.(); } catch { /* iOS 미지원 */ }
});
let lastBoardTap = 0;
$('#board').addEventListener('click', () => {
  const now = performance.now();
  if (now - lastBoardTap < 400) { boardOn = false; $('#board').classList.add('hidden'); document.exitFullscreen?.().catch(() => {}); }
  lastBoardTap = now;
});

if (S.drawing) plan.restoreDrawing(S.drawing);
refreshAll();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
if (new URLSearchParams(location.search).has('autostart')) startCamera();
