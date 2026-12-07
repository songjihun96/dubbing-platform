"""OpenCV 기준 구현으로 지면 구속 모델 정밀도 확인 (가상 장면)."""
import sys
from pathlib import Path
import numpy as np
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from signalman.config import load_config
from signalman.detector import RodLocator
from signalman.synthetic import SyntheticScene


def test_grounded_model_submillimetre():
    cfg = load_config(None)
    # 로드 마커 2개가 모두 보이는 장면
    for seed, rod in enumerate([dict(x=300, y=-200, tilt_x=1.5, tilt_y=-1.0, yaw=-70),
                                dict(x=350, y=-350, tilt_x=-0.5, tilt_y=0.5, yaw=-80)]):
        sc = SyntheticScene(cfg, seed=seed)
        sc.rod.update(rod)
        m = RodLocator(cfg, sc.K, sc.dist).measure(sc.render())
        assert m.ok and m.model == "grounded" and m.n_rod == 2, m.reason
        assert np.hypot(*(m.collar[:2] - sc.collar()[:2])) < 2.0
        assert abs(m.tilt_x_deg - rod["tilt_x"]) < 0.2 and abs(m.tilt_y_deg - rod["tilt_y"]) < 0.2


def test_single_marker_reports_weak_precision():
    """마커 1개만 보이면 추정 정밀도(σ)가 커서 앱이 '확정'을 막아야 한다."""
    cfg = load_config(None)
    sc = SyntheticScene(cfg, seed=0)
    sc.rod.update(dict(x=-100, y=100, tilt_x=0.0, tilt_y=0.5, yaw=-80))
    m = RodLocator(cfg, sc.K, sc.dist).measure(sc.render())
    assert m.ok and m.n_rod == 1
    assert m.sigma_mm > cfg["tolerance"]["position_mm"]
