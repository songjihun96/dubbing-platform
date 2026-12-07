import { markerMatrix } from './aruco.js';

function markerSVG(id, size, kind, idx) {
  const M = markerMatrix(id);
  const n = M.length;                 // 7 (테두리 포함)
  const cell = size / n;
  const q = Math.min(cell, 20);       // 흰 여백(최소 1칸 권장)
  const W = size + 2 * q;
  let rects = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (!M[r][c]) rects += `<rect x="${q + c * cell}" y="${q + r * cell}" width="${cell + 0.05}" height="${cell + 0.05}"/>`;
  }
  let marks = '';
  const mid = W / 2;
  if (kind === 'corner') {
    // 중심선 눈금: 모서리 점(말뚝/표시) 위에 마커 중심을 맞추는 용도
    for (const [x1, y1, x2, y2] of [[mid, 0, mid, q * 0.8], [mid, W, mid, W - q * 0.8], [0, mid, q * 0.8, mid], [W, mid, W - q * 0.8, mid]])
      marks += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#e00" stroke-width="0.6"/>`;
  } else {
    marks += `<path d="M ${mid} 1 l -4 6 h 8 z" fill="#e00"/>`;
  }
  marks += `<rect x="0.2" y="0.2" width="${W - 0.4}" height="${W - 0.4}" fill="none" stroke="#bbb" stroke-width="0.3" stroke-dasharray="2 2"/>`;
  return `<svg width="${W}mm" height="${W}mm" viewBox="0 0 ${W} ${W}" xmlns="http://www.w3.org/2000/svg"><rect width="${W}" height="${W}" fill="#fff"/><g fill="#000">${rects}</g>${marks}</svg>`;
}

const ruler = () => `<svg class="ruler" width="110mm" height="10mm" viewBox="0 0 110 10"><line x1="5" y1="2" x2="105" y2="2" stroke="#000" stroke-width="0.4"/>
  ${Array.from({ length: 11 }, (_, i) => `<line x1="${5 + i * 10}" y1="2" x2="${5 + i * 10}" y2="${i % 5 ? 5 : 7}" stroke="#000" stroke-width="0.3"/>`).join('')}
  <text x="55" y="9.5" font-size="3" text-anchor="middle">100 mm 확인용</text></svg>`;

function render() {
  const cIds = document.getElementById('cIds').value.split(/[ ,]+/).filter(Boolean).map(Number);
  const rIds = document.getElementById('rIds').value.split(/[ ,]+/).filter(Boolean).map(Number);
  const cS = +document.getElementById('cSize').value, rS = +document.getElementById('rSize').value;
  let html = '';
  cIds.forEach((id, i) => {
    html += `<div class="page">${markerSVG(id, cS, 'corner', i)}<div class="cap"><b>구역 모서리 ${i + 1}번</b> · 마커 ID ${id} · 검은 테두리 ${cS}mm<br>
      지면에 평평하게 놓고, <b>빨간 눈금으로 마커 중심을 모서리 점에</b> 맞추세요 (방향은 상관없음)</div>${ruler()}</div>`;
  });
  // 로드 마커: 크기가 작으면 한 장에 2개
  for (let i = 0; i < rIds.length; i += rS <= 110 ? 2 : 1) {
    const ids = rIds.slice(i, i + (rS <= 110 ? 2 : 1));
    html += `<div class="page">${ids.map((id) => `${markerSVG(id, rS, 'rod')}<div class="cap"><b>로드 마커 ID ${id}</b> · 검은 테두리 ${rS}mm<br>빨간 ▲ 가 로드 위쪽. 회전하지 않는 마스트에 평평하게 부착</div>`).join('')}${ruler()}</div>`;
  }
  document.getElementById('pages').innerHTML = html;
}
document.getElementById('go').addEventListener('click', render);
render();
