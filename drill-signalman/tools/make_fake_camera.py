"""합성 장면을 Y4M 영상으로 저장 (Chromium 가짜 카메라 입력용 e2e 테스트)."""
import sys
from pathlib import Path
import cv2, numpy as np
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from signalman.config import load_config
from signalman.synthetic import SyntheticScene

out = sys.argv[1]
n = int(sys.argv[2]) if len(sys.argv) > 2 else 8
cfg = load_config(None)
sc = SyntheticScene(cfg, noise=2.0, seed=1)
sc.rod.update(x=300, y=-200, tilt_x=1.5, tilt_y=-1.0, yaw=-70)
W, H = sc.W, sc.H
with open(out, "wb") as f:
    f.write(f"YUV4MPEG2 W{W} H{H} F10:1 Ip A1:1 C420jpeg\n".encode())
    for i in range(n):
        yuv = cv2.cvtColor(sc.render(), cv2.COLOR_BGR2YUV_I420)
        f.write(b"FRAME\n"); f.write(yuv.tobytes())
print("rod truth", sc.state())
