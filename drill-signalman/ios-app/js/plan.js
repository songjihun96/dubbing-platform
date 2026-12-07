// 도면 편집기: 구역(모서리 4점) + 도면 이미지 배경 + 천공점 추가/선택/완료 표시
import { homography, applyH } from './geometry.js';
import { zoneBounds } from './store.js';

export class PlanEditor {
  constructor(canvas, hintEl, { getState, getCorr, onTapHole, onAdd, onChange }) {
    Object.assign(this, { canvas, hintEl, getState, getCorr, onTapHole, onAdd, onChange });
    this.ctx = canvas.getContext('2d');
    this.mode = 'select';
    this.view = null;          // {s: px/mm, ox, oy} 화면 = (x*s+ox, -y*s+oy)
    this.bg = null;            // {canvas, x0, y0, x1, y1} 도면 이미지(구역 좌표로 펴진 것)
    this.align = null;         // 도면 이미지 정렬 중 {img, pts:[]}
    this.pointers = new Map();
    this._bind();
    new ResizeObserver(() => this.resize()).observe(canvas);
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.round(r.width * dpr));
    this.canvas.height = Math.max(1, Math.round(r.height * dpr));
    this.dpr = dpr;
    if (!this.view || !(this.view.s > 0) || this.autoFit) this.fit();
    this.draw();
  }

  fit() {
    const b = zoneBounds(this.getState().zone);
    const W = this.canvas.width, H = this.canvas.height, pad = 70 * (this.dpr || 1);
    const s = Math.min((W - 2 * pad) / Math.max(1, b.x1 - b.x0), (H - 2 * pad) / Math.max(1, b.y1 - b.y0));
    if (!(s > 0) || W < 50) { this.view = null; return; }
    this.view = { s, ox: W / 2 - s * (b.x0 + b.x1) / 2, oy: H / 2 + s * (b.y0 + b.y1) / 2 };
    this.autoFit = true;
    this.draw();
  }

  toScreen(x, y) { const v = this.view; return [x * v.s + v.ox, -y * v.s + v.oy]; }
  toWorld(px, py) { const v = this.view; return [(px - v.ox) / v.s, -(py - v.oy) / v.s]; }

  setMode(m) { this.mode = m; this.draw(); }

  // ---------- 도면 이미지 ----------
  async loadDrawingFile(file) {
    const url = await shrinkImage(file, 1600);
    const img = await loadImg(url);
    this.align = { img, url, pts: [] };
    this._hint('도면 이미지에서 구역 모서리 1번 위치를 터치하세요');
    this.draw();
  }

  async restoreDrawing(drawing) {
    if (!drawing) { this.bg = null; this.draw(); return; }
    const img = await loadImg(drawing.dataUrl);
    this.bg = warpDrawing(img, drawing.imgCorners, this.getState().zone);
    this.draw();
  }

  _alignTap(px, py) {
    const a = this.align;
    const { ix, iy, sc } = this._alignLayout();
    const u = (px - ix) / sc, v = (py - iy) / sc;
    if (u < 0 || v < 0 || u > a.img.width || v > a.img.height) return;
    a.pts.push([u, v]);
    if (a.pts.length < 4) {
      this._hint(`도면 이미지에서 구역 모서리 ${a.pts.length + 1}번 위치를 터치하세요`);
    } else {
      const drawing = { dataUrl: a.url, imgCorners: a.pts };
      this.bg = warpDrawing(a.img, a.pts, this.getState().zone);
      this.align = null;
      this._hint(null);
      this.onChange({ drawing });
    }
    this.draw();
  }

  _alignLayout() {
    const a = this.align, W = this.canvas.width, H = this.canvas.height;
    const sc = Math.min(W / a.img.width, H / a.img.height);
    return { sc, ix: (W - a.img.width * sc) / 2, iy: (H - a.img.height * sc) / 2 };
  }

  _hint(t) { this.hintEl.textContent = t || ''; this.hintEl.classList.toggle('hidden', !t); }

  // ---------- 입력 ----------
  _bind() {
    const c = this.canvas;
    let start = null, moved = false, pinch = null;
    const pos = (e) => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) * this.dpr, (e.clientY - r.top) * this.dpr]; };
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, pos(e));
      if (this.pointers.size === 1) { start = pos(e); moved = false; }
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), m: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], v: { ...this.view } };
      }
    });
    c.addEventListener('pointermove', (e) => {
      if (!this.pointers.has(e.pointerId)) return;
      const p = pos(e), prev = this.pointers.get(e.pointerId);
      this.pointers.set(e.pointerId, p);
      if (this.align) return;
      if (this.pointers.size === 2 && pinch) {
        const [a, b] = [...this.pointers.values()];
        const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
        const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        const k = d / pinch.d;
        const v = pinch.v;
        this.view = { s: v.s * k, ox: m[0] - (pinch.m[0] - v.ox) * k, oy: m[1] - (pinch.m[1] - v.oy) * k };
        moved = true;
        this.autoFit = false;
        this.draw();
      } else if (this.pointers.size === 1) {
        if (Math.hypot(p[0] - start[0], p[1] - start[1]) > 8 * this.dpr) moved = true;
        if (moved) { this.autoFit = false; this.view.ox += p[0] - prev[0]; this.view.oy += p[1] - prev[1]; this.draw(); }
      }
    });
    const up = (e) => {
      const wasSingle = this.pointers.size === 1;
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) pinch = null;
      if (wasSingle && !moved && e.type === 'pointerup') this._tap(...pos(e));
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const [px, py] = pos(e);
      const k = Math.exp(-e.deltaY * 0.0015);
      const v = this.view;
      this.autoFit = false;
      this.view = { s: v.s * k, ox: px - (px - v.ox) * k, oy: py - (py - v.oy) * k };
      this.draw();
    }, { passive: false });
  }

  _tap(px, py) {
    if (!this.view && !this.align) return;
    if (this.align) return this._alignTap(px, py);
    const st = this.getState();
    // 가까운 천공점
    let best = null, bd = 28 * this.dpr;
    for (const h of st.holes) {
      const [sx, sy] = this.toScreen(h.x, h.y);
      const d = Math.hypot(sx - px, sy - py);
      if (d < bd) { bd = d; best = h; }
    }
    if (best) return this.onTapHole(best);
    if (this.mode === 'add') {
      const [x, y] = this.toWorld(px, py);
      const snap = this.view.s > 0.5 ? 1 : this.view.s > 0.05 ? 10 : 50;
      this.onAdd(Math.round(x / snap) * snap, Math.round(y / snap) * snap);
    }
  }

  // ---------- 그리기 ----------
  draw() {
    const ctx = this.ctx, W = this.canvas.width, H = this.canvas.height, dpr = this.dpr || 1;
    if (!this.view) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, H);
    if (this.align) return this._drawAlign();
    const st = this.getState();
    const z = st.zone;
    // 도면 이미지
    if (this.bg) {
      const [x0, y1] = this.toScreen(this.bg.x0, this.bg.y1);
      const [x1, y0] = this.toScreen(this.bg.x1, this.bg.y0);
      ctx.globalAlpha = 0.85;
      ctx.drawImage(this.bg.canvas, x0, y1, x1 - x0, y0 - y1);
      ctx.globalAlpha = 1;
    }
    // 격자 (자동 간격)
    const stepMM = niceStep(60 * dpr / this.view.s);
    const [wx0, wy1] = this.toWorld(0, 0), [wx1, wy0] = this.toWorld(W, H);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(0,0,0,0.08)';
    ctx.beginPath();
    for (let x = Math.ceil(wx0 / stepMM) * stepMM; x <= wx1; x += stepMM) { const [sx] = this.toScreen(x, 0); ctx.moveTo(sx, 0); ctx.lineTo(sx, H); }
    for (let y = Math.ceil(wy0 / stepMM) * stepMM; y <= wy1; y += stepMM) { const [, sy] = this.toScreen(0, y); ctx.moveTo(0, sy); ctx.lineTo(W, sy); }
    ctx.stroke();
    ctx.fillStyle = '#888';
    ctx.font = `${11 * dpr}px sans-serif`;
    ctx.fillText(`격자 ${stepMM >= 1000 ? stepMM / 1000 + 'm' : stepMM + 'mm'}`, 8 * dpr, H - 8 * dpr);
    const corr = this.getCorr();
    const D = z.design || z.corners;
    // 실측 구역 (도면 좌표계로 회전·이동만 맞춰 표시)
    if (corr.measured) {
      ctx.strokeStyle = '#e53935'; ctx.lineWidth = 2 * dpr; ctx.setLineDash([]);
      ctx.beginPath();
      corr.actualInDesign.forEach((p, i) => { const [sx, sy] = this.toScreen(p[0], p[1]); i ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy); });
      ctx.closePath(); ctx.stroke();
    }
    // 도면 구역: 점선 + 가상 마커
    ctx.strokeStyle = '#0a84ff'; ctx.lineWidth = 2 * dpr; ctx.setLineDash([8 * dpr, 6 * dpr]);
    ctx.beginPath();
    D.forEach((c, i) => { const [sx, sy] = this.toScreen(c.x, c.y); i ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy); });
    ctx.closePath(); ctx.stroke(); ctx.setLineDash([]);
    D.forEach((c, i) => {
      const [sx, sy] = this.toScreen(c.x, c.y);
      const m = 11 * dpr;
      // 가상 마커 아이콘 (ArUco 모양)
      ctx.fillStyle = '#fff'; ctx.fillRect(sx - m - 2 * dpr, sy - m - 2 * dpr, 2 * m + 4 * dpr, 2 * m + 4 * dpr);
      ctx.fillStyle = '#111'; ctx.fillRect(sx - m, sy - m, 2 * m, 2 * m);
      ctx.fillStyle = '#fff'; ctx.fillRect(sx - m * 0.55, sy - m * 0.55, m * 1.1, m * 1.1);
      ctx.fillStyle = '#0a84ff'; ctx.font = `bold ${11 * dpr}px sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(String(i + 1), sx, sy);
      // 라벨: 구역 중심 반대쪽(바깥)으로, 화면 안쪽 정렬
      const cxs = D.reduce((a, q) => a + q.x, 0) / 4, cys = D.reduce((a, q) => a + q.y, 0) / 4;
      const left = c.x < cxs, below = c.y < cys;
      ctx.textAlign = left ? 'left' : 'right';
      const lx = left ? sx - m : sx + m;
      const lines = [[`도면 (${c.x}, ${c.y})`, '#0a84ff']];
      if (corr.measured) {
        const rr = z.corners[i];
        lines.push([`실측 (${rr.x}, ${rr.y})`, '#e53935'], [`편차 ${corr.deviations[i].toFixed(1)}mm`, '#e53935']);
        const a = corr.actualInDesign[i], [ax, ay] = this.toScreen(a[0], a[1]);
        ctx.strokeStyle = '#e53935'; ctx.lineWidth = 2 * dpr;
        ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(ax, ay); ctx.stroke();
        ctx.fillStyle = '#e53935'; ctx.beginPath(); ctx.arc(ax, ay, 4 * dpr, 0, 7); ctx.fill();
      }
      ctx.font = `${11 * dpr}px sans-serif`;
      ctx.textBaseline = below ? 'top' : 'bottom';
      lines.forEach(([t, col], k) => {
        ctx.fillStyle = col;
        const off = (m + 4 * dpr + k * 14 * dpr);
        ctx.fillText(t, lx, below ? sy + off : sy - off);
      });
    });
    // 천공점 (도면 위치) + 보정 위치(빨강)
    const r = Math.max(7 * dpr, st.tolerance.positionMM * this.view.s);
    for (const h of st.holes) {
      const [sx, sy] = this.toScreen(h.x, h.y);
      const cur = h.id === st.currentId;
      if (corr.measured) {
        const q = corr.fwd(h.x, h.y), v = corr.toDesignView(q[0], q[1]);
        const [vx, vy] = this.toScreen(v[0], v[1]);
        if (Math.hypot(vx - sx, vy - sy) > 1.5 * dpr) {
          ctx.strokeStyle = '#e53935'; ctx.lineWidth = 1.5 * dpr;
          ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(vx, vy); ctx.stroke();
        }
        ctx.fillStyle = '#e53935'; ctx.beginPath(); ctx.arc(vx, vy, 3 * dpr, 0, 7); ctx.fill();
      }
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fillStyle = h.done ? 'rgba(46,157,58,0.85)' : cur ? 'rgba(255,204,0,0.85)' : 'rgba(255,255,255,0.7)';
      ctx.fill();
      ctx.lineWidth = (cur ? 3 : 1.5) * dpr;
      ctx.strokeStyle = h.done ? '#1b5e20' : cur ? '#b8860b' : '#333';
      ctx.stroke();
      ctx.fillStyle = h.done ? '#fff' : '#000';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = `bold ${12 * dpr}px sans-serif`;
      if (h.done) ctx.fillText('✓', sx, sy);
      ctx.fillStyle = '#000';
      ctx.textBaseline = 'bottom';
      ctx.font = `${12 * dpr}px sans-serif`;
      ctx.fillText(h.name, sx, sy - r - 2 * dpr);
    }
    // 범례
    ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.font = `${11 * dpr}px sans-serif`;
    ctx.fillStyle = '#0a84ff'; ctx.fillText('점선/■ = 도면 구역(가상 마커)', 8 * dpr, 8 * dpr);
    if (corr.measured) { ctx.fillStyle = '#e53935'; ctx.fillText(`빨강 = 실측 구역·보정된 천공점 (${corr.method === 'similarity' ? '축척 유지' : corr.method === 'affine' ? '어파인' : '4점 맞춤'})`, 8 * dpr, 22 * dpr); }
    else { ctx.fillStyle = '#888'; ctx.fillText('실측값 미입력: 도면 값 그대로 안내', 8 * dpr, 22 * dpr); }
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  }

  _drawAlign() {
    const ctx = this.ctx, a = this.align, dpr = this.dpr || 1;
    const { sc, ix, iy } = this._alignLayout();
    ctx.drawImage(a.img, ix, iy, a.img.width * sc, a.img.height * sc);
    a.pts.forEach(([u, v], i) => {
      const x = ix + u * sc, y = iy + v * sc;
      ctx.strokeStyle = '#ff1744'; ctx.lineWidth = 3 * dpr;
      ctx.beginPath(); ctx.arc(x, y, 10 * dpr, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = '#ff1744'; ctx.font = `bold ${16 * dpr}px sans-serif`;
      ctx.fillText(String(i + 1), x + 12 * dpr, y - 12 * dpr);
    });
  }
}

function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 5, 10]) if (m * p >= raw) return m * p;
  return 10 * p;
}

function loadImg(url) {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
}

/** 사진을 줄여 dataURL 로 (저장 공간 절약) */
export async function shrinkImage(file, maxSide) {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImg(url);
    const k = Math.min(1, maxSide / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.82);
  } finally { URL.revokeObjectURL(url); }
}

/** 도면 이미지를 구역 좌표계로 펴서(원근 보정) 배경 캔버스 생성 */
export function warpDrawing(img, imgCorners, zone) {
  const b = zoneBounds(zone);
  const W = b.x1 - b.x0, H = b.y1 - b.y0;
  const k = 1400 / Math.max(W, H);
  const cw = Math.max(2, Math.round(W * k)), ch = Math.max(2, Math.round(H * k));
  const src = document.createElement('canvas');
  src.width = img.width; src.height = img.height;
  const sctx = src.getContext('2d');
  sctx.drawImage(img, 0, 0);
  const sd = sctx.getImageData(0, 0, img.width, img.height).data;
  const Hm = homography((zone.design || zone.corners).map((c) => [c.x, c.y]), imgCorners); // 도면 구역 → 이미지
  const out = document.createElement('canvas');
  out.width = cw; out.height = ch;
  const octx = out.getContext('2d');
  const od = octx.createImageData(cw, ch);
  for (let y = 0; y < ch; y++) {
    const wy = b.y1 - (y + 0.5) / k;
    for (let x = 0; x < cw; x++) {
      const wx = b.x0 + (x + 0.5) / k;
      const [u, v] = applyH(Hm, wx, wy);
      const ui = u | 0, vi = v | 0;
      const o = (y * cw + x) * 4;
      if (ui < 0 || vi < 0 || ui >= img.width || vi >= img.height) { od.data[o + 3] = 0; continue; }
      const s = (vi * img.width + ui) * 4;
      od.data[o] = sd[s]; od.data[o + 1] = sd[s + 1]; od.data[o + 2] = sd[s + 2]; od.data[o + 3] = 255;
    }
  }
  octx.putImageData(od, 0, 0);
  return { canvas: out, ...b };
}
