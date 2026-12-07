"""설정 로드 / 기본값.

좌표계 (모두 mm, 오른손 좌표계)
- 기준(REF) 좌표계: 지면에 깔아 둔 기준 마커들이 정의. X=우측, Y=전방(마커 인쇄 이미지의 '위'쪽), Z=지면 위쪽.
- 현장(SITE) 좌표계: 측량 좌표 등. SITE = Rz(rotation_deg) * REF + origin_in_site
- 마커 좌표계(OpenCV ArUco 규약): x=마커 오른쪽, y=마커 위쪽, z=마커 앞면 바깥쪽.
"""
from __future__ import annotations

import copy
import json
from pathlib import Path

DEFAULT_CONFIG: dict = {
    "camera": {
        "source": 0,                    # 카메라 번호, 영상 파일 경로, 또는 "demo"
        "width": 1920,
        "height": 1080,
        "calibration": "camera_calib.npz",
    },
    "aruco_dict": "DICT_5X5_100",
    "reference": {
        # 지면 기준 마커: 넓게 배치할수록(작업 범위를 감쌀수록) 정밀도가 올라감
        "markers": [
            {"id": 0, "center_mm": [-500, -500, 0], "size_mm": 150},
            {"id": 1, "center_mm": [500, -500, 0], "size_mm": 150},
            {"id": 2, "center_mm": [500, 500, 0], "size_mm": 150},
            {"id": 3, "center_mm": [-500, 500, 0], "size_mm": 150},
        ],
        "min_markers": 2,
        "origin_in_site_mm": [0, 0, 0],
        "rotation_deg": 0.0,
    },
    "rod": {
        # model: "grounded" = 마스트/로드 하단이 지면에 닿은 상태(권장, 가장 정밀)
        #        "free"     = 지면 구속 없이 마커 포즈만으로 축 계산
        "model": "grounded",
        # 로드(회전하지 않는 마스트/가이드)에 고정한 마커들.
        #   height_mm: 지면 접촉점부터 축을 따라 잰, 마커의 축 기준점까지 거리
        #   axis_point_in_marker_mm: 마커 좌표계로 표현한 '로드 중심축 위의 점'
        #     (마커 판이 축에서 45mm 앞에 있으면 [0, 0, -45])
        #   yaw_deg: 마커들 사이의 축 둘레 회전각 차이(같은 면에 붙였으면 0)
        "markers": [
            {"id": 10, "size_mm": 100, "height_mm": 700, "axis_point_in_marker_mm": [0, 0, -45], "yaw_deg": 0},
            {"id": 11, "size_mm": 100, "height_mm": 1250, "axis_point_in_marker_mm": [0, 0, -45], "yaw_deg": 0},
        ],
        # 마커 좌표계에서 본 로드 방향(비트/지면 쪽). 마커를 똑바로 세워 붙였으면 [0,-1,0]
        "axis_dir_in_marker": [0, -1, 0],
    },
    "target": {
        "holes_csv": "holes.csv",       # name,x_mm,y_mm[,z_mm,tilt_x_deg,tilt_y_deg] (SITE 좌표)
        "ground_z_mm": 0.0,             # 천공 지점 평면 높이(REF 좌표)
        "coordinates": "site",          # "site" 또는 "ref"
    },
    "tolerance": {
        "position_mm": 5.0,             # 이 안이면 OK
        "near_mm": 30.0,                # 이 안이면 '미세조정'
        "tilt_deg": 0.5,
        "check_tilt": True,
        "stable_frames": 15,            # 연속 OK 프레임 수 → 위치 확정(LOCK)
    },
    "directions": {
        # 운전원 기준 방향. heading_deg: REF 좌표계 대비 장비 정면 방향(반시계 +)
        "heading_deg": 0.0,
        "pos_x": "우측", "neg_x": "좌측",
        "pos_y": "전진", "neg_y": "후진",
    },
    "filter": {"median_window": 5, "ema_alpha": 0.35, "max_jump_mm": 150.0},
    "voice": {"enabled": False, "interval_s": 2.5, "rate": 190},
    "udp": {"enabled": False, "host": "255.255.255.255", "port": 5005, "rate_hz": 10},
    "display": {"fullscreen": False, "font": None, "scale": 1.0},
    "log_csv": "drill_log.csv",
}


def _merge(base: dict, override: dict) -> dict:
    out = copy.deepcopy(base)
    for k, v in override.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _merge(out[k], v)
        else:
            out[k] = v
    return out


def load_config(path: str | None) -> dict:
    cfg = copy.deepcopy(DEFAULT_CONFIG)
    if path:
        p = Path(path)
        with p.open(encoding="utf-8") as f:
            cfg = _merge(cfg, json.load(f))
        cfg["_base_dir"] = str(p.resolve().parent)
    else:
        cfg["_base_dir"] = str(Path.cwd())
    return cfg


def resolve_path(cfg: dict, rel: str | None) -> Path | None:
    if not rel:
        return None
    p = Path(rel)
    return p if p.is_absolute() else Path(cfg.get("_base_dir", ".")) / p
