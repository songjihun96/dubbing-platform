// 측정값 → 신호(상태·방향·거리) / 잡음 필터
import { rad } from './linalg.js';

export const ST = { LOST: 'LOST', FAR: 'FAR', NEAR: 'NEAR', TILT: 'TILT', WEAK: 'WEAK', OK: 'OK', LOCKED: 'LOCKED', DONE: 'DONE' };
export const ST_TEXT = {
  LOST: '정지! 로드 확인 불가',
  FAR: '이동',
  NEAR: '미세 조정',
  TILT: '위치 OK - 기울기 조정',
  WEAK: '정밀도 부족 - 로드 마커 2개가 보이게',
  OK: '정지 - 확인 중',
  LOCKED: '정지! 위치 확정',
  DONE: '모든 천공 완료',
};
export const ST_COLOR = { LOST: '#5a5a5a', FAR: '#d32f2f', NEAR: '#f39c00', TILT: '#8e44ad', WEAK: '#6d4c41', OK: '#2e9d3a', LOCKED: '#0b7d1f', DONE: '#1565c0' };

export const fmtMM = (v) => { v = Math.abs(v); return v >= 1000 ? `${(v / 1000).toFixed(2)}m` : v >= 100 ? `${(v / 10).toFixed(1)}cm` : `${v.toFixed(0)}mm`; };
const sayMM = (v) => { v = Math.abs(v); return v >= 1000 ? `${(v / 1000).toFixed(1)}미터` : v >= 10 ? `${Math.round(v / 10)}센티` : `${Math.round(v)}밀리`; };

export class Guide {
  constructor(settings) { this.set(settings); this.stable = 0; }
  set(settings) { this.s = settings; }
  reset() { this.stable = 0; }

  /** 도면 좌표 오차벡터 → 운전원 기준(우측 +, 전진 +) */
  toOperator(ex, ey) {
    const p = rad(this.s.headingDeg || 0); // 운전원 정면 = 도면 +y 를 반시계로 p 만큼 돌린 방향
    const R = [Math.cos(p), Math.sin(p)], F = [-Math.sin(p), Math.cos(p)];
    return [ex * R[0] + ey * R[1], ex * F[0] + ey * F[1]];
  }

  update(meas, hole) {
    const t = this.s.tolerance;
    if (!hole) return { state: ST.DONE, lines: [ST_TEXT.DONE], speech: '모든 천공 완료' };
    if (!meas) { this.stable = 0; return { state: ST.LOST, lines: [ST_TEXT.LOST], speech: '정지. 로드 확인 불가' }; }
    const [dx, dy] = this.toOperator(hole.x - meas.x, hole.y - meas.y);
    const dist = Math.hypot(dx, dy);
    const [ttx, tty] = this.toOperator(-meas.tx, -meas.ty); // 목표 기울기 = 수직(0°)
    const tiltOk = !t.checkTilt || (Math.abs(ttx) <= t.tiltDeg && Math.abs(tty) <= t.tiltDeg);
    const posOk = dist <= t.positionMM;
    // 추정 정밀도(1σ)가 허용오차보다 나쁘면 확정 금지 (안전장치)
    const precOk = !(meas.sigma > t.positionMM);
    let state;
    if (posOk && tiltOk && !precOk) { this.stable = 0; state = ST.WEAK; }
    else if (posOk && tiltOk) { this.stable++; state = this.stable >= t.stableFrames ? ST.LOCKED : ST.OK; }
    else { this.stable = 0; state = posOk ? ST.TILT : dist <= t.nearMM ? ST.NEAR : ST.FAR; }
    const L = this.s.labels;
    const lines = [ST_TEXT[state]], say = [];
    if (!posOk) {
      const parts = [[dx, L.right, L.left], [dy, L.fwd, L.back]]
        .sort((a, b) => Math.abs(b[0]) - Math.abs(a[0]))
        .filter((a) => Math.abs(a[0]) > t.positionMM * 0.5);
      lines.push(parts.map(([v, p, n]) => `${v > 0 ? p : n} ${fmtMM(v)}`).join('  ·  '));
      parts.forEach(([v, p, n]) => say.push(`${v > 0 ? p : n} ${sayMM(v)}`));
    }
    if (t.checkTilt && !tiltOk) {
      const tp = [[ttx, '우측', '좌측'], [tty, '앞', '뒤']].filter((a) => Math.abs(a[0]) > t.tiltDeg)
        .map(([v, p, n]) => `${v > 0 ? p : n} ${Math.abs(v).toFixed(1)}°`);
      lines.push(`로드 상단 기울임: ${tp.join(' · ')}`);
      if (posOk) say.push('로드 기울기 조정');
    }
    if (state === ST.WEAK) lines.push(`추정 정밀도 ±${meas.sigma.toFixed(1)}mm > 허용 ${t.positionMM}mm`);
    const speech = state === ST.WEAK ? '정밀도 부족' : state === ST.OK ? '정지' : state === ST.LOCKED ? '정지. 위치 확정' : say.join(', ');
    return { state, dx, dy, dist, dtx: ttx, dty: tty, lines, speech, stable: this.stable };
  }
}

/** 중앙값 + 지수평활, 순간 튐 제거 */
export class VecFilter {
  constructor(win = 5, alpha = 0.4, maxJump = 150) { Object.assign(this, { win, alpha, maxJump }); this.reset(); }
  reset() { this.buf = []; this.v = null; this.rej = 0; }
  update(x) {
    if (this.v && Math.hypot(x[0] - this.v[0], x[1] - this.v[1]) > this.maxJump) {
      if (++this.rej < 5) return this.v;
      this.reset();
    }
    this.rej = 0;
    this.buf.push(x);
    if (this.buf.length > this.win) this.buf.shift();
    const med = x.map((_, i) => { const a = this.buf.map((b) => b[i]).sort((p, q) => p - q); return a[a.length >> 1]; });
    this.v = this.v ? med.map((m, i) => this.alpha * m + (1 - this.alpha) * this.v[i]) : med;
    return this.v;
  }
}
