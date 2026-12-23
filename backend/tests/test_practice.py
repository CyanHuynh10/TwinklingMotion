import asyncio
import hashlib
import json
import math
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from backend.app.analysis.config import ANALYSIS_CONFIG_VERSION, AnalysisConfig
from backend.app.api.practice import create_practice_router
from backend.app.core.settings import Settings
from backend.app.database.sqlite import Database
from backend.app.main import create_app
from backend.app.practice.constants import (
    PRACTICE_DATASET_PARTITION,
    TARGET_VOCABULARY_CLASSES,
    UNKNOWN_DISPLAY_LABEL,
    resolve_target_vocabulary_class,
)
from backend.app.recognition.adapter import (
    MockRecognitionAdapter,
    RecognitionAdapter,
    RecognitionResult,
    RecognitionService,
)
from backend.app.recognition.artifact import RecognitionInput
from backend.app.recognition.config import RecognitionConfig
from backend.app.vision.preprocessing import PIPELINE_VERSION, POINT_ORDER, SKELETON_EDGES


def _asgi_request(
    app,
    method: str,
    path: str,
    *,
    json_body: dict | None = None,
    raw_body: bytes | None = None,
    query_string: str = "",
    headers: dict[str, str] | None = None,
) -> tuple[int, dict[str, str], bytes]:
    """Gọi trực tiếp ASGI app không phụ thuộc server mạng ngoài."""
    if raw_body is not None:
        payload_bytes = raw_body
    elif json_body is not None:
        payload_bytes = json.dumps(json_body).encode("utf-8")
    else:
        payload_bytes = b""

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
        "query_string": query_string.encode("latin-1"),
        "headers": raw_headers,
    }
    messages = []
    sent = False

    async def receive():
        nonlocal sent
        if not sent:
            sent = True
            return {"type": "http.request", "body": payload_bytes, "more_body": False}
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
            cx += length * math.cos(angle)
            cy += length * math.sin(angle)
            points.append([round(cx, 6), round(cy, 6)])
    return points


def _build_artifact_payload(
    artifact_id: str,
    *,
    pipeline_version: str = PIPELINE_VERSION,
    status: str = "ok",
    num_frames: int = 20,
    raw_frame_count: int = 40,
    duration_ms: float = 1600.0,
    pos_shift_right: tuple[float, float] = (0.0, 0.0),
    curl_right: float = 0.0,
    amplitude_scale: float = 1.0,
    static: bool = False,
    include_hands: bool = True,
    point_order: list[str] | None = None,
) -> dict:
    """Tạo fixture artifact kỹ thuật đầy đủ cấu trúc Vision Phase 04 (không phải dữ liệu VSL thật)."""
    order = point_order or list(POINT_ORDER)
    point_count = len(order)
    timestamps = [round(duration_ms * (i / max(num_frames - 1, 1)), 3) for i in range(num_frames)]

    norm_points: list[list[list[float] | None]] = []
    norm_mask: list[list[bool]] = []
    for idx in range(num_frames):
        progress = idx / max(num_frames - 1, 1)
        dx = 0.0 if static else 0.60 * amplitude_scale * progress
        dy = 0.0 if static else -0.30 * amplitude_scale * math.sin(math.pi * progress)

        left_wrist = (-0.55 - dx * 0.5, 0.35 + dy * 0.5)
        right_wrist = (0.30 + dx + pos_shift_right[0], 0.35 + dy + pos_shift_right[1])
        left_elbow = (-0.65 - dx * 0.25, 0.25 + dy * 0.25)
        right_elbow = (
            0.55 + dx * 0.45 + pos_shift_right[0] * 0.5,
            0.25 + dy * 0.45 + pos_shift_right[1] * 0.5,
        )

        pose_points: list[list[float] | None] = [
            [-0.5, 0.0],
            [0.5, 0.0],
            [round(left_elbow[0], 6), round(left_elbow[1], 6)],
            [round(right_elbow[0], 6), round(right_elbow[1], 6)],
            [round(left_wrist[0], 6), round(left_wrist[1], 6)],
            [round(right_wrist[0], 6), round(right_wrist[1], 6)],
            [-0.35, 1.2],
            [0.35, 1.2],
        ]
        if include_hands and status == "ok":
            left_hand: list[list[float] | None] = _build_hand_points(left_wrist, side=-1.0, curl_angle=0.10)
            right_hand: list[list[float] | None] = _build_hand_points(right_wrist, side=1.0, curl_angle=curl_right)
        else:
            left_hand = [None] * 21
            right_hand = [None] * 21

        full_row = (pose_points + left_hand + right_hand)[:point_count]
        if status == "insufficient_data":
            full_row = [None] * point_count
        norm_points.append(full_row)
        norm_mask.append([pt is not None for pt in full_row])

    # Raw & skeleton có số khung khác normalized (40 vs 20) để xác minh mapping timestamp_ms.
    raw_frames = []
    skeleton_frames = []
    for f_idx in range(raw_frame_count):
        ts = round(duration_ms * (f_idx / max(raw_frame_count - 1, 1)), 3)
        raw_pts: list[dict | None] = [None] * point_count
        skel_pts: list[list[float] | None] = [None] * point_count
        if status == "ok":
            raw_pts[0] = {"x": 0.35, "y": 0.35, "z": 0.0, "visibility": 0.95, "presence": 0.95}
            raw_pts[1] = {"x": 0.65, "y": 0.35, "z": 0.0, "visibility": 0.95, "presence": 0.95}
            skel_pts[0] = [224.0, 168.0]
            skel_pts[1] = [416.0, 168.0]
            if include_hands and point_count > 29:
                raw_pts[29] = {"x": 0.60, "y": 0.55, "z": -0.02, "visibility": None, "presence": None}
                skel_pts[29] = [384.0, 264.0]
        raw_frames.append(
            {
                "timestamp_ms": ts,
                "timestamp_source": "fps_estimate",
                "handedness_scores": {"right_hand": 0.95} if include_hands else {},
                "points": raw_pts,
                "mask": [pt is not None for pt in raw_pts],
            }
        )
        edges = (
            [[a, b] for a, b in SKELETON_EDGES if a < point_count and b < point_count and skel_pts[a] is not None and skel_pts[b] is not None]
            if status == "ok"
            else []
        )
        skeleton_frames.append({"timestamp_ms": ts, "points_px": skel_pts, "edges": edges})

    return {
        "id": artifact_id,
        "status": status,
        "pipeline_version": pipeline_version,
        "video": {
            "container": "mp4",
            "width": 640,
            "height": 480,
            "fps": 25.0,
            "frame_count": raw_frame_count,
            "duration_ms": duration_ms,
            "input_mirrored": False,
        },
        "artifact_url": f"/api/vision/clips/{artifact_id}/landmarks",
        "config": {"target_frames": num_frames},
        "point_order": order,
        "raw": raw_frames,
        "normalized": {
            "status": status,
            "shape": [num_frames, point_count, 2],
            "timestamps_ms": timestamps,
            "points": norm_points,
            "mask": norm_mask,
            "spatial_frames": [],
        },
        "skeleton": skeleton_frames,
    }


