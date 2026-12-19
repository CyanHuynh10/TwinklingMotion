import asyncio
import json
import os
import shutil
import threading
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from fastapi import FastAPI

from backend.app.alphabet.adapter import (
    AlphabetClassificationResult,
    AlphabetClassifierAdapter,
    AlphabetClassifierInput,
    UnconfiguredAlphabetAdapter,
)
from backend.app.alphabet.config import AlphabetConfig
from backend.app.alphabet.constants import (
    HAND_LANDMARK_NAMES,
    HAND_SKELETON_EDGES,
    TARGET_ALPHABET_LETTERS,
    UNKNOWN_DISPLAY_LABEL,
)
from backend.app.alphabet.detector import (
    AlphabetHandDetector,
    DetectedHand,
    DetectorAvailability,
    HandDetectionOutput,
    HandLandmarkPoint,
)
from backend.app.alphabet.service import AlphabetService
from backend.app.api.alphabet import create_alphabet_router
from backend.app.core.settings import PROJECT_ROOT, Settings
from backend.app.main import create_app

EXPECTED_23_LETTERS = [
    "A",
    "B",
    "C",
    "D",
    "Đ",
    "E",
    "G",
    "H",
    "I",
    "K",
    "L",
    "M",
    "N",
    "O",
    "P",
    "Q",
    "R",
    "S",
    "T",
    "U",
    "V",
    "X",
    "Y",
]


