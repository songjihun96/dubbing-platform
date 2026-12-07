"""JS 검출기/기하 테스트용 합성 영상(PGM) + 정답(JSON) 생성."""
import json, sys
from pathlib import Path
import cv2, numpy as np
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from signalman.config import load_config
from signalman.synthetic import SyntheticScene
from signalman.geometry import square_corners
from signalman.detector import make_detector

out = Path(sys.argv[1] if len(sys.argv) > 1 else "tests/fixtures")
out.mkdir(parents=True, exist_ok=True)
cfg = load_config(None)
cases = [
    dict(x=300, y=-200, tilt_x=1.5, tilt_y=-1.0, yaw=-70, noise=2.0),
    dict(x=-250, y=150, tilt_x=0.0, tilt_y=0.0, yaw=-80, noise=3.0),
    dict(x=0, y=0, tilt_x=-2.0, tilt_y=2.5, yaw=-60, noise=1.0),
]
det = make_detector(cfg["aruco_dict"])
meta = []
for k, c in enumerate(cases):
    sc = SyntheticScene(cfg, noise=c.pop("noise"), seed=k)
    sc.rod.update(c)
    img = cv2.cvtColor(sc.render(), cv2.COLOR_BGR2GRAY)
    name = f"scene{k}.pgm"
    cv2.imwrite(str(out / name), img)
    truth = {}
    for m in cfg["reference"]["markers"]:
        p, _ = cv2.projectPoints(square_corners(m["size_mm"], m["center_mm"]), sc.cam_ref.rvec, sc.cam_ref.tvec, sc.K, sc.dist)
        truth[int(m["id"])] = p.reshape(4, 2).tolist()
    for spec, pose in sc.rod_marker_poses():
        cp = sc.cam_ref @ pose
        p, _ = cv2.projectPoints(square_corners(spec["size_mm"]), cp.rvec, cp.tvec, sc.K, sc.dist)
        truth[int(spec["id"])] = p.reshape(4, 2).tolist()
    corners, ids, _ = det.detectMarkers(img)
    ocv = {int(i): c.reshape(4, 2).tolist() for c, i in zip(corners, ids.ravel())} if ids is not None else {}
    meta.append(dict(file=name, K=sc.K.tolist(), truth=truth, opencv=ocv, rod=sc.state(),
                     cam_ref=dict(R=sc.cam_ref.R.tolist(), t=sc.cam_ref.t.tolist()),
                     ref_markers=cfg["reference"]["markers"], rod_cfg=cfg["rod"]))
(out / "fixtures.json").write_text(json.dumps(meta))
print("wrote", len(meta))
