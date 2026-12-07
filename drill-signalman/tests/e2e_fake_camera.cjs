// e2e: 가짜 카메라(Y4M)로 앱 전체 실행 → 측정값/신호 확인 + 스크린샷
// 사용: node tests/e2e_fake_camera.cjs <fake.y4m> <앱 URL> <스크린샷 폴더>
const { chromium } = require('playwright');
const [y4m, url, outDir] = process.argv.slice(2);
const state = {
  // 도면 구역은 실측보다 2% 작게 그려졌다고 가정 → 4점 보정으로 실측에 맞춤
  zone: { mode: 'markers', measured: true, method: 'homography', design: [{ x: -490, y: -490 }, { x: 490, y: -490 }, { x: 490, y: 490 }, { x: -490, y: 490 }], corners: [{ x: -500, y: -500 }, { x: 500, y: -500 }, { x: 500, y: 500 }, { x: -500, y: 500 }], markerIds: [0, 1, 2, 3], markerSize: 150, tapPoints: null, groundZ: 0 },
  rod: { markers: [{ id: 10, size: 100, height: 700, offset: 45, yaw: 0 }, { id: 11, size: 100, height: 1250, offset: 45, yaw: 0 }] },
  camera: { width: 1920, height: 1080, focalMode: 'auto', f: null, fSamples: [] },
  voice: false,
  holes: [
    { id: 'a', name: 'H1', x: 0, y: 0, done: false },
    { id: 'b', name: 'H2', x: 294, y: -196, done: false }, // 보정 후 (300,-200) = 로드 실제 위치
    { id: 'c', name: 'H3', x: -300, y: 250, done: true, meas: { x: -300.4, y: 249.1, err: 1.0 } },
    { id: 'd', name: 'H4', x: 250, y: 300, done: false },
  ],
  currentId: 'a',
};
(async () => {
  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${y4m}`] });
  const ctx = await browser.newContext({ viewport: { width: 932, height: 430 }, deviceScaleFactor: 2, permissions: ['camera'] });
  await ctx.addInitScript((s) => { if (!localStorage.getItem('drill-signalman-v1')) localStorage.setItem('drill-signalman-v1', JSON.stringify(s)); }, state);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('dialog', (d) => d.accept());
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(url + '?autostart');
  // 초점거리 자동 보정(40프레임) 대기
  await page.waitForFunction(() => window.__signalman.state.camera.f, null, { timeout: 120000 });
  await page.waitForTimeout(2500);
  const r = await page.evaluate(() => {
    const { last, state } = window.__signalman;
    return { f: state.camera.f, ref: last.ref.ok && { rms: last.ref.rms }, rod: last.rod && last.rod.ok && { collar: last.rod.collar, tilt: last.rod.tilt, sigma: last.rod.sigma, n: last.rod.n },
      meas: last.meas && { x: last.meas.x, y: last.meas.y }, sig: { state: last.sig.state, lines: last.sig.lines } };
  });
  console.log(JSON.stringify(r, null, 1));
  await page.screenshot({ path: `${outDir}/1_measure_landscape.png` });
  // 목표를 H2(로드 위치)로 바꾸면 확정(LOCKED)이 되어야 함
  await page.click('#nextHole');
  await page.waitForTimeout(2500);
  const r2 = await page.evaluate(() => ({ cur: window.__signalman.state.currentId, sig: window.__signalman.last.sig.state, lines: window.__signalman.last.sig.lines }));
  console.log('H2:', JSON.stringify(r2));
  if (r2.sig !== 'TILT') { console.log('✗ 보정된 H2 에서 위치 OK(TILT) 가 아님'); errors.push('correction e2e'); }
  await page.screenshot({ path: `${outDir}/2_measure_locked.png` });
  await page.click('#doneBtn');
  await page.waitForTimeout(800);
  const r3 = await page.evaluate(() => window.__signalman.state.holes.map((h) => `${h.name}:${h.done ? 'done' : '-'}${h.meas ? '(' + h.meas.err + 'mm)' : ''}`).join(' '));
  console.log('after done:', r3, 'current', await page.evaluate(() => window.__signalman.state.currentId));
  await page.waitForTimeout(1200);
  await page.click('#boardBtn');
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${outDir}/3_board.png` });
  await page.dblclick('#board');
  await page.setViewportSize({ width: 430, height: 932 });
  await page.click('#tabs [data-view=plan]');
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${outDir}/4_plan_portrait.png` });
  await page.click('#tabs [data-view=measure]');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${outDir}/5_measure_portrait.png` });
  console.log('errors:', errors.length ? errors : 'none');
  await browser.close();
  process.exit(errors.length ? 1 : 0);
})();
