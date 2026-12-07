"""포즈 추정 및 로드 축 → 천공점(collar) 계산."""
from __future__ import annotations

from dataclasses import dataclass, field

import cv2
import numpy as np


def square_corners(size: float, center=(0.0, 0.0, 0.0)) -> np.ndarray:
    """ArUco 코너 순서(좌상, 우상, 우하, 좌하)의 평면 정사각형 점 (마커 평면 z=0)."""
    h = size / 2.0
    pts = np.array([[-h, h, 0], [h, h, 0], [h, -h, 0], [-h, -h, 0]], dtype=np.float64)
    return pts + np.asarray(center, dtype=np.float64)


def rot_z(deg: float) -> np.ndarray:
    a = np.deg2rad(deg)
    c, s = np.cos(a), np.sin(a)
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]], dtype=np.float64)


class Pose:
    """강체 변환 T_a_b : b 좌표계의 점을 a 좌표계로 옮김."""

    def __init__(self, R, t):
        self.R = np.asarray(R, dtype=np.float64).reshape(3, 3)
        self.t = np.asarray(t, dtype=np.float64).reshape(3)

    @classmethod
    def from_rt(cls, rvec, tvec) -> "Pose":
        R, _ = cv2.Rodrigues(np.asarray(rvec, dtype=np.float64).reshape(3, 1))
        return cls(R, tvec)

    @property
    def rvec(self) -> np.ndarray:
        return cv2.Rodrigues(self.R)[0]

    @property
    def tvec(self) -> np.ndarray:
        return self.t.reshape(3, 1).copy()

    def inv(self) -> "Pose":
        return Pose(self.R.T, -self.R.T @ self.t)

    def __matmul__(self, other: "Pose") -> "Pose":
        return Pose(self.R @ other.R, self.R @ other.t + self.t)

    def apply(self, p) -> np.ndarray:
        p = np.asarray(p, dtype=np.float64)
        return p @ self.R.T + self.t

    def rotate(self, v) -> np.ndarray:
        return np.asarray(v, dtype=np.float64) @ self.R.T


def reproj_rms(obj, img, pose: Pose, K, dist) -> float:
    proj, _ = cv2.projectPoints(obj, pose.rvec, pose.tvec, K, dist)
    d = proj.reshape(-1, 2) - np.asarray(img, dtype=np.float64).reshape(-1, 2)
    return float(np.sqrt(np.mean(np.sum(d * d, axis=1))))


def solve_planar(obj: np.ndarray, img: np.ndarray, K, dist) -> tuple[Pose, float] | None:
    """여러 마커 코너(동일 평면 또는 일반)로 포즈 추정 + LM 정밀화."""
    obj = np.ascontiguousarray(obj, dtype=np.float64).reshape(-1, 3)
    img = np.ascontiguousarray(img, dtype=np.float64).reshape(-1, 2)
    if len(obj) < 4:
        return None
    best = None
    if len(obj) == 4:
        # 단일 정사각형: IPPE_SQUARE 의 두 해 중 재투영 오차가 작은 해
        ok, rvecs, tvecs, errs = cv2.solvePnPGeneric(
            _center_square(obj), img, K, dist, flags=cv2.SOLVEPNP_IPPE_SQUARE)
        if ok:
            c = obj.mean(axis=0)
            for rv, tv in zip(rvecs, tvecs):
                p = Pose.from_rt(rv, tv)
                p = Pose(p.R, p.t - p.R @ c)  # 중심 오프셋 복원
                e = reproj_rms(obj, img, p, K, dist)
                if best is None or e < best[1]:
                    best = (p, e)
    else:
        planar = np.ptp(obj[:, 2]) < 1e-6
        flags = cv2.SOLVEPNP_IPPE if planar else cv2.SOLVEPNP_SQPNP
        try:
            ok, rvecs, tvecs, _ = cv2.solvePnPGeneric(obj, img, K, dist, flags=flags)
        except cv2.error:
            ok = False
        if ok:
            for rv, tv in zip(rvecs, tvecs):
                p = Pose.from_rt(rv, tv)
                e = reproj_rms(obj, img, p, K, dist)
                if best is None or e < best[1]:
                    best = (p, e)
    if best is None:
        return None
    rv, tv = best[0].rvec, best[0].tvec
    rv, tv = cv2.solvePnPRefineLM(obj, img, K, dist, rv, tv)
    p = Pose.from_rt(rv, tv)
    return p, reproj_rms(obj, img, p, K, dist)


