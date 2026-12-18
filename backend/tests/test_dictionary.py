import asyncio
import hashlib
import http.client
import io
import json
import os
import socket
import sqlite3
import subprocess
import sys
import threading
import time
import unittest
from contextlib import contextmanager, redirect_stderr, redirect_stdout
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.parse import urlencode

import uvicorn

from backend.app.core.settings import Settings
from backend.app.core.storage import StorageError
from backend.app.database.sqlite import DATABASE_REFERENCE, Database
from backend.app.dictionary.cli import main as cli_main
from backend.app.dictionary.errors import ManifestImportError
from backend.app.dictionary.importer import import_reference_manifest
from backend.app.dictionary.storage import resolve_reference_path
from backend.app.main import create_app
from backend.app.vision.clip import process_clip
from backend.app.vision.config import VisionConfig
from backend.app.vision.preprocessing import PIPELINE_VERSION, POINT_ORDER, Frame, Landmark


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _create_synthetic_mp4(target: Path, *, frame_count: int = 4) -> Path:
    import cv2
    import numpy as np

    target.parent.mkdir(parents=True, exist_ok=True)
    writer = cv2.VideoWriter(str(target), cv2.VideoWriter_fourcc(*"mp4v"), 10, (96, 64))
    if not writer.isOpened():
        raise RuntimeError("OpenCV VideoWriter could not open mp4v target.")
    try:
        for index in range(frame_count):
            frame = np.full((64, 96, 3), 20 + index * 15, dtype=np.uint8)
            writer.write(frame)
    finally:
        writer.release()
    return target


def _create_minimal_valid_webm(target: Path, payload_size: int = 256) -> Path:
    """Tạo container WebM hợp lệ tối thiểu theo đặc tả EBML Header (DocType=webm) + Segment."""
    target.parent.mkdir(parents=True, exist_ok=True)
    doc_type = b"\x42\x82\x84webm"  # Element 0x4282, size=4 (0x84), payload='webm'
    ebml_header = b"\x1a\x45\xdf\xa3" + bytes([0x80 | len(doc_type)]) + doc_type
    # Segment element 0x18538067 với unknown/indefinite size (0x01ffffffffffffff) + payload byte mẫu.
    segment_payload = bytes((i % 251 for i in range(payload_size)))
    segment = b"\x18\x53\x80\x67\x01\xff\xff\xff\xff\xff\xff\xff" + segment_payload
    target.write_bytes(ebml_header + segment)
    return target


def _create_pipeline_landmark_artifact(storage_root: Path, temp_dir: Path, destination: Path) -> dict:
    """Tạo artifact Landmarks thật bằng pipeline Phase 04 với detector fixture xác định."""
    source_clip = _create_synthetic_mp4(temp_dir / "pipeline_input.mp4", frame_count=4)
    clip_id = "11111111-1111-4111-8111-111111111111"

    class _FixtureDetector:
        def __init__(self) -> None:
            self.index = 0

        def frame(self, rgb, timestamp_ms: float, timestamp_source: str, detector_ms: int) -> Frame:
            shift = self.index * 0.01
            self.index += 1
            points: list[Landmark | None] = [None] * len(POINT_ORDER)
            points[0] = Landmark(0.30 + shift, 0.35, 0.0, 0.95, 0.95)
            points[1] = Landmark(0.60 + shift, 0.35, 0.0, 0.95, 0.95)
            points[8] = Landmark(0.42 + shift, 0.55, -0.02)
            points[12] = Landmark(0.45 + shift, 0.50, -0.03)
            return Frame(timestamp_ms, timestamp_source, tuple(points), {"fixture_detector": True})

    @contextmanager
    def _fake_open_detector(_storage_root, _config):
        yield _FixtureDetector()

    with patch("backend.app.vision.clip.open_detector", _fake_open_detector):
        process_clip(source_clip, storage_root, clip_id, False, VisionConfig(target_frames=6))

    generated = storage_root / "landmarks" / f"{clip_id}.json"
    destination.parent.mkdir(parents=True, exist_ok=True)
    raw_text = generated.read_text(encoding="utf-8")
    destination.write_text(raw_text, encoding="utf-8")
    generated.unlink()
    return json.loads(raw_text)


def _create_future_ml_landmark_artifact(destination: Path) -> dict:
    """Tạo artifact mẫu có schema tương lai (khác 50 điểm, 3D, không có skeleton) để xác minh không khóa cứng Phase 04."""
    point_order = [f"fixture_point_{i}" for i in range(4)]
    payload = {
        "pipeline_version": "1.0.0-future-fixture",
        "status": "ok",
        "point_order": point_order,
        "custom_ml_metadata": {"spec": "future-v1", "coordinate_space": "normalized_3d"},
        "normalized": {
            "status": "ok",
            "shape": [2, 4, 3],
            "timestamps_ms": [0.0, 33.3],
            "points": [
                [[0.1, 0.2, 0.0], [0.3, 0.4, 0.0], None, [0.5, 0.6, -0.1]],
                [[0.15, 0.25, 0.0], [0.35, 0.45, 0.0], None, [0.55, 0.65, -0.1]],
            ],
            "mask": [
                [True, True, False, True],
                [True, True, False, True],
            ],
        },
    }
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    return payload


class ReferenceStorageBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.storage = self.folder / "storage"
        (self.storage / "references").mkdir(parents=True, exist_ok=True)

    def test_reference_storage_boundary_and_link_escape(self):
        valid = resolve_reference_path(self.storage, "references/fixture_dir/sample.mp4")
        self.assertEqual(valid, self.storage / "references" / "fixture_dir" / "sample.mp4")

        same_drive = self.storage.drive or "C:"
        invalid_refs = (
            "",
            "references",
            "references/",
            "/references/sample.mp4",
            "references//sample.mp4",
            "references/./sample.mp4",
            "references/../database/twinkling-motion.sqlite3",
            "database/twinkling-motion.sqlite3",
            "landmarks/abc.json",
            "models/hand_landmarker.task",
            f"{same_drive}/references/sample.mp4",
            "references\\sample.mp4",
            "references/NUL.mp4",
            "references/sample.mp4:stream",
            "../outside.mp4",
            "references/sub/../../outside.mp4",
        )
        for ref in invalid_refs:
            with self.subTest(ref=ref), self.assertRaises(StorageError):
                resolve_reference_path(self.storage, ref)

        outside = self.folder / "outside_secret"
        outside.mkdir()
        (outside / "secret.mp4").write_bytes(b"secret")
        link_dir = self.storage / "references" / "escaped_link"

        link_created = False
        if os.name == "nt":
            import _winapi

            _winapi.CreateJunction(str(outside), str(link_dir))
            link_created = True
            self.addCleanup(lambda: os.rmdir(link_dir) if link_dir.exists() else None)
        else:
            os.symlink(outside, link_dir)
            link_created = True
            self.addCleanup(lambda: link_dir.unlink() if link_dir.is_symlink() else None)

        self.assertTrue(link_created)
        with self.assertRaises(StorageError):
            resolve_reference_path(self.storage, "references/escaped_link/secret.mp4")


class DictionaryApiAndImportTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.storage = self.folder / "storage"
        self.database = Database(self.storage)
        self.database.initialize()
        self.app = create_app(Settings(storage_root=self.storage))
        # Khởi tạo state.database trực tiếp tương ứng lifespan cho lời gọi ASGI.
        self.app.state.database = self.database

    def request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, object] | None = None,
        headers: dict[str, str] | None = None,
    ) -> tuple[int, dict[str, str], bytes]:
        query_string = urlencode(params, doseq=True).encode("utf-8") if params else b""
        raw_headers = [
            (key.lower().encode("latin-1"), value.encode("latin-1"))
            for key, value in (headers or {}).items()
        ]
        scope = {
            "type": "http",
            "asgi": {"spec_version": "2.4"},
            "http_version": "1.1",
            "method": method,
            "path": path,
            "query_string": query_string,
            "headers": raw_headers,
        }
        messages = []

        async def receive():
            return {"type": "http.request", "body": b"", "more_body": False}

        async def send(message):
            messages.append(message)

        asyncio.run(self.app(scope, receive, send))
        response_headers = {
            k.decode("latin-1").lower(): v.decode("latin-1")
            for k, v in messages[0]["headers"]
        }
        body = b"".join(message.get("body", b"") for message in messages[1:])
        return messages[0]["status"], response_headers, body

    def _write_manifest(self, name: str, payload: dict) -> Path:
        manifest_path = self.folder / name
        manifest_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        return manifest_path

    def test_empty_dictionary_and_query_validation(self):
        status, headers, body = self.request("GET", "/api/dictionary/vocabulary")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("cache-control"), "no-store")
        self.assertEqual(
            json.loads(body),
            {
                "items": [],
                "total": 0,
                "limit": 20,
                "offset": 0,
                "query": None,
                "has_more": False,
            },
        )

        status, _, body = self.request("GET", "/api/dictionary/vocabulary/999")
        self.assertEqual(status, 404)
        self.assertEqual(json.loads(body)["detail"]["code"], "vocabulary_not_found")

        status, _, body = self.request("GET", "/api/dictionary/references/999/video")
        self.assertEqual(status, 404)
        self.assertEqual(json.loads(body)["detail"]["code"], "reference_not_found")

        status, _, body = self.request("GET", "/api/dictionary/references/999/landmarks")
        self.assertEqual(status, 404)
        self.assertEqual(json.loads(body)["detail"]["code"], "reference_not_found")

        for bad_path, bad_params in (
            ("/api/dictionary/vocabulary/0", None),
            ("/api/dictionary/vocabulary/-5", None),
            ("/api/dictionary/vocabulary/not-an-id", None),
            ("/api/dictionary/references/0/video", None),
            ("/api/dictionary/references/abc/landmarks", None),
            ("/api/dictionary/vocabulary", {"limit": 0}),
            ("/api/dictionary/vocabulary", {"limit": 101}),
            ("/api/dictionary/vocabulary", {"offset": -1}),
            ("/api/dictionary/vocabulary", {"q": "a" * 121}),
        ):
            with self.subTest(path=bad_path, params=bad_params):
                status, _, _ = self.request("GET", bad_path, params=bad_params)
                self.assertEqual(status, 422)

    def test_vietnamese_unicode_search_pagination_and_partial_samples(self):
        mp4_path = _create_synthetic_mp4(self.storage / "references" / "fixture_a" / "clip.mp4")
        webm_path = _create_minimal_valid_webm(self.storage / "references" / "fixture_b" / "clip.webm")
        lm_pipeline_path = self.storage / "references" / "fixture_a" / "landmarks.json"
        lm_future_path = self.storage / "references" / "fixture_c" / "future_landmarks.json"

        pipeline_payload = _create_pipeline_landmark_artifact(self.storage, self.folder, lm_pipeline_path)
        future_payload = _create_future_ml_landmark_artifact(lm_future_path)
        lm_pipeline_sha = _sha256(lm_pipeline_path)

        manifest = self._write_manifest(
            "fixture_manifest.json",
            {
                "manifest_version": "1.0",
                "source": {
                    "name": "fixture-unit-test-only",
                    "verified": True,
                    "notes": "Synthetic technical fixtures only; not real VSL dataset.",
                },
                "ml_handoff": {
                    "label_mapping_version": None,
                    "preprocessing_version": PIPELINE_VERSION,
                    "input_spec_version": None,
                },
                "entries": [
                    {
                        "term": "fixture_đèn",
                        "samples": [
                            {
                                "video_path": "references/fixture_a/clip.mp4",
                                "landmarks_path": "references/fixture_a/landmarks.json",
                            }
                        ],
                    },
                    {
                        "term": "fixture_Cảm ơn",
                        "samples": [
                            {
                                "video_path": "references/fixture_b/clip.webm",
                                "landmarks_path": None,
                            }
                        ],
                    },
                    {
                        "term": "fixture_Cắm hoa",
                        "samples": [
                            {
                                "video_path": None,
                                "landmarks_path": "references/fixture_c/future_landmarks.json",
                            }
                        ],
                    },
                    {
                        "term": "fixture_Áo dài",
                        "samples": [
                            {
                                "video_path": "references/fixture_a/clip.mp4",
                                "landmarks_path": None,
                            }
                        ],
                    },
                ],
            },
        )
        # Lưu ý: fixture_a/clip.mp4 bị gán trùng cho 2 từ khác nhau -> phải bị từ chối ở bước validate.
        with self.assertRaises(ManifestImportError) as conflict_err:
            import_reference_manifest(
                self.database,
                self.storage,
                manifest,
                confirm_verified_source=True,
            )
        self.assertEqual(conflict_err.exception.code, "conflicting_asset_mapping")

        # Tạo video riêng hợp lệ cho fixture_Áo dài rồi nhập thành công.
        mp4_ao_dai = _create_synthetic_mp4(self.storage / "references" / "fixture_d" / "clip.mp4")
        manifest_data = json.loads(manifest.read_text(encoding="utf-8"))
        manifest_data["entries"][3]["samples"][0]["video_path"] = "references/fixture_d/clip.mp4"
        manifest.write_text(json.dumps(manifest_data, ensure_ascii=False), encoding="utf-8")

        result = import_reference_manifest(
            self.database,
            self.storage,
            manifest,
            confirm_verified_source=True,
        )
        self.assertEqual(result.vocabulary_created, 4)
        self.assertEqual(result.samples_created, 4)
        self.assertEqual(result.samples_skipped, 0)

        # Kiểm tra sắp xếp xác định và phân trang ("ao dai" < "cam hoa" < "cam on" < "den").
        status, _, body = self.request("GET", "/api/dictionary/vocabulary", params={"limit": 2, "offset": 0})
        self.assertEqual(status, 200)
        page1 = json.loads(body)
        self.assertEqual(page1["total"], 4)
        self.assertTrue(page1["has_more"])
        self.assertEqual([item["term"] for item in page1["items"]], ["fixture_Áo dài", "fixture_Cắm hoa"])

        status, _, body = self.request("GET", "/api/dictionary/vocabulary", params={"limit": 2, "offset": 2})
        page2 = json.loads(body)
        self.assertFalse(page2["has_more"])
        self.assertEqual([item["term"] for item in page2["items"]], ["fixture_Cảm ơn", "fixture_đèn"])

        # Tìm kiếm tiếng Việt: chữ hoa Đ, tổ hợp NFD 'ca\u0309m', không dấu 'cam', không dấu 'den', SQL injection.
        status, _, body = self.request("GET", "/api/dictionary/vocabulary", params={"q": "ĐÈN"})
        self.assertEqual([i["term"] for i in json.loads(body)["items"]], ["fixture_đèn"])

        status, _, body = self.request("GET", "/api/dictionary/vocabulary", params={"q": "ca\u0309m"})
        self.assertEqual([i["term"] for i in json.loads(body)["items"]], ["fixture_Cảm ơn"])

        status, _, body = self.request("GET", "/api/dictionary/vocabulary", params={"q": "cam"})
        self.assertEqual(
            [i["term"] for i in json.loads(body)["items"]],
            ["fixture_Cắm hoa", "fixture_Cảm ơn"],
        )

        status, _, body = self.request("GET", "/api/dictionary/vocabulary", params={"q": "den"})
        self.assertEqual([i["term"] for i in json.loads(body)["items"]], ["fixture_đèn"])

        status, _, body = self.request("GET", "/api/dictionary/vocabulary", params={"q": "%' OR 1=1 --"})
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["items"], [])

        # Kiểm tra chi tiết từng mẫu (full, video-only, landmarks-only) và bảo đảm không lộ đường dẫn filesystem.
        all_items = json.loads(self.request("GET", "/api/dictionary/vocabulary")[2])["items"]
        by_term = {item["term"]: item["id"] for item in all_items}

        # 1) Mẫu đầy đủ (video MP4 + landmarks 0.1.0-provisional).
        status, _, raw_detail = self.request("GET", f"/api/dictionary/vocabulary/{by_term['fixture_đèn']}")
        self.assertEqual(status, 200)
        detail_text = raw_detail.decode("utf-8")
        self.assertNotIn("fixture_a", detail_text)
        self.assertNotIn("clip.mp4", detail_text)
        self.assertNotIn("landmarks.json", detail_text)
        self.assertNotIn(str(self.storage), detail_text)
        detail = json.loads(raw_detail)
        self.assertEqual(detail["reference_count"], 1)
        sample_full = detail["references"][0]
        self.assertEqual(sample_full["video"]["status"], "available")
        self.assertEqual(sample_full["video"]["mime_type"], "video/mp4")
        self.assertEqual(sample_full["video"]["size_bytes"], mp4_path.stat().st_size)
        self.assertEqual(sample_full["landmarks"]["status"], "available")
        self.assertEqual(sample_full["landmarks"]["pipeline_version"], PIPELINE_VERSION)
        self.assertTrue(sample_full["landmarks"]["has_skeleton"])
        self.assertEqual(sample_full["landmarks"]["point_count"], len(POINT_ORDER))

        # Kiểm tra phục vụ JSON Landmarks bảo toàn nguyên vẹn và không sửa file gốc.
        status, lm_headers, lm_body = self.request("GET", sample_full["landmarks"]["url"])
        self.assertEqual(status, 200)
        self.assertEqual(lm_headers.get("content-type"), "application/json")
        self.assertEqual(json.loads(lm_body), pipeline_payload)
        self.assertEqual(_sha256(lm_pipeline_path), lm_pipeline_sha)

        # Kiểm tra phục vụ Video MP4 đầy đủ (200), Range seek (206) và lỗi Range (416).
        mp4_bytes = mp4_path.read_bytes()
        status, vid_headers, vid_body = self.request("GET", sample_full["video"]["url"])
        self.assertEqual(status, 200)
        self.assertEqual(vid_headers.get("content-type"), "video/mp4")
        self.assertEqual(vid_headers.get("accept-ranges"), "bytes")
        self.assertEqual(int(vid_headers["content-length"]), len(mp4_bytes))
        self.assertEqual(vid_body, mp4_bytes)

        status, rng_headers, rng_body = self.request(
            "GET", sample_full["video"]["url"], headers={"Range": "bytes=0-63"}
        )
        self.assertEqual(status, 206)
        self.assertEqual(rng_headers.get("content-range"), f"bytes 0-63/{len(mp4_bytes)}")
        self.assertEqual(rng_body, mp4_bytes[:64])

        status, rng_headers, rng_body = self.request(
            "GET", sample_full["video"]["url"], headers={"Range": "bytes=64-"}
        )
        self.assertEqual(status, 206)
        self.assertEqual(rng_body, mp4_bytes[64:])

        status, rng_headers, rng_body = self.request(
            "GET", sample_full["video"]["url"], headers={"Range": "bytes=-32"}
        )
        self.assertEqual(status, 206)
        self.assertEqual(rng_body, mp4_bytes[-32:])

        for bad_range in ("bytes=9999999-", "bytes=50-10", "bytes=-0", "items=0-10", "bytes=0-5,10-15"):
            with self.subTest(bad_range=bad_range):
                status, err_headers, err_body = self.request(
                    "GET", sample_full["video"]["url"], headers={"Range": bad_range}
                )
                self.assertEqual(status, 416)
                self.assertEqual(err_headers.get("content-range"), f"bytes */{len(mp4_bytes)}")
                self.assertEqual(json.loads(err_body)["detail"]["code"], "invalid_range")

        # 2) Mẫu video-only (WebM).
        detail_webm = json.loads(
            self.request("GET", f"/api/dictionary/vocabulary/{by_term['fixture_Cảm ơn']}")[2]
        )
        sample_webm = detail_webm["references"][0]
        self.assertEqual(sample_webm["video"]["mime_type"], "video/webm")
        self.assertFalse(sample_webm["landmarks"]["configured"])
        self.assertEqual(sample_webm["landmarks"]["status"], "missing")
        self.assertIsNone(sample_webm["landmarks"]["url"])

        status, webm_headers, webm_body = self.request("GET", sample_webm["video"]["url"])
        self.assertEqual(status, 200)
        self.assertEqual(webm_headers.get("content-type"), "video/webm")
        self.assertEqual(webm_body, webm_path.read_bytes())

        status, _, missing_lm_body = self.request(
            "GET", f"/api/dictionary/references/{sample_webm['id']}/landmarks"
        )
        self.assertEqual(status, 404)
        self.assertEqual(json.loads(missing_lm_body)["detail"]["code"], "landmarks_not_configured")

        # 3) Mẫu landmarks-only (format tương lai không khóa 50 điểm).
        detail_lm_only = json.loads(
            self.request("GET", f"/api/dictionary/vocabulary/{by_term['fixture_Cắm hoa']}")[2]
        )
        sample_lm_only = detail_lm_only["references"][0]
        self.assertFalse(sample_lm_only["video"]["configured"])
        self.assertEqual(sample_lm_only["video"]["status"], "missing")
        self.assertTrue(sample_lm_only["landmarks"]["available"])
        self.assertEqual(sample_lm_only["landmarks"]["pipeline_version"], "1.0.0-future-fixture")
        self.assertEqual(sample_lm_only["landmarks"]["normalized_shape"], [2, 4, 3])
        self.assertFalse(sample_lm_only["landmarks"]["has_skeleton"])

        status, _, future_body = self.request("GET", sample_lm_only["landmarks"]["url"])
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(future_body), future_payload)

        status, _, missing_vid_body = self.request(
            "GET", f"/api/dictionary/references/{sample_lm_only['id']}/video"
        )
        self.assertEqual(status, 404)
        self.assertEqual(json.loads(missing_vid_body)["detail"]["code"], "video_not_configured")
        self.assertTrue(mp4_ao_dai.is_file())

    def test_importer_confirmation_dry_run_idempotency_rollback_and_cli(self):
        _create_synthetic_mp4(self.storage / "references" / "batch" / "v1.mp4")
        _create_future_ml_landmark_artifact(self.storage / "references" / "batch" / "l1.json")
        _create_synthetic_mp4(self.storage / "references" / "batch" / "v2.mp4")

        manifest_unverified = self._write_manifest(
            "unverified.json",
            {
                "manifest_version": "1.0",
                "source": {"name": "fixture-unverified", "verified": False},
                "entries": [
                    {"term": "fixture_một", "samples": [{"video_path": "references/batch/v1.mp4"}]}
                ],
            },
        )
        with self.assertRaises(ManifestImportError) as err:
            import_reference_manifest(
                self.database, self.storage, manifest_unverified, confirm_verified_source=True
            )
        self.assertEqual(err.exception.code, "unverified_source")

        manifest_valid = self._write_manifest(
            "valid.json",
            {
                "manifest_version": "1.0",
                "source": {"name": "fixture-verified-batch", "verified": True},
                "entries": [
                    {
                        "term": "fixture_một",
                        "samples": [
                            {
                                "video_path": "references/batch/v1.mp4",
                                "landmarks_path": "references/batch/l1.json",
                            }
                        ],
                    }
                ],
            },
        )
        manifest_sha = _sha256(manifest_valid)

        # Thiếu xác nhận người dùng -> từ chối, không ghi DB.
        with self.assertRaises(ManifestImportError) as err:
            import_reference_manifest(self.database, self.storage, manifest_valid, confirm_verified_source=False)
        self.assertEqual(err.exception.code, "source_confirmation_required")

        # Chế độ dry-run qua CLI -> thành công nhưng không ghi DB.
        stdout_buf = io.StringIO()
        stderr_buf = io.StringIO()
        with redirect_stdout(stdout_buf), redirect_stderr(stderr_buf):
            code = cli_main(
                [
                    "--manifest",
                    str(manifest_valid),
                    "--storage-root",
                    str(self.storage),
                    "--dry-run",
                    "--json",
                ]
            )
        self.assertEqual(code, 0)
        dry_payload = json.loads(stdout_buf.getvalue())
        self.assertTrue(dry_payload["dry_run"])
        self.assertEqual(dry_payload["vocabulary_created"], 1)
        self.assertEqual(json.loads(self.request("GET", "/api/dictionary/vocabulary")[2])["total"], 0)

        # Chạy CLI thật với --confirm-verified-source.
        proc = subprocess.run(
            [
                sys.executable,
                "-m",
                "backend.app.dictionary.cli",
                "--manifest",
                str(manifest_valid),
                "--storage-root",
                str(self.storage),
                "--confirm-verified-source",
                "--json",
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        cli_out = json.loads(proc.stdout)
        self.assertEqual(cli_out["vocabulary_created"], 1)
        self.assertEqual(cli_out["samples_created"], 1)
        self.assertEqual(_sha256(manifest_valid), manifest_sha)

        # Nhập lại cùng manifest -> idempotent, không sinh bản ghi trùng.
        reimport = import_reference_manifest(
            self.database, self.storage, manifest_valid, confirm_verified_source=True
        )
        self.assertEqual(reimport.vocabulary_created, 0)
        self.assertEqual(reimport.vocabulary_reused, 1)
        self.assertEqual(reimport.samples_created, 0)
        self.assertEqual(reimport.samples_skipped, 1)

        # Kiểm tra rollback toàn batch: entry #1 mới hợp lệ, entry #2 xung đột chữ hoa/thường với từ đã có.
        manifest_rollback = self._write_manifest(
            "rollback.json",
            {
                "manifest_version": "1.0",
                "source": {"name": "fixture-rollback", "verified": True},
                "entries": [
                    {"term": "fixture_hai", "samples": [{"video_path": "references/batch/v2.mp4"}]},
                    {"term": "FIXTURE_MỘT", "samples": [{"landmarks_path": "references/batch/l1.json"}]},
                ],
            },
        )
        with self.assertRaises(ManifestImportError) as err:
            import_reference_manifest(
                self.database, self.storage, manifest_rollback, confirm_verified_source=True
            )
        self.assertEqual(err.exception.code, "term_case_conflict")

        # Xác nhận fixture_hai KHÔNG tồn tại do toàn batch đã rollback.
        listing = json.loads(self.request("GET", "/api/dictionary/vocabulary")[2])
        self.assertEqual([item["term"] for item in listing["items"]], ["fixture_một"])

        # Kiểm tra các trường hợp manifest sai dữ liệu đều bị chặn trước khi ghi DB.
        invalid_manifest_cases = (
            (
                "missing_file.json",
                [{"term": "fixture_ba", "samples": [{"video_path": "references/batch/missing.mp4"}]}],
                "video_missing_file",
            ),
            (
                "outside_path.json",
                [{"term": "fixture_ba", "samples": [{"video_path": "landmarks/other.mp4"}]}],
                "video_invalid_reference",
            ),
            (
                "empty_sample.json",
                [{"term": "fixture_ba", "samples": [{"video_path": None, "landmarks_path": None}]}],
                "empty_sample",
            ),
            (
                "dup_term.json",
                [
                    {"term": "fixture_ba", "samples": [{"video_path": "references/batch/v2.mp4"}]},
                    {"term": "FIXTURE_BA", "samples": [{"video_path": "references/batch/v2.mp4"}]},
                ],
                "duplicate_manifest_term",
            ),
            (
                "dup_sample.json",
                [
                    {
                        "term": "fixture_ba",
                        "samples": [
                            {"video_path": "references/batch/v2.mp4"},
                            {"video_path": "references/batch/v2.mp4"},
                        ],
                    }
                ],
                "duplicate_manifest_sample",
            ),
        )
        for filename, entries, expected_code in invalid_manifest_cases:
            with self.subTest(invalid_manifest=filename):
                bad_manifest = self._write_manifest(
                    filename,
                    {
                        "manifest_version": "1.0",
                        "source": {"name": "fixture-invalid", "verified": True},
                        "entries": entries,
                    },
                )
                with self.assertRaises(ManifestImportError) as invalid_err:
                    import_reference_manifest(
                        self.database, self.storage, bad_manifest, confirm_verified_source=True
                    )
                self.assertEqual(invalid_err.exception.code, expected_code)

        # DB vẫn giữ đúng trạng thái ban đầu (chỉ 1 mục fixture_một).
        listing_after = json.loads(self.request("GET", "/api/dictionary/vocabulary")[2])
        self.assertEqual([item["term"] for item in listing_after["items"]], ["fixture_một"])

    def test_missing_files_invalid_references_and_incompatible_assets(self):
        bad_video = self.storage / "references" / "broken" / "not_a_video.mp4"
        bad_video.parent.mkdir(parents=True, exist_ok=True)
        bad_video.write_text("plain text is not mp4", encoding="utf-8")

        bad_json = self.storage / "references" / "broken" / "corrupt_landmarks.json"
        bad_json.write_text('{"pipeline_version": "0.1.0-provisional", "status": "ok", "bad": NaN}', encoding="utf-8")
        bad_json_sha = _sha256(bad_json)

        with self.database.transaction() as connection:
            vid = connection.execute("INSERT INTO vocabulary (term) VALUES (?)", ("fixture_lỗi_tài_nguyên",)).lastrowid
            s_missing = connection.execute(
                "INSERT INTO reference_samples (vocabulary_id, video_path, landmarks_path) VALUES (?, ?, ?)",
                (vid, "references/missing/v.mp4", "references/missing/l.json"),
            ).lastrowid
            s_unsafe = connection.execute(
                "INSERT INTO reference_samples (vocabulary_id, video_path, landmarks_path) VALUES (?, ?, ?)",
                (vid, "../outside.mp4", "landmarks/other.json"),
            ).lastrowid
            s_corrupt = connection.execute(
                "INSERT INTO reference_samples (vocabulary_id, video_path, landmarks_path) VALUES (?, ?, ?)",
                (vid, "references/broken/not_a_video.mp4", "references/broken/corrupt_landmarks.json"),
            ).lastrowid

        status, _, raw_detail = self.request("GET", f"/api/dictionary/vocabulary/{vid}")
        self.assertEqual(status, 200)
        self.assertNotIn("outside.mp4", raw_detail.decode("utf-8"))
        self.assertNotIn("corrupt_landmarks.json", raw_detail.decode("utf-8"))
        detail = json.loads(raw_detail)
        by_id = {sample["id"]: sample for sample in detail["references"]}

        self.assertEqual(by_id[s_missing]["video"]["status"], "missing_file")
        self.assertEqual(by_id[s_missing]["landmarks"]["status"], "missing_file")
        self.assertEqual(by_id[s_unsafe]["video"]["status"], "invalid_reference")
        self.assertEqual(by_id[s_unsafe]["landmarks"]["status"], "invalid_reference")
        self.assertEqual(by_id[s_corrupt]["video"]["status"], "incompatible")
        self.assertEqual(by_id[s_corrupt]["landmarks"]["status"], "incompatible")

        cases = (
            (f"/api/dictionary/references/{s_missing}/video", 404, "video_file_missing"),
            (f"/api/dictionary/references/{s_missing}/landmarks", 404, "landmarks_file_missing"),
            (f"/api/dictionary/references/{s_unsafe}/video", 422, "invalid_reference_path"),
            (f"/api/dictionary/references/{s_unsafe}/landmarks", 422, "invalid_reference_path"),
            (f"/api/dictionary/references/{s_corrupt}/video", 422, "incompatible_video"),
            (f"/api/dictionary/references/{s_corrupt}/landmarks", 422, "incompatible_landmarks_artifact"),
        )
        for url, expected_status, expected_code in cases:
            with self.subTest(url=url):
                st, _, body = self.request("GET", url)
                self.assertEqual(st, expected_status)
                self.assertEqual(json.loads(body)["detail"]["code"], expected_code)

        # Artifact hỏng gốc tuyệt đối không bị sửa hay ghi đè.
        self.assertEqual(_sha256(bad_json), bad_json_sha)

    def test_cors_openapi_database_unavailable_and_existing_apis_preserved(self):
        # Kiểm tra OpenAPI đầy đủ các endpoint mới và cũ, không có POST/PUT/DELETE trên /api/dictionary.
        status, _, openapi_raw = self.request("GET", "/openapi.json")
        self.assertEqual(status, 200)
        paths = json.loads(openapi_raw)["paths"]
        expected_paths = (
            "/api/health",
            "/api/vision/clips",
            "/api/vision/clips/{clip_id}/landmarks",
            "/api/recognition/status",
            "/api/recognition",
            "/api/dictionary/vocabulary",
            "/api/dictionary/vocabulary/{vocabulary_id}",
            "/api/dictionary/references/{reference_id}/video",
            "/api/dictionary/references/{reference_id}/landmarks",
        )
        for path in expected_paths:
            self.assertIn(path, paths)
        for path, methods in paths.items():
            if path.startswith("/api/dictionary/"):
                self.assertEqual(set(methods.keys()), {"get"})

        # Kiểm tra CORS local cho Range header và expose headers.
        origin = "http://localhost:5173"
        status, cors_headers, _ = self.request(
            "OPTIONS",
            "/api/dictionary/references/1/video",
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "Range",
            },
        )
        self.assertEqual(status, 200)
        self.assertEqual(cors_headers.get("access-control-allow-origin"), origin)

        status, get_headers, _ = self.request(
            "GET", "/api/dictionary/vocabulary", headers={"Origin": origin}
        )
        self.assertEqual(status, 200)
        self.assertEqual(get_headers.get("access-control-allow-origin"), origin)
        exposed = {h.strip().lower() for h in get_headers.get("access-control-expose-headers", "").split(",")}
        self.assertTrue({"accept-ranges", "content-length", "content-range"}.issubset(exposed))

        # Bảo toàn API health và recognition status.
        status, _, health_body = self.request("GET", "/api/health")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(health_body), {"status": "ok", "database": "available"})

        status, _, rec_body = self.request("GET", "/api/recognition/status")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(rec_body)["default_mode"], "mock")

        # Mô phỏng lỗi DB không khả dụng -> 503 trên tất cả endpoint dictionary và health.
        db_file = self.storage / DATABASE_REFERENCE
        db_file.rename(db_file.with_suffix(".offline"))
        for url in (
            "/api/dictionary/vocabulary",
            "/api/dictionary/vocabulary/1",
            "/api/dictionary/references/1/video",
            "/api/dictionary/references/1/landmarks",
        ):
            with self.subTest(offline_url=url):
                st, _, err_body = self.request("GET", url)
                self.assertEqual(st, 503)
                self.assertEqual(json.loads(err_body)["detail"]["code"], "database_unavailable")

        st, _, health_offline = self.request("GET", "/api/health")
        self.assertEqual(st, 503)
        self.assertEqual(json.loads(health_offline), {"status": "degraded", "database": "unavailable"})

    def test_live_loopback_http_range_playback_and_dictionary_read(self):
        mp4_path = _create_synthetic_mp4(self.storage / "references" / "live" / "sample.mp4")
        lm_path = self.storage / "references" / "live" / "landmarks.json"
        lm_payload = _create_future_ml_landmark_artifact(lm_path)
        manifest = self._write_manifest(
            "live_manifest.json",
            {
                "manifest_version": "1.0",
                "source": {"name": "fixture-live-http", "verified": True},
                "entries": [
                    {
                        "term": "fixture_trực_tiếp",
                        "samples": [
                            {
                                "video_path": "references/live/sample.mp4",
                                "landmarks_path": "references/live/landmarks.json",
                            }
                        ],
                    }
                ],
            },
        )
        import_reference_manifest(self.database, self.storage, manifest, confirm_verified_source=True)

        origin = "http://localhost:5173"
        app = create_app(Settings(storage_root=self.storage, cors_origins=(origin,)))
        server = uvicorn.Server(uvicorn.Config(app, log_level="warning", lifespan="on"))
        listener = self.enterContext(socket.socket())
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
        worker = threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
        worker.start()

        def _stop():
            server.should_exit = True
            worker.join(timeout=10)
            self.assertFalse(worker.is_alive())

        self.addCleanup(_stop)
        deadline = time.monotonic() + 10
        while worker.is_alive() and not server.started and time.monotonic() < deadline:
            time.sleep(0.02)
        self.assertTrue(server.started, "Local ASGI server did not start")

        def http_get(path: str, headers: dict[str, str] | None = None):
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            try:
                conn.request("GET", path, headers=headers or {})
                resp = conn.getresponse()
                return resp.status, {k.lower(): v for k, v in resp.getheaders()}, resp.read()
            finally:
                conn.close()

        st, _, body = http_get("/api/dictionary/vocabulary?q=truc", {"Origin": origin})
        self.assertEqual(st, 200)
        items = json.loads(body)["items"]
        self.assertEqual(len(items), 1)
        vocab_id = items[0]["id"]

        st, _, body = http_get(f"/api/dictionary/vocabulary/{vocab_id}", {"Origin": origin})
        self.assertEqual(st, 200)
        sample = json.loads(body)["references"][0]

        st, hdrs, partial = http_get(sample["video"]["url"], {"Origin": origin, "Range": "bytes=0-31"})
        self.assertEqual(st, 206)
        self.assertEqual(hdrs.get("content-type"), "video/mp4")
        self.assertEqual(hdrs.get("accept-ranges"), "bytes")
        self.assertEqual(hdrs.get("access-control-allow-origin"), origin)
        self.assertEqual(partial, mp4_path.read_bytes()[:32])

        st, hdrs, lm_raw = http_get(sample["landmarks"]["url"], {"Origin": origin})
        self.assertEqual(st, 200)
        self.assertEqual(hdrs.get("content-type"), "application/json")
        self.assertEqual(json.loads(lm_raw), lm_payload)


if __name__ == "__main__":
    unittest.main()