def _make_sample_hand(x_offset: float = 0.0, handedness_score: float = 0.96) -> DetectedHand:
    points = tuple(
        HandLandmarkPoint(
            index=i,
            name=HAND_LANDMARK_NAMES[i],
            x=round(min(0.95, max(0.05, 0.25 + x_offset + (i % 5) * 0.05)), 6),
            y=round(0.2 + (i // 5) * 0.12, 6),
            z=0.0,
            in_bounds=True,
        )
        for i in range(len(HAND_LANDMARK_NAMES))
    )
    return DetectedHand(
        hand_index=0,
        handedness="right",
        handedness_score=handedness_score,
        landmarks=points,
        skeleton_edges=HAND_SKELETON_EDGES,
    )


def _encode_test_image(width: int, height: int, ext: str = ".jpg") -> bytes:
    import cv2
    import numpy as np

    image = np.full((height, width, 3), 240, dtype=np.uint8)
    cv2.rectangle(image, (10, 10), (max(12, width - 10), max(12, height - 10)), (40, 80, 160), 2)
    ok, encoded = cv2.imencode(ext, image)
    assert ok
    return encoded.tobytes()


def _asgi_request(
    app: FastAPI,
    method: str,
    path: str,
    *,
    body: bytes = b"",
    query: str = "",
    headers: list[tuple[bytes, bytes]] | None = None,
) -> tuple[int, dict[bytes, bytes], object]:
    scope = {
        "type": "http",
        "asgi": {"spec_version": "2.4"},
        "http_version": "1.1",
        "method": method,
        "path": path,
        "query_string": query.encode("utf-8"),
        "headers": headers or [],
    }
    sent_body = False
    messages = []

    async def receive():
        nonlocal sent_body
        if not sent_body:
            sent_body = True
            return {"type": "http.request", "body": body, "more_body": False}
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        messages.append(message)

    asyncio.run(app(scope, receive, send))
    status = messages[0]["status"]
    resp_headers = dict(messages[0].get("headers", ()))
    raw = b"".join(msg.get("body", b"") for msg in messages[1:])
    payload = json.loads(raw.decode("utf-8")) if raw.startswith((b"{", b"[")) else raw
    return status, resp_headers, payload


class _StubHandDetector(AlphabetHandDetector):
    """Detector fixture kỹ thuật chỉ dùng cho unit test contract."""

    def __init__(self, hands: tuple[DetectedHand, ...] = (), delay_event: threading.Event | None = None):
        self.hands = hands
        self.delay_event = delay_event
        self.entered = threading.Event()
        self.calls = 0

    def availability(self) -> DetectorAvailability:
        return DetectorAvailability(
            status="ready",
            backend="stub_hand_detector",
            mediapipe_version="test",
            running_mode="IMAGE",
            max_num_hands=2,
            model_reference="models/hand_landmarker.task",
            model_available=True,
            reason=None,
        )

    def detect(self, rgb_image) -> HandDetectionOutput:
        self.calls += 1
        self.entered.set()
        if self.delay_event is not None:
            self.delay_event.wait(timeout=3.0)
        return HandDetectionOutput(
            detector_backend="stub_hand_detector",
            mediapipe_version="test",
            status="hand_detected" if self.hands else "no_hand",
            hands=self.hands,
            processing_time_ms=1.25,
        )


class _ContractTestClassifierAdapter(AlphabetClassifierAdapter):
    """Adapter kiểm thử contract (không phải model VSL thật)."""

    adapter_name = "contract-test-adapter"
    input_spec_status = "contract_test_only"

    def __init__(self, label: str | None, confidence: float | None, status: str = "ok") -> None:
        self._label = label
        self._confidence = confidence
        self._status = status
        self.received_inputs: list[AlphabetClassifierInput] = []

    def is_available(self) -> bool:
        return True

    def unavailable_reason(self) -> str | None:
        return None

    def classify(self, classifier_input: AlphabetClassifierInput) -> AlphabetClassificationResult:
        self.received_inputs.append(classifier_input)
        return AlphabetClassificationResult(
            status=self._status,  # type: ignore[arg-type]
            model_status="ready",
            adapter=self.adapter_name,
            input_spec_status=self.input_spec_status,
            label=self._label,
            display_label=self._label or UNKNOWN_DISPLAY_LABEL,
            confidence=self._confidence,
            is_valid=(self._status == "ok"),
            reason=None if self._status == "ok" else "test_reason",
            notice="Contract test adapter only.",
        )


class AlphabetConfigAndGuidesTests(unittest.TestCase):
    def setUp(self) -> None:
        self.folder = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.storage = self.folder / "storage"
        self.storage.mkdir(parents=True, exist_ok=True)
        self.app = create_app(Settings(storage_root=self.storage))

    def test_config_returns_exact_23_letters_and_unavailable_states_when_missing_assets(self) -> None:
        status, headers, body = _asgi_request(self.app, "GET", "/api/alphabet/config")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get(b"cache-control"), b"no-store")
        self.assertEqual(body["target_letters"], EXPECTED_23_LETTERS)
        self.assertEqual(body["target_letter_count"], 23)
        self.assertEqual(len(TARGET_ALPHABET_LETTERS), 23)
        self.assertEqual(body["unknown_display_label"], "Chưa xác định")
        self.assertEqual(body["detector"]["status"], "unavailable")
        self.assertFalse(body["detector"]["model_available"])
        self.assertEqual(body["detector"]["reason"], "hand_detector_asset_missing")
        self.assertEqual(body["model"]["status"], "unavailable")
        self.assertFalse(body["model"]["available"])
        self.assertFalse(body["model"]["uses_rgb_directly"])
        self.assertEqual(body["guides"]["status"], "unavailable")
        self.assertEqual(body["guides"]["available_count"], 0)
        self.assertFalse(body["guides"]["selection_filters_prediction"])
        self.assertFalse(body["frame_limits"]["persists_frames_or_landmarks"])
        self.assertFalse(body["mirror_policy"]["default_input_mirrored"])
        self.assertFalse(body["mirror_policy"]["backend_flips_input"])

    def test_guides_endpoints_return_unavailable_without_fake_samples_and_reject_out_of_scope_letters(self) -> None:
        status, _, overview = _asgi_request(self.app, "GET", "/api/alphabet/guides")
        self.assertEqual(status, 200)
        self.assertEqual(overview["status"], "unavailable")
        self.assertEqual(overview["total_target_letters"], 23)
        self.assertEqual(overview["available_count"], 0)
        self.assertFalse(overview["selection_filters_prediction"])
        self.assertEqual([item["letter"] for item in overview["items"]], EXPECTED_23_LETTERS)
        self.assertTrue(all(not item["available"] for item in overview["items"]))

        for raw_letter, expected in (("A", "A"), ("đ", "Đ"), ("Đ", "Đ"), ("y", "Y")):
            status, _, guide = _asgi_request(self.app, "GET", f"/api/alphabet/guides/{raw_letter}")
            self.assertEqual(status, 200)
            self.assertEqual(guide["letter"], expected)
            self.assertTrue(guide["supported_target"])
            self.assertEqual(guide["status"], "unavailable")
            self.assertFalse(guide["available"])
            self.assertIsNone(guide["skeleton"])
            self.assertEqual(guide["reason"], "guide_not_handed_off")

        for unsupported in ("Ă", "Â", "Ê", "Ô", "Ơ", "Ư", "F", "J", "W", "Z", "AB"):
            status, _, err = _asgi_request(self.app, "GET", f"/api/alphabet/guides/{unsupported}")
            self.assertEqual(status, 404)
            self.assertEqual(err["detail"]["code"], "unsupported_alphabet_letter")

    def test_guides_reject_unapproved_manifest_and_accept_strictly_valid_approved_fixture(self) -> None:
        manifest_path = self.storage / "references" / "alphabet" / "guides.json"
        manifest_path.parent.mkdir(parents=True, exist_ok=True)
        valid_landmarks = [{"x": round(0.1 + i * 0.03, 4), "y": 0.5, "z": 0.0} for i in range(21)]

        # Manifest chưa được phê duyệt phải bị từ chối, không tạo mẫu giả.
        manifest_path.write_text(
            json.dumps(
                {
                    "source_approved": False,
                    "source": "unverified-source",
                    "specification_version": "0.1",
                    "guides": {"A": {"landmarks": valid_landmarks}},
                }
            ),
            encoding="utf-8",
        )
        status, _, guide = _asgi_request(self.app, "GET", "/api/alphabet/guides/A")
        self.assertEqual(status, 200)
        self.assertFalse(guide["available"])
        self.assertIsNone(guide["skeleton"])
        self.assertEqual(guide["reason"], "guide_manifest_unapproved_or_invalid")

        # Manifest kiểm thử hợp lệ (chỉ trong temp storage biệt lập) trả đủ 21 mốc cho chữ có mặt và unavailable cho chữ thiếu.
        manifest_path.write_text(
            json.dumps(
                {
                    "source_approved": True,
                    "source": "isolated-unit-test-fixture",
                    "specification_version": "test-spec-1.0",
                    "guides": {
                        "Đ": {
                            "handedness": "right",
                            "landmarks": valid_landmarks,
                            "note": "Fixture kỹ thuật chỉ dùng cho unit test.",
                        }
                    },
                }
            ),
            encoding="utf-8",
        )
        status, _, guide_d = _asgi_request(self.app, "GET", "/api/alphabet/guides/Đ")
        self.assertEqual(status, 200)
        self.assertTrue(guide_d["available"])
        self.assertEqual(guide_d["status"], "available")
        self.assertEqual(guide_d["source"], "isolated-unit-test-fixture")
        self.assertEqual(len(guide_d["skeleton"]["landmarks"]), 21)
        self.assertEqual(len(guide_d["skeleton"]["skeleton_edges"]), 21)

        status, _, guide_b = _asgi_request(self.app, "GET", "/api/alphabet/guides/B")
        self.assertEqual(status, 200)
        self.assertFalse(guide_b["available"])
        self.assertIsNone(guide_b["skeleton"])

    def test_config_validation_rejects_invalid_values(self) -> None:
        with self.assertRaises(ValueError):
            AlphabetConfig(max_num_hands=3)
        with self.assertRaises(ValueError):
            AlphabetConfig(max_bytes=0)
        with self.assertRaises(ValueError):
            AlphabetConfig(min_hand_detection_confidence=1.5)

    def test_openapi_and_cors_for_alphabet_routes(self) -> None:
        status, _, spec = _asgi_request(self.app, "GET", "/openapi.json")
        self.assertEqual(status, 200)
        paths = spec["paths"]
        self.assertIn("/api/alphabet/config", paths)
        self.assertIn("/api/alphabet/frame", paths)
        self.assertIn("/api/alphabet/guides", paths)
        self.assertIn("/api/alphabet/guides/{letter}", paths)
        # Bảo toàn các route legacy Phase 02–07.
        self.assertIn("/api/health", paths)
        self.assertIn("/api/vision/clips", paths)
        self.assertIn("/api/recognition", paths)
        self.assertIn("/api/dictionary/vocabulary", paths)
        self.assertIn("/api/analysis/compare", paths)

        status, headers, _ = _asgi_request(
            self.app,
            "GET",
            "/api/alphabet/config",
            headers=[(b"origin", b"http://localhost:5173")],
        )
        self.assertEqual(status, 200)
        self.assertEqual(headers.get(b"access-control-allow-origin"), b"http://localhost:5173")


class AlphabetAdapterContractTests(unittest.TestCase):
    def setUp(self) -> None:
        self.folder = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.storage = self.folder / "storage"
        self.storage.mkdir(parents=True, exist_ok=True)
        self.jpeg_bytes = _encode_test_image(160, 120, ".jpg")

    def test_default_unconfigured_adapter_never_uses_detector_score_or_fakes_prediction(self) -> None:
        detector = _StubHandDetector(hands=(_make_sample_hand(handedness_score=0.99),))
        service = AlphabetService(
            self.storage,
            AlphabetConfig(),
            detector=detector,
            adapter=UnconfiguredAlphabetAdapter(),
        )
        result = service.process_frame(
            self.jpeg_bytes,
            "image/jpeg",
            frame_id="frm-001",
            input_mirrored=False,
        )
        self.assertEqual(result.detection.status, "hand_detected")
        self.assertEqual(result.detection.hands[0].handedness_score, 0.99)
        self.assertEqual(result.classification.status, "model_unavailable")
        self.assertEqual(result.classification.model_status, "unavailable")
        self.assertIsNone(result.classification.label)
        self.assertIsNone(result.classification.confidence)
        self.assertEqual(result.classification.display_label, "Chưa xác định")
        self.assertFalse(result.classification.is_valid)

    def test_adapter_contract_sanitizes_no_hand_invalid_and_valid_predictions_without_rgb(self) -> None:
        # Không có tay -> không gọi classifier, trả no_hand và Chưa xác định.
        adapter_ok = _ContractTestClassifierAdapter(label="Đ", confidence=0.875)
        service_no_hand = AlphabetService(
            self.storage,
            AlphabetConfig(),
            detector=_StubHandDetector(hands=()),
            adapter=adapter_ok,
        )
        res_no_hand = service_no_hand.process_frame(
            self.jpeg_bytes,
            "image/jpeg",
            frame_id="frm-no-hand",
            input_mirrored=False,
        )
        self.assertEqual(len(adapter_ok.received_inputs), 0)
        self.assertEqual(res_no_hand.classification.status, "no_hand")
        self.assertIsNone(res_no_hand.classification.label)
        self.assertIsNone(res_no_hand.classification.confidence)
        self.assertEqual(res_no_hand.classification.display_label, "Chưa xác định")

        # Có tay + nhãn hợp lệ trong 23 chữ -> trả kết quả hợp lệ và xác nhận đầu vào chỉ chứa Landmarks (không có RGB).
        service_ok = AlphabetService(
            self.storage,
            AlphabetConfig(),
            detector=_StubHandDetector(hands=(_make_sample_hand(),)),
            adapter=adapter_ok,
        )
        res_ok = service_ok.process_frame(
            self.jpeg_bytes,
            "image/jpeg",
            frame_id="frm-valid",
            input_mirrored=True,
        )
        self.assertEqual(len(adapter_ok.received_inputs), 1)
        received = adapter_ok.received_inputs[0]
        self.assertIsInstance(received, AlphabetClassifierInput)
        self.assertFalse(hasattr(received, "rgb"))
        self.assertEqual(received.image_width, 160)
        self.assertEqual(received.image_height, 120)
        self.assertTrue(received.input_mirrored)
        self.assertEqual(res_ok.classification.status, "ok")
        self.assertEqual(res_ok.classification.label, "Đ")
        self.assertEqual(res_ok.classification.display_label, "Đ")
        self.assertEqual(res_ok.classification.confidence, 0.875)
        self.assertTrue(res_ok.classification.is_valid)

        # Nhãn ngoài 23 chữ hoặc confidence lỗi -> bị chặn thành invalid_prediction / Chưa xác định.
        for bad_label, bad_conf in (("Ă", 0.9), ("Z", 0.9), ("A", 1.5), ("A", float("nan")), ("A", None)):
            bad_service = AlphabetService(
                self.storage,
                AlphabetConfig(),
                detector=_StubHandDetector(hands=(_make_sample_hand(),)),
                adapter=_ContractTestClassifierAdapter(label=bad_label, confidence=bad_conf),
            )
            bad_res = bad_service.process_frame(
                self.jpeg_bytes,
                "image/jpeg",
                frame_id="frm-invalid",
                input_mirrored=False,
            )
            self.assertEqual(bad_res.classification.status, "invalid_prediction")
            self.assertIsNone(bad_res.classification.label)
            self.assertIsNone(bad_res.classification.confidence)
            self.assertEqual(bad_res.classification.display_label, "Chưa xác định")
            self.assertFalse(bad_res.classification.is_valid)

    def test_alphabet_package_does_not_import_legacy_clip_recognition_or_vision(self) -> None:
        alphabet_dir = PROJECT_ROOT / "backend" / "app" / "alphabet"
        for py_file in alphabet_dir.glob("*.py"):
            source = py_file.read_text(encoding="utf-8")
            self.assertNotIn("..recognition", source, msg=f"Unexpected recognition coupling in {py_file.name}")
            self.assertNotIn("..vision", source, msg=f"Unexpected vision coupling in {py_file.name}")


class AlphabetFrameApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.folder = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.storage = self.folder / "storage"
        self.storage.mkdir(parents=True, exist_ok=True)
        self.config = AlphabetConfig(max_bytes=128 * 1024, max_width=640, max_height=640)
        self.detector = _StubHandDetector(hands=(_make_sample_hand(),))
        self.service = AlphabetService(self.storage, self.config, detector=self.detector)
        self.app = FastAPI()
        self.app.include_router(create_alphabet_router(self.storage, self.config, service=self.service))

    def test_frame_accepts_jpeg_and_png_echoes_correlation_and_does_not_persist(self) -> None:
        for media_type, ext, mirrored_flag in (
            ("image/jpeg", ".jpg", False),
            ("image/png", ".png", True),
        ):
            payload = _encode_test_image(200, 150, ext)
            query = f"frame_id=cam1:42&input_mirrored={'true' if mirrored_flag else 'false'}"
            status, headers, body = _asgi_request(
                self.app,
                "POST",
                "/api/alphabet/frame",
                body=payload,
                query=query,
                headers=[(b"content-type", media_type.encode("ascii"))],
            )
            self.assertEqual(status, 200)
            self.assertEqual(headers.get(b"cache-control"), b"no-store")
            self.assertEqual(body["frame_id"], "cam1:42")
            self.assertFalse(body["persisted"])
            self.assertEqual(body["image"]["width"], 200)
            self.assertEqual(body["image"]["height"], 150)
            self.assertEqual(body["image"]["media_type"], media_type)
            self.assertEqual(body["image"]["input_mirrored"], mirrored_flag)
            self.assertFalse(body["image"]["backend_flipped"])
            self.assertEqual(body["image"]["coordinate_space"], "input_image_normalized")
            self.assertEqual(body["detector"]["status"], "hand_detected")
            self.assertEqual(body["detector"]["hand_count"], 1)
            self.assertEqual(len(body["detector"]["hands"][0]["landmarks"]), 21)
            self.assertEqual(len(body["detector"]["hands"][0]["skeleton_edges"]), 21)
            self.assertEqual(body["classification"]["status"], "model_unavailable")
            self.assertIsNone(body["classification"]["label"])
            self.assertIsNone(body["classification"]["confidence"])
            self.assertEqual(body["classification"]["display_label"], "Chưa xác định")

        # Xác nhận tuyệt đối không lưu ảnh webcam hoặc landmarks vào storage.
        self.assertEqual(list(self.storage.rglob("*")), [])

    def test_frame_rejects_corrupt_oversized_wrong_type_and_unexpected_filter_params(self) -> None:
        jpeg_bytes = _encode_test_image(120, 90, ".jpg")
        png_bytes = _encode_test_image(120, 90, ".png")

        # Sai Content-Type.
        status, _, err = _asgi_request(
            self.app,
            "POST",
            "/api/alphabet/frame",
            body=jpeg_bytes,
            headers=[(b"content-type", b"image/webp")],
        )
        self.assertEqual(status, 415)
        self.assertEqual(err["detail"]["code"], "unsupported_media_type")

        # Body rỗng.
        status, _, err = _asgi_request(
            self.app,
            "POST",
            "/api/alphabet/frame",
            body=b"",
            headers=[(b"content-type", b"image/jpeg")],
        )
        self.assertEqual(status, 400)
        self.assertEqual(err["detail"]["code"], "empty_frame")

        # Quá kích thước byte (theo Content-Length và theo stream).
        oversized = b"\xff\xd8\xff" + (b"\x00" * (self.config.max_bytes + 10))
        status, _, err = _asgi_request(
            self.app,
            "POST",
            "/api/alphabet/frame",
            body=oversized,
            headers=[(b"content-type", b"image/jpeg")],
        )
        self.assertEqual(status, 413)
        self.assertEqual(err["detail"]["code"], "frame_size_limit")

        # Sai chữ ký ảnh (gửi PNG nhưng khai image/jpeg).
        status, _, err = _asgi_request(
            self.app,
            "POST",
            "/api/alphabet/frame",
            body=png_bytes,
            headers=[(b"content-type", b"image/jpeg")],
        )
        self.assertEqual(status, 422)
        self.assertEqual(err["detail"]["code"], "invalid_image_signature")

        # Ảnh hỏng có đúng chữ ký JPEG nhưng payload cắt cụt.
        status, _, err = _asgi_request(
            self.app,
            "POST",
            "/api/alphabet/frame",
            body=b"\xff\xd8\xff\xe0broken-jpeg-bytes",
            headers=[(b"content-type", b"image/jpeg")],
        )
        self.assertEqual(status, 422)
        self.assertEqual(err["detail"]["code"], "invalid_image_data")

        # Kích thước ảnh ngoài ngưỡng cho phép (quá nhỏ 16x16 và quá lớn 800x800 > 640).
        tiny_png = _encode_test_image(16, 16, ".png")
        status, _, err = _asgi_request(
            self.app,
            "POST",
            "/api/alphabet/frame",
            body=tiny_png,
            headers=[(b"content-type", b"image/png")],
        )
        self.assertEqual(status, 422)
        self.assertEqual(err["detail"]["code"], "invalid_image_dimensions")

        large_jpg = _encode_test_image(800, 800, ".jpg")
        status, _, err = _asgi_request(
            self.app,
            "POST",
            "/api/alphabet/frame",
            body=large_jpg,
            headers=[(b"content-type", b"image/jpeg")],
        )
        self.assertEqual(status, 422)
        self.assertEqual(err["detail"]["code"], "invalid_image_dimensions")

        # frame_id không hợp lệ.
        status, _, err = _asgi_request(
            self.app,
            "POST",
            "/api/alphabet/frame",
            body=jpeg_bytes,
            query="frame_id=../bad",
            headers=[(b"content-type", b"image/jpeg")],
        )
        self.assertEqual(status, 400)
        self.assertEqual(err["detail"]["code"], "invalid_frame_id")

        # Từ chối tham số lạ (không cho phép lọc dự đoán theo chữ đang chọn).
        status, _, err = _asgi_request(
            self.app,
            "POST",
            "/api/alphabet/frame",
            body=jpeg_bytes,
            query="selected_letter=A",
            headers=[(b"content-type", b"image/jpeg")],
        )
        self.assertEqual(status, 400)
        self.assertEqual(err["detail"]["code"], "unexpected_query_parameter")

    def test_frame_rejects_second_concurrent_in_flight_request(self) -> None:
        release = threading.Event()
        slow_detector = _StubHandDetector(hands=(), delay_event=release)
        slow_service = AlphabetService(self.storage, self.config, detector=slow_detector)
        app = FastAPI()
        app.include_router(create_alphabet_router(self.storage, self.config, service=slow_service))
        jpeg_bytes = _encode_test_image(128, 96, ".jpg")

        async def run_concurrent():
            async def invoke(frame_id: str) -> tuple[int, object]:
                scope = {
                    "type": "http",
                    "asgi": {"spec_version": "2.4"},
                    "http_version": "1.1",
                    "method": "POST",
                    "path": "/api/alphabet/frame",
                    "query_string": f"frame_id={frame_id}".encode("ascii"),
                    "headers": [(b"content-type", b"image/jpeg")],
                }
                sent = False
                messages = []

                async def receive():
                    nonlocal sent
                    if not sent:
                        sent = True
                        return {"type": "http.request", "body": jpeg_bytes, "more_body": False}
                    return {"type": "http.request", "body": b"", "more_body": False}

                async def send(message):
                    messages.append(message)

                await app(scope, receive, send)
                raw = b"".join(msg.get("body", b"") for msg in messages[1:])
                return messages[0]["status"], json.loads(raw.decode("utf-8"))

            first_task = asyncio.create_task(invoke("in-flight-1"))
            while not slow_detector.entered.is_set():
                await asyncio.sleep(0.01)
            second_status, second_body = await invoke("in-flight-2")
            release.set()
            first_status, first_body = await first_task
            return first_status, first_body, second_status, second_body

        first_status, first_body, second_status, second_body = asyncio.run(run_concurrent())
        self.assertEqual(first_status, 200)
        self.assertEqual(first_body["frame_id"], "in-flight-1")
        self.assertEqual(second_status, 503)
        self.assertEqual(second_body["detail"]["code"], "processor_busy")

    def test_missing_real_detector_asset_returns_503_without_fake_landmarks(self) -> None:
        app_missing = create_app(Settings(storage_root=self.storage))
        jpeg_bytes = _encode_test_image(128, 96, ".jpg")
        status, _, err = _asgi_request(
            app_missing,
            "POST",
            "/api/alphabet/frame",
            body=jpeg_bytes,
            headers=[(b"content-type", b"image/jpeg")],
        )
        self.assertEqual(status, 503)
        self.assertEqual(err["detail"]["code"], "detector_unavailable")


class AlphabetRealMediaPipeTests(unittest.TestCase):
    def setUp(self) -> None:
        self.real_model = PROJECT_ROOT / "storage" / "models" / "hand_landmarker.task"
        if not self.real_model.is_file():
            self.skipTest("Local storage/models/hand_landmarker.task is not available.")
        self.folder = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.storage = self.folder / "storage"
        model_dst = self.storage / "models" / "hand_landmarker.task"
        model_dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(self.real_model, model_dst)
        self.app = create_app(Settings(storage_root=self.storage))
        self.addCleanup(self._cleanup_service)

    def _cleanup_service(self) -> None:
        service = getattr(self.app.state, "alphabet_service", None)
        if service is not None:
            service.close()

    def test_real_mediapipe_non_hand_image_returns_no_hand_without_fake_points(self) -> None:
        status, _, config = _asgi_request(self.app, "GET", "/api/alphabet/config")
        self.assertEqual(status, 200)
        self.assertEqual(config["detector"]["status"], "ready")
        self.assertTrue(config["detector"]["model_available"])
        self.assertIsNotNone(config["detector"]["mediapipe_version"])

        non_hand_jpg = _encode_test_image(320, 240, ".jpg")
        status, _, body = _asgi_request(
            self.app,
            "POST",
            "/api/alphabet/frame",
            body=non_hand_jpg,
            query="frame_id=real-no-hand-1",
            headers=[(b"content-type", b"image/jpeg")],
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["frame_id"], "real-no-hand-1")
        self.assertEqual(body["detector"]["status"], "no_hand")
        self.assertEqual(body["detector"]["hand_count"], 0)
        self.assertEqual(body["detector"]["hands"], [])
        self.assertEqual(body["classification"]["status"], "model_unavailable")
        self.assertIsNone(body["classification"]["label"])
        self.assertIsNone(body["classification"]["confidence"])
        self.assertEqual(body["classification"]["display_label"], "Chưa xác định")

    def test_real_mediapipe_optional_hand_image_and_mirror_alignment(self) -> None:
        sample_path_str = os.environ.get("TWINKLING_MOTION_ALPHABET_TEST_HAND_IMAGE")
        if not sample_path_str:
            self.skipTest("Set TWINKLING_MOTION_ALPHABET_TEST_HAND_IMAGE to run optional real hand image test.")

        import cv2

        sample_path = Path(sample_path_str)
        self.assertTrue(sample_path.is_file(), f"Configured hand image does not exist: {sample_path}")
        bgr = cv2.imread(str(sample_path), cv2.IMREAD_COLOR)
        self.assertIsNotNone(bgr)
        ok_orig, orig_buf = cv2.imencode(".jpg", bgr)
        ok_flip, flip_buf = cv2.imencode(".jpg", cv2.flip(bgr, 1))
        self.assertTrue(ok_orig and ok_flip)

        status_a, _, body_a = _asgi_request(
            self.app,
            "POST",
            "/api/alphabet/frame",
            body=orig_buf.tobytes(),
            query="frame_id=real-hand-orig&input_mirrored=false",
            headers=[(b"content-type", b"image/jpeg")],
        )
        self.assertEqual(status_a, 200)
        self.assertEqual(body_a["detector"]["status"], "hand_detected")
        self.assertGreaterEqual(body_a["detector"]["hand_count"], 1)
        hand_a = body_a["detector"]["hands"][0]
        self.assertEqual(hand_a["landmark_count"], 21)
        self.assertEqual(len(hand_a["skeleton_edges"]), 21)
        self.assertIsNone(body_a["classification"]["label"])
        self.assertIsNone(body_a["classification"]["confidence"])
        self.assertEqual(body_a["classification"]["display_label"], "Chưa xác định")

        status_b, _, body_b = _asgi_request(
            self.app,
            "POST",
            "/api/alphabet/frame",
            body=flip_buf.tobytes(),
            query="frame_id=real-hand-mirrored&input_mirrored=true",
            headers=[(b"content-type", b"image/jpeg")],
        )
        self.assertEqual(status_b, 200)
        self.assertTrue(body_b["image"]["input_mirrored"])
        self.assertFalse(body_b["image"]["backend_flipped"])
        self.assertEqual(body_b["detector"]["status"], "hand_detected")
        hand_b = body_b["detector"]["hands"][0]
        # Kiểm tra x của cổ tay khi lật ngang ảnh khớp hệ tọa độ phản chiếu (x_flip ≈ 1 - x_orig).
        wrist_a_x = hand_a["landmarks"][0]["x"]
        wrist_b_x = hand_b["landmarks"][0]["x"]
        self.assertLess(abs((1.0 - wrist_a_x) - wrist_b_x), 0.1)


if __name__ == "__main__":
    unittest.main()
