import asyncio
import hashlib
import json
import os
import shutil
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

from backend.app.core.settings import Settings
from backend.app.database.sqlite import Database
from backend.app.main import create_app
from backend.app.recognition.adapter import (
    MockRecognitionAdapter,
    RealRecognitionAdapter,
    RecognitionService,
)
from backend.app.recognition.artifact import load_clip_artifact
from backend.app.recognition.config import DEFAULT_MODE_VARIABLE, RecognitionConfig
from backend.app.recognition.errors import RecognitionError
from backend.app.vision.config import VisionConfig
from backend.app.vision.preprocessing import PIPELINE_VERSION, POINT_ORDER, Frame, Landmark


def _valid_frame_points(shift: float = 0.0) -> tuple[Landmark | None, ...]:
    points: list[Landmark | None] = [None] * len(POINT_ORDER)
    # Hai vai hợp lệ (chỉ số 0 và 1) và một số điểm bàn tay trái (từ chỉ số 8 trở đi).
    points[0] = Landmark(0.30 + shift, 0.35, 0.0, 0.95, 0.95)
    points[1] = Landmark(0.60 + shift, 0.35, 0.0, 0.95, 0.95)
    points[8] = Landmark(0.42 + shift, 0.55, -0.02)
    points[12] = Landmark(0.45 + shift, 0.50, -0.03)
    return tuple(points)


def _write_artifact(storage_root: Path, clip_id: str, payload: dict | str) -> Path:
    landmarks_dir = storage_root / "landmarks"
    landmarks_dir.mkdir(parents=True, exist_ok=True)
    target = landmarks_dir / f"{clip_id}.json"
    if isinstance(payload, str):
        target.write_text(payload, encoding="utf-8")
    else:
        target.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    return target


def _make_valid_artifact_payload(
    clip_id: str,
    *,
    pipeline_version: str = PIPELINE_VERSION,
    point_order: list[str] | None = None,
    time_steps: int = 6,
    dims: int = 2,
    status: str = "ok",
) -> dict:
    order = point_order or list(POINT_ORDER)
    point_count = len(order)
    hand_index = next(
        (idx for idx, name in enumerate(order) if name.startswith("left_hand.") or name.startswith("right_hand.")),
        0,
    )

    raw_frames = []
    for frame_idx in range(3):
        raw_points = [None] * point_count
        raw_points[0] = {"x": 0.3, "y": 0.4, "z": 0.0, "visibility": 0.9, "presence": 0.9}
        raw_points[hand_index] = {"x": 0.5 + frame_idx * 0.02, "y": 0.5, "z": -0.01, "visibility": None, "presence": None}
        raw_frames.append(
            {
                "timestamp_ms": frame_idx * 100.0,
                "timestamp_source": "fps_estimate",
                "handedness_scores": {"left_hand": 0.95},
                "points": raw_points,
                "mask": [pt is not None for pt in raw_points],
            }
        )

    norm_points = []
    norm_mask = []
    for t in range(time_steps):
        row_pts = [None] * point_count
        if status == "ok":
            row_pts[hand_index] = [round(0.1 * (axis + 1) + t * 0.01, 4) for axis in range(dims)]
        norm_points.append(row_pts)
        norm_mask.append([pt is not None for pt in row_pts])

    return {
        "id": clip_id,
        "status": status,
        "pipeline_version": pipeline_version,
        "video": {
            "container": "mp4",
            "width": 96,
            "height": 64,
            "fps": 10.0,
            "frame_count": len(raw_frames),
            "duration_ms": 300.0,
            "input_mirrored": False,
        },
        "artifact_url": f"/api/vision/clips/{clip_id}/landmarks",
        "config": {},
        "point_order": order,
        "raw": raw_frames,
        "normalized": {
            "status": status,
            "shape": [time_steps, point_count, dims],
            "timestamps_ms": [t * 40.0 for t in range(time_steps)],
            "points": norm_points,
            "mask": norm_mask,
            "spatial_frames": [],
        },
        "skeleton": [],
    }


