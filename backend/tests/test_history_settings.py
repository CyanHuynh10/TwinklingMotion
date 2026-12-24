import asyncio
from contextlib import closing
import hashlib
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from uuid import uuid4

from fastapi import FastAPI

from backend.app.alphabet.adapter import (
    AlphabetClassificationResult,
    AlphabetClassifierAdapter,
    AlphabetClassifierInput,
)
from backend.app.alphabet.config import AlphabetConfig
from backend.app.alphabet.constants import (
    HAND_LANDMARK_NAMES,
    HAND_SKELETON_EDGES,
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
from backend.app.api.history import create_history_router
from backend.app.api.practice import create_practice_router
from backend.app.api.settings import create_settings_router
from backend.app.core.settings import Settings
from backend.app.database.schema import SCHEMA_VERSION
from backend.app.database.sqlite import DATABASE_REFERENCE, Database
from backend.app.history.service import HistoryService
from backend.app.main import create_app
from backend.app.practice.service import PracticeService
from backend.app.preferences.service import PreferencesService
from backend.tests.test_alphabet import _encode_test_image
from backend.tests.test_practice import _asgi_request, _build_artifact_payload, _write_minimal_mp4


def _make_stub_hand(handedness_score: float = 0.99) -> DetectedHand:
    points = tuple(
        HandLandmarkPoint(
            index=i,
            name=HAND_LANDMARK_NAMES[i],
            x=round(min(0.95, max(0.05, 0.25 + (i % 5) * 0.05)), 6),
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


class _StubHandDetector(AlphabetHandDetector):
    """Detector fixture kỹ thuật biệt lập chỉ dùng trong unit test."""

    def __init__(self, hands: tuple[DetectedHand, ...] = ()) -> None:
        self.hands = hands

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

    def detect(self, rgb_image: object) -> HandDetectionOutput:
        return HandDetectionOutput(
            status="hand_detected" if self.hands else "no_hand",
            hands=self.hands,
            processing_time_ms=1.2,
            detector_backend="stub_hand_detector",
            mediapipe_version="test",
        )

    def close(self) -> None:
        return None


class _FixtureRealAlphabetAdapter(AlphabetClassifierAdapter):
    """Adapter fixture kỹ thuật chỉ dùng kiểm thử hợp đồng lưu lịch sử Phase 10 (không dùng runtime)."""

    def __init__(
        self,
        *,
        adapter_name: str = "test-real-alphabet-fixture",
        status: str = "ok",
        label: str | None = "Đ",
        confidence: float | None = 0.91,
        is_valid: bool = True,
        reason: str | None = None,
    ) -> None:
        self.adapter_name = adapter_name
        self.input_spec_status = "test_fixture_only"
        self.next_status = status
        self.next_label = label
        self.next_confidence = confidence
        self.next_is_valid = is_valid
        self.next_reason = reason

    def is_available(self) -> bool:
        return True

    def unavailable_reason(self) -> str | None:
        return None

    def classify(self, classifier_input: AlphabetClassifierInput) -> AlphabetClassificationResult:
        return AlphabetClassificationResult(
            status=self.next_status,  # type: ignore[arg-type]
            model_status="ready",
            adapter=self.adapter_name,
            input_spec_status=self.input_spec_status,
            label=self.next_label,
            display_label=self.next_label or UNKNOWN_DISPLAY_LABEL,
            confidence=self.next_confidence,
            is_valid=self.next_is_valid,
            reason=self.next_reason,
            notice="Fixture adapter output for isolated test only.",
        )


def _create_v1_database(storage_root: Path) -> Path:
    """Tạo một cơ sở dữ liệu SQLite đúng schema v1 (không có cột request_id) để kiểm thử migration."""
    db_path = storage_root / DATABASE_REFERENCE
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(db_path)) as conn:
        with conn:
            conn.execute("PRAGMA foreign_keys = ON")
            conn.executescript(
                """
                CREATE TABLE vocabulary (
                    id INTEGER PRIMARY KEY,
                    term TEXT NOT NULL UNIQUE
                );
                CREATE TABLE reference_samples (
                    id INTEGER PRIMARY KEY,
                    vocabulary_id INTEGER NOT NULL REFERENCES vocabulary(id),
                    video_path TEXT,
                    landmarks_path TEXT,
                    CHECK (video_path IS NOT NULL OR landmarks_path IS NOT NULL)
                );
                CREATE TABLE attempts (
                    id INTEGER PRIMARY KEY,
                    kind TEXT NOT NULL CHECK (kind IN ('recognition', 'practice')),
                    reference_sample_id INTEGER REFERENCES reference_samples(id),
                    recording_path TEXT,
                    landmarks_path TEXT,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                CREATE TABLE attempt_results (
                    attempt_id INTEGER PRIMARY KEY REFERENCES attempts(id),
                    vocabulary_id INTEGER REFERENCES vocabulary(id),
                    details_json TEXT NOT NULL CHECK (json_valid(details_json))
                );
                CREATE TABLE app_settings (
                    key TEXT PRIMARY KEY NOT NULL,
                    value TEXT NOT NULL
                );
                PRAGMA user_version = 1;
                """
            )
    return db_path


class Phase10MigrationAndAtomicityTests(unittest.TestCase):
    """TC01: Kiểm thử fresh DB v2, migration additive v1 -> v2, ràng buộc khóa ngoại và rollback nguyên tử."""

    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.storage_root = Path(self.temp_dir.name).resolve() / "storage"

    def test_fresh_db_v2_and_v1_to_v2_migration_preserves_existing_records(self) -> None:
        # 1) Fresh DB khởi tạo trực tiếp ở schema version 2 với đúng 5 bảng và đầy đủ index.
        fresh_storage = self.storage_root / "fresh"
        fresh_db = Database(fresh_storage)
        fresh_db.initialize()
        fresh_db.initialize()  # Idempotent.

        with fresh_db.read_only() as conn:
            self.assertEqual(conn.execute("PRAGMA user_version").fetchone()[0], SCHEMA_VERSION)
            tables = {
                row[0]
                for row in conn.execute("SELECT name FROM sqlite_schema WHERE type = 'table'").fetchall()
            }
            self.assertEqual(
                tables,
                {"vocabulary", "reference_samples", "attempts", "attempt_results", "app_settings"},
            )
            columns = {row[1] for row in conn.execute("PRAGMA table_info(attempts)").fetchall()}
            self.assertIn("request_id", columns)
            indexes = {
                row[0]
                for row in conn.execute("SELECT name FROM sqlite_schema WHERE type = 'index'").fetchall()
            }
            self.assertIn("idx_attempts_request_id", indexes)
            self.assertIn("idx_attempts_kind_created_id", indexes)
            self.assertIn("idx_attempts_created_id", indexes)

        # 2) DB v1 đã có dữ liệu (từ vựng, mẫu, 2 attempts cũ, attempt_results, app_settings) nâng cấp an toàn lên v2.
        v1_storage = self.storage_root / "v1_upgrade"
        db_path = _create_v1_database(v1_storage)
        with closing(sqlite3.connect(db_path)) as conn:
            with conn:
                conn.execute("PRAGMA foreign_keys = ON")
                conn.execute("INSERT INTO vocabulary (id, term) VALUES (10, 'tình_cảm')")
                conn.execute(
                    "INSERT INTO reference_samples (id, vocabulary_id, landmarks_path) VALUES (20, 10, 'references/ref.json')"
                )
                conn.execute(
                    """
                    INSERT INTO attempts (id, kind, reference_sample_id, landmarks_path, created_at)
                    VALUES (1, 'practice', 20, 'landmarks/legacy.json', '2026-12-20 10:00:00')
                    """
                )
                conn.execute(
                    """
                    INSERT INTO attempt_results (attempt_id, vocabulary_id, details_json)
                    VALUES (1, 10, '{"legacy":true}')
                    """
                )
                conn.execute(
                    """
                    INSERT INTO attempts (id, kind, created_at)
                    VALUES (2, 'recognition', '2026-12-20 10:05:00')
                    """
                )
                conn.execute(
                    """
                    INSERT INTO attempt_results (attempt_id, vocabulary_id, details_json)
                    VALUES (2, NULL, '{"legacy_rec":true}')
                    """
                )
                conn.execute("INSERT INTO app_settings (key, value) VALUES ('custom.keep', '1')")

        migrated_db = Database(v1_storage)
        migrated_db.initialize()
        migrated_db.initialize()  # Idempotent sau nâng cấp.

        with migrated_db.transaction() as conn:
            self.assertEqual(conn.execute("PRAGMA user_version").fetchone()[0], SCHEMA_VERSION)
            self.assertEqual(conn.execute("PRAGMA foreign_key_check").fetchall(), [])
            self.assertEqual(
                conn.execute("SELECT id, term FROM vocabulary").fetchall(),
                [(10, "tình_cảm")],
            )
            self.assertEqual(
                conn.execute("SELECT id, kind, request_id FROM attempts ORDER BY id").fetchall(),
                [(1, "practice", None), (2, "recognition", None)],
            )
            self.assertEqual(
                conn.execute("SELECT key, value FROM app_settings").fetchall(),
                [("custom.keep", "1")],
            )
            # Partial unique index cho phép nhiều NULL nhưng chặn request_id trùng nhau.
            uid = str(uuid4())
            conn.execute(
                "INSERT INTO attempts (kind, request_id) VALUES ('recognition', ?)",
                (uid,),
            )
            with self.assertRaises(sqlite3.IntegrityError):
                conn.execute(
                    "INSERT INTO attempts (kind, request_id) VALUES ('recognition', ?)",
                    (uid,),
                )

    def test_migration_rejects_unsupported_version_and_rolls_back_on_fk_violation(self) -> None:
        future_storage = self.storage_root / "future"
        db_path = _create_v1_database(future_storage)
        with closing(sqlite3.connect(db_path)) as conn:
            with conn:
                conn.execute("PRAGMA user_version = 99")
        with self.assertRaises(sqlite3.DatabaseError):
            Database(future_storage).initialize()

        broken_storage = self.storage_root / "broken_fk"
        broken_path = _create_v1_database(broken_storage)
        with closing(sqlite3.connect(broken_path)) as conn:
            with conn:
                conn.execute("PRAGMA foreign_keys = OFF")
                conn.execute(
                    "INSERT INTO attempt_results (attempt_id, vocabulary_id, details_json) VALUES (999, NULL, '{}')"
                )

        with self.assertRaises(sqlite3.IntegrityError):
            Database(broken_storage).initialize()

        # Giao dịch migration phải rollback nguyên vẹn, giữ nguyên user_version = 1 và không thêm cột dở dang.
        with closing(sqlite3.connect(broken_path)) as conn:
            self.assertEqual(conn.execute("PRAGMA user_version").fetchone()[0], 1)
            columns = {row[1] for row in conn.execute("PRAGMA table_info(attempts)").fetchall()}
            self.assertNotIn("request_id", columns)


class Phase10HistoryDashboardAndSettingsApiTests(unittest.TestCase):
    """TC02–TC06: Kiểm thử Practice history, Alphabet one-shot history, History/Dashboard API và Settings."""

    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.storage_root = Path(self.temp_dir.name).resolve() / "storage"
        self.database = Database(self.storage_root)
        self.database.initialize()
        self.settings = Settings(storage_root=self.storage_root)
        self.app = create_app(self.settings)

    def _write_clip_artifact(self, clip_id: str, payload: dict) -> Path:
        path = self.storage_root / "landmarks" / f"{clip_id}.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(payload), encoding="utf-8")
        return path

    def _seed_practice_sample(
        self,
        *,
        term: str = "tình_cảm",
        include_video: bool = True,
        static: bool = False,
    ) -> tuple[int, int, Path, Path | None]:
        ref_id_name = f"ref_{uuid4().hex[:8]}"
        ref_lm_rel = f"references/{ref_id_name}.json"
        ref_lm_path = self.storage_root / ref_lm_rel
        ref_lm_path.parent.mkdir(parents=True, exist_ok=True)
        ref_lm_path.write_text(
            json.dumps(_build_artifact_payload(str(uuid4()), num_frames=16, static=static)),
            encoding="utf-8",
        )
        ref_vid_rel: str | None = None
        ref_vid_path: Path | None = None
        if include_video:
            ref_vid_rel = f"references/{ref_id_name}.mp4"
            ref_vid_path = self.storage_root / ref_vid_rel
            _write_minimal_mp4(ref_vid_path)

        with self.database.transaction(immediate=True) as conn:
            row = conn.execute("SELECT id FROM vocabulary WHERE term = ?", (term,)).fetchone()
            if row is None:
                cur = conn.execute("INSERT INTO vocabulary (term) VALUES (?)", (term,))
                vocab_id = int(cur.lastrowid)
            else:
                vocab_id = int(row[0])
            cur_ref = conn.execute(
                "INSERT INTO reference_samples (vocabulary_id, video_path, landmarks_path) VALUES (?, ?, ?)",
                (vocab_id, ref_vid_rel, ref_lm_rel),
            )
            ref_id = int(cur_ref.lastrowid)
        return vocab_id, ref_id, ref_lm_path, ref_vid_path

    def test_tc02_practice_opt_in_save_idempotency_conflict_atomic_rollback_and_null_mock(self) -> None:
        vocab_id, ref_id, _, _ = self._seed_practice_sample(term="tình_cảm")
        identical_clip = str(uuid4())
        deformed_clip = str(uuid4())
        static_clip = str(uuid4())
        self._write_clip_artifact(identical_clip, _build_artifact_payload(identical_clip, num_frames=16))
        self._write_clip_artifact(
            deformed_clip,
            _build_artifact_payload(deformed_clip, num_frames=16, pos_shift_right=(0.25, -0.1), curl_right=0.35),
        )
        self._write_clip_artifact(static_clip, _build_artifact_payload(static_clip, num_frames=16, static=True))

        # 1) GET /api/practice/config vẫn giữ default không lưu và mô tả opt-in.
        cfg_st, _, cfg_body = _asgi_request(self.app, "GET", "/api/practice/config")
        self.assertEqual(cfg_st, 200)
        cfg_data = json.loads(cfg_body.decode("utf-8"))
        self.assertFalse(cfg_data["persists_attempts_or_history"])
        self.assertEqual(cfg_data["history_persistence"]["mode"], "opt_in_per_request")
        self.assertFalse(cfg_data["history_persistence"]["default_persists"])
        self.assertFalse(cfg_data["history_persistence"]["persists_raw_user_video"])

        # 2) Mặc định không truyền save_attempt_id -> không ghi SQLite (hash DB giữ nguyên).
        db_file = self.storage_root / DATABASE_REFERENCE
        hash_before = hashlib.sha256(db_file.read_bytes()).hexdigest()
        st_nosave, _, body_nosave = _asgi_request(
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
        self.assertEqual(st_nosave, 200)
        nosave_data = json.loads(body_nosave.decode("utf-8"))
        self.assertFalse(nosave_data["persisted"])
        self.assertIsNone(nosave_data["attempt_id"])
        self.assertEqual(nosave_data["save_status"], "not_requested")
        self.assertIsNone(nosave_data["saved_at"])
        self.assertEqual(hashlib.sha256(db_file.read_bytes()).hexdigest(), hash_before)

        # 3) Từ chối arbitrary result JSON / trường lạ / UUID lỗi / input không hợp lệ và không ghi DB.
        for bad_payload in (
            {
                "clip_id": identical_clip,
                "vocabulary_id": vocab_id,
                "reference_id": ref_id,
                "mode": "real",
                "save_attempt_id": str(uuid4()),
                "overall_score": 99.9,
            },
            {
                "clip_id": identical_clip,
                "vocabulary_id": vocab_id,
                "reference_id": ref_id,
                "mode": "real",
                "save_attempt_id": "not-a-uuid",
            },
            {
                "clip_id": str(uuid4()),
                "vocabulary_id": vocab_id,
                "reference_id": ref_id,
                "mode": "real",
                "save_attempt_id": str(uuid4()),
            },
        ):
            bad_st, _, _ = _asgi_request(self.app, "POST", "/api/practice/evaluate", json_body=bad_payload)
            self.assertIn(bad_st, (404, 422))
        with self.database.read_only() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM attempts").fetchone()[0], 0)

        # 4) Opt-in Real Mode (model unavailable) -> lưu đúng 1 lượt, idempotent retry, collision 409.
        req_uuid_real = str(uuid4())
        st_save, _, body_save = _asgi_request(
            self.app,
            "POST",
            "/api/practice/evaluate",
            json_body={
                "clip_id": identical_clip,
                "vocabulary_id": vocab_id,
                "reference_id": ref_id,
                "mode": "real",
                "save_attempt_id": req_uuid_real,
            },
        )
        self.assertEqual(st_save, 200)
        saved_real = json.loads(body_save.decode("utf-8"))
        self.assertTrue(saved_real["persisted"])
        self.assertIsInstance(saved_real["attempt_id"], int)
        self.assertEqual(saved_real["save_status"], "saved")
        self.assertTrue(saved_real["saved_at"].endswith("Z"))
        self.assertEqual(saved_real["recognition"]["status"], "unavailable")
        self.assertIsNone(saved_real["recognition"]["confidence"])
        self.assertEqual(saved_real["analysis"]["overall_score"], 100.0)

        # Retry cùng UUID + cùng context -> idempotent, trả lại đúng attempt_id và không tạo hàng thứ 2.
        st_retry, _, body_retry = _asgi_request(
            self.app,
            "POST",
            "/api/practice/evaluate",
            json_body={
                "clip_id": identical_clip,
                "vocabulary_id": vocab_id,
                "reference_id": ref_id,
                "mode": "real",
                "save_attempt_id": req_uuid_real,
            },
        )
        self.assertEqual(st_retry, 200)
        retried = json.loads(body_retry.decode("utf-8"))
        self.assertTrue(retried["persisted"])
        self.assertEqual(retried["attempt_id"], saved_real["attempt_id"])
        self.assertEqual(retried["save_status"], "already_saved")
        self.assertEqual(retried["saved_at"], saved_real["saved_at"])

        # Dùng lại cùng UUID với context khác (mode khác hoặc clip khác) -> 409 conflict, không ghi đè.
        st_conf, _, body_conf = _asgi_request(
            self.app,
            "POST",
            "/api/practice/evaluate",
            json_body={
                "clip_id": deformed_clip,
                "vocabulary_id": vocab_id,
                "reference_id": ref_id,
                "mode": "real",
                "save_attempt_id": req_uuid_real,
            },
        )
        self.assertEqual(st_conf, 409)
        self.assertEqual(json.loads(body_conf.decode("utf-8"))["detail"]["code"], "attempt_id_conflict")

        # 5) Opt-in Mock Mode -> lưu tách biệt mock_score/is_mock=True, confidence=None.
        req_uuid_mock = str(uuid4())
        st_mock, _, body_mock = _asgi_request(
            self.app,
            "POST",
            "/api/practice/evaluate",
            json_body={
                "clip_id": deformed_clip,
                "vocabulary_id": vocab_id,
                "reference_id": ref_id,
                "mode": "mock",
                "save_attempt_id": req_uuid_mock,
            },
        )
        self.assertEqual(st_mock, 200)
        saved_mock = json.loads(body_mock.decode("utf-8"))
        self.assertTrue(saved_mock["persisted"])
        self.assertTrue(saved_mock["recognition"]["is_mock"])
        self.assertIsNone(saved_mock["recognition"]["confidence"])
        self.assertIsNotNone(saved_mock["recognition"]["mock_score"])

        # 6) Opt-in clip tĩnh vs mẫu tĩnh -> analysis.status="insufficient_data", overall_score=None lưu trung thực (không thành 0).
        vocab_static_id, ref_static_id, _, _ = self._seed_practice_sample(
            term="muối",
            include_video=False,
            static=True,
        )
        req_uuid_static = str(uuid4())
        st_static, _, body_static = _asgi_request(
            self.app,
            "POST",
            "/api/practice/evaluate",
            json_body={
                "clip_id": static_clip,
                "vocabulary_id": vocab_static_id,
                "reference_id": ref_static_id,
                "mode": "real",
                "save_attempt_id": req_uuid_static,
            },
        )
        self.assertEqual(st_static, 200)
        saved_static = json.loads(body_static.decode("utf-8"))
        self.assertTrue(saved_static["persisted"])
        self.assertEqual(saved_static["analysis"]["status"], "insufficient_data")
        self.assertIsNone(saved_static["analysis"]["overall_score"])

        # Xác nhận không lưu raw video mới nào vào recordings/ và có đúng 3 bản ghi hợp lệ.
        self.assertFalse((self.storage_root / "recordings").exists())
        with self.database.read_only() as conn:
            rows = conn.execute(
                "SELECT id, kind, recording_path, landmarks_path FROM attempts ORDER BY id"
            ).fetchall()
            self.assertEqual(len(rows), 3)
            for row in rows:
                self.assertEqual(row[1], "practice")
                self.assertIsNone(row[2])
                self.assertTrue(str(row[3]).startswith("landmarks/"))

        # 7) Kiểm tra rollback nguyên tử khi chèn attempt_results bị lỗi -> không để lại bản ghi mồ côi ở attempts.
        with self.database.transaction(immediate=True) as conn:
            conn.execute(
                """
                CREATE TRIGGER fail_attempt_results_insert
                BEFORE INSERT ON attempt_results
                BEGIN
                    SELECT RAISE(ABORT, 'simulated failure');
                END;
                """
            )
        try:
            st_fail, _, body_fail = _asgi_request(
                self.app,
                "POST",
                "/api/practice/evaluate",
                json_body={
                    "clip_id": identical_clip,
                    "vocabulary_id": vocab_id,
                    "reference_id": ref_id,
                    "mode": "real",
                    "save_attempt_id": str(uuid4()),
                },
            )
            self.assertEqual(st_fail, 503)
            self.assertEqual(
                json.loads(body_fail.decode("utf-8"))["detail"]["code"],
                "history_persistence_failed",
            )
            with self.database.read_only() as conn:
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM attempts").fetchone()[0], 3)
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM attempt_results").fetchone()[0], 3)
        finally:
            with self.database.transaction(immediate=True) as conn:
                conn.execute("DROP TRIGGER IF EXISTS fail_attempt_results_insert")

    def test_tc03_alphabet_one_shot_save_gates_idempotency_and_no_media_saved(self) -> None:
        jpeg_bytes = _encode_test_image(128, 96, ".jpg")
        alpha_cfg = AlphabetConfig()

        # 1) Runtime mặc định (chưa có model Alphabet thật): history_save.available = False, không tạo bản ghi.
        cfg_st, _, cfg_body = _asgi_request(self.app, "GET", "/api/alphabet/config")
        self.assertEqual(cfg_st, 200)
        cfg_data = json.loads(cfg_body.decode("utf-8"))
        self.assertFalse(cfg_data["history_save"]["available"])
        self.assertEqual(cfg_data["history_save"]["reason"], "model_unavailable")
        self.assertFalse(cfg_data["frame_limits"]["persists_frames_or_landmarks"])

        # Dựng app test riêng với stub detector + unconfigured adapter (không sửa detector/runtime thật).
        unconf_service = AlphabetService(
            self.storage_root,
            alpha_cfg,
            detector=_StubHandDetector(hands=(_make_stub_hand(0.99),)),
        )
        history_service = HistoryService(self.database, self.storage_root, alphabet_service=unconf_service)
        unconf_app = FastAPI()
        unconf_app.include_router(
            create_alphabet_router(
                self.storage_root,
                alpha_cfg,
                service=unconf_service,
                history_service=history_service,
            )
        )

        # Query lạ vẫn bị từ chối 400; save_attempt_id không hợp lệ cũng bị từ chối 400.
        st_bad_q, _, body_bad_q = _asgi_request(
            unconf_app,
            "POST",
            "/api/alphabet/frame",
            raw_body=jpeg_bytes,
            query_string="selected_letter=A",
            headers={"Content-Type": "image/jpeg"},
        )
        self.assertEqual(st_bad_q, 400)
        self.assertEqual(json.loads(body_bad_q.decode("utf-8"))["detail"]["code"], "unexpected_query_parameter")

        st_bad_id, _, body_bad_id = _asgi_request(
            unconf_app,
            "POST",
            "/api/alphabet/frame",
            raw_body=jpeg_bytes,
            query_string="save_attempt_id=not-uuid",
            headers={"Content-Type": "image/jpeg"},
        )
        self.assertEqual(st_bad_id, 400)
        self.assertEqual(json.loads(body_bad_id.decode("utf-8"))["detail"]["code"], "invalid_save_attempt_id")

        # Gửi save_attempt_id khi chưa có model thật -> không tạo record, báo rõ not_saved / model_unavailable.
        db_file = self.storage_root / DATABASE_REFERENCE
        db_hash_before = hashlib.sha256(db_file.read_bytes()).hexdigest()
        st_unavail, _, body_unavail = _asgi_request(
            unconf_app,
            "POST",
            "/api/alphabet/frame",
            raw_body=jpeg_bytes,
            query_string=f"frame_id=f:1&save_attempt_id={uuid4()}",
            headers={"Content-Type": "image/jpeg"},
        )
        self.assertEqual(st_unavail, 200)
        unavail_data = json.loads(body_unavail.decode("utf-8"))
        self.assertFalse(unavail_data["persisted"])
        self.assertIsNone(unavail_data["attempt_id"])
        self.assertEqual(unavail_data["save_status"], "not_saved")
        self.assertEqual(unavail_data["save_reason"], "model_unavailable")
        self.assertEqual(hashlib.sha256(db_file.read_bytes()).hexdigest(), db_hash_before)

        # 2) App test với adapter thật giả lập (chỉ riêng trong test) để xác minh one-shot save và cổng lọc.
        stub_detector = _StubHandDetector(hands=(_make_stub_hand(handedness_score=0.99),))
        test_adapter = _FixtureRealAlphabetAdapter(label="Đ", confidence=0.91)
        ready_service = AlphabetService(
            self.storage_root,
            alpha_cfg,
            detector=stub_detector,
            adapter=test_adapter,
        )
        ready_history = HistoryService(self.database, self.storage_root, alphabet_service=ready_service)
        ready_app = FastAPI()
        ready_app.include_router(
            create_alphabet_router(
                self.storage_root,
                alpha_cfg,
                service=ready_service,
                history_service=ready_history,
            )
        )
        ready_app.include_router(create_history_router(ready_history))

        # Frame webcam liên tục KHÔNG truyền save_attempt_id -> tuyệt đối không tự tạo history.
        for seq in range(3):
            st_live, _, body_live = _asgi_request(
                ready_app,
                "POST",
                "/api/alphabet/frame",
                raw_body=jpeg_bytes,
                query_string=f"frame_id=live:{seq}",
                headers={"Content-Type": "image/jpeg"},
            )
            self.assertEqual(st_live, 200)
            live_data = json.loads(body_live.decode("utf-8"))
            self.assertFalse(live_data["persisted"])
            self.assertEqual(live_data["save_status"], "not_requested")
            self.assertEqual(live_data["classification"]["label"], "Đ")
        with self.database.read_only() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM attempts").fetchone()[0], 0)

        # Không có bàn tay (no_hand) với save_attempt_id -> không lưu.
        stub_detector.hands = ()
        st_nohand, _, body_nohand = _asgi_request(
            ready_app,
            "POST",
            "/api/alphabet/frame",
            raw_body=jpeg_bytes,
            query_string=f"frame_id=live:nohand&save_attempt_id={uuid4()}",
            headers={"Content-Type": "image/jpeg"},
        )
        self.assertEqual(st_nohand, 200)
        nohand_data = json.loads(body_nohand.decode("utf-8"))
        self.assertFalse(nohand_data["persisted"])
        self.assertEqual(nohand_data["save_status"], "not_saved")
        self.assertEqual(nohand_data["save_reason"], "no_hand")

        # Adapter từ chối (below_threshold) hoặc nhãn không hợp lệ -> không lưu.
        stub_detector.hands = (_make_stub_hand(handedness_score=0.99),)
        test_adapter.next_status = "below_threshold"
        test_adapter.next_is_valid = False
        st_rej, _, body_rej = _asgi_request(
            ready_app,
            "POST",
            "/api/alphabet/frame",
            raw_body=jpeg_bytes,
            query_string=f"frame_id=live:rej&save_attempt_id={uuid4()}",
            headers={"Content-Type": "image/jpeg"},
        )
        self.assertEqual(st_rej, 200)
        self.assertFalse(json.loads(body_rej.decode("utf-8"))["persisted"])
        self.assertEqual(json.loads(body_rej.decode("utf-8"))["save_status"], "not_saved")

        # Adapter mang tên mock không bao giờ được lưu.
        mock_named_adapter = _FixtureRealAlphabetAdapter(
            adapter_name="alphabet-mock-adapter",
            label="A",
            confidence=0.88,
        )
        mock_alpha_service = AlphabetService(
            self.storage_root,
            alpha_cfg,
            detector=stub_detector,
            adapter=mock_named_adapter,
        )
        mock_app = FastAPI()
        mock_app.include_router(
            create_alphabet_router(
                self.storage_root,
                alpha_cfg,
                service=mock_alpha_service,
                history_service=ready_history,
            )
        )
        st_mock_alpha, _, body_mock_alpha = _asgi_request(
            mock_app,
            "POST",
            "/api/alphabet/frame",
            raw_body=jpeg_bytes,
            query_string=f"frame_id=live:mock&save_attempt_id={uuid4()}",
            headers={"Content-Type": "image/jpeg"},
        )
        self.assertEqual(st_mock_alpha, 200)
        self.assertFalse(json.loads(body_mock_alpha.decode("utf-8"))["persisted"])
        self.assertEqual(
            json.loads(body_mock_alpha.decode("utf-8"))["save_reason"],
            "mock_adapter_not_allowed",
        )

        # Một lần lưu chủ động hợp lệ với kết quả thật "Đ" (confidence 0.91 != handedness_score 0.99).
        test_adapter.next_status = "ok"
        test_adapter.next_label = "Đ"
        test_adapter.next_confidence = 0.91
        test_adapter.next_is_valid = True
        save_uuid = str(uuid4())
        st_ok, _, body_ok = _asgi_request(
            ready_app,
            "POST",
            "/api/alphabet/frame",
            raw_body=jpeg_bytes,
            query_string=f"frame_id=sess1:10&save_attempt_id={save_uuid}",
            headers={"Content-Type": "image/jpeg"},
        )
        self.assertEqual(st_ok, 200)
        ok_data = json.loads(body_ok.decode("utf-8"))
        self.assertTrue(ok_data["persisted"])
        self.assertIsInstance(ok_data["attempt_id"], int)
        self.assertEqual(ok_data["save_status"], "saved")
        self.assertTrue(ok_data["saved_at"].endswith("Z"))

        # Retry cùng save_attempt_id + frame_id -> idempotent.
        st_ok_retry, _, body_ok_retry = _asgi_request(
            ready_app,
            "POST",
            "/api/alphabet/frame",
            raw_body=jpeg_bytes,
            query_string=f"frame_id=sess1:10&save_attempt_id={save_uuid}",
            headers={"Content-Type": "image/jpeg"},
        )
        self.assertEqual(st_ok_retry, 200)
        retry_data = json.loads(body_ok_retry.decode("utf-8"))
        self.assertEqual(retry_data["attempt_id"], ok_data["attempt_id"])
        self.assertEqual(retry_data["save_status"], "already_saved")

        # Dùng lại cùng save_attempt_id cho frame_id khác -> 409 conflict.
        st_conflict, _, body_conflict = _asgi_request(
            ready_app,
            "POST",
            "/api/alphabet/frame",
            raw_body=jpeg_bytes,
            query_string=f"frame_id=sess1:11&save_attempt_id={save_uuid}",
            headers={"Content-Type": "image/jpeg"},
        )
        self.assertEqual(st_conflict, 409)
        self.assertEqual(
            json.loads(body_conflict.decode("utf-8"))["detail"]["code"],
            "attempt_id_conflict",
        )

        # Kiểm tra DB và detail: không lưu ảnh, video hay landmarks thô; giữ đúng confidence classifier 0.91.
        with self.database.read_only() as conn:
            row = conn.execute(
                "SELECT kind, reference_sample_id, recording_path, landmarks_path FROM attempts WHERE id = ?",
                (ok_data["attempt_id"],),
            ).fetchone()
            self.assertEqual(row, ("recognition", None, None, None))
            details_raw = conn.execute(
                "SELECT details_json FROM attempt_results WHERE attempt_id = ?",
                (ok_data["attempt_id"],),
            ).fetchone()[0]
            self.assertNotIn("skeleton_edges", details_raw)
            self.assertNotIn("wrist", details_raw)

        det_st, _, det_body = _asgi_request(
            ready_app,
            "GET",
            f"/api/history/{ok_data['attempt_id']}",
        )
        self.assertEqual(det_st, 200)
        detail = json.loads(det_body.decode("utf-8"))
        self.assertEqual(detail["kind"], "recognition")
        self.assertEqual(detail["predicted_label"], "Đ")
        self.assertEqual(detail["confidence"], 0.91)
        self.assertFalse(detail["media"]["image_persisted"])
        self.assertFalse(detail["media"]["video_persisted"])
        self.assertIsNone(detail["media"]["user_landmarks"]["url"])
        self.assertEqual(detail["media"]["user_landmarks"]["status"], "not_stored")

    def test_tc04_history_list_detail_missing_assets_and_dashboard_summary(self) -> None:
        # 1) Trạng thái trống ban đầu trên DB sạch.
        st_empty, headers_empty, body_empty = _asgi_request(
            self.app,
            "GET",
            "/api/history",
            headers={"Origin": "http://localhost:5173"},
        )
        self.assertEqual(st_empty, 200)
        self.assertEqual(headers_empty.get("cache-control"), "no-store")
        self.assertEqual(headers_empty.get("access-control-allow-origin"), "http://localhost:5173")
        empty_hist = json.loads(body_empty.decode("utf-8"))
        self.assertEqual(empty_hist["total"], 0)
        self.assertTrue(empty_hist["empty"])
        self.assertEqual(empty_hist["items"], [])

        st_404, _, body_404 = _asgi_request(self.app, "GET", "/api/history/999")
        self.assertEqual(st_404, 404)
        self.assertEqual(json.loads(body_404.decode("utf-8"))["detail"]["code"], "attempt_not_found")

        st_dash_empty, _, body_dash_empty = _asgi_request(self.app, "GET", "/api/dashboard/summary")
        self.assertEqual(st_dash_empty, 200)
        dash_empty = json.loads(body_dash_empty.decode("utf-8"))
        self.assertFalse(dash_empty["has_history"])
        self.assertEqual(dash_empty["counts"]["total_attempts"], 0)
        self.assertEqual(dash_empty["runtime_inventory"]["dictionary_vocabulary_count"], 0)
        self.assertEqual(dash_empty["runtime_inventory"]["dictionary_reference_count"], 0)
        self.assertEqual(dash_empty["runtime_inventory"]["vocabulary_scope_target_count"], 15)
        self.assertEqual(dash_empty["runtime_inventory"]["alphabet_scope_target_count"], 23)
        self.assertTrue(dash_empty["runtime_inventory"]["scope_counts_are_not_runtime_data"])
        self.assertIsNone(dash_empty["practice_similarity"]["mean_overall_score"])
        self.assertFalse(dash_empty["practice_similarity"]["is_accuracy_metric"])
        self.assertFalse(dash_empty["models"]["alphabet_model_available"])
        self.assertFalse(dash_empty["models"]["vocabulary_real_model_available"])

        # 2) Nạp dữ liệu thử hỗn hợp: 3 lượt Practice (real 100, mock biến dạng, real static null) + 1 Alphabet thật (test adapter).
        vocab_id, ref_id, _, ref_vid_path = self._seed_practice_sample(term="tình_cảm", include_video=True)
        vocab_static_id, ref_static_id, _, _ = self._seed_practice_sample(
            term="muối",
            include_video=False,
            static=True,
        )
        clip_real = str(uuid4())
        clip_mock = str(uuid4())
        clip_static = str(uuid4())
        clip_real_path = self._write_clip_artifact(clip_real, _build_artifact_payload(clip_real, num_frames=16))
        self._write_clip_artifact(
            clip_mock,
            _build_artifact_payload(clip_mock, num_frames=16, pos_shift_right=(0.25, -0.1), curl_right=0.35),
        )
        self._write_clip_artifact(clip_static, _build_artifact_payload(clip_static, num_frames=16, static=True))

        practice_svc = PracticeService(self.database, self.storage_root)
        alpha_cfg = AlphabetConfig()
        alpha_svc = AlphabetService(
            self.storage_root,
            alpha_cfg,
            detector=_StubHandDetector(hands=(_make_stub_hand(0.99),)),
            adapter=_FixtureRealAlphabetAdapter(label="A", confidence=0.87),
        )
        hist_svc = HistoryService(
            self.database,
            self.storage_root,
            practice_service=practice_svc,
            alphabet_service=alpha_svc,
        )
        combined_app = FastAPI()
        combined_app.include_router(
            create_practice_router(
                self.database,
                self.storage_root,
                service=practice_svc,
                history_service=hist_svc,
            )
        )
        combined_app.include_router(
            create_alphabet_router(
                self.storage_root,
                alpha_cfg,
                service=alpha_svc,
                history_service=hist_svc,
            )
        )
        combined_app.include_router(create_history_router(hist_svc))

        r1_uuid = str(uuid4())
        _, _, r1_body = _asgi_request(
            combined_app,
            "POST",
            "/api/practice/evaluate",
            json_body={
                "clip_id": clip_real,
                "vocabulary_id": vocab_id,
                "reference_id": ref_id,
                "mode": "real",
                "save_attempt_id": r1_uuid,
            },
        )
        r1 = json.loads(r1_body.decode("utf-8"))

        # Xung đột chéo loại: tái dùng UUID Practice sang Alphabet -> 409 attempt_id_conflict.
        st_cross_a, _, body_cross_a = _asgi_request(
            combined_app,
            "POST",
            "/api/alphabet/frame",
            raw_body=_encode_test_image(128, 96, ".jpg"),
            query_string=f"frame_id=cross:1&save_attempt_id={r1_uuid}",
            headers={"Content-Type": "image/jpeg"},
        )
        self.assertEqual(st_cross_a, 409)
        self.assertEqual(
            json.loads(body_cross_a.decode("utf-8"))["detail"]["code"],
            "attempt_id_conflict",
        )

        _, _, r2_body = _asgi_request(
            combined_app,
            "POST",
            "/api/practice/evaluate",
            json_body={
                "clip_id": clip_mock,
                "vocabulary_id": vocab_id,
                "reference_id": ref_id,
                "mode": "mock",
                "save_attempt_id": str(uuid4()),
            },
        )
        r2 = json.loads(r2_body.decode("utf-8"))

        _, _, r3_body = _asgi_request(
            combined_app,
            "POST",
            "/api/practice/evaluate",
            json_body={
                "clip_id": clip_static,
                "vocabulary_id": vocab_static_id,
                "reference_id": ref_static_id,
                "mode": "real",
                "save_attempt_id": str(uuid4()),
            },
        )
        r3 = json.loads(r3_body.decode("utf-8"))

        _, _, a1_body = _asgi_request(
            combined_app,
            "POST",
            "/api/alphabet/frame",
            raw_body=_encode_test_image(128, 96, ".jpg"),
            query_string=f"frame_id=dash:1&save_attempt_id={uuid4()}",
            headers={"Content-Type": "image/jpeg"},
        )
        a1 = json.loads(a1_body.decode("utf-8"))

        # Kiểm tra lọc loại, phân trang có giới hạn và thứ tự ổn định (mới nhất trước).
        st_page1, _, body_page1 = _asgi_request(
            combined_app,
            "GET",
            "/api/history",
            query_string="limit=2&offset=0",
        )
        self.assertEqual(st_page1, 200)
        page1 = json.loads(body_page1.decode("utf-8"))
        self.assertEqual(page1["total"], 4)
        self.assertTrue(page1["has_more"])
        self.assertEqual([item["id"] for item in page1["items"]], [a1["attempt_id"], r3["attempt_id"]])

        st_page2, _, body_page2 = _asgi_request(
            combined_app,
            "GET",
            "/api/history",
            query_string="limit=2&offset=2",
        )
        self.assertEqual(st_page2, 200)
        page2 = json.loads(body_page2.decode("utf-8"))
        self.assertFalse(page2["has_more"])
        self.assertEqual([item["id"] for item in page2["items"]], [r2["attempt_id"], r1["attempt_id"]])

        st_prac_only, _, body_prac_only = _asgi_request(
            combined_app,
            "GET",
            "/api/history",
            query_string="kind=practice",
        )
        self.assertEqual(st_prac_only, 200)
        prac_only = json.loads(body_prac_only.decode("utf-8"))
        self.assertEqual(prac_only["total"], 3)
        self.assertTrue(all(item["kind"] == "practice" for item in prac_only["items"]))

        st_rec_only, _, body_rec_only = _asgi_request(
            combined_app,
            "GET",
            "/api/history",
            query_string="kind=recognition",
        )
        self.assertEqual(st_rec_only, 200)
        rec_only = json.loads(body_rec_only.decode("utf-8"))
        self.assertEqual(rec_only["total"], 1)
        self.assertEqual(rec_only["items"][0]["predicted_label"], "A")

        # Từ chối filter không hợp lệ.
        st_bad_kind, _, _ = _asgi_request(combined_app, "GET", "/api/history", query_string="kind=invalid")
        self.assertEqual(st_bad_kind, 422)

        # Kiểm tra detail trước và sau khi xóa asset trên đĩa (detail vẫn trả 200 và không lộ đường dẫn đĩa).
        det_before_st, _, det_before_body = _asgi_request(
            combined_app,
            "GET",
            f"/api/history/{r1['attempt_id']}",
        )
        self.assertEqual(det_before_st, 200)
        det_before_text = det_before_body.decode("utf-8")
        self.assertNotIn(str(self.storage_root), det_before_text)
        det_before = json.loads(det_before_text)
        self.assertTrue(det_before["media"]["user_landmarks"]["available"])
        self.assertEqual(
            det_before["media"]["user_landmarks"]["url"],
            f"/api/vision/clips/{clip_real}/landmarks",
        )
        self.assertTrue(det_before["media"]["reference_video"]["available"])
        self.assertFalse(det_before["media"]["user_video"]["available"])
        self.assertIsNone(det_before["media"]["user_video"]["url"])

        # Xóa tệp clip landmarks và reference video -> detail vẫn tồn tại, chuyển sang missing_file/url=None.
        clip_real_path.unlink()
        assert ref_vid_path is not None
        ref_vid_path.unlink()
        det_after_st, _, det_after_body = _asgi_request(
            combined_app,
            "GET",
            f"/api/history/{r1['attempt_id']}",
        )
        self.assertEqual(det_after_st, 200)
        det_after_text = det_after_body.decode("utf-8")
        self.assertNotIn(str(self.storage_root), det_after_text)
        det_after = json.loads(det_after_text)
        self.assertEqual(det_after["overall_score"], 100.0)
        self.assertFalse(det_after["media"]["user_landmarks"]["available"])
        self.assertEqual(det_after["media"]["user_landmarks"]["status"], "missing_file")
        self.assertIsNone(det_after["media"]["user_landmarks"]["url"])
        self.assertFalse(det_after["media"]["reference_video"]["available"])
        self.assertEqual(det_after["media"]["reference_video"]["status"], "missing_file")
        self.assertIsNone(det_after["media"]["reference_video"]["url"])
        self.assertTrue(det_after["media"]["reference_landmarks"]["available"])

        # Kiểm tra Dashboard summary: phân biệt real/mock/unavailable, không đếm null thành 0, không nhầm scope 15/23.
        st_dash, _, body_dash = _asgi_request(combined_app, "GET", "/api/dashboard/summary")
        self.assertEqual(st_dash, 200)
        dash = json.loads(body_dash.decode("utf-8"))
        self.assertTrue(dash["has_history"])
        self.assertEqual(dash["counts"]["total_attempts"], 4)
        self.assertEqual(dash["counts"]["recognition_attempts"], 1)
        self.assertEqual(dash["counts"]["recognition_real_valid_attempts"], 1)
        self.assertEqual(dash["counts"]["practice_attempts"], 3)
        self.assertEqual(dash["counts"]["practice_real_mode_attempts"], 2)
        self.assertEqual(dash["counts"]["practice_mock_mode_attempts"], 1)
        self.assertEqual(dash["counts"]["practice_classifier_unavailable_attempts"], 2)
        self.assertEqual(dash["counts"]["practice_analysis_ok_attempts"], 2)
        self.assertEqual(dash["counts"]["practice_analysis_insufficient_data_attempts"], 1)

        sim = dash["practice_similarity"]
        self.assertEqual(sim["scored_attempt_count"], 2)
        self.assertEqual(sim["unscored_attempt_count"], 1)
        self.assertEqual(sim["real_mode_scored_attempt_count"], 1)
        self.assertEqual(sim["real_mode_mean_overall_score"], 100.0)
        self.assertEqual(sim["mock_mode_scored_attempt_count"], 1)
        expected_mock_score = r2["analysis"]["overall_score"]
        self.assertEqual(sim["mock_mode_mean_overall_score"], expected_mock_score)
        self.assertEqual(sim["mean_overall_score"], round((100.0 + expected_mock_score) / 2.0, 2))
        self.assertIsNone(sim["latest_overall_score"])  # r3 (static) là lượt Practice gần nhất -> null.
        self.assertFalse(sim["is_accuracy_metric"])

        inv = dash["runtime_inventory"]
        self.assertEqual(inv["dictionary_vocabulary_count"], 2)
        self.assertEqual(inv["dictionary_reference_count"], 2)
        self.assertEqual(inv["vocabulary_scope_target_count"], 15)
        self.assertEqual(inv["alphabet_scope_target_count"], 23)

    def test_tc05_settings_defaults_strict_validation_atomic_persistence_and_reload(self) -> None:
        db_file = self.storage_root / DATABASE_REFERENCE
        hash_before = hashlib.sha256(db_file.read_bytes()).hexdigest()

        # 1) GET /api/settings trả defaults đúng chuẩn và không sửa DB.
        st_get, headers_get, body_get = _asgi_request(
            self.app,
            "GET",
            "/api/settings",
            headers={"Origin": "http://localhost:5173"},
        )
        self.assertEqual(st_get, 200)
        self.assertEqual(headers_get.get("cache-control"), "no-store")
        self.assertEqual(headers_get.get("access-control-allow-origin"), "http://localhost:5173")
        data = json.loads(body_get.decode("utf-8"))
        self.assertEqual(data["recognition"], {"show_skeleton": True, "mirror_preview": False})
        self.assertEqual(data["practice"], {"show_skeleton": True, "mirror_preview": False})
        self.assertFalse(data["persisted"])
        self.assertIsNone(data["updated_at"])
        self.assertTrue(data["policies"]["mirror_affects_preview_only"])
        self.assertFalse(data["policies"]["raw_input_mirrored_default"])
        self.assertEqual(data["policies"]["practice_default_mode"], "real")
        self.assertTrue(data["policies"]["practice_mock_mode_opt_in_only"])
        self.assertFalse(data["policies"]["auto_start_camera"])
        self.assertFalse(data["policies"]["ml_thresholds_configurable"])
        self.assertEqual(hashlib.sha256(db_file.read_bytes()).hexdigest(), hash_before)

        # 2) Strict validation: từ chối unknown fields, secrets/paths/device_id/threshold/mode, null và sai kiểu.
        invalid_payloads = (
            {},
            {"recognition": {}},
            {"recognition": None},
            {"recognition": {"show_skeleton": None}},
            {"recognition": {"show_skeleton": "true"}},
            {"recognition": {"mirror_preview": 1}},
            {"practice": {"show_skeleton": 0}},
            {"device_id": "camera-123"},
            {"backend_url": "http://localhost:8000"},
            {"practice_mode": "mock"},
            {"ml_threshold": 0.5},
            {"storage_path": "D:/secret"},
            {"recognition": {"show_skeleton": True, "extra_field": False}},
        )
        for bad in invalid_payloads:
            st_bad, _, _ = _asgi_request(self.app, "POST", "/api/settings", json_body=bad)
            self.assertEqual(st_bad, 422, msg=f"Payload should be rejected: {bad}")
        self.assertEqual(hashlib.sha256(db_file.read_bytes()).hexdigest(), hash_before)

        # 3) Cập nhật hợp lệ (partial + full) và kiểm tra persist qua lần khởi tạo app mới (restart).
        st_upd1, _, body_upd1 = _asgi_request(
            self.app,
            "POST",
            "/api/settings",
            json_body={"recognition": {"mirror_preview": True}},
        )
        self.assertEqual(st_upd1, 200)
        upd1 = json.loads(body_upd1.decode("utf-8"))
        self.assertEqual(upd1["recognition"], {"show_skeleton": True, "mirror_preview": True})
        self.assertEqual(upd1["practice"], {"show_skeleton": True, "mirror_preview": False})
        self.assertTrue(upd1["persisted"])
        self.assertIsNotNone(upd1["updated_at"])

        st_upd2, _, body_upd2 = _asgi_request(
            self.app,
            "POST",
            "/api/settings",
            json_body={
                "recognition": {"show_skeleton": False, "mirror_preview": True},
                "practice": {"show_skeleton": False, "mirror_preview": True},
            },
        )
        self.assertEqual(st_upd2, 200)
        upd2 = json.loads(body_upd2.decode("utf-8"))
        self.assertEqual(upd2["recognition"], {"show_skeleton": False, "mirror_preview": True})
        self.assertEqual(upd2["practice"], {"show_skeleton": False, "mirror_preview": True})

        # 4) Rollback nguyên tử khi ghi DB lỗi: bản lưu trước phải được giữ nguyên.
        with self.database.transaction(immediate=True) as conn:
            conn.execute(
                """
                CREATE TRIGGER fail_settings_update
                BEFORE UPDATE ON app_settings
                WHEN NEW.key = 'ui.practice.mirror_preview'
                BEGIN
                    SELECT RAISE(ABORT, 'simulated settings write failure');
                END;
                """
            )
        try:
            st_fail, _, body_fail = _asgi_request(
                self.app,
                "POST",
                "/api/settings",
                json_body={
                    "recognition": {"show_skeleton": True, "mirror_preview": False},
                    "practice": {"show_skeleton": True, "mirror_preview": False},
                },
            )
            self.assertEqual(st_fail, 503)
            self.assertEqual(
                json.loads(body_fail.decode("utf-8"))["detail"]["code"],
                "settings_persistence_failed",
            )
        finally:
            with self.database.transaction(immediate=True) as conn:
                conn.execute("DROP TRIGGER IF EXISTS fail_settings_update")

        # 5) Khởi tạo app mới trên cùng storage_root -> reload đúng trạng thái đã lưu trước lỗi.
        restarted_app = create_app(Settings(storage_root=self.storage_root))
        st_reload, _, body_reload = _asgi_request(restarted_app, "GET", "/api/settings")
        self.assertEqual(st_reload, 200)
        reloaded = json.loads(body_reload.decode("utf-8"))
        self.assertEqual(reloaded["recognition"], {"show_skeleton": False, "mirror_preview": True})
        self.assertEqual(reloaded["practice"], {"show_skeleton": False, "mirror_preview": True})
        self.assertTrue(reloaded["persisted"])

        # Xác nhận bật mirror_preview trong settings không làm đổi mirror policy của Alphabet/Practice hoặc mặc định Real mode.
        _, _, alpha_cfg_body = _asgi_request(restarted_app, "GET", "/api/alphabet/config")
        alpha_cfg = json.loads(alpha_cfg_body.decode("utf-8"))
        self.assertFalse(alpha_cfg["mirror_policy"]["default_input_mirrored"])
        self.assertFalse(alpha_cfg["mirror_policy"]["backend_flips_input"])

        _, _, prac_cfg_body = _asgi_request(restarted_app, "GET", "/api/practice/config")
        prac_cfg = json.loads(prac_cfg_body.decode("utf-8"))
        self.assertEqual(prac_cfg["recognition"]["recommended_practice_mode"], "real")
        self.assertFalse(prac_cfg["vision"]["mirror_policy"]["default_input_mirrored"])

    def test_tc06_openapi_and_database_unavailable_without_path_leak(self) -> None:
        oa_st, _, oa_body = _asgi_request(self.app, "GET", "/openapi.json")
        self.assertEqual(oa_st, 200)
        paths = json.loads(oa_body.decode("utf-8"))["paths"]
        for expected_path in (
            "/api/health",
            "/api/dictionary/vocabulary",
            "/api/vision/clips",
            "/api/recognition",
            "/api/analysis/compare",
            "/api/alphabet/frame",
            "/api/practice/evaluate",
            "/api/history",
            "/api/history/{attempt_id}",
            "/api/dashboard/summary",
            "/api/settings",
        ):
            self.assertIn(expected_path, paths)

        # Gỡ tệp DB tạm -> tất cả endpoint Phase 10 trả 503 an toàn, không lộ đường dẫn cục bộ.
        db_file = self.storage_root / DATABASE_REFERENCE
        db_file.unlink()
        for method, path, body in (
            ("GET", "/api/history", None),
            ("GET", "/api/history/1", None),
            ("GET", "/api/dashboard/summary", None),
            ("GET", "/api/settings", None),
            ("POST", "/api/settings", {"recognition": {"show_skeleton": True}}),
        ):
            st, _, raw = _asgi_request(self.app, method, path, json_body=body)
            self.assertEqual(st, 503, msg=f"Expected 503 for {method} {path}")
            self.assertNotIn(str(self.storage_root), raw.decode("utf-8"))


if __name__ == "__main__":
    unittest.main()
