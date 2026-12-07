"""ArUco 검출 + 기준/로드 포즈 → 로드 측정값."""
from __future__ import annotations

import cv2
import numpy as np

from .geometry import (Pose, RodMeasurement, fit_axis, initial_state_from_marker,
                       intersect_plane_z, refine_grounded, rod_pose, solve_planar,
                       square_corners, tilt_from_dir)


def get_dictionary(name: str):
    return cv2.aruco.getPredefinedDictionary(getattr(cv2.aruco, name))


def make_detector(dict_name: str):
    params = cv2.aruco.DetectorParameters()
    # 서브픽셀 코너 정밀화 → mm 이하 정밀도의 핵심
    params.cornerRefinementMethod = cv2.aruco.CORNER_REFINE_SUBPIX
    params.cornerRefinementWinSize = 5
    params.cornerRefinementMaxIterations = 60
    params.cornerRefinementMinAccuracy = 0.005
    params.adaptiveThreshWinSizeMin = 5
    params.adaptiveThreshWinSizeMax = 45
    params.adaptiveThreshWinSizeStep = 8
    params.minMarkerPerimeterRate = 0.01
    return cv2.aruco.ArucoDetector(get_dictionary(dict_name), params)


class RodLocator:
    def __init__(self, cfg: dict, K: np.ndarray, dist: np.ndarray):
        self.cfg = cfg
        self.K = np.asarray(K, dtype=np.float64)
        self.dist = np.asarray(dist, dtype=np.float64).reshape(-1)
        self.detector = make_detector(cfg["aruco_dict"])
        self.ref_obj = {
            int(m["id"]): square_corners(m["size_mm"], m["center_mm"])
            for m in cfg["reference"]["markers"]
        }
        self.rod_markers = {int(m["id"]): m for m in cfg["rod"]["markers"]}
        d = np.asarray(cfg["rod"]["axis_dir_in_marker"], dtype=np.float64)
        self.axis_dir_m = d / np.linalg.norm(d)
        self.ground_z = float(cfg["target"].get("ground_z_mm", 0.0))
        self.min_ref = int(cfg["reference"].get("min_markers", 1))
        self.model = cfg["rod"].get("model", "free")
        if self.model == "grounded" and not all("height_mm" in m for m in cfg["rod"]["markers"]):
            print("[rod] height_mm 가 없는 마커가 있어 free 모델 사용")
            self.model = "free"

    def detect(self, gray: np.ndarray):
        corners, ids, _ = self.detector.detectMarkers(gray)
        return corners, ids

    def measure(self, image: np.ndarray) -> RodMeasurement:
        gray = image if image.ndim == 2 else cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        corners, ids = self.detect(gray)
        m = RodMeasurement(ok=False, corners=list(corners), ids=ids)
        if ids is None or len(ids) == 0:
            m.reason = "마커 없음"
            return m
        ids_flat = ids.reshape(-1).astype(int)

        # 1) 기준 좌표계 포즈 (지면 마커 전부를 한 번에)
        obj, img = [], []
        for c, i in zip(corners, ids_flat):
            if i in self.ref_obj:
                obj.append(self.ref_obj[i])
                img.append(c.reshape(4, 2))
        m.n_ref = len(obj)
        if m.n_ref < self.min_ref:
            m.reason = f"기준 마커 부족 ({m.n_ref}/{self.min_ref})"
            return m
        res = solve_planar(np.vstack(obj), np.vstack(img), self.K, self.dist)
        if res is None:
            m.reason = "기준 포즈 실패"
            return m
        cam_ref, m.ref_rms_px = res
        m.cam_ref = cam_ref
        ref_cam = cam_ref.inv()

        # 2) 로드 마커 → REF 좌표계의 축 위 점/방향
        pts, dirs, errs, obs, first = [], [], [], [], None
        for c, i in zip(corners, ids_flat):
            if i not in self.rod_markers:
                continue
            spec = self.rod_markers[i]
            r = solve_planar(square_corners(spec["size_mm"]), c.reshape(4, 2), self.K, self.dist)
            if r is None:
                continue
            cam_mk, e = r
            ref_mk = ref_cam @ cam_mk
            obs.append((spec, c.reshape(4, 2).astype(np.float64)))
            if first is None:
                first = (ref_mk, spec)
            pts.append(ref_mk.apply(spec["axis_point_in_marker_mm"]))
            dirs.append(ref_mk.rotate(self.axis_dir_m))
            errs.append(e)
        m.n_rod = len(pts)
        if not pts:
            m.reason = "로드 마커 안보임"
            return m
        m.rod_rms_px = float(np.mean(errs))
        p0, d = fit_axis(pts, dirs)
        if d[2] > 0:  # 지면 쪽을 향하도록
            d = -d
        collar = intersect_plane_z(p0, d, self.ground_z)
        if collar is None:
            m.reason = "로드 축이 지면과 평행"
            return m
        m.axis_point, m.axis_dir, m.collar = p0, d, collar
        m.tilt_x_deg, m.tilt_y_deg = tilt_from_dir(d)
        m.ok = True

        if self.model == "grounded":
            s0 = initial_state_from_marker(first[0], first[1], self.axis_dir_m,
                                           collar[:2], (m.tilt_x_deg, m.tilt_y_deg))
            s, rms, cov = refine_grounded(s0, obs, self.axis_dir_m, self.ground_z,
                                          cam_ref, self.K, self.dist)
            if rms < 3.0 and np.linalg.norm(s[:2] - collar[:2]) < 300:
                pose = rod_pose(list(s) + [self.ground_z])
                m.collar = pose.t.copy()
                m.axis_point = m.collar
                m.axis_dir = -pose.R[:, 2]
                m.tilt_x_deg, m.tilt_y_deg = float(s[2]), float(s[3])
                m.rod_rms_px = rms
                m.sigma_mm = float(np.sqrt(max(cov[0, 0] + cov[1, 1], 0.0)))
                m.model = "grounded"
        return m
