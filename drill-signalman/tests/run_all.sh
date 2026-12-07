#!/usr/bin/env bash
# 전체 검증: Python 기준 구현 + JS 검출기/기하(가상 장면 정답 비교) + (선택) 브라우저 e2e
set -euo pipefail
cd "$(dirname "$0")/.."
FIX=${FIX:-$(mktemp -d)}
python3 -m pytest -q tests/test_python_reference.py
python3 tools/make_js_fixtures.py "$FIX"
node tests/js/test_aruco.mjs "$FIX"
node tests/js/test_geometry.mjs "$FIX"
node tests/js/test_guidance.mjs
node tests/js/test_correction.mjs
if [ "${E2E:-0}" = "1" ]; then
  python3 tools/make_fake_camera.py "$FIX/fake.y4m" 8
  (cd ios-app && python3 -m http.server 8765 --bind 127.0.0.1 >/dev/null 2>&1 & echo $! > "$FIX/http.pid")
  sleep 1
  node tests/e2e_fake_camera.cjs "$FIX/fake.y4m" http://127.0.0.1:8765/index.html "$FIX" || { kill "$(cat "$FIX/http.pid")"; exit 1; }
  kill "$(cat "$FIX/http.pid")"
  echo "스크린샷: $FIX"
fi