def _write_minimal_mp4(path: Path, *, frame_count: int = 8) -> None:
    """Tạo tệp MP4 kỹ thuật hợp lệ bằng OpenCV (có đủ ftyp/mdat/moov) cho fixture biệt lập."""
    import cv2
    import numpy as np

    path.parent.mkdir(parents=True, exist_ok=True)
    writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), 12, (96, 64))
    if not writer.isOpened():
        raise RuntimeError("OpenCV VideoWriter could not open mp4v target.")
    try:
        for index in range(frame_count):
            frame = np.full((64, 96, 3), 25 + index * 12, dtype=np.uint8)
            writer.write(frame)
    finally:
        writer.release()


class _StubRealAdapter(RecognitionAdapter):
    """Stub chỉ dùng trong unit test để kiểm chứng hành vi tách biệt khi Real classifier trả lớp khác hoặc rejected."""

    mode = "real"
    is_mock = False
    adapter_name = "stub-real-vocab-test"

    def __init__(self, *, status: str = "ok", label: str | None = "xe_máy", confidence: float | None = 0.91, rejection_reason: str | None = None) -> None:
        self._status = status
        self._label = label
        self._confidence = confidence
        self._rejection_reason = rejection_reason

    def is_available(self) -> bool:
        return True

    def unavailable_reason(self) -> str | None:
        return None

    def predict(self, clip_input: RecognitionInput) -> RecognitionResult:
        return RecognitionResult(
            clip_id=clip_input.clip_id,
            status=self._status,  # type: ignore[arg-type]
            mode="real",
            is_mock=False,
            adapter=self.adapter_name,
            pipeline_version=clip_input.pipeline_version,
            label=self._label,
            mock_score=self._confidence,
            score_is_synthetic=False,
            score_note="Test real adapter confidence",
            rejection_reason=self._rejection_reason,
            normalized_shape=clip_input.normalized_shape,
            raw_frame_count=clip_input.raw_frame_count,
            valid_hand_frames=clip_input.valid_hand_frames,
            notice="Stub real adapter for isolated decoupling test.",
        )


class PracticeScopeTests(unittest.TestCase):
    def test_fifteen_viesign_si447_classes_and_strict_nfc_matching_without_diacritic_folding(self) -> None:
        expected = (
            "tình_cảm",
            "xe_máy",
            "môn_toán",
            "con_mực",
            "muối",
            "tự_tin",
            "trà",
            "thật_thà",
            "tủ",
            "tự_lập",
            "áo_phông",
            "con_gà",
            "gọt_bút_chì",
            "ô_tô",
            "bát",
        )
        self.assertEqual(TARGET_VOCABULARY_CLASSES, expected)
        self.assertEqual(len(TARGET_VOCABULARY_CLASSES), 15)

        # Khớp hợp lệ theo NFC, chữ hoa/thường và khoảng trắng/gạch dưới.
        self.assertEqual(resolve_target_vocabulary_class("tình_cảm"), "tình_cảm")
        self.assertEqual(resolve_target_vocabulary_class("Tình cảm"), "tình_cảm")
        self.assertEqual(resolve_target_vocabulary_class("  Gọt   bút  chì "), "gọt_bút_chì")
        # Chuỗi NFD phân rã tổ hợp dấu tiếng Việt vẫn khớp sau chuẩn hóa NFC.
        self.assertEqual(resolve_target_vocabulary_class("ti\u0300nh ca\u0309m"), "tình_cảm")
        self.assertEqual(resolve_target_vocabulary_class("o\u0302 to\u0302"), "ô_tô")

        # Tuyệt đối KHÔNG bỏ dấu tiếng Việt để khớp lớp.
        self.assertIsNone(resolve_target_vocabulary_class("tinh_cam"))
        self.assertIsNone(resolve_target_vocabulary_class("tinh cam"))
        self.assertIsNone(resolve_target_vocabulary_class("tra"))
        self.assertIsNone(resolve_target_vocabulary_class("tu"))
        self.assertIsNone(resolve_target_vocabulary_class("o_to"))
        self.assertIsNone(resolve_target_vocabulary_class("bat"))
        # Không chấp nhận Alphabet hay lớp ngoài phạm vi.
        self.assertIsNone(resolve_target_vocabulary_class("A"))
        self.assertIsNone(resolve_target_vocabulary_class("Đ"))
        self.assertIsNone(resolve_target_vocabulary_class("xin_chào"))
        self.assertIsNone(resolve_target_vocabulary_class(""))
        self.assertIsNone(resolve_target_vocabulary_class(None))


class PracticeApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.storage_root = self.temp_dir / "storage"
        self.database = Database(self.storage_root)
        self.database.initialize()
        self.settings = Settings(storage_root=self.storage_root)
        self.app = create_app(self.settings)

    def _write_clip(self, clip_id: str, payload: dict) -> Path:
        path = self.storage_root / "landmarks" / f"{clip_id}.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
        return path

    def _insert_vocab_and_ref(
        self,
        term: str,
        *,
        landmarks_rel: str | None = None,
        landmarks_payload: dict | None = None,
        video_rel: str | None = None,
        create_video_file: bool = True,
    ) -> tuple[int, int]:
        if landmarks_rel and landmarks_payload is not None:
            lm_path = self.storage_root / landmarks_rel
            lm_path.parent.mkdir(parents=True, exist_ok=True)
            lm_path.write_text(json.dumps(landmarks_payload, separators=(",", ":")), encoding="utf-8")
        if video_rel and create_video_file:
            _write_minimal_mp4(self.storage_root / video_rel)

        with self.database.transaction() as conn:
            row = conn.execute("SELECT id FROM vocabulary WHERE term = ?", (term,)).fetchone()
            if row is None:
                cursor = conn.execute("INSERT INTO vocabulary (term) VALUES (?)", (term,))
                vocab_id = int(cursor.lastrowid)
            else:
                vocab_id = int(row[0])
            ref_cursor = conn.execute(
                "INSERT INTO reference_samples (vocabulary_id, video_path, landmarks_path) VALUES (?, ?, ?)",
                (vocab_id, video_rel, landmarks_rel),
            )
            ref_id = int(ref_cursor.lastrowid)
        return vocab_id, ref_id

    def test_empty_runtime_config_cors_and_openapi_no_fake_samples(self) -> None:
        status, headers, body = _asgi_request(
            self.app,
            "GET",
            "/api/practice/config",
            headers={"Origin": "http://localhost:5173"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("cache-control"), "no-store")
        self.assertEqual(headers.get("access-control-allow-origin"), "http://localhost:5173")

        data = json.loads(body.decode("utf-8"))
        self.assertFalse(data["persists_attempts_or_history"])
        self.assertEqual(data["unknown_display_label"], UNKNOWN_DISPLAY_LABEL)
        self.assertTrue(data["decoupled_classifier_and_analysis"])

        # Phạm vi 15 lớp chỉ là scope metadata, không giả làm dữ liệu runtime.
        self.assertEqual(data["scope"]["dataset_partition"], PRACTICE_DATASET_PARTITION)
        self.assertEqual(data["scope"]["target_class_count"], 15)
        self.assertFalse(data["scope"]["is_runtime_data"])
        self.assertEqual(
            [item["canonical_class"] for item in data["scope"]["target_classes"]],
            list(TARGET_VOCABULARY_CLASSES),
        )

        # DB runtime trống báo rõ ràng, không sinh danh sách mẫu giả.
        self.assertEqual(data["runtime"]["status"], "empty")
        self.assertFalse(data["runtime"]["has_dictionary_data"])
        self.assertEqual(data["runtime"]["total_dictionary_vocabulary"], 0)
        self.assertEqual(data["runtime"]["practice_ready_reference_count"], 0)
        self.assertEqual(data["runtime"]["vocabulary"], [])

        # Khả năng nhận diện và phân tích.
        self.assertFalse(data["recognition"]["real_model_available"])
        self.assertTrue(data["recognition"]["mock_mode_available"])
        self.assertFalse(data["recognition"]["real_fallback_to_mock"])
        self.assertTrue(data["recognition"]["explicit_mode_required_for_practice"])
        self.assertEqual(data["analysis"]["config_version"], ANALYSIS_CONFIG_VERSION)
        self.assertTrue(data["analysis"]["provisional"])

        # OpenAPI đăng ký đủ endpoint mới mà không làm mất endpoint cũ.
        oa_status, _, oa_body = _asgi_request(self.app, "GET", "/openapi.json")
        self.assertEqual(oa_status, 200)
        paths = json.loads(oa_body.decode("utf-8"))["paths"]
        for expected_path in (
            "/api/practice/config",
            "/api/practice/evaluate",
            "/api/dictionary/vocabulary",
            "/api/vision/clips",
            "/api/recognition/status",
            "/api/analysis/config",
            "/api/alphabet/config",
        ):
            self.assertIn(expected_path, paths)

    def test_config_catalog_mixed_readiness_and_validation_errors(self) -> None:
        # 1) Từ trong phạm vi 15 lớp với 1 mẫu đầy đủ + 1 mẫu thiếu landmarks (video-only).
        ref1_payload = _build_artifact_payload(str(uuid4()))
        vocab_tc_id, ref_tc_ok_id = self._insert_vocab_and_ref(
            "Tình cảm",
            landmarks_rel="references/tc_ok.json",
            landmarks_payload=ref1_payload,
            video_rel="references/tc_ok.mp4",
        )
        _, ref_tc_no_lm_id = self._insert_vocab_and_ref(
            "Tình cảm",
            landmarks_rel=None,
            video_rel="references/tc_video_only.mp4",
        )

        # 2) Từ trong phạm vi với 1 mẫu landmarks-only và 1 mẫu pipeline không tương thích.
        vocab_xm_id, ref_xm_ok_id = self._insert_vocab_and_ref(
            "xe_máy",
            landmarks_rel="references/xm_ok.json",
            landmarks_payload=_build_artifact_payload(str(uuid4())),
            video_rel=None,
        )
        _, ref_xm_bad_pipe_id = self._insert_vocab_and_ref(
            "xe_máy",
            landmarks_rel="references/xm_bad_pipe.json",
            landmarks_payload=_build_artifact_payload(str(uuid4()), pipeline_version="9.9.9-future"),
            video_rel=None,
        )

        # 3) Từ ngoài phạm vi (bỏ dấu 'tinh_cam' và chữ cái Alphabet 'A').
        vocab_no_diac_id, ref_no_diac_id = self._insert_vocab_and_ref(
            "tinh_cam",
            landmarks_rel="references/no_diac.json",
            landmarks_payload=_build_artifact_payload(str(uuid4())),
        )
        vocab_alpha_id, ref_alpha_id = self._insert_vocab_and_ref(
            "A",
            landmarks_rel="references/alpha.json",
            landmarks_payload=_build_artifact_payload(str(uuid4())),
        )

        cfg_status, _, cfg_body = _asgi_request(self.app, "GET", "/api/practice/config")
        self.assertEqual(cfg_status, 200)
        cfg_text = cfg_body.decode("utf-8")
        self.assertNotIn(str(self.storage_root), cfg_text)
        cfg = json.loads(cfg_text)

        self.assertEqual(cfg["runtime"]["status"], "partial")
        self.assertEqual(cfg["runtime"]["total_dictionary_vocabulary"], 4)
        self.assertEqual(cfg["runtime"]["in_scope_vocabulary_count"], 2)
        self.assertEqual(cfg["runtime"]["out_of_scope_vocabulary_count"], 2)
        self.assertEqual(cfg["runtime"]["practice_ready_vocabulary_count"], 2)
        self.assertEqual(cfg["runtime"]["practice_ready_reference_count"], 2)

        by_id = {item["id"]: item for item in cfg["runtime"]["vocabulary"]}
        self.assertTrue(by_id[vocab_tc_id]["in_scope"])
        self.assertEqual(by_id[vocab_tc_id]["canonical_class"], "tình_cảm")
        tc_refs = {ref["id"]: ref for ref in by_id[vocab_tc_id]["references"]}
        self.assertTrue(tc_refs[ref_tc_ok_id]["practice_ready"])
        self.assertEqual(tc_refs[ref_tc_ok_id]["availability_status"], "available")
        self.assertEqual(tc_refs[ref_tc_ok_id]["video"]["url"], f"/api/dictionary/references/{ref_tc_ok_id}/video")
        self.assertFalse(tc_refs[ref_tc_no_lm_id]["practice_ready"])
        self.assertEqual(tc_refs[ref_tc_no_lm_id]["availability_status"], "missing")

        xm_refs = {ref["id"]: ref for ref in by_id[vocab_xm_id]["references"]}
        self.assertTrue(xm_refs[ref_xm_ok_id]["practice_ready"])
        self.assertFalse(xm_refs[ref_xm_bad_pipe_id]["practice_ready"])
        self.assertEqual(xm_refs[ref_xm_bad_pipe_id]["availability_status"], "incompatible")

        self.assertFalse(by_id[vocab_no_diac_id]["in_scope"])
        self.assertFalse(by_id[vocab_alpha_id]["in_scope"])

        clip_id = str(uuid4())
        self._write_clip(clip_id, _build_artifact_payload(clip_id))

        # Các kịch bản từ chối bắt buộc (TC02):
        # 1) Vocabulary không tồn tại -> 404.
        st, _, body = _asgi_request(
            self.app,
            "POST",
            "/api/practice/evaluate",
            json_body={"clip_id": clip_id, "vocabulary_id": 9999, "reference_id": ref_tc_ok_id, "mode": "real"},
        )
        self.assertEqual(st, 404)
        self.assertEqual(json.loads(body)["detail"]["code"], "vocabulary_not_found")

        # 2) Vocabulary bỏ dấu ('tinh_cam') và Alphabet ('A') bị chặn -> 422 vocabulary_out_of_scope.
        for bad_vid, bad_rid in ((vocab_no_diac_id, ref_no_diac_id), (vocab_alpha_id, ref_alpha_id)):
            st, _, body = _asgi_request(
                self.app,
                "POST",
                "/api/practice/evaluate",
                json_body={"clip_id": clip_id, "vocabulary_id": bad_vid, "reference_id": bad_rid, "mode": "real"},
            )
            self.assertEqual(st, 422)
            self.assertEqual(json.loads(body)["detail"]["code"], "vocabulary_out_of_scope")

        # 3) Reference không thuộc target vocabulary -> 422 reference_vocabulary_mismatch (không tự đổi mẫu).
        st, _, body = _asgi_request(
            self.app,
            "POST",
            "/api/practice/evaluate",
            json_body={"clip_id": clip_id, "vocabulary_id": vocab_tc_id, "reference_id": ref_xm_ok_id, "mode": "real"},
        )
        self.assertEqual(st, 422)
        self.assertEqual(json.loads(body)["detail"]["code"], "reference_vocabulary_mismatch")

        # 4) Reference không tồn tại -> 404 reference_not_found.
        st, _, body = _asgi_request(
            self.app,
            "POST",
            "/api/practice/evaluate",
            json_body={"clip_id": clip_id, "vocabulary_id": vocab_tc_id, "reference_id": 8888, "mode": "real"},
        )
        self.assertEqual(st, 404)
        self.assertEqual(json.loads(body)["detail"]["code"], "reference_not_found")

        # 5) Reference thiếu landmarks -> 404 reference_landmarks_not_configured.
        st, _, body = _asgi_request(
            self.app,
            "POST",
            "/api/practice/evaluate",
            json_body={"clip_id": clip_id, "vocabulary_id": vocab_tc_id, "reference_id": ref_tc_no_lm_id, "mode": "real"},
        )
        self.assertEqual(st, 404)
        self.assertEqual(json.loads(body)["detail"]["code"], "reference_landmarks_not_configured")

        # 6) Reference pipeline không tương thích -> 422 incompatible_pipeline_version.
        st, _, body = _asgi_request(
            self.app,
            "POST",
            "/api/practice/evaluate",
            json_body={"clip_id": clip_id, "vocabulary_id": vocab_xm_id, "reference_id": ref_xm_bad_pipe_id, "mode": "real"},
        )
        self.assertEqual(st, 422)
        self.assertEqual(json.loads(body)["detail"]["code"], "incompatible_pipeline_version")

        # 7) Clip không tồn tại -> 404 clip_not_found.
        st, _, body = _asgi_request(
            self.app,
            "POST",
            "/api/practice/evaluate",
            json_body={"clip_id": str(uuid4()), "vocabulary_id": vocab_tc_id, "reference_id": ref_tc_ok_id, "mode": "real"},
        )
        self.assertEqual(st, 404)
        self.assertEqual(json.loads(body)["detail"]["code"], "clip_not_found")

        # 8) Clip insufficient_data -> 422 clip_insufficient_data (không tạo kết quả giả).
        insuff_clip_id = str(uuid4())
        self._write_clip(insuff_clip_id, _build_artifact_payload(insuff_clip_id, status="insufficient_data"))
        st, _, body = _asgi_request(
            self.app,
            "POST",
            "/api/practice/evaluate",
            json_body={"clip_id": insuff_clip_id, "vocabulary_id": vocab_tc_id, "reference_id": ref_tc_ok_id, "mode": "mock"},
        )
        self.assertEqual(st, 422)
        self.assertEqual(json.loads(body)["detail"]["code"], "clip_insufficient_data")

        # 9) Clip pipeline khác reference -> 422 incompatible_pipeline_version.
        bad_pipe_clip_id = str(uuid4())
        self._write_clip(bad_pipe_clip_id, _build_artifact_payload(bad_pipe_clip_id, pipeline_version="0.2.0-other"))
        st, _, body = _asgi_request(
            self.app,
            "POST",
            "/api/practice/evaluate",
            json_body={"clip_id": bad_pipe_clip_id, "vocabulary_id": vocab_tc_id, "reference_id": ref_tc_ok_id, "mode": "real"},
        )
        self.assertEqual(st, 422)
        self.assertEqual(json.loads(body)["detail"]["code"], "incompatible_pipeline_version")

        # 10) Payload path traversal, thiếu mode, hoặc chứa trường ngoài hợp đồng -> 422.
        invalid_payloads = [
            {"clip_id": "../secret.json", "vocabulary_id": vocab_tc_id, "reference_id": ref_tc_ok_id, "mode": "real"},
            {"clip_id": clip_id.replace("-", ""), "vocabulary_id": vocab_tc_id, "reference_id": ref_tc_ok_id, "mode": "real"},
            {"clip_id": clip_id, "vocabulary_id": vocab_tc_id, "reference_id": ref_tc_ok_id},
            {"clip_id": clip_id, "vocabulary_id": vocab_tc_id, "reference_id": ref_tc_ok_id, "mode": "auto"},
            {
                "clip_id": clip_id,
                "vocabulary_id": vocab_tc_id,
                "reference_id": ref_tc_ok_id,
                "mode": "real",
                "video_path": "C:/Windows/win.ini",
            },
            {"clip_id": clip_id, "vocabulary_id": True, "reference_id": ref_tc_ok_id, "mode": "real"},
        ]
        for bad_payload in invalid_payloads:
            st, _, _ = _asgi_request(self.app, "POST", "/api/practice/evaluate", json_body=bad_payload)
            self.assertEqual(st, 422, f"Expected 422 for payload: {bad_payload}")

    def test_evaluate_real_unavailable_mock_explicit_deformations_static_and_no_persistence(self) -> None:
        vocab_id, ref_id = self._insert_vocab_and_ref(
            "tình_cảm",
            landmarks_rel="references/tinh_cam_ref.json",
            landmarks_payload=_build_artifact_payload(str(uuid4()), num_frames=20, raw_frame_count=45),
            video_rel="references/tinh_cam_ref.mp4",
        )

        # Clip giống hệt mẫu tham chiếu.
        identical_clip = str(uuid4())
        self._write_clip(identical_clip, _build_artifact_payload(identical_clip, num_frames=20, raw_frame_count=38))

        db_file = self.storage_root / "database" / "twinkling-motion.sqlite3"
        db_hash_before = hashlib.sha256(db_file.read_bytes()).hexdigest()

        # 1) Real Mode chưa có model -> recognition unavailable (không fallback mock), analysis vẫn chạy độc lập đạt 100.
        st_real, headers_real, body_real = _asgi_request(
            self.app,
            "POST",
            "/api/practice/evaluate",
            json_body={
                "clip_id": identical_clip,
                "vocabulary_id": vocab_id,
                "reference_id": ref_id,
                "mode": "real",
            },
        )
        self.assertEqual(st_real, 200)
        self.assertEqual(headers_real.get("cache-control"), "no-store")
        real_text = body_real.decode("utf-8")
        self.assertNotIn(str(self.storage_root), real_text)
        real_data = json.loads(real_text)

        self.assertFalse(real_data["persisted"])
        self.assertEqual(real_data["target"]["canonical_class"], "tình_cảm")
        self.assertEqual(real_data["target"]["display_label"], "tình cảm")
        self.assertEqual(real_data["recognition"]["status"], "unavailable")
        self.assertEqual(real_data["recognition"]["mode"], "real")
        self.assertFalse(real_data["recognition"]["is_mock"])
        self.assertIsNone(real_data["recognition"]["label"])
        self.assertEqual(real_data["recognition"]["display_label"], UNKNOWN_DISPLAY_LABEL)
        self.assertIsNone(real_data["recognition"]["confidence"])
        self.assertIsNone(real_data["recognition"]["mock_score"])
        self.assertIsNone(real_data["recognition"]["matches_target"])
        self.assertEqual(real_data["recognition"]["reason"], "real_model_unavailable")

        self.assertEqual(real_data["analysis"]["status"], "ok")
        self.assertEqual(real_data["analysis"]["overall_score"], 100.0)
        self.assertEqual(
            set(real_data["analysis"]["criteria"].keys()),
            {"position", "hand_shape", "motion_direction", "motion_amplitude"},
        )
        self.assertTrue(real_data["analysis"]["provisional"])
        self.assertEqual(real_data["analysis"]["config_version"], ANALYSIS_CONFIG_VERSION)

        # Đối chiếu hợp đồng Visualization & Media URLs (TC05).
        viz = real_data["visualization"]
        self.assertEqual(viz["frame_index_space"], "normalized_sequence")
        self.assertEqual(viz["video_sync_key"], "timestamp_ms")
        self.assertTrue(viz["do_not_index_raw_skeleton_with_normalized_index"])
        self.assertEqual(viz["user_video_source"], "browser_local_blob")
        self.assertTrue(viz["reference_video_supports_range"])
        self.assertEqual(viz["user_normalized_frame_count"], 20)
        self.assertEqual(viz["reference_normalized_frame_count"], 20)
        self.assertEqual(viz["media"]["user_landmarks_url"], f"/api/vision/clips/{identical_clip}/landmarks")
        self.assertEqual(viz["media"]["reference_landmarks_url"], f"/api/dictionary/references/{ref_id}/landmarks")
        self.assertEqual(viz["media"]["reference_video_url"], f"/api/dictionary/references/{ref_id}/video")
        self.assertFalse(real_data["interpretation"]["pass_fail_threshold_configured"])
        self.assertTrue(real_data["interpretation"]["similarity_is_not_sign_correctness"])

        # Khớp tuyệt đối với POST /api/analysis/compare trực tiếp (chứng minh không nhân bản DTW).
        st_cmp, _, body_cmp = _asgi_request(
            self.app,
            "POST",
            "/api/analysis/compare",
            json_body={"clip_id": identical_clip, "reference_id": ref_id},
        )
        self.assertEqual(st_cmp, 200)
        self.assertEqual(real_data["analysis"], json.loads(body_cmp.decode("utf-8")))

        # 2) Mock Mode chọn tường minh -> giữ nhãn mock_XX, mock_score synthetic, không chấm đúng/sai.
        st_mock, _, body_mock = _asgi_request(
            self.app,
            "POST",
            "/api/practice/evaluate",
            json_body={
                "clip_id": identical_clip,
                "vocabulary_id": vocab_id,
                "reference_id": ref_id,
                "mode": "mock",
            },
        )
        self.assertEqual(st_mock, 200)
        mock_data = json.loads(body_mock.decode("utf-8"))
        self.assertEqual(mock_data["recognition"]["status"], "ok")
        self.assertEqual(mock_data["recognition"]["mode"], "mock")
        self.assertTrue(mock_data["recognition"]["is_mock"])
        self.assertTrue(mock_data["recognition"]["label"].startswith("mock_"))
        self.assertNotEqual(mock_data["recognition"]["label"], "tình_cảm")
        self.assertIsNone(mock_data["recognition"]["confidence"])
        self.assertIsNotNone(mock_data["recognition"]["mock_score"])
        self.assertTrue(mock_data["recognition"]["score_is_synthetic"])
        self.assertIsNone(mock_data["recognition"]["matches_target"])
        self.assertEqual(mock_data["analysis"]["overall_score"], 100.0)

        # 3) Fixture biến dạng có kiểm soát -> điểm giảm, có group_deviations, representative_frame_pairs, feedback.
        deformed_clip = str(uuid4())
        self._write_clip(
            deformed_clip,
            _build_artifact_payload(
                deformed_clip,
                pos_shift_right=(0.0, 0.45),
                curl_right=0.65,
                amplitude_scale=0.40,
            ),
        )
        st_def, _, body_def = _asgi_request(
            self.app,
            "POST",
            "/api/practice/evaluate",
            json_body={
                "clip_id": deformed_clip,
                "vocabulary_id": vocab_id,
                "reference_id": ref_id,
                "mode": "real",
            },
        )
        self.assertEqual(st_def, 200)
        def_data = json.loads(body_def.decode("utf-8"))
        self.assertEqual(def_data["analysis"]["status"], "ok")
        self.assertLess(def_data["analysis"]["overall_score"], 85.0)
        self.assertLess(def_data["analysis"]["criteria"]["position"]["score"], 75.0)
        self.assertLess(def_data["analysis"]["criteria"]["hand_shape"]["score"], 80.0)
        self.assertTrue(len(def_data["analysis"]["group_deviations"]) > 0)
        self.assertTrue(len(def_data["analysis"]["representative_frame_pairs"]) > 0)
        self.assertTrue(len(def_data["analysis"]["feedback"]) > 0)
        self.assertTrue(
            any(
                len(pair["affected_landmarks"]) > 0
                for pair in def_data["analysis"]["representative_frame_pairs"]
            )
        )

        # 4) Fixture tĩnh (thiếu dữ liệu cho hướng & biên độ) -> analysis status insufficient_data, overall_score null.
        vocab_static_id, ref_static_id = self._insert_vocab_and_ref(
            "muối",
            landmarks_rel="references/muoi_static.json",
            landmarks_payload=_build_artifact_payload(str(uuid4()), static=True),
        )
        static_clip = str(uuid4())
        self._write_clip(static_clip, _build_artifact_payload(static_clip, static=True))
        st_static, _, body_static = _asgi_request(
            self.app,
            "POST",
            "/api/practice/evaluate",
            json_body={
                "clip_id": static_clip,
                "vocabulary_id": vocab_static_id,
                "reference_id": ref_static_id,
                "mode": "real",
            },
        )
        self.assertEqual(st_static, 200)
        static_data = json.loads(body_static.decode("utf-8"))
        self.assertEqual(static_data["analysis"]["status"], "insufficient_data")
        self.assertIsNone(static_data["analysis"]["overall_score"])
        self.assertEqual(static_data["analysis"]["criteria"]["motion_direction"]["status"], "unavailable")
        self.assertIsNone(static_data["analysis"]["criteria"]["motion_direction"]["score"])
        self.assertEqual(static_data["analysis"]["criteria"]["motion_amplitude"]["status"], "unavailable")
        self.assertIsNone(static_data["analysis"]["criteria"]["motion_amplitude"]["score"])

        # 5) Không lưu attempts/attempt_results/app_settings trong Phase 09.
        with self.database.read_only() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM attempts").fetchone()[0], 0)
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM attempt_results").fetchone()[0], 0)
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM app_settings").fetchone()[0], 0)

        # Tái kiểm tra trên DB không thay đổi sau thêm 1 lượt evaluate.
        db_hash_mid = hashlib.sha256(db_file.read_bytes()).hexdigest()
        _asgi_request(
            self.app,
            "POST",
            "/api/practice/evaluate",
            json_body={
                "clip_id": identical_clip,
                "vocabulary_id": vocab_id,
                "reference_id": ref_id,
                "mode": "real",
            },
        )
        self.assertEqual(hashlib.sha256(db_file.read_bytes()).hexdigest(), db_hash_mid)
        self.assertNotEqual(db_hash_before, "")  # sanity check

    def test_decoupled_future_real_classifier_mismatch_and_rejected_clip(self) -> None:
        vocab_id, ref_id = self._insert_vocab_and_ref(
            "tình_cảm",
            landmarks_rel="references/tc_decoupled.json",
            landmarks_payload=_build_artifact_payload(str(uuid4())),
        )
        clip_id = str(uuid4())
        self._write_clip(clip_id, _build_artifact_payload(clip_id))

        # 1) Classifier dự đoán khác từ mục tiêu ('xe_máy' != 'tình_cảm'): tách kết quả, không sửa điểm similarity.
        rec_cfg = RecognitionConfig()
        mismatch_rec_service = RecognitionService(
            self.storage_root,
            rec_cfg,
            adapters={
                "mock": MockRecognitionAdapter(rec_cfg),
                "real": _StubRealAdapter(status="ok", label="xe_máy", confidence=0.91),
            },
        )
        from fastapi import FastAPI

        mismatch_app = FastAPI()
        mismatch_app.include_router(
            create_practice_router(
                self.database,
                self.storage_root,
                recognition_service=mismatch_rec_service,
            )
        )
        st, _, body = _asgi_request(
            mismatch_app,
            "POST",
            "/api/practice/evaluate",
            json_body={"clip_id": clip_id, "vocabulary_id": vocab_id, "reference_id": ref_id, "mode": "real"},
        )
        self.assertEqual(st, 200)
        data = json.loads(body.decode("utf-8"))
        self.assertEqual(data["recognition"]["status"], "ok")
        self.assertFalse(data["recognition"]["is_mock"])
        self.assertEqual(data["recognition"]["label"], "xe_máy")
        self.assertEqual(data["recognition"]["confidence"], 0.91)
        self.assertIs(data["recognition"]["matches_target"], False)
        # Điểm tương đồng 100.0 giữ nguyên, không bị gate về 0 hay ép nhãn về 'tình_cảm'.
        self.assertEqual(data["analysis"]["overall_score"], 100.0)
        self.assertEqual(data["target"]["canonical_class"], "tình_cảm")

        # 2) Classifier trả status='rejected': trả lý do và Chưa xác định, không tạo nhãn giả, analysis vẫn độc lập.
        rejected_rec_service = RecognitionService(
            self.storage_root,
            rec_cfg,
            adapters={
                "mock": MockRecognitionAdapter(rec_cfg),
                "real": _StubRealAdapter(
                    status="rejected",
                    label=None,
                    confidence=None,
                    rejection_reason="low_confidence_below_threshold",
                ),
            },
        )
        rejected_app = FastAPI()
        rejected_app.include_router(
            create_practice_router(
                self.database,
                self.storage_root,
                recognition_service=rejected_rec_service,
            )
        )
        st_rej, _, body_rej = _asgi_request(
            rejected_app,
            "POST",
            "/api/practice/evaluate",
            json_body={"clip_id": clip_id, "vocabulary_id": vocab_id, "reference_id": ref_id, "mode": "real"},
        )
        self.assertEqual(st_rej, 200)
        rej_data = json.loads(body_rej.decode("utf-8"))
        self.assertEqual(rej_data["recognition"]["status"], "rejected")
        self.assertIsNone(rej_data["recognition"]["label"])
        self.assertEqual(rej_data["recognition"]["display_label"], UNKNOWN_DISPLAY_LABEL)
        self.assertIsNone(rej_data["recognition"]["confidence"])
        self.assertEqual(rej_data["recognition"]["reason"], "low_confidence_below_threshold")
        self.assertEqual(rej_data["analysis"]["overall_score"], 100.0)

        # 3) Clip chỉ có pose (không có bàn tay -> Recognition từ chối insufficient_data) nhưng đối chiếu pose DTW vẫn tách biệt.
        pose_only_ref_vocab, pose_only_ref_id = self._insert_vocab_and_ref(
            "trà",
            landmarks_rel="references/tra_pose_only.json",
            landmarks_payload=_build_artifact_payload(str(uuid4()), include_hands=False),
        )
        pose_only_clip = str(uuid4())
        self._write_clip(pose_only_clip, _build_artifact_payload(pose_only_clip, include_hands=False))
        st_po, _, body_po = _asgi_request(
            self.app,
            "POST",
            "/api/practice/evaluate",
            json_body={
                "clip_id": pose_only_clip,
                "vocabulary_id": pose_only_ref_vocab,
                "reference_id": pose_only_ref_id,
                "mode": "mock",
            },
        )
        self.assertEqual(st_po, 200)
        po_data = json.loads(body_po.decode("utf-8"))
        self.assertEqual(po_data["recognition"]["status"], "rejected")
        self.assertEqual(po_data["recognition"]["reason"], "insufficient_data")
        self.assertIsNone(po_data["recognition"]["label"])
        self.assertEqual(po_data["recognition"]["display_label"], UNKNOWN_DISPLAY_LABEL)
        self.assertEqual(po_data["analysis"]["status"], "insufficient_data")
        self.assertEqual(po_data["analysis"]["criteria"]["hand_shape"]["status"], "unavailable")
        self.assertIsNone(po_data["analysis"]["overall_score"])

    def test_end_to_end_vision_upload_to_practice_evaluate_isolated(self) -> None:
        """Kiểm thử end-to-end: upload clip MP4 giả lập detector -> GET landmarks -> POST /api/practice/evaluate."""
        from contextlib import contextmanager
        from backend.app.vision.preprocessing import Frame, Landmark

        class _FixtureDetector:
            def __init__(self) -> None:
                self.index = 0

            def frame(self, rgb, timestamp_ms: float, timestamp_source: str, detector_ms: int) -> Frame:
                progress = min(1.0, self.index / 7.0)
                self.index += 1
                pts: list[Landmark | None] = [None] * len(POINT_ORDER)
                # Khoảng cách vai = 0.20 * 96px = 19.2px (>= min_scale_px), dịch chuyển bàn tay rõ rệt theo quỹ đạo.
                pts[0] = Landmark(0.40, 0.35, 0.0, 0.95, 0.95)
                pts[1] = Landmark(0.60, 0.35, 0.0, 0.95, 0.95)
                pts[2] = Landmark(0.32, 0.50, 0.0, 0.9, 0.9)
                wrist_x = 0.45 + 0.38 * progress
                wrist_y = 0.72 - 0.26 * math.sin(math.pi * progress)
                pts[3] = Landmark(0.66 + 0.14 * progress, 0.52, 0.0, 0.9, 0.9)
                pts[4] = Landmark(0.28, 0.62, 0.0, 0.9, 0.9)
                pts[5] = Landmark(wrist_x, wrist_y, 0.0, 0.9, 0.9)
                pts[6] = Landmark(0.42, 0.78, 0.0, 0.9, 0.9)
                pts[7] = Landmark(0.58, 0.78, 0.0, 0.9, 0.9)
                right_hand = _build_hand_points(
                    (wrist_x, wrist_y),
                    side=1.0,
                    curl_angle=0.1,
                    scale=0.3,
                )
                for h_i, (hx, hy) in enumerate(right_hand):
                    pts[29 + h_i] = Landmark(max(0.01, min(0.99, hx)), max(0.01, min(0.99, hy)), -0.01)
                return Frame(timestamp_ms, timestamp_source, tuple(pts), {"right_hand": 0.96})

        @contextmanager
        def _fake_open_detector(_storage_root, _config):
            yield _FixtureDetector()

        mp4_path = self.temp_dir / "practice_upload_fixture.mp4"
        _write_minimal_mp4(mp4_path, frame_count=8)
        mp4_bytes = mp4_path.read_bytes()

        with patch("backend.app.vision.clip.open_detector", _fake_open_detector):
            up_status, _, up_body = _asgi_request(
                self.app,
                "POST",
                "/api/vision/clips",
                raw_body=mp4_bytes,
                query_string="mirrored=false&filename=practice-fixture.mp4",
                headers={"Content-Type": "video/mp4"},
            )
        self.assertEqual(up_status, 201)
        summary = json.loads(up_body.decode("utf-8"))
        self.assertEqual(summary["status"], "ok")
        clip_id = summary["id"]

        # Lấy artifact thật vừa sinh ra để làm mẫu tham chiếu trong DB tạm biệt lập.
        lm_status, _, lm_body = _asgi_request(self.app, "GET", f"/api/vision/clips/{clip_id}/landmarks")
        self.assertEqual(lm_status, 200)
        artifact = json.loads(lm_body.decode("utf-8"))
        vocab_id, ref_id = self._insert_vocab_and_ref(
            "bát",
            landmarks_rel="references/bat_fixture.json",
            landmarks_payload=artifact,
            video_rel="references/bat_fixture.mp4",
        )

        # Kiểm tra evaluate End-to-End ở cả Real (unavailable) và Mock (explicit).
        st_eval, _, eval_body = _asgi_request(
            self.app,
            "POST",
            "/api/practice/evaluate",
            json_body={"clip_id": clip_id, "vocabulary_id": vocab_id, "reference_id": ref_id, "mode": "real"},
        )
        self.assertEqual(st_eval, 200)
        eval_data = json.loads(eval_body.decode("utf-8"))
        self.assertEqual(eval_data["recognition"]["status"], "unavailable")
        self.assertEqual(eval_data["analysis"]["status"], "ok")
        self.assertEqual(eval_data["analysis"]["overall_score"], 100.0)
        self.assertTrue(eval_data["visualization"]["media"]["user_has_skeleton"])
        self.assertTrue(eval_data["visualization"]["media"]["reference_has_skeleton"])

        # Xác minh đường dẫn media trả về thực sự truy cập được (Range 206 cho video mẫu & 200 cho landmarks).
        ref_vid_status, ref_vid_headers, _ = _asgi_request(
            self.app,
            "GET",
            eval_data["visualization"]["media"]["reference_video_url"],
            headers={"Range": "bytes=0-15"},
        )
        self.assertEqual(ref_vid_status, 206)
        self.assertIn("bytes 0-15/", ref_vid_headers.get("content-range", ""))

        ref_lm_status, _, _ = _asgi_request(
            self.app,
            "GET",
            eval_data["visualization"]["media"]["reference_landmarks_url"],
        )
        self.assertEqual(ref_lm_status, 200)


if __name__ == "__main__":
    unittest.main()
