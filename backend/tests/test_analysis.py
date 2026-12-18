import asyncio
import json
import math
import tempfile
import unittest
from pathlib import Path
from time import monotonic
from unittest.mock import patch
from uuid import uuid4

import numpy as np

from backend.app.analysis.config import ANALYSIS_CONFIG_VERSION, AnalysisConfig
from backend.app.analysis.criteria import (
    evaluate_motion_criteria,
    map_distance_to_score,
    resolve_active_motion_indices,
    resolve_landmark_groups,
)
from backend.app.analysis.dtw import align_sequences_dtw
from backend.app.analysis.errors import AnalysisError
from backend.app.core.settings import Settings
from backend.app.database.sqlite import Database
from backend.app.main import create_app
from backend.app.vision.preprocessing import PIPELINE_VERSION, POINT_ORDER


def _asgi_request(
    app,
    method: str,
    path: str,
    *,
    json_body: dict | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[int, dict[str, str], bytes]:
    """Gọi trực tiếp ASGI app không cần phụ thuộc httpx2, đồng nhất với suite backend hiện hữu."""
    raw_body = json.dumps(json_body).encode("utf-8") if json_body is not None else b""
    req_headers = dict(headers or {})
    if json_body is not None and not any(k.lower() == "content-type" for k in req_headers):
        req_headers["Content-Type"] = "application/json"
    raw_headers = [
        (key.lower().encode("latin-1"), value.encode("latin-1"))
        for key, value in req_headers.items()
    ]
    scope = {
        "type": "http",
        "asgi": {"spec_version": "2.4"},
        "http_version": "1.1",
        "method": method,
        "path": path,
        "query_string": b"",
        "headers": raw_headers,
    }
    messages = []
    sent = False

    async def receive():
        nonlocal sent
        if not sent:
            sent = True
            return {"type": "http.request", "body": raw_body, "more_body": False}
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        messages.append(message)

    asyncio.run(app(scope, receive, send))
    response_headers = {
        k.decode("latin-1").lower(): v.decode("latin-1")
        for k, v in messages[0]["headers"]
    }
    body = b"".join(message.get("body", b"") for message in messages[1:])
    return messages[0]["status"], response_headers, body


def _build_hand_points(
    wrist_xy: tuple[float, float],
    *,
    side: float = 1.0,
    curl_angle: float = 0.0,
    scale: float = 1.0,
) -> list[list[float]]:
    """Tạo bộ 21 mốc bàn tay 2D có cấu trúc xương giải phẫu xác định để kiểm thử hình dạng khớp."""
    wx, wy = wrist_xy
    points: list[list[float]] = [[wx, wy]]
    finger_base_angles = (-0.95, -0.35, 0.0, 0.30, 0.60)
    bone_lengths = (0.14 * scale, 0.11 * scale, 0.08 * scale, 0.06 * scale)
    for base_angle in finger_base_angles:
        angle = (-math.pi / 2.0) + side * base_angle
        cx, cy = wx, wy
        for seg_idx, length in enumerate(bone_lengths):
            if seg_idx >= 1:
                angle += side * curl_angle
            cx = cx + length * math.cos(angle)
            cy = cy + length * math.sin(angle)
            points.append([cx, cy])
    return points


def _build_synthetic_sequence(
    *,
    num_frames: int = 24,
    duration_ms: float = 1600.0,
    include_left_hand: bool = True,
    include_right_hand: bool = True,
    pos_shift_right: tuple[float, float] = (0.0, 0.0),
    curl_right: float = 0.0,
    direction_angle_rad: float = 0.0,
    amplitude_scale: float = 1.0,
    static: bool = False,
    degenerate_right_hand: bool = False,
    warp_exponent: float = 1.0,
) -> tuple[list[float], list[list[list[float] | None]], list[list[bool]]]:
    """Sinh chuỗi chuẩn hóa [T, 50, 2] có kiểm soát cho các kịch bản biến dạng độc lập."""
    timestamps = [round(duration_ms * (i / max(num_frames - 1, 1)), 3) for i in range(num_frames)]
    points_seq: list[list[list[float] | None]] = []
    mask_seq: list[list[bool]] = []

    cos_dir = math.cos(direction_angle_rad)
    sin_dir = math.sin(direction_angle_rad)

    for idx in range(num_frames):
        progress = (idx / max(num_frames - 1, 1)) ** warp_exponent
        if static:
            dx_base = 0.0
            dy_base = 0.0
        else:
            raw_x = 0.60 * amplitude_scale * progress
            raw_y = -0.30 * amplitude_scale * math.sin(math.pi * progress)
            dx_base = raw_x * cos_dir - raw_y * sin_dir
            dy_base = raw_x * sin_dir + raw_y * cos_dir

        left_wrist = (-0.55 - dx_base * 0.5, 0.35 + dy_base * 0.5)
        right_wrist = (0.30 + dx_base + pos_shift_right[0], 0.35 + dy_base + pos_shift_right[1])
        left_elbow = (-0.65 - dx_base * 0.25, 0.25 + dy_base * 0.25)
        right_elbow = (
            0.55 + dx_base * 0.45 + pos_shift_right[0] * 0.5,
            0.25 + dy_base * 0.45 + pos_shift_right[1] * 0.5,
        )

        pose_points: list[list[float] | None] = [
            [-0.5, 0.0],
            [0.5, 0.0],
            [left_elbow[0], left_elbow[1]],
            [right_elbow[0], right_elbow[1]],
            [left_wrist[0], left_wrist[1]],
            [right_wrist[0], right_wrist[1]],
            [-0.35, 1.2],
            [0.35, 1.2],
        ]

        if include_left_hand:
            left_hand: list[list[float] | None] = _build_hand_points(left_wrist, side=-1.0, curl_angle=0.10)
        else:
            left_hand = [None] * 21

        if include_right_hand:
            if degenerate_right_hand:
                right_hand = [[right_wrist[0], right_wrist[1]] for _ in range(21)]
            else:
                right_hand = _build_hand_points(right_wrist, side=1.0, curl_angle=0.10 + curl_right)
        else:
            right_hand = [None] * 21

        frame_pts = pose_points + left_hand + right_hand
        frame_mask = [pt is not None for pt in frame_pts]
        points_seq.append(frame_pts)
        mask_seq.append(frame_mask)

    return timestamps, points_seq, mask_seq


def _build_artifact_payload(
    *,
    artifact_id: str | None = None,
    status: str = "ok",
    pipeline_version: str = PIPELINE_VERSION,
    point_order: tuple[str, ...] = POINT_ORDER,
    timestamps_ms: list[float],
    points: list[list[list[float] | None]],
    mask: list[list[bool]],
    dims: int = 2,
    include_skeleton: bool = True,
) -> dict:
    payload: dict = {
        "pipeline_version": pipeline_version,
        "status": status,
        "point_order": list(point_order),
        "normalized": {
            "status": status,
            "shape": [len(points), len(point_order), dims],
            "timestamps_ms": timestamps_ms,
            "points": points,
            "mask": mask,
        },
        "video": {
            "container": "mp4",
            "width": 640,
            "height": 480,
            "fps": 30.0,
            "frame_count": len(points),
            "duration_ms": timestamps_ms[-1] if timestamps_ms else 0.0,
            "input_mirrored": False,
        },
    }
    if artifact_id is not None:
        payload["id"] = artifact_id
    if include_skeleton:
        payload["skeleton"] = [
            {
                "timestamp_ms": ts,
                "points_px": [
                    [320.0 + pt[0] * 100.0, 240.0 + pt[1] * 100.0] if pt is not None else None
                    for pt in frame
                ],
                "edges": [[0, 1]],
            }
            for ts, frame in zip(timestamps_ms, points, strict=True)
        ]
    return payload


def _to_numpy(
    points: list[list[list[float] | None]],
    mask: list[list[bool]],
) -> tuple[np.ndarray, np.ndarray]:
    t_len = len(points)
    p_len = len(points[0])
    arr = np.full((t_len, p_len, 2), np.nan, dtype=np.float64)
    m_arr = np.asarray(mask, dtype=bool)
    for t_idx in range(t_len):
        for p_idx in range(p_len):
            if m_arr[t_idx, p_idx]:
                arr[t_idx, p_idx] = points[t_idx][p_idx]
    return arr, m_arr


class MotionAnalysisAlgorithmTests(unittest.TestCase):
    def setUp(self) -> None:
        self.config = AnalysisConfig()
        self.active_indices = resolve_active_motion_indices(POINT_ORDER)

    def test_identical_sequences_achieve_max_similarity_and_diagonal_dtw(self) -> None:
        ts, pts, msk = _build_synthetic_sequence(num_frames=20)
        u_arr, u_mask = _to_numpy(pts, msk)
        r_arr, r_mask = _to_numpy(pts, msk)

        alignment = align_sequences_dtw(
            u_arr, u_mask, tuple(ts), r_arr, r_mask, tuple(ts), self.active_indices, self.config
        )
        self.assertEqual(len(alignment.path), 20)
        self.assertAlmostEqual(alignment.total_cost, 0.0, places=9)
        self.assertAlmostEqual(alignment.normalized_cost, 0.0, places=9)
        for idx, pair in enumerate(alignment.path):
            self.assertEqual(pair.user_frame_index, idx)
            self.assertEqual(pair.reference_frame_index, idx)

        evaluation = evaluate_motion_criteria(
            u_arr, u_mask, r_arr, r_mask, POINT_ORDER, alignment, self.config
        )
        self.assertEqual(evaluation.status, "ok")
        self.assertEqual(evaluation.overall_score, 100.0)
        for name in ("position", "hand_shape", "motion_direction", "motion_amplitude"):
            crit = evaluation.criteria[name]
            self.assertEqual(crit.status, "ok")
            self.assertEqual(crit.distance, 0.0)
            self.assertEqual(crit.score, 100.0)
            self.assertEqual(crit.coverage, 1.0)

    def test_controlled_deformations_affect_target_criteria(self) -> None:
        ts_ref, pts_ref, msk_ref = _build_synthetic_sequence(num_frames=20, include_left_hand=False)
        r_arr, r_mask = _to_numpy(pts_ref, msk_ref)

        # 1) Biến dạng vị trí thuần túy (dịch dọc tay phải +0.45 độ rộng vai, vuông góc hướng tiến chính).
        ts_pos, pts_pos, msk_pos = _build_synthetic_sequence(
            num_frames=20, include_left_hand=False, pos_shift_right=(0.0, 0.45)
        )
        u_pos, um_pos = _to_numpy(pts_pos, msk_pos)
        align_pos = align_sequences_dtw(
            u_pos, um_pos, tuple(ts_pos), r_arr, r_mask, tuple(ts_ref), self.active_indices, self.config
        )
        eval_pos = evaluate_motion_criteria(u_pos, um_pos, r_arr, r_mask, POINT_ORDER, align_pos, self.config)
        self.assertEqual(eval_pos.status, "ok")
        self.assertLess(eval_pos.criteria["position"].score, 60.0)
        self.assertEqual(eval_pos.criteria["hand_shape"].score, 100.0)
        self.assertGreater(eval_pos.criteria["motion_direction"].score, 90.0)
        self.assertGreater(eval_pos.criteria["motion_amplitude"].score, 90.0)

        # 2) Biến dạng hình dạng bàn tay (gập khớp ngón tay phải thêm 0.65 rad).
        ts_hs, pts_hs, msk_hs = _build_synthetic_sequence(
            num_frames=20, include_left_hand=False, curl_right=0.65
        )
        u_hs, um_hs = _to_numpy(pts_hs, msk_hs)
        align_hs = align_sequences_dtw(
            u_hs, um_hs, tuple(ts_hs), r_arr, r_mask, tuple(ts_ref), self.active_indices, self.config
        )
        eval_hs = evaluate_motion_criteria(u_hs, um_hs, r_arr, r_mask, POINT_ORDER, align_hs, self.config)
        self.assertEqual(eval_hs.status, "ok")
        self.assertLess(eval_hs.criteria["hand_shape"].score, 70.0)
        self.assertGreater(eval_hs.criteria["hand_shape"].distance, 0.4)

        # 3) Biến dạng hướng chuyển động (xoay quỹ đạo 180 độ ngược hướng).
        ts_dir, pts_dir, msk_dir = _build_synthetic_sequence(
            num_frames=20, include_left_hand=False, direction_angle_rad=math.pi
        )
        u_dir, um_dir = _to_numpy(pts_dir, msk_dir)
        align_dir = align_sequences_dtw(
            u_dir, um_dir, tuple(ts_dir), r_arr, r_mask, tuple(ts_ref), self.active_indices, self.config
        )
        eval_dir = evaluate_motion_criteria(u_dir, um_dir, r_arr, r_mask, POINT_ORDER, align_dir, self.config)
        self.assertEqual(eval_dir.status, "ok")
        self.assertLess(eval_dir.criteria["motion_direction"].score, 25.0)
        self.assertGreater(eval_dir.criteria["motion_direction"].distance, 1.4)

        # 4) Biến dạng biên độ chuyển động (nhỏ 0.35x và lớn 2.0x).
        ts_small, pts_small, msk_small = _build_synthetic_sequence(
            num_frames=20, include_left_hand=False, amplitude_scale=0.35
        )
        u_small, um_small = _to_numpy(pts_small, msk_small)
        align_small = align_sequences_dtw(
            u_small, um_small, tuple(ts_small), r_arr, r_mask, tuple(ts_ref), self.active_indices, self.config
        )
        eval_small = evaluate_motion_criteria(u_small, um_small, r_arr, r_mask, POINT_ORDER, align_small, self.config)
        self.assertEqual(eval_small.status, "ok")
        self.assertLess(eval_small.criteria["motion_amplitude"].score, 50.0)
        self.assertLess(eval_small.criteria["motion_amplitude"].details["amplitude_ratio"], 0.6)
        self.assertTrue(any(item.code == "motion_amplitude_smaller" for item in eval_small.feedback))

        ts_large, pts_large, msk_large = _build_synthetic_sequence(
            num_frames=20, include_left_hand=False, amplitude_scale=2.0
        )
        u_large, um_large = _to_numpy(pts_large, msk_large)
        align_large = align_sequences_dtw(
            u_large, um_large, tuple(ts_large), r_arr, r_mask, tuple(ts_ref), self.active_indices, self.config
        )
        eval_large = evaluate_motion_criteria(u_large, um_large, r_arr, r_mask, POINT_ORDER, align_large, self.config)
        self.assertEqual(eval_large.status, "ok")
        self.assertLess(eval_large.criteria["motion_amplitude"].score, 60.0)
        self.assertGreater(eval_large.criteria["motion_amplitude"].details["amplitude_ratio"], 1.5)
        self.assertTrue(any(item.code == "motion_amplitude_larger" for item in eval_large.feedback))

    def test_different_frame_counts_and_time_warp_align_monotonically(self) -> None:
        ts_ref, pts_ref, msk_ref = _build_synthetic_sequence(num_frames=32, duration_ms=2000.0)
        ts_usr, pts_usr, msk_usr = _build_synthetic_sequence(
            num_frames=18, duration_ms=1100.0, warp_exponent=1.25
        )
        u_arr, u_mask = _to_numpy(pts_usr, msk_usr)
        r_arr, r_mask = _to_numpy(pts_ref, msk_ref)

        alignment = align_sequences_dtw(
            u_arr, u_mask, tuple(ts_usr), r_arr, r_mask, tuple(ts_ref), self.active_indices, self.config
        )
        self.assertEqual(alignment.path[0].user_frame_index, 0)
        self.assertEqual(alignment.path[0].reference_frame_index, 0)
        self.assertEqual(alignment.path[-1].user_frame_index, 17)
        self.assertEqual(alignment.path[-1].reference_frame_index, 31)

        for prev, curr in zip(alignment.path, alignment.path[1:]):
            self.assertGreaterEqual(curr.user_frame_index, prev.user_frame_index)
            self.assertGreaterEqual(curr.reference_frame_index, prev.reference_frame_index)
            self.assertGreater(
                (curr.user_frame_index - prev.user_frame_index)
                + (curr.reference_frame_index - prev.reference_frame_index),
                0,
            )

        evaluation = evaluate_motion_criteria(
            u_arr, u_mask, r_arr, r_mask, POINT_ORDER, alignment, self.config
        )
        self.assertEqual(evaluation.status, "ok")
        self.assertIsNotNone(evaluation.overall_score)
        self.assertGreater(evaluation.overall_score, 85.0)

    def test_static_one_sided_static_degenerate_swapped_hands_and_face_exclusion(self) -> None:
        # 1) Hai chuỗi đứng yên hoàn toàn: không chấm 100 giả và không sinh overall.
        ts_s, pts_s, msk_s = _build_synthetic_sequence(num_frames=16, static=True)
        arr_s, mask_s = _to_numpy(pts_s, msk_s)
        align_s = align_sequences_dtw(
            arr_s, mask_s, tuple(ts_s), arr_s, mask_s, tuple(ts_s), self.active_indices, self.config
        )
        eval_s = evaluate_motion_criteria(arr_s, mask_s, arr_s, mask_s, POINT_ORDER, align_s, self.config)
        self.assertEqual(eval_s.status, "insufficient_data")
        self.assertIsNone(eval_s.overall_score)
        self.assertEqual(eval_s.criteria["position"].status, "ok")
        self.assertEqual(eval_s.criteria["hand_shape"].status, "ok")
        self.assertEqual(eval_s.criteria["motion_direction"].status, "unavailable")
        self.assertEqual(eval_s.criteria["motion_direction"].reason, "static_or_near_zero_motion")
        self.assertIsNone(eval_s.criteria["motion_direction"].score)
        self.assertEqual(eval_s.criteria["motion_amplitude"].status, "unavailable")
        self.assertEqual(eval_s.criteria["motion_amplitude"].reason, "static_or_near_zero_displacement")
        self.assertIsNone(eval_s.criteria["motion_amplitude"].score)

        # 2) Người dùng đứng yên trong khi mẫu di chuyển -> phải phạt cả hướng và biên độ, không cho 100.
        ts_m, pts_m, msk_m = _build_synthetic_sequence(num_frames=16, static=False)
        arr_m, mask_m = _to_numpy(pts_m, msk_m)
        align_sm = align_sequences_dtw(
            arr_s, mask_s, tuple(ts_s), arr_m, mask_m, tuple(ts_m), self.active_indices, self.config
        )
        eval_sm = evaluate_motion_criteria(arr_s, mask_s, arr_m, mask_m, POINT_ORDER, align_sm, self.config)
        self.assertEqual(eval_sm.status, "ok")
        self.assertEqual(eval_sm.criteria["motion_direction"].status, "ok")
        self.assertLess(eval_sm.criteria["motion_direction"].score, 40.0)
        self.assertEqual(eval_sm.criteria["motion_amplitude"].status, "ok")
        self.assertLess(eval_sm.criteria["motion_amplitude"].score, 25.0)

        # 3) Hình học bàn tay suy biến (vector cạnh 0 -> không NaN, hand_shape unavailable, overall null).
        ts_d, pts_d, msk_d = _build_synthetic_sequence(
            num_frames=16, include_left_hand=False, degenerate_right_hand=True
        )
        ts_ok, pts_ok, msk_ok = _build_synthetic_sequence(num_frames=16, include_left_hand=False)
        arr_d, mask_d = _to_numpy(pts_d, msk_d)
        arr_ok, mask_ok = _to_numpy(pts_ok, msk_ok)
        align_d = align_sequences_dtw(
            arr_d, mask_d, tuple(ts_d), arr_ok, mask_ok, tuple(ts_ok), self.active_indices, self.config
        )
        eval_d = evaluate_motion_criteria(arr_d, mask_d, arr_ok, mask_ok, POINT_ORDER, align_d, self.config)
        self.assertEqual(eval_d.status, "insufficient_data")
        self.assertIsNone(eval_d.overall_score)
        self.assertEqual(eval_d.criteria["hand_shape"].status, "unavailable")
        self.assertEqual(eval_d.criteria["hand_shape"].reason, "degenerate_hand_geometry")
        self.assertIsNone(eval_d.criteria["hand_shape"].score)

        # 4) Người dùng chỉ có tay trái, mẫu chỉ có tay phải -> không tự đảo tay, từ chối căn chỉnh.
        ts_l, pts_l, msk_l = _build_synthetic_sequence(
            num_frames=16, include_left_hand=True, include_right_hand=False
        )
        arr_l, mask_l = _to_numpy(pts_l, msk_l)
        with self.assertRaises(AnalysisError) as ctx:
            align_sequences_dtw(
                arr_l, mask_l, tuple(ts_l), arr_ok, mask_ok, tuple(ts_ok), self.active_indices, self.config
            )
        self.assertEqual(ctx.exception.status, 422)
        self.assertEqual(ctx.exception.code, "dtw_alignment_failed")

        # 5) Loại trừ hoàn toàn mốc khuôn mặt.
        custom_order = ("face.nose", "face_left_eye") + POINT_ORDER[8:]
        groups = resolve_landmark_groups(custom_order)
        active = resolve_active_motion_indices(custom_order)
        self.assertNotIn(0, active)
        self.assertNotIn(1, active)
        for indices in groups.values():
            self.assertNotIn(0, indices)
            self.assertNotIn(1, indices)

    def test_limits_timeout_and_monotonic_score_mapping(self) -> None:
        self.assertEqual(map_distance_to_score(0.0, 0.5), 100.0)
        scores = [map_distance_to_score(d, 0.5) for d in (0.0, 0.1, 0.25, 0.5, 1.0, 2.0)]
        for prev, curr in zip(scores, scores[1:]):
            self.assertGreater(prev, curr)
            self.assertGreaterEqual(curr, 0.0)
            self.assertLessEqual(prev, 100.0)

        ts, pts, msk = _build_synthetic_sequence(num_frames=16)
        arr, mask = _to_numpy(pts, msk)

        tight_cfg = AnalysisConfig(max_frames_per_sequence=12, max_dtw_cells=100)
        with self.assertRaises(AnalysisError) as limit_ctx:
            align_sequences_dtw(arr, mask, tuple(ts), arr, mask, tuple(ts), self.active_indices, tight_cfg)
        self.assertEqual(limit_ctx.exception.status, 422)
        self.assertEqual(limit_ctx.exception.code, "sequence_limit_exceeded")

        with self.assertRaises(AnalysisError) as timeout_ctx:
            align_sequences_dtw(
                arr,
                mask,
                tuple(ts),
                arr,
                mask,
                tuple(ts),
                self.active_indices,
                self.config,
                deadline=monotonic() - 1.0,
            )
        self.assertEqual(timeout_ctx.exception.status, 408)
        self.assertEqual(timeout_ctx.exception.code, "analysis_timeout")


class MotionAnalysisApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.storage_root = (Path(self._tmp.name) / "storage").resolve()
        (self.storage_root / "landmarks").mkdir(parents=True, exist_ok=True)
        (self.storage_root / "references" / "tech_sample").mkdir(parents=True, exist_ok=True)

        self.database = Database(self.storage_root)
        self.database.initialize()

        self.settings = Settings(storage_root=self.storage_root)
        self.app = create_app(self.settings)
        self.app.state.database = self.database

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _insert_reference(
        self,
        term: str,
        landmarks_rel_path: str | None,
        video_rel_path: str | None = None,
    ) -> int:
        with self.database.transaction() as conn:
            cur = conn.execute("INSERT INTO vocabulary (term) VALUES (?)", (term,))
            vocab_id = int(cur.lastrowid)
            cur = conn.execute(
                "INSERT INTO reference_samples (vocabulary_id, video_path, landmarks_path) VALUES (?, ?, ?)",
                (vocab_id, video_rel_path, landmarks_rel_path),
            )
            return int(cur.lastrowid)

    def _write_clip_artifact(self, clip_id: str, payload: dict) -> Path:
        path = self.storage_root / "landmarks" / f"{clip_id}.json"
        path.write_text(json.dumps(payload), encoding="utf-8")
        return path

    def _write_reference_artifact(self, rel_path: str, payload: dict) -> Path:
        path = self.storage_root / Path(*rel_path.split("/"))
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(payload), encoding="utf-8")
        return path

    def test_compare_api_happy_path_repeatability_cors_and_readonly_guarantees(self) -> None:
        ts_ref, pts_ref, msk_ref = _build_synthetic_sequence(num_frames=24, duration_ms=1500.0)
        ts_usr, pts_usr, msk_usr = _build_synthetic_sequence(
            num_frames=18, duration_ms=1200.0, pos_shift_right=(0.25, 0.0)
        )
        clip_id = str(uuid4())
        clip_path = self._write_clip_artifact(
            clip_id,
            _build_artifact_payload(
                artifact_id=clip_id,
                timestamps_ms=ts_usr,
                points=pts_usr,
                mask=msk_usr,
            ),
        )
        ref_rel = "references/tech_sample/ref_01.json"
        ref_path = self._write_reference_artifact(
            ref_rel,
            _build_artifact_payload(
                timestamps_ms=ts_ref,
                points=pts_ref,
                mask=msk_ref,
            ),
        )
        ref_id = self._insert_reference("Tech Fixture Alpha", ref_rel)

        db_path = self.storage_root / "database" / "twinkling-motion.sqlite3"
        db_before = db_path.read_bytes()
        clip_before = clip_path.read_bytes()
        ref_before = ref_path.read_bytes()

        # Config endpoint + CORS preflight.
        cfg_status, cfg_headers, cfg_raw = _asgi_request(self.app, "GET", "/api/analysis/config")
        self.assertEqual(cfg_status, 200)
        self.assertEqual(cfg_headers.get("cache-control"), "no-store")
        cfg_body = json.loads(cfg_raw)
        self.assertEqual(cfg_body["config_version"], ANALYSIS_CONFIG_VERSION)
        self.assertTrue(cfg_body["provisional"])
        self.assertAlmostEqual(sum(cfg_body["weights"].values()), 1.0, places=6)

        opt_status, opt_headers, _ = _asgi_request(
            self.app,
            "OPTIONS",
            "/api/analysis/compare",
            headers={
                "Origin": "http://localhost:5173",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "Content-Type",
            },
        )
        self.assertEqual(opt_status, 200)
        self.assertEqual(opt_headers.get("access-control-allow-origin"), "http://localhost:5173")

        # Gọi đối chiếu hai lần xác minh kết quả tái lập hoàn toàn.
        s1, h1, b1 = _asgi_request(
            self.app,
            "POST",
            "/api/analysis/compare",
            json_body={"clip_id": clip_id, "reference_id": ref_id},
            headers={"Origin": "http://localhost:5173"},
        )
        s2, _, b2 = _asgi_request(
            self.app,
            "POST",
            "/api/analysis/compare",
            json_body={"clip_id": clip_id, "reference_id": ref_id},
        )
        self.assertEqual(s1, 200)
        self.assertEqual(s2, 200)
        self.assertEqual(h1.get("cache-control"), "no-store")
        self.assertEqual(h1.get("access-control-allow-origin"), "http://localhost:5173")

        body1 = json.loads(b1)
        body2 = json.loads(b2)
        self.assertEqual(body1, body2)

        self.assertEqual(body1["status"], "ok")
        self.assertEqual(body1["clip_id"], clip_id)
        self.assertEqual(body1["reference_id"], ref_id)
        self.assertEqual(body1["vocabulary_term"], "Tech Fixture Alpha")
        self.assertTrue(body1["provisional"])
        self.assertEqual(body1["config_version"], ANALYSIS_CONFIG_VERSION)
        self.assertGreaterEqual(body1["overall_score"], 0.0)
        self.assertLessEqual(body1["overall_score"], 100.0)
        self.assertEqual(body1["media"]["user_landmarks_url"], f"/api/vision/clips/{clip_id}/landmarks")
        self.assertEqual(body1["media"]["reference_landmarks_url"], f"/api/dictionary/references/{ref_id}/landmarks")
        self.assertIsNone(body1["media"]["reference_video_url"])
        self.assertGreater(len(body1["alignment"]["path"]), 0)
        self.assertGreater(len(body1["group_deviations"]), 0)
        self.assertGreater(len(body1["representative_frame_pairs"]), 0)
        self.assertGreater(len(body1["feedback"]), 0)

        # Tuyệt đối không lộ đường dẫn filesystem trong response.
        serialized = b1.decode("utf-8")
        self.assertNotIn(str(self.storage_root), serialized)
        self.assertNotIn("references/tech_sample", serialized)

        # Bảo toàn nguyên vẹn DB và artifact nguồn; không lưu attempts/attempt_results.
        self.assertEqual(db_path.read_bytes(), db_before)
        self.assertEqual(clip_path.read_bytes(), clip_before)
        self.assertEqual(ref_path.read_bytes(), ref_before)
        with self.database.read_only() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM attempts").fetchone()[0], 0)
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM attempt_results").fetchone()[0], 0)

    def test_validation_missing_incompatible_database_unavailable_and_regression(self) -> None:
        ts, pts, msk = _build_synthetic_sequence(num_frames=16)
        valid_clip_id = str(uuid4())
        self._write_clip_artifact(
            valid_clip_id,
            _build_artifact_payload(artifact_id=valid_clip_id, timestamps_ms=ts, points=pts, mask=msk),
        )

        ref_ok_rel = "references/tech_sample/ok.json"
        self._write_reference_artifact(
            ref_ok_rel, _build_artifact_payload(timestamps_ms=ts, points=pts, mask=msk)
        )
        ref_ok_id = self._insert_reference("Fixture OK", ref_ok_rel)
        ref_no_lm_id = self._insert_reference(
            "Fixture Video Only", None, video_rel_path="references/tech_sample/video_only.mp4"
        )
        ref_missing_file_id = self._insert_reference("Fixture Missing File", "references/tech_sample/missing.json")
        ref_bad_path_id = self._insert_reference("Fixture Bad Path", "../landmarks/escape.json")

        ref_bad_pipe_rel = "references/tech_sample/bad_pipe.json"
        self._write_reference_artifact(
            ref_bad_pipe_rel,
            _build_artifact_payload(pipeline_version="0.9.9-other", timestamps_ms=ts, points=pts, mask=msk),
        )
        ref_bad_pipe_id = self._insert_reference("Fixture Bad Pipe", ref_bad_pipe_rel)

        swapped_order = tuple(
            name.replace("left_hand.", "TEMP.").replace("right_hand.", "left_hand.").replace("TEMP.", "right_hand.")
            for name in POINT_ORDER
        )
        ref_bad_order_rel = "references/tech_sample/bad_order.json"
        self._write_reference_artifact(
            ref_bad_order_rel,
            _build_artifact_payload(point_order=swapped_order, timestamps_ms=ts, points=pts, mask=msk),
        )
        ref_bad_order_id = self._insert_reference("Fixture Swapped Order", ref_bad_order_rel)

        pts_3d = [[([pt[0], pt[1], 0.0] if pt is not None else None) for pt in frame] for frame in pts]
        ref_3d_rel = "references/tech_sample/dims_3d.json"
        self._write_reference_artifact(
            ref_3d_rel,
            _build_artifact_payload(timestamps_ms=ts, points=pts_3d, mask=msk, dims=3),
        )
        ref_3d_id = self._insert_reference("Fixture 3D", ref_3d_rel)

        insuff_clip_id = str(uuid4())
        self._write_clip_artifact(
            insuff_clip_id,
            _build_artifact_payload(
                artifact_id=insuff_clip_id, status="insufficient_data", timestamps_ms=ts, points=pts, mask=msk
            ),
        )

        nan_clip_id = str(uuid4())
        (self.storage_root / "landmarks" / f"{nan_clip_id}.json").write_text(
            '{"id":"' + nan_clip_id + '","status":"ok","normalized":{"timestamps_ms":[NaN]}}',
            encoding="utf-8",
        )

        # Extra field và input không hợp lệ -> 422.
        for bad_payload in (
            {"clip_id": valid_clip_id, "reference_id": ref_ok_id, "path": "storage/x.json"},
            {"clip_id": valid_clip_id, "reference_id": 0},
            {"clip_id": valid_clip_id, "reference_id": -2},
            {"clip_id": valid_clip_id, "reference_id": True},
            {"clip_id": "not-a-uuid", "reference_id": ref_ok_id},
        ):
            status, _, _ = _asgi_request(self.app, "POST", "/api/analysis/compare", json_body=bad_payload)
            self.assertEqual(status, 422)

        # 404 các trường hợp thiếu clip / reference / landmarks.
        checks_404 = (
            ({"clip_id": str(uuid4()), "reference_id": ref_ok_id}, "clip_not_found"),
            ({"clip_id": valid_clip_id, "reference_id": 99999}, "reference_not_found"),
            ({"clip_id": valid_clip_id, "reference_id": ref_no_lm_id}, "reference_landmarks_not_configured"),
            ({"clip_id": valid_clip_id, "reference_id": ref_missing_file_id}, "reference_landmarks_file_missing"),
        )
        for payload, expected_code in checks_404:
            status, _, raw = _asgi_request(self.app, "POST", "/api/analysis/compare", json_body=payload)
            self.assertEqual(status, 404)
            self.assertEqual(json.loads(raw)["detail"]["code"], expected_code)
            self.assertNotIn("references/tech_sample", raw.decode("utf-8"))

        # 422 boundary, mismatch, insufficient_data, NaN.
        checks_422 = (
            ({"clip_id": valid_clip_id, "reference_id": ref_bad_path_id}, "invalid_reference_path"),
            ({"clip_id": valid_clip_id, "reference_id": ref_bad_pipe_id}, "incompatible_pipeline_version"),
            ({"clip_id": valid_clip_id, "reference_id": ref_bad_order_id}, "incompatible_point_order"),
            ({"clip_id": valid_clip_id, "reference_id": ref_3d_id}, "incompatible_coordinate_dims"),
            ({"clip_id": insuff_clip_id, "reference_id": ref_ok_id}, "clip_insufficient_data"),
            ({"clip_id": nan_clip_id, "reference_id": ref_ok_id}, "invalid_clip_artifact"),
        )
        for payload, expected_code in checks_422:
            status, _, raw = _asgi_request(self.app, "POST", "/api/analysis/compare", json_body=payload)
            self.assertEqual(status, 422)
            self.assertEqual(json.loads(raw)["detail"]["code"], expected_code)
            self.assertNotIn("escape.json", raw.decode("utf-8"))

        # 503 khi SQLite không khả dụng.
        with patch.object(Database, "read_only", side_effect=OSError("db unreachable")):
            status_503, _, raw_503 = _asgi_request(
                self.app, "POST", "/api/analysis/compare", json_body={"clip_id": valid_clip_id, "reference_id": ref_ok_id}
            )
        self.assertEqual(status_503, 503)
        self.assertEqual(json.loads(raw_503)["detail"]["code"], "database_unavailable")

        # 408 khi quá giới hạn timeout.
        timeout_app = create_app(
            Settings(storage_root=self.storage_root, analysis=AnalysisConfig(max_analysis_seconds=1e-9))
        )
        timeout_app.state.database = self.database
        status_408, _, raw_408 = _asgi_request(
            timeout_app,
            "POST",
            "/api/analysis/compare",
            json_body={"clip_id": valid_clip_id, "reference_id": ref_ok_id},
        )
        self.assertEqual(status_408, 408)
        self.assertEqual(json.loads(raw_408)["detail"]["code"], "analysis_timeout")

        # OpenAPI & không hồi quy endpoint cũ.
        s_oa, _, b_oa = _asgi_request(self.app, "GET", "/openapi.json")
        self.assertEqual(s_oa, 200)
        openapi = json.loads(b_oa)
        self.assertIn("/api/analysis/compare", openapi["paths"])
        self.assertIn("/api/analysis/config", openapi["paths"])
        self.assertEqual(_asgi_request(self.app, "GET", "/api/health")[0], 200)
        self.assertEqual(_asgi_request(self.app, "GET", "/api/recognition/status")[0], 200)
        self.assertEqual(_asgi_request(self.app, "GET", "/api/dictionary/vocabulary")[0], 200)

    def test_custom_non_50_point_pipeline_supported_via_config(self) -> None:
        hands_only_order = tuple(name for name in POINT_ORDER if name.startswith("right_hand."))
        ts, pts_50, msk_50 = _build_synthetic_sequence(num_frames=14, include_left_hand=False)
        pts_21 = [frame[29:] for frame in pts_50]
        msk_21 = [row[29:] for row in msk_50]

        clip_id = str(uuid4())
        self._write_clip_artifact(
            clip_id,
            _build_artifact_payload(
                artifact_id=clip_id,
                pipeline_version="0.2.0-ml-test",
                point_order=hands_only_order,
                timestamps_ms=ts,
                points=pts_21,
                mask=msk_21,
            ),
        )
        ref_rel = "references/tech_sample/hands_21.json"
        self._write_reference_artifact(
            ref_rel,
            _build_artifact_payload(
                pipeline_version="0.2.0-ml-test",
                point_order=hands_only_order,
                timestamps_ms=ts,
                points=pts_21,
                mask=msk_21,
            ),
        )
        ref_id = self._insert_reference("Hands 21 Fixture", ref_rel)

        custom_settings = Settings(
            storage_root=self.storage_root,
            analysis=AnalysisConfig(supported_pipeline_versions=("0.2.0-ml-test",)),
        )
        custom_app = create_app(custom_settings)
        custom_app.state.database = self.database
        status, _, raw = _asgi_request(
            custom_app,
            "POST",
            "/api/analysis/compare",
            json_body={"clip_id": clip_id, "reference_id": ref_id},
        )
        self.assertEqual(status, 200)
        body = json.loads(raw)
        self.assertEqual(body["status"], "ok")
        self.assertEqual(body["overall_score"], 100.0)
        self.assertEqual(body["user_normalized_shape"], [14, 21, 2])


if __name__ == "__main__":
    unittest.main()