class RecognitionAdapterTests(unittest.TestCase):
    def setUp(self) -> None:
        self.folder = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.storage = self.folder / "storage"

    def test_config_from_environment(self) -> None:
        with patch.dict(os.environ, {DEFAULT_MODE_VARIABLE: "real"}):
            self.assertEqual(RecognitionConfig.from_environment().default_mode, "real")
        with patch.dict(os.environ, {DEFAULT_MODE_VARIABLE: "invalid"}):
            with self.assertRaisesRegex(ValueError, DEFAULT_MODE_VARIABLE):
                RecognitionConfig.from_environment()

    def test_mock_adapter_is_deterministic_shape_agnostic_and_read_only(self) -> None:
        clip_id = str(uuid4())
        custom_order = ["pose.left_shoulder", "pose.right_shoulder", "left_hand.wrist", "right_hand.wrist"]
        payload = _make_valid_artifact_payload(
            clip_id,
            pipeline_version="0.2.0-custom",
            point_order=custom_order,
            time_steps=5,
            dims=3,
        )
        artifact_file = _write_artifact(self.storage, clip_id, payload)
        before_hash = hashlib.sha256(artifact_file.read_bytes()).hexdigest()

        config = RecognitionConfig(
            supported_pipeline_versions=("0.2.0-custom",),
            expected_coordinate_dims=3,
        )
        clip_input = load_clip_artifact(self.storage, clip_id, config)
        self.assertEqual(clip_input.normalized_shape, (5, 4, 3))
        self.assertEqual(clip_input.valid_hand_frames, 5)

        adapter = MockRecognitionAdapter(config)
        first = adapter.predict(clip_input)
        second = adapter.predict(clip_input)
        self.assertEqual(first, second)
        self.assertEqual(first.mode, "mock")
        self.assertTrue(first.is_mock)
        self.assertTrue(first.score_is_synthetic)
        self.assertEqual(first.status, "ok")
        self.assertEqual(first.pipeline_version, "0.2.0-custom")
        self.assertIn(first.label, config.mock_labels)
        self.assertIsNone(first.rejection_reason)
        self.assertGreaterEqual(first.mock_score, 0.5)
        self.assertLessEqual(first.mock_score, 0.99)

        after_hash = hashlib.sha256(artifact_file.read_bytes()).hexdigest()
        self.assertEqual(before_hash, after_hash)

    def test_real_adapter_reports_unavailable_without_fallback(self) -> None:
        config = RecognitionConfig()
        real_adapter = RealRecognitionAdapter(config)
        self.assertFalse(real_adapter.is_available())
        self.assertIsNotNone(real_adapter.unavailable_reason())

        clip_id = str(uuid4())
        _write_artifact(self.storage, clip_id, _make_valid_artifact_payload(clip_id))
        clip_input = load_clip_artifact(self.storage, clip_id, config)
        with self.assertRaises(RecognitionError) as raised:
            real_adapter.predict(clip_input)
        self.assertEqual((raised.exception.status, raised.exception.code), (503, "real_model_unavailable"))

    def test_loader_blocks_unsafe_clip_ids(self) -> None:
        config = RecognitionConfig()
        unsafe_ids = (
            "../database/twinkling-motion.sqlite3",
            "C:/outside.json",
            "not-a-uuid",
            f"{uuid4()}/../other",
        )
        for bad_id in unsafe_ids:
            with self.subTest(bad_id=bad_id):
                with self.assertRaises(RecognitionError) as raised:
                    load_clip_artifact(self.storage, bad_id, config)
                self.assertEqual((raised.exception.status, raised.exception.code), (422, "invalid_clip_id"))


class RecognitionApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.folder = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.storage = self.folder / "storage"
        self.app = create_app(Settings(storage_root=self.storage, vision=VisionConfig(target_frames=9)))

    def request(self, method: str, path: str, body: bytes = b"", *, query: str = "", media_type: str = "application/json", extra_headers=()):
        headers = [(b"content-type", media_type.encode()), *extra_headers]
        scope = {
            "type": "http",
            "asgi": {"spec_version": "2.4"},
            "http_version": "1.1",
            "method": method,
            "path": path,
            "query_string": query.encode(),
            "headers": headers,
        }
        messages = []
        sent = False

        async def receive():
            nonlocal sent
            if not sent:
                sent = True
                return {"type": "http.request", "body": body, "more_body": False}
            return {"type": "http.request", "body": b"", "more_body": False}

        async def send(message):
            messages.append(message)

        asyncio.run(self.app(scope, receive, send))
        raw = b"".join(message.get("body", b"") for message in messages[1:])
        parsed = json.loads(raw) if raw.startswith(b"{") or raw.startswith(b"[") else raw
        return messages[0]["status"], dict(messages[0]["headers"]), parsed

    def clip_bytes(self) -> bytes:
        import cv2
        import numpy as np

        video_path = self.folder / "sample.mp4"
        writer = cv2.VideoWriter(str(video_path), cv2.VideoWriter_fourcc(*"mp4v"), 10, (96, 64))
        self.assertTrue(writer.isOpened())
        try:
            for index in range(5):
                frame = np.full((64, 96, 3), index * 40, dtype=np.uint8)
                writer.write(frame)
        finally:
            writer.release()
        return video_path.read_bytes()

    def test_upload_to_artifact_to_mock_recognition_flow(self) -> None:
        database = Database(self.storage)
        database.initialize()

        class ValidLandmarkDetector:
            def __init__(self) -> None:
                self.count = 0

            def frame(self, rgb, timestamp, source, detector_ms):
                self.count += 1
                return Frame(timestamp, source, _valid_frame_points(self.count * 0.01), {"left_hand": 0.92})

        with patch("backend.app.vision.clip.open_detector") as fake_detector:
            fake_detector.return_value.__enter__.return_value = ValidLandmarkDetector()
            status, _, summary = self.request(
                "POST",
                "/api/vision/clips",
                self.clip_bytes(),
                query="filename=fixture.mp4",
                media_type="video/mp4",
            )
        self.assertEqual(status, 201, summary)
        self.assertEqual(summary["status"], "ok")
        clip_id = summary["id"]
        artifact_file = self.storage / "landmarks" / f"{clip_id}.json"
        before_hash = hashlib.sha256(artifact_file.read_bytes()).hexdigest()

        status_1, _, result_1 = self.request(
            "POST",
            "/api/recognition",
            json.dumps({"clip_id": clip_id}).encode("utf-8"),
        )
        status_2, _, result_2 = self.request(
            "POST",
            "/api/recognition",
            json.dumps({"clip_id": clip_id, "mode": "mock"}).encode("utf-8"),
        )
        self.assertEqual(status_1, 200, result_1)
        self.assertEqual(status_2, 200, result_2)
        self.assertEqual(result_1, result_2)
        self.assertEqual(result_1["clip_id"], clip_id)
        self.assertEqual(result_1["status"], "ok")
        self.assertEqual(result_1["mode"], "mock")
        self.assertTrue(result_1["is_mock"])
        self.assertTrue(result_1["score_is_synthetic"])
        self.assertEqual(result_1["pipeline_version"], PIPELINE_VERSION)
        self.assertRegex(result_1["label"], r"^mock_\d{2}$")
        self.assertIsNone(result_1["rejection_reason"])
        self.assertEqual(result_1["input_summary"]["normalized_shape"], [9, 50, 2])
        self.assertEqual(result_1["input_summary"]["raw_frame_count"], 5)
        self.assertEqual(result_1["input_summary"]["valid_hand_frames"], 9)

        # Dữ liệu gốc và SQLite không bị chỉnh sửa hoặc ghi kết quả mock.
        self.assertEqual(before_hash, hashlib.sha256(artifact_file.read_bytes()).hexdigest())
        with database.transaction() as connection:
            for table in ("vocabulary", "reference_samples", "attempts", "attempt_results", "app_settings"):
                count = connection.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
                self.assertEqual(count, 0)

    def test_rejects_missing_invalid_insufficient_and_extra_fields(self) -> None:
        # 1. Clip không tồn tại.
        status, _, body = self.request(
            "POST",
            "/api/recognition",
            json.dumps({"clip_id": str(uuid4())}).encode("utf-8"),
        )
        self.assertEqual((status, body["detail"]["code"]), (404, "clip_not_found"))

        # 2. Clip tạo từ Phase 04 có status insufficient_data -> phải từ chối, không trả mock.
        class EmptyDetector:
            def frame(self, rgb, timestamp, source, detector_ms):
                return Frame(timestamp, source, (None,) * len(POINT_ORDER), {})

        with patch("backend.app.vision.clip.open_detector") as fake_detector:
            fake_detector.return_value.__enter__.return_value = EmptyDetector()
            upload_status, _, summary = self.request(
                "POST",
                "/api/vision/clips",
                self.clip_bytes(),
                media_type="video/mp4",
            )
        self.assertEqual(upload_status, 201)
        self.assertEqual(summary["status"], "insufficient_data")
        status, _, body = self.request(
            "POST",
            "/api/recognition",
            json.dumps({"clip_id": summary["id"], "mode": "mock"}).encode("utf-8"),
        )
        self.assertEqual((status, body["detail"]["code"]), (422, "insufficient_data"))

        # 3. Artifact thiếu dữ liệu tay dù status bị giả là ok.
        tampered_id = str(uuid4())
        tampered = _make_valid_artifact_payload(tampered_id, status="ok")
        tampered["normalized"]["points"] = [[None] * len(POINT_ORDER) for _ in range(6)]
        tampered["normalized"]["mask"] = [[False] * len(POINT_ORDER) for _ in range(6)]
        _write_artifact(self.storage, tampered_id, tampered)
        status, _, body = self.request(
            "POST", "/api/recognition", json.dumps({"clip_id": tampered_id}).encode("utf-8")
        )
        self.assertEqual((status, body["detail"]["code"]), (422, "insufficient_data"))

        # 4. Sai pipeline_version.
        bad_version_id = str(uuid4())
        _write_artifact(
            self.storage,
            bad_version_id,
            _make_valid_artifact_payload(bad_version_id, pipeline_version="9.9.9-unknown"),
        )
        status, _, body = self.request(
            "POST", "/api/recognition", json.dumps({"clip_id": bad_version_id}).encode("utf-8")
        )
        self.assertEqual((status, body["detail"]["code"]), (422, "incompatible_pipeline_version"))

        # 5. Artifact hỏng JSON, NaN, sai shape, lệch mask, lệch ID.
        corrupt_cases = []
        corrupt_id = str(uuid4())
        _write_artifact(self.storage, corrupt_id, "{not valid json")
        corrupt_cases.append(("corrupt_json", corrupt_id))

        nan_id = str(uuid4())
        nan_payload = json.dumps(_make_valid_artifact_payload(nan_id)).replace("[0.1, 0.2]", "[NaN, 0.2]", 1)
        _write_artifact(self.storage, nan_id, nan_payload)
        corrupt_cases.append(("nan_value", nan_id))

        inf_id = str(uuid4())
        inf_payload = json.dumps(_make_valid_artifact_payload(inf_id)).replace("[0.1, 0.2]", "[Infinity, 0.2]", 1)
        _write_artifact(self.storage, inf_id, inf_payload)
        corrupt_cases.append(("infinity_value", inf_id))

        mismatch_id = str(uuid4())
        mismatch_payload = _make_valid_artifact_payload(mismatch_id)
        mismatch_payload["id"] = str(uuid4())
        _write_artifact(self.storage, mismatch_id, mismatch_payload)
        corrupt_cases.append(("id_mismatch", mismatch_id))

        bad_shape_id = str(uuid4())
        bad_shape_payload = _make_valid_artifact_payload(bad_shape_id)
        bad_shape_payload["normalized"]["shape"] = [99, len(POINT_ORDER), 2]
        _write_artifact(self.storage, bad_shape_id, bad_shape_payload)
        corrupt_cases.append(("shape_mismatch", bad_shape_id))

        bad_mask_id = str(uuid4())
        bad_mask_payload = _make_valid_artifact_payload(bad_mask_id)
        bad_mask_payload["normalized"]["mask"][0][8] = False
        _write_artifact(self.storage, bad_mask_id, bad_mask_payload)
        corrupt_cases.append(("mask_mismatch", bad_mask_id))

        for name, cid in corrupt_cases:
            with self.subTest(case=name):
                status, _, body = self.request(
                    "POST", "/api/recognition", json.dumps({"clip_id": cid}).encode("utf-8")
                )
                self.assertEqual((status, body["detail"]["code"]), (422, "invalid_artifact"))

        # 6. Chặn đường dẫn tùy ý trong clip_id hoặc field lạ như model_path.
        for bad_body in (
            {"clip_id": "../database/twinkling-motion.sqlite3"},
            {"clip_id": str(uuid4()), "model_path": "C:/arbitrary/model.onnx"},
        ):
            status, _, _ = self.request("POST", "/api/recognition", json.dumps(bad_body).encode("utf-8"))
            self.assertEqual(status, 422)

    def test_modes_real_unavailable_and_invalid_mode(self) -> None:
        clip_id = str(uuid4())
        _write_artifact(self.storage, clip_id, _make_valid_artifact_payload(clip_id))

        status, headers, mode_status = self.request("GET", "/api/recognition/status")
        self.assertEqual(status, 200)
        self.assertEqual(headers[b"cache-control"], b"no-store")
        self.assertEqual(mode_status["default_mode"], "mock")
        self.assertTrue(mode_status["modes"]["mock"]["available"])
        self.assertTrue(mode_status["modes"]["mock"]["is_mock"])
        self.assertFalse(mode_status["modes"]["real"]["available"])
        self.assertFalse(mode_status["modes"]["real"]["is_mock"])
        self.assertIsNotNone(mode_status["modes"]["real"]["reason"])

        # Real Mode phải báo 503 unavailable, không fallback mock, không gọi MediaPipe detector.
        with patch("backend.app.vision.clip.open_detector") as detector_mock:
            status, _, body = self.request(
                "POST",
                "/api/recognition",
                json.dumps({"clip_id": clip_id, "mode": "real"}).encode("utf-8"),
            )
            detector_mock.assert_not_called()
        self.assertEqual((status, body["detail"]["code"]), (503, "real_model_unavailable"))

        # Mode không hợp lệ bị từ chối rõ ràng.
        for bad_mode in ("", "MOCK", "auto", "classifier"):
            with self.subTest(bad_mode=bad_mode):
                status, _, body = self.request(
                    "POST",
                    "/api/recognition",
                    json.dumps({"clip_id": clip_id, "mode": bad_mode}).encode("utf-8"),
                )
                self.assertEqual((status, body["detail"]["code"]), (422, "invalid_mode"))

    def test_openapi_cors_and_existing_routes(self) -> None:
        clip_id = str(uuid4())
        _write_artifact(self.storage, clip_id, _make_valid_artifact_payload(clip_id))

        # Preflight CORS cho POST JSON từ origin local và chặn origin ngoài local.
        for origin, expected_status in ((b"http://localhost:5173", 200), (b"https://example.com", 400)):
            status, headers, _ = self.request(
                "OPTIONS",
                "/api/recognition",
                extra_headers=(
                    (b"origin", origin),
                    (b"access-control-request-method", b"POST"),
                    (b"access-control-request-headers", b"content-type"),
                ),
            )
            self.assertEqual(status, expected_status)
            self.assertEqual(
                headers.get(b"access-control-allow-origin"),
                origin if expected_status == 200 else None,
            )

        status, headers, body = self.request(
            "POST",
            "/api/recognition",
            json.dumps({"clip_id": clip_id, "mode": "mock"}).encode("utf-8"),
            extra_headers=((b"origin", b"http://127.0.0.1:5173"),),
        )
        self.assertEqual(status, 200)
        self.assertEqual(headers.get(b"access-control-allow-origin"), b"http://127.0.0.1:5173")
        self.assertTrue(body["is_mock"])

        # OpenAPI có đủ endpoint mới và cũ cùng mã phản hồi.
        status, _, schema = self.request("GET", "/openapi.json")
        self.assertEqual(status, 200)
        paths = schema["paths"]
        self.assertIn("/api/health", paths)
        self.assertIn("/api/vision/clips", paths)
        self.assertIn("/api/vision/clips/{clip_id}/landmarks", paths)
        self.assertIn("/api/recognition", paths)
        self.assertIn("/api/recognition/status", paths)
        post_responses = paths["/api/recognition"]["post"]["responses"]
        for code in ("200", "404", "422", "503"):
            self.assertIn(code, post_responses)

    @unittest.skipUnless(
        os.environ.get("TWINKLING_MOTION_TEST_ASSETS"),
        "Local detector assets and a licensed video are required.",
    )
    def test_real_mediapipe_upload_to_mock_recognition(self) -> None:
        assets = Path(os.environ["TWINKLING_MOTION_TEST_ASSETS"])
        models = self.storage / "models"
        models.mkdir(parents=True)
        for name in ("hand_landmarker.task", "pose_landmarker_lite.task"):
            shutil.copyfile(assets / name, models / name)

        clip = (assets / "Signer.webm").read_bytes()
        upload_status, _, summary = self.request(
            "POST", "/api/vision/clips", clip, media_type="video/webm"
        )
        self.assertEqual(upload_status, 201, summary)
        self.assertEqual(summary["status"], "ok")

        rec_status, _, rec_body = self.request(
            "POST",
            "/api/recognition",
            json.dumps({"clip_id": summary["id"], "mode": "mock"}).encode("utf-8"),
        )
        self.assertEqual(rec_status, 200, rec_body)
        self.assertTrue(rec_body["is_mock"])

        real_status, _, real_body = self.request(
            "POST",
            "/api/recognition",
            json.dumps({"clip_id": summary["id"], "mode": "real"}).encode("utf-8"),
        )
        self.assertEqual((real_status, real_body["detail"]["code"]), (503, "real_model_unavailable"))
