// 설정·도면·기록 저장 (iPhone 내부 localStorage)
const KEY = 'drill-signalman-v1';

export const DEFAULTS = {
  zone: {
    mode: 'markers',              // 'markers' = 모서리에 마커 / 'tap' = 화면에서 4점 터치
    design: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }],  // 도면(설계) 값
    corners: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }], // 실측 값 (마커 위치)
    measured: false,              // 실측값 입력 여부 (false 면 corners = design)
    method: 'homography',         // 보정 방식: homography | affine | similarity
    markerIds: [0, 1, 2, 3],
    markerSize: 150,              // 인쇄된 마커 검은 테두리 한 변(mm)
    tapPoints: null,
    groundZ: 0,
  },
  rod: {
    markers: [
      { id: 10, size: 100, height: 700, offset: 45, yaw: 0 },
      { id: 11, size: 100, height: 1250, offset: 45, yaw: 0 },
    ],
  },
  camera: { width: 1920, height: 1080, focalMode: 'auto', f: null, fSamples: [] },
  tolerance: { positionMM: 5, nearMM: 30, tiltDeg: 0.5, checkTilt: true, stableFrames: 12 },
  headingDeg: 0,
  labels: { right: '우측', left: '좌측', fwd: '전진', back: '후진' },
  voice: true,
  holes: [],
  currentId: null,
  drawing: null,                  // {dataUrl, imgCorners:[[u,v]*4]}
  log: [],
};

const clone = (o) => JSON.parse(JSON.stringify(o));

function merge(base, over) {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return over === undefined ? base : over;
  const out = { ...base };
  for (const k of Object.keys(over || {})) out[k] = k in base ? merge(base[k], over[k]) : over[k];
  return out;
}

export function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const st = merge(clone(DEFAULTS), JSON.parse(raw));
      const old = JSON.parse(raw).zone || {};
      if (!old.design && old.corners) st.zone.design = clone(old.corners); // 이전 버전 호환
      return st;
    }
  } catch (e) { console.warn(e); }
  const s = clone(DEFAULTS);
  s.holes = gridHoles(s.zone, 3, 2, 'H');
  return s;
}

export function save(state) {
  try { localStorage.setItem(KEY, JSON.stringify(state)); }
  catch (e) {
    // 도면 이미지가 너무 크면 저장 공간 초과 가능
    alert('저장 공간이 부족합니다. 도면 이미지를 더 작은 것으로 바꿔 주세요.');
  }
}

let seq = Date.now() % 100000;
export const newId = () => `h${(seq++).toString(36)}`;

export function zoneBounds(zone) {
  const C = zone.design || zone.corners;
  const xs = C.map((c) => c.x), ys = C.map((c) => c.y);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}

/** 구역 안쪽 격자 패턴 (여백 = 간격의 절반) */
export function gridHoles(zone, cols, rows, prefix = 'H', start = 1) {
  const b = zoneBounds(zone);
  const sx = (b.x1 - b.x0) / cols, sy = (b.y1 - b.y0) / rows;
  const out = [];
  let k = start;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    out.push({ id: newId(), name: `${prefix}${k++}`, x: Math.round(b.x0 + sx * (c + 0.5)), y: Math.round(b.y0 + sy * (r + 0.5)), done: false });
  }
  return out;
}

export function parseCSV(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const cells = line.split(/[,\t;]/).map((c) => c.trim());
    if (cells.length < 2) continue;
    let name, x, y;
    if (cells.length >= 3 && isNaN(+cells[0])) [name, x, y] = cells;
    else [x, y, name] = cells;
    if (isNaN(+x) || isNaN(+y) || x === '' || y === '') continue;
    out.push({ id: newId(), name: name || `H${out.length + 1}`, x: +x, y: +y, done: false });
  }
  return out;
}

export function toCSV(rows, cols) {
  const esc = (v) => (v === undefined || v === null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  return '﻿' + [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n');
}