def _center_square(obj4: np.ndarray) -> np.ndarray:
    return obj4 - obj4.mean(axis=0)


@dataclass
class RodMeasurement:
    ok: bool
    reason: str = ""
    collar: np.ndarray | None = None        # 로드 축과 지면(z=ground) 교점, REF mm
    axis_point: np.ndarray | None = None
    axis_dir: np.ndarray | None = None      # 단위벡터, 지면 쪽(아래)
    tilt_x_deg: float = 0.0                 # 로드 '상단'이 +X 쪽으로 기운 각
    tilt_y_deg: float = 0.0                 # 로드 '상단'이 +Y 쪽으로 기운 각
    n_ref: int = 0
    n_rod: int = 0
    ref_rms_px: float = 0.0
    rod_rms_px: float = 0.0
    sigma_mm: float = float("nan")         # 천공점 1σ 추정 불확도(grounded 모델)
    model: str = "free"
    cam_ref: Pose | None = None
    corners: list = field(default_factory=list)
    ids: np.ndarray | None = None


def tilt_from_dir(d: np.ndarray) -> tuple[float, float]:
    u = -np.asarray(d, dtype=np.float64)   # 위쪽(상단) 방향
    return (float(np.degrees(np.arctan2(u[0], u[2]))),
            float(np.degrees(np.arctan2(u[1], u[2]))))


def fit_axis(points: list[np.ndarray], dirs: list[np.ndarray]) -> tuple[np.ndarray, np.ndarray]:
    """로드 축 점들/방향들로 축 직선 추정. 점이 충분히 떨어져 있으면 점들로 방향을 구함."""
    P = np.array(points)
    mean_dir = np.mean(dirs, axis=0)
    mean_dir /= np.linalg.norm(mean_dir)
    c = P.mean(axis=0)
    if len(P) >= 2 and np.linalg.norm(P.max(axis=0) - P.min(axis=0)) > 150.0:
        _, _, vt = np.linalg.svd(P - c)
        d = vt[0]
        if np.dot(d, mean_dir) < 0:
            d = -d
        return c, d / np.linalg.norm(d)
    return c, mean_dir


def intersect_plane_z(p0: np.ndarray, d: np.ndarray, z: float) -> np.ndarray | None:
    if abs(d[2]) < 1e-3:
        return None
    s = (z - p0[2]) / d[2]
    return p0 + s * d


# ---------------------------------------------------------------------------
# 지면 접지(grounded) 로드 모델
#   로드 좌표계(ROD): 원점 = 로드(마스트) 하단이 지면에 닿는 점, z = 로드 축 위쪽.
#   상태 벡터 s = [x, y, tilt_x(deg), tilt_y(deg), yaw(deg)]  (REF 좌표, z = ground)
#   깊이를 마커 크기에 의존하지 않고 '지면 구속 + 모든 코너 재투영' 으로 구하므로
#   카메라 방향(깊이) 오차가 크게 줄어든다.
# ---------------------------------------------------------------------------

def up_from_tilt(tx_deg: float, ty_deg: float) -> np.ndarray:
    u = np.array([np.tan(np.deg2rad(tx_deg)), np.tan(np.deg2rad(ty_deg)), 1.0])
    return u / np.linalg.norm(u)


def rot_from_z_to(u: np.ndarray) -> np.ndarray:
    """e_z 를 u 로 보내는 최소 회전."""
    z = np.array([0.0, 0.0, 1.0])
    v = np.cross(z, u)
    s, c = np.linalg.norm(v), float(np.dot(z, u))
    if s < 1e-12:
        return np.eye(3) if c > 0 else np.diag([1.0, -1.0, -1.0])
    rv = v / s * np.arctan2(s, c)
    return cv2.Rodrigues(rv.reshape(3, 1))[0]


