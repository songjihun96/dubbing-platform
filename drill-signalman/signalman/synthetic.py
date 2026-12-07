"""가상 카메라 장면: 실제 카메라 없이 기능·정밀도 검증 및 데모용.

지면 기준 마커 + 로드(마커 부착)를 알려진 카메라 내부 파라미터로 렌더링한다.
"""
from __future__ import annotations

import cv2
import numpy as np

from .detector import get_dictionary
from .geometry import Pose, rod_marker_pose, square_corners, up_from_tilt


def look_at(cam_pos, target, up=(0, 0, 1)) -> Pose:
    """T_ref_cam (카메라 → REF). OpenCV 카메라: x 오른쪽, y 아래, z 전방."""
    cam_pos, target = np.asarray(cam_pos, float), np.asarray(target, float)
    z = target - cam_pos
    z /= np.linalg.norm(z)
    x = np.cross(z, np.asarray(up, float))
    x /= np.linalg.norm(x)
    y = np.cross(z, x)
    return Pose(np.column_stack([x, y, z]), cam_pos)


class SyntheticScene:
    def __init__(self, cfg: dict, size=(1920, 1080), focal=1500.0,
                 cam_pos=(300, -2300, 1700), look=(0, 150, 300), noise=2.0, seed=0):
        self.cfg = cfg
        self.W, self.H = size
        self.K = np.array([[focal, 0, self.W / 2], [0, focal, self.H / 2], [0, 0, 1]], float)
        self.dist = np.zeros(5)
        self.ref_cam = look_at(cam_pos, look)
        self.cam_ref = self.ref_cam.inv()
        self.cam_pos = np.asarray(cam_pos, float)
        self.noise = noise
        self.rng = np.random.default_rng(seed)
        self.dict = get_dictionary(cfg["aruco_dict"])
        self._marker_cache: dict[int, np.ndarray] = {}
        # 로드 상태 (REF): 천공점 x,y 와 상단 기울기(deg)
        # yaw: 마커 법선이 카메라 쪽(-Y)에서 약간 돌아간 방향
        self.rod = {"x": 300.0, "y": -200.0, "tilt_x": 1.5, "tilt_y": -1.0, "yaw": -70.0}
        self.rod_length = 2300.0
        self.ground_z = float(cfg["target"].get("ground_z_mm", 0.0))
        self._bg = self._make_background()

    # ---------- 로드 기하 ----------
    def rod_dir(self) -> np.ndarray:
        """지면 쪽 단위벡터."""
        return -up_from_tilt(self.rod["tilt_x"], self.rod["tilt_y"])

    def collar(self) -> np.ndarray:
        return np.array([self.rod["x"], self.rod["y"], self.ground_z])

    def state(self) -> list:
        r = self.rod
        return [r["x"], r["y"], r["tilt_x"], r["tilt_y"], r["yaw"]]

    def rod_marker_poses(self) -> list[tuple[dict, Pose]]:
        axis_m = self.cfg["rod"]["axis_dir_in_marker"]
        return [(spec, rod_marker_pose(self.state(), spec, axis_m, self.ground_z))
                for spec in self.cfg["rod"]["markers"]]

    # ---------- 렌더링 ----------
    def _make_background(self) -> np.ndarray:
        img = np.full((self.H, self.W, 3), 110, np.uint8)
        # 지면(z=0) 격자 + 흙 질감
        tex = self.rng.normal(0, 12, (self.H // 8, self.W // 8, 1)).astype(np.float32)
        tex = cv2.resize(tex, (self.W, self.H))[..., None]
        img = np.clip(img.astype(np.float32) + tex, 0, 255).astype(np.uint8)
        for v in range(-2000, 2001, 250):
            for a, b in (([v, -2000, 0], [v, 2000, 0]), ([-2000, v, 0], [2000, v, 0])):
                pts = self.project(np.array([a, b], float))
                if pts is not None:
                    cv2.line(img, tuple(np.int32(pts[0])), tuple(np.int32(pts[1])), (95, 100, 105), 1, cv2.LINE_AA)
        return img

    def project(self, P_ref: np.ndarray) -> np.ndarray | None:
        Pc = self.cam_ref.apply(P_ref)
        if np.any(Pc.reshape(-1, 3)[:, 2] <= 10):
            return None
        pts, _ = cv2.projectPoints(np.asarray(P_ref, float).reshape(-1, 3),
                                   self.cam_ref.rvec, self.cam_ref.tvec, self.K, self.dist)
        return pts.reshape(-1, 2)

    def _marker_img(self, mid: int) -> np.ndarray:
        if mid not in self._marker_cache:
            n = 6 * 40  # 5x5 + 테두리 1비트 = 7셀 → 셀당 ~34px
            m = cv2.aruco.generateImageMarker(self.dict, mid, n, borderBits=1)
            q = n // 7  # 흰 여백 1셀
            self._marker_cache[mid] = (cv2.copyMakeBorder(m, q, q, q, q, cv2.BORDER_CONSTANT, value=255), n)
        return self._marker_cache[mid]

    def _paste(self, img, mid, size, pose: Pose, shade=1.0):
        mk, inner = self._marker_img(mid)
        n = mk.shape[0]
        # 여백 포함한 3D 코너
        total = size * n / inner
        obj = pose.apply(square_corners(total))
        dst = self.project(obj)
        if dst is None:
            return
        # ROI 에서 S배 슈퍼샘플링 후 면적평균 축소 → 실제 카메라처럼 경계가 부분 픽셀로 표현됨
        S = 8
        x0, y0 = np.floor(dst.min(axis=0)).astype(int) - 2
        x1, y1 = np.ceil(dst.max(axis=0)).astype(int) + 2
        x0, y0 = max(x0, 0), max(y0, 0)
        x1, y1 = min(x1, self.W - 1), min(y1, self.H - 1)
        if x1 <= x0 or y1 <= y0:
            return
        w, h = x1 - x0 + 1, y1 - y0 + 1
        dst_ss = (dst - [x0, y0] + 0.5) * S - 0.5          # 픽셀 중심 규약 유지
        src = np.array([[0, 0], [n, 0], [n, n], [0, n]], np.float32) - 0.5
        Hm = cv2.getPerspectiveTransform(src, dst_ss.astype(np.float32))
        warped = cv2.warpPerspective(mk, Hm, (w * S, h * S), flags=cv2.INTER_LINEAR)
        mask = cv2.warpPerspective(np.full_like(mk, 255), Hm, (w * S, h * S), flags=cv2.INTER_LINEAR)
        warped = cv2.resize(warped, (w, h), interpolation=cv2.INTER_AREA).astype(np.float32)
        a = (cv2.resize(mask, (w, h), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0)[..., None]
        roi = img[y0:y1 + 1, x0:x1 + 1].astype(np.float32)
        img[y0:y1 + 1, x0:x1 + 1] = (roi * (1 - a) + (warped * shade)[..., None] * a).astype(np.uint8)

    def render(self) -> np.ndarray:
        img = self._bg.copy()
        for m in self.cfg["reference"]["markers"]:
            self._paste(img, int(m["id"]), m["size_mm"],
                        Pose(np.eye(3), m["center_mm"]), shade=0.92)
        # 로드 본체
        c = self.collar()
        top = c - self.rod_dir() * self.rod_length
        pts = self.project(np.array([c, top]))
        if pts is not None:
            depth = self.cam_ref.apply(c)[2]
            th = max(3, int(self.K[0, 0] * 60 / depth))
            cv2.line(img, tuple(np.int32(pts[0])), tuple(np.int32(pts[1])), (60, 70, 80), th, cv2.LINE_AA)
            cv2.circle(img, tuple(np.int32(pts[0])), th // 2 + 2, (40, 40, 40), -1, cv2.LINE_AA)
        for spec, pose in self.rod_marker_poses():
            self._paste(img, int(spec["id"]), spec["size_mm"], pose)
        img = cv2.GaussianBlur(img, (3, 3), 0.6)
        if self.noise > 0:
            img = np.clip(img + self.rng.normal(0, self.noise, img.shape), 0, 255).astype(np.uint8)
        return img

    # ---------- 시뮬레이션된 운전원 ----------
    def operator_step(self, signal, heading_deg: float = 0.0, gain: float = 0.12):
        """신호를 보고 운전원이 장비를 움직이는 것을 흉내 (반응 지연·떨림 포함)."""
        from .geometry import rot_z
        if signal is None or signal.state in ("LOST", "OK", "LOCKED"):
            return
        Rref = rot_z(heading_deg)[:2, :2]
        move = Rref @ np.array([signal.dx_mm, signal.dy_mm]) * gain
        step = np.linalg.norm(move)
        if step > 40:  # 장비 최대 이동속도
            move *= 40 / step
        move += self.rng.normal(0, 0.4, 2)
        self.rod["x"] += float(move[0])
        self.rod["y"] += float(move[1])
        tilt = Rref @ np.array([signal.dtilt_x, signal.dtilt_y])
        self.rod["tilt_x"] += float(tilt[0]) * 0.15
        self.rod["tilt_y"] += float(tilt[1]) * 0.15