def marker_in_rod_rotation(axis_dir_in_marker, yaw_deg: float = 0.0) -> np.ndarray:
    """R_rod_marker: 마커 좌표 → 로드 좌표. 로드 x 축 = 마커 법선의 축-수직 성분."""
    up_m = -np.asarray(axis_dir_in_marker, dtype=np.float64)
    up_m /= np.linalg.norm(up_m)
    ref = np.array([0.0, 0.0, 1.0]) if abs(up_m[2]) < 0.9 else np.array([1.0, 0.0, 0.0])
    x_r = ref - np.dot(ref, up_m) * up_m
    x_r /= np.linalg.norm(x_r)
    y_r = np.cross(up_m, x_r)
    R_marker_rod = np.column_stack([x_r, y_r, up_m])
    return rot_z(yaw_deg) @ R_marker_rod.T


def rod_pose(state) -> Pose:
    x, y, tx, ty, yaw = state[:5]
    return Pose(rot_from_z_to(up_from_tilt(tx, ty)) @ rot_z(yaw), [x, y, state[5] if len(state) > 5 else 0.0])


def rod_marker_pose(state, spec: dict, axis_dir_in_marker, ground_z: float) -> Pose:
    """REF 좌표계에서 로드 마커 포즈 T_ref_marker."""
    s = list(state[:5]) + [ground_z]
    ref_rod = rod_pose(s)
    R_rm = marker_in_rod_rotation(axis_dir_in_marker, spec.get("yaw_deg", 0.0))
    R = ref_rod.R @ R_rm
    axis_pt = ref_rod.apply([0.0, 0.0, float(spec["height_mm"])])
    return Pose(R, axis_pt - R @ np.asarray(spec["axis_point_in_marker_mm"], dtype=np.float64))


def initial_state_from_marker(ref_marker: Pose, spec: dict, axis_dir_in_marker,
                              collar_xy, tilt_xy) -> np.ndarray:
    R_rm = marker_in_rod_rotation(axis_dir_in_marker, spec.get("yaw_deg", 0.0))
    R_ref_rod = ref_marker.R @ R_rm.T
    M = rot_from_z_to(up_from_tilt(*tilt_xy)).T @ R_ref_rod
    yaw = np.degrees(np.arctan2(M[1, 0], M[0, 0]))
    return np.array([collar_xy[0], collar_xy[1], tilt_xy[0], tilt_xy[1], yaw], dtype=np.float64)


def refine_grounded(state0, observations, axis_dir_in_marker, ground_z, cam_ref: Pose,
                    K, dist, iters: int = 20, pixel_sigma: float = 0.25):
    """observations: [(spec, corners_px(4,2))]. Levenberg-Marquardt.
    반환: (state, rms_px, 1σ 공분산(5x5))"""
    def residual(s):
        res = []
        for spec, px in observations:
            pose = cam_ref @ rod_marker_pose(s, spec, axis_dir_in_marker, ground_z)
            proj, _ = cv2.projectPoints(square_corners(spec["size_mm"]), pose.rvec, pose.tvec, K, dist)
            res.append((proj.reshape(-1, 2) - px).ravel())
        return np.concatenate(res)

    steps = np.array([0.05, 0.05, 1e-3, 1e-3, 1e-3])
    s = np.asarray(state0, dtype=np.float64).copy()
    r = residual(s)
    lam = 1e-3
    J = None
    for _ in range(iters):
        J = np.empty((len(r), 5))
        for k in range(5):
            ds = np.zeros(5)
            ds[k] = steps[k]
            J[:, k] = (residual(s + ds) - residual(s - ds)) / (2 * steps[k])
        A, g = J.T @ J, J.T @ r
        improved = False
        for _ in range(8):
            delta = -np.linalg.solve(A + lam * np.diag(np.diag(A) + 1e-9), g)
            s_new = s + delta
            r_new = residual(s_new)
            if r_new @ r_new < r @ r:
                s, r, lam, improved = s_new, r_new, max(lam / 5, 1e-7), True
                break
            lam *= 10
        if not improved or np.all(np.abs(delta) < [1e-3, 1e-3, 1e-5, 1e-5, 1e-4]):
            break
    rms = float(np.sqrt(np.mean(r * r) * 2)) if len(r) else 0.0
    try:
        cov = np.linalg.inv(J.T @ J) * pixel_sigma ** 2
    except (np.linalg.LinAlgError, AttributeError):
        cov = np.full((5, 5), np.nan)
    return s, rms, cov
