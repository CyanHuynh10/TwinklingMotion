import json
import math
import sqlite3
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal
from uuid import UUID

from ..alphabet.constants import TARGET_ALPHABET_LETTER_SET, TARGET_ALPHABET_LETTERS, UNKNOWN_DISPLAY_LABEL
from ..alphabet.service import AlphabetFrameResult, AlphabetService
from ..analysis.config import ANALYSIS_CONFIG_VERSION
from ..core.storage import StorageError, resolve_storage_path
from ..database.sqlite import Database
from ..dictionary.assets import inspect_landmarks_reference, inspect_video_reference
from ..practice.constants import TARGET_VOCABULARY_CLASSES
from ..practice.errors import PracticeError
from ..practice.service import PracticeEvaluationView, PracticeService
from .errors import HistoryError

AttemptKind = Literal["recognition", "practice"]
SaveStatus = Literal["not_requested", "saved", "already_saved", "not_saved"]

DEFAULT_HISTORY_LIMIT = 20
MAX_HISTORY_LIMIT = 100
RECENT_DASHBOARD_LIMIT = 5
MAX_STORED_ALIGNMENT_PATH = 128
MAX_STORED_TOP_LANDMARKS_PER_GROUP = 5
MAX_STORED_REPRESENTATIVE_PAIRS = 10
MAX_STORED_FEEDBACK_ITEMS = 20
HISTORY_DETAILS_SCHEMA_VERSION = 1

USER_VIDEO_EPHEMERAL_REASON = (
    "Video người dùng chỉ tồn tại tạm trong phiên trình duyệt (Blob cục bộ) và không được lưu vào lưu trữ."
)
PRACTICE_SIMILARITY_SUMMARY_NOTICE = (
    "Điểm trung bình dưới đây chỉ tính trên các lượt Practice có overall_score hợp lệ (không đếm lượt null thành 0), "
    "sử dụng tham số provisional chưa hiệu chỉnh; không phải độ chính xác mô hình (accuracy) và không gộp điểm nhận diện giả lập."
)


def utc_now_iso() -> str:
    """Sinh mốc thời gian UTC chuẩn ISO-8601 có độ chính xác mili-giây và hậu tố Z."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def normalize_utc_timestamp(raw: str | None) -> str:
    """Chuẩn hóa timestamp SQLite (CURRENT_TIMESTAMP hoặc ISO-8601) sang chuỗi UTC ISO-8601."""
    if not raw:
        return utc_now_iso()
    text = str(raw).strip()
    if " " in text and "T" not in text:
        text = text.replace(" ", "T", 1)
    if text.endswith("+00:00"):
        text = text[:-6] + "Z"
    elif not text.endswith("Z"):
        text = text + "Z"
    return text


def _safe_float(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    numeric = float(value)
    if not math.isfinite(numeric):
        return None
    return numeric


def _safe_int(value: Any) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value


def _is_canonical_uuid(value: Any) -> bool:
    if not isinstance(value, str) or "/" in value or "\\" in value or ".." in value:
        return False
    try:
        parsed = UUID(value)
    except ValueError:
        return False
    return value.lower() == str(parsed)


def _parse_details_json(raw: str | None) -> dict[str, Any]:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except (TypeError, ValueError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _bound_practice_analysis(analysis_payload: dict[str, Any]) -> dict[str, Any]:
    """Giới hạn kích thước dữ liệu đối chiếu lưu trong attempt_results.details_json mà không mất thông số cốt lõi."""
    alignment_raw = analysis_payload.get("alignment") or {}
    raw_path = alignment_raw.get("path") if isinstance(alignment_raw, dict) else []
    path_list = list(raw_path) if isinstance(raw_path, list) else []
    truncated = len(path_list) > MAX_STORED_ALIGNMENT_PATH
    bounded_path = path_list[:MAX_STORED_ALIGNMENT_PATH]

    bounded_alignment = {
        "algorithm": alignment_raw.get("algorithm"),
        "user_frame_count": alignment_raw.get("user_frame_count"),
        "reference_frame_count": alignment_raw.get("reference_frame_count"),
        "user_valid_frame_count": alignment_raw.get("user_valid_frame_count"),
        "reference_valid_frame_count": alignment_raw.get("reference_valid_frame_count"),
        "path_length": alignment_raw.get("path_length"),
        "strictly_advancing_segment_count": alignment_raw.get("strictly_advancing_segment_count"),
        "effective_window_ratio": alignment_raw.get("effective_window_ratio"),
        "total_cost": alignment_raw.get("total_cost"),
        "normalized_cost": alignment_raw.get("normalized_cost"),
        "cost_unit": alignment_raw.get("cost_unit"),
        "mean_pair_overlap": alignment_raw.get("mean_pair_overlap"),
        "path_truncated": truncated,
        "path": bounded_path,
    }

    bounded_groups: list[dict[str, Any]] = []
    for group in analysis_payload.get("group_deviations") or []:
        if not isinstance(group, dict):
            continue
        group_copy = dict(group)
        top_lm = group_copy.get("top_deviating_landmarks")
        if isinstance(top_lm, list):
            group_copy["top_deviating_landmarks"] = top_lm[:MAX_STORED_TOP_LANDMARKS_PER_GROUP]
        bounded_groups.append(group_copy)

    rep_pairs_raw = analysis_payload.get("representative_frame_pairs")
    bounded_rep_pairs = (
        list(rep_pairs_raw)[:MAX_STORED_REPRESENTATIVE_PAIRS]
        if isinstance(rep_pairs_raw, list)
        else []
    )
    feedback_raw = analysis_payload.get("feedback")
    bounded_feedback = (
        list(feedback_raw)[:MAX_STORED_FEEDBACK_ITEMS]
        if isinstance(feedback_raw, list)
        else []
    )

    return {
        "status": analysis_payload.get("status"),
        "pipeline_version": analysis_payload.get("pipeline_version"),
        "config_version": analysis_payload.get("config_version"),
        "provisional": bool(analysis_payload.get("provisional", True)),
        "calibration_status": analysis_payload.get("calibration_status"),
        "score_interpretation": analysis_payload.get("score_interpretation"),
        "overall_score": _safe_float(analysis_payload.get("overall_score")),
        "overall_reason": analysis_payload.get("overall_reason"),
        "user_normalized_shape": analysis_payload.get("user_normalized_shape"),
        "reference_normalized_shape": analysis_payload.get("reference_normalized_shape"),
        "criteria": analysis_payload.get("criteria") or {},
        "alignment": bounded_alignment,
        "group_deviations": bounded_groups,
        "representative_frame_pairs": bounded_rep_pairs,
        "feedback": bounded_feedback,
    }


@dataclass(frozen=True)
class SavedAttemptOutcome:
    """Trạng thái lưu lịch sử trả về cho endpoint opt-in."""

    persisted: bool
    attempt_id: int | None
    save_status: SaveStatus
    save_reason: str | None
    saved_at: str | None


class HistoryService:
    """Dịch vụ lưu trữ nguyên tử, tra cứu phân trang và thống kê thực cho lịch sử cục bộ."""

    def __init__(
        self,
        database: Database,
        storage_root: Path,
        *,
        practice_service: PracticeService | None = None,
        alphabet_service: AlphabetService | None = None,
    ) -> None:
        self._database = database
        self._storage_root = storage_root
        self._practice_service = practice_service
        self._alphabet_service = alphabet_service

    def _lookup_request_row(
        self,
        connection: sqlite3.Connection,
        request_id: str,
    ) -> tuple[int, str, str, dict[str, Any]] | None:
        row = connection.execute(
            """
            SELECT a.id, a.kind, a.created_at, ar.details_json
            FROM attempts a
            LEFT JOIN attempt_results ar ON ar.attempt_id = a.id
            WHERE a.request_id = ?
            """,
            (request_id,),
        ).fetchone()
        if row is None:
            return None
        return (
            int(row[0]),
            str(row[1]),
            normalize_utc_timestamp(row[2]),
            _parse_details_json(row[3]),
        )

    def _practice_context_matches(
        self,
        existing_kind: str,
        existing_details: dict[str, Any],
        expected_context: dict[str, Any],
    ) -> bool:
        if existing_kind != "practice":
            return False
        stored_ctx = existing_details.get("context")
        if not isinstance(stored_ctx, dict):
            return False
        return (
            stored_ctx.get("kind") == "practice"
            and stored_ctx.get("clip_id") == expected_context["clip_id"]
            and stored_ctx.get("vocabulary_id") == expected_context["vocabulary_id"]
            and stored_ctx.get("reference_id") == expected_context["reference_id"]
            and stored_ctx.get("mode") == expected_context["mode"]
        )

    def _alphabet_context_matches(
        self,
        existing_kind: str,
        existing_details: dict[str, Any],
        expected_context: dict[str, Any],
    ) -> bool:
        if existing_kind != "recognition":
            return False
        stored_ctx = existing_details.get("context")
        if not isinstance(stored_ctx, dict):
            return False
        if (
            stored_ctx.get("kind") != "recognition"
            or stored_ctx.get("source") != "alphabet_frame"
            or stored_ctx.get("adapter") != expected_context["adapter"]
            or stored_ctx.get("pipeline_version") != expected_context["pipeline_version"]
            or stored_ctx.get("label") != expected_context["label"]
        ):
            return False
        stored_explicit = bool(stored_ctx.get("explicit_frame_id", False))
        incoming_explicit = bool(expected_context.get("explicit_frame_id", False))
        if stored_explicit or incoming_explicit:
            return stored_ctx.get("frame_id") == expected_context["frame_id"]
        return True

    def save_practice_attempt(
        self,
        *,
        request_id: str,
        evaluation: PracticeEvaluationView,
        recognition_payload: dict[str, Any],
        analysis_payload: dict[str, Any],
        visualization_payload: dict[str, Any],
        interpretation_payload: dict[str, Any],
    ) -> SavedAttemptOutcome:
        """Lưu nguyên tử một lượt Practice do server tạo, hỗ trợ idempotent retry và phát hiện xung đột UUID."""
        expected_context = {
            "kind": "practice",
            "clip_id": evaluation.clip_id,
            "vocabulary_id": evaluation.target.vocabulary_id,
            "reference_id": evaluation.target.reference_id,
            "mode": evaluation.recognition.mode,
        }
        now_utc = utc_now_iso()
        media_snapshot = analysis_payload.get("media") if isinstance(analysis_payload, dict) else {}
        details_payload = {
            "schema_version": HISTORY_DETAILS_SCHEMA_VERSION,
            "kind": "practice",
            "source": "practice_evaluate",
            "request_id": request_id,
            "saved_at": now_utc,
            "context": expected_context,
            "target": {
                "vocabulary_id": evaluation.target.vocabulary_id,
                "term": evaluation.target.term,
                "canonical_class": evaluation.target.canonical_class,
                "display_label": evaluation.target.display_label,
                "reference_id": evaluation.target.reference_id,
                "dataset_partition": evaluation.target.dataset_partition,
                "in_scope": evaluation.target.in_scope,
            },
            "recognition": recognition_payload,
            "analysis": _bound_practice_analysis(analysis_payload),
            "media": {
                "clip_id": evaluation.clip_id,
                "reference_id": evaluation.target.reference_id,
                "user_video_source": "browser_local_blob_ephemeral",
                "user_video_persisted": False,
                "user_landmarks_url": (
                    media_snapshot.get("user_landmarks_url")
                    if isinstance(media_snapshot, dict)
                    else None
                ),
                "reference_landmarks_url": (
                    media_snapshot.get("reference_landmarks_url")
                    if isinstance(media_snapshot, dict)
                    else None
                ),
                "reference_video_url": (
                    media_snapshot.get("reference_video_url")
                    if isinstance(media_snapshot, dict)
                    else None
                ),
                "user_has_skeleton": bool(
                    media_snapshot.get("user_has_skeleton", False)
                    if isinstance(media_snapshot, dict)
                    else False
                ),
                "reference_has_skeleton": bool(
                    media_snapshot.get("reference_has_skeleton", False)
                    if isinstance(media_snapshot, dict)
                    else False
                ),
            },
            "visualization": {
                "frame_index_space": visualization_payload.get("frame_index_space"),
                "video_sync_key": visualization_payload.get("video_sync_key"),
                "do_not_index_raw_skeleton_with_normalized_index": True,
                "user_video_source": "browser_local_blob",
                "reference_video_supports_range": bool(
                    visualization_payload.get("reference_video_supports_range", False)
                ),
                "user_normalized_frame_count": visualization_payload.get("user_normalized_frame_count"),
                "reference_normalized_frame_count": visualization_payload.get(
                    "reference_normalized_frame_count"
                ),
                "guidance": visualization_payload.get("guidance"),
            },
            "interpretation": interpretation_payload,
        }
        details_json = json.dumps(details_payload, ensure_ascii=False, separators=(",", ":"))
        clip_landmarks_ref = f"landmarks/{evaluation.clip_id}.json"

        try:
            with self._database.transaction(immediate=True) as connection:
                existing = self._lookup_request_row(connection, request_id)
                if existing is not None:
                    existing_id, existing_kind, existing_created_at, existing_details = existing
                    if self._practice_context_matches(
                        existing_kind,
                        existing_details,
                        expected_context,
                    ):
                        return SavedAttemptOutcome(
                            persisted=True,
                            attempt_id=existing_id,
                            save_status="already_saved",
                            save_reason=None,
                            saved_at=existing_created_at,
                        )
                    raise HistoryError(
                        409,
                        "attempt_id_conflict",
                        "save_attempt_id is already associated with a different saved attempt.",
                    )

                cursor = connection.execute(
                    """
                    INSERT INTO attempts (
                        kind,
                        reference_sample_id,
                        recording_path,
                        landmarks_path,
                        created_at,
                        request_id
                    )
                    VALUES ('practice', ?, NULL, ?, ?, ?)
                    """,
                    (
                        evaluation.target.reference_id,
                        clip_landmarks_ref,
                        now_utc,
                        request_id,
                    ),
                )
                attempt_id = int(cursor.lastrowid)
                connection.execute(
                    """
                    INSERT INTO attempt_results (attempt_id, vocabulary_id, details_json)
                    VALUES (?, ?, ?)
                    """,
                    (
                        attempt_id,
                        evaluation.target.vocabulary_id,
                        details_json,
                    ),
                )
                return SavedAttemptOutcome(
                    persisted=True,
                    attempt_id=attempt_id,
                    save_status="saved",
                    save_reason=None,
                    saved_at=now_utc,
                )
        except HistoryError:
            raise
        except sqlite3.IntegrityError:
            # Kiểm tra khả năng tranh chấp đồng thời trên unique index request_id.
            try:
                with self._database.read_only() as connection:
                    existing = self._lookup_request_row(connection, request_id)
            except (sqlite3.Error, StorageError, OSError):
                existing = None
            if existing is not None:
                existing_id, existing_kind, existing_created_at, existing_details = existing
                if self._practice_context_matches(existing_kind, existing_details, expected_context):
                    return SavedAttemptOutcome(
                        persisted=True,
                        attempt_id=existing_id,
                        save_status="already_saved",
                        save_reason=None,
                        saved_at=existing_created_at,
                    )
                raise HistoryError(
                    409,
                    "attempt_id_conflict",
                    "save_attempt_id is already associated with a different saved attempt.",
                ) from None
            raise HistoryError(
                503,
                "history_persistence_failed",
                "Unable to persist practice attempt atomically.",
            ) from None
        except (sqlite3.Error, StorageError, OSError):
            raise HistoryError(
                503,
                "history_persistence_failed",
                "Unable to persist practice attempt atomically.",
            ) from None

    def save_alphabet_attempt(
        self,
        *,
        request_id: str,
        frame_result: AlphabetFrameResult,
        explicit_frame_id: bool,
        adapter_is_mock: bool = False,
    ) -> SavedAttemptOutcome:
        """Lưu chủ động một lần kết quả nhận diện chữ cái thật hợp lệ (không lưu ảnh/video/landmarks thô)."""
        clf = frame_result.classification

        # Xác định đủ điều kiện lưu: bắt buộc kết quả hợp lệ từ adapter thật, tuyệt đối không lưu mock/no_hand/unavailable.
        not_eligible_reason: str | None = None
        if adapter_is_mock or "mock" in (clf.adapter or "").lower():
            not_eligible_reason = "mock_adapter_not_allowed"
        elif clf.model_status != "ready" or clf.status == "model_unavailable":
            not_eligible_reason = "model_unavailable"
        elif frame_result.detection.status == "no_hand" or clf.status == "no_hand":
            not_eligible_reason = "no_hand"
        elif clf.status != "ok" or not clf.is_valid:
            not_eligible_reason = clf.reason or clf.status
        elif not isinstance(clf.label, str) or clf.label not in TARGET_ALPHABET_LETTER_SET:
            not_eligible_reason = "invalid_label"

        if not_eligible_reason is not None:
            # Chỉ kiểm tra xung đột UUID bằng kết nối chỉ-đọc, không tạo bản ghi mới.
            try:
                with self._database.read_only() as connection:
                    existing = self._lookup_request_row(connection, request_id)
            except (sqlite3.Error, StorageError, OSError):
                raise HistoryError(
                    503,
                    "database_unavailable",
                    "Local history database is unavailable.",
                ) from None
            if existing is not None:
                raise HistoryError(
                    409,
                    "attempt_id_conflict",
                    "save_attempt_id is already associated with a different saved attempt.",
                )
            return SavedAttemptOutcome(
                persisted=False,
                attempt_id=None,
                save_status="not_saved",
                save_reason=not_eligible_reason,
                saved_at=None,
            )

        # Chỉ dùng confidence do classifier trả về (nullable nếu adapter không cung cấp), không dùng hand detector score.
        classifier_confidence = _safe_float(clf.confidence)
        if classifier_confidence is not None and not (0.0 <= classifier_confidence <= 1.0):
            classifier_confidence = None

        expected_context = {
            "kind": "recognition",
            "source": "alphabet_frame",
            "frame_id": frame_result.frame_id,
            "explicit_frame_id": explicit_frame_id,
            "adapter": clf.adapter,
            "pipeline_version": frame_result.pipeline_version,
            "label": clf.label,
        }
        now_utc = utc_now_iso()
        details_payload = {
            "schema_version": HISTORY_DETAILS_SCHEMA_VERSION,
            "kind": "recognition",
            "source": "alphabet_frame",
            "request_id": request_id,
            "saved_at": now_utc,
            "context": expected_context,
            "frame": {
                "frame_id": frame_result.frame_id,
                "input_mirrored": frame_result.input_mirrored,
                "backend_flipped": frame_result.backend_flipped,
                "hand_count": len(frame_result.detection.hands),
            },
            "recognition": {
                "status": "ok",
                "mode": "real",
                "is_mock": False,
                "model_status": "ready",
                "adapter": clf.adapter,
                "pipeline_version": frame_result.pipeline_version,
                "input_spec_status": clf.input_spec_status,
                "label": clf.label,
                "display_label": clf.display_label,
                "confidence": classifier_confidence,
                "is_valid": True,
                "reason": None,
                "notice": clf.notice,
            },
            "media": {
                "image_persisted": False,
                "video_persisted": False,
                "landmarks_persisted": False,
            },
        }
        details_json = json.dumps(details_payload, ensure_ascii=False, separators=(",", ":"))

        try:
            with self._database.transaction(immediate=True) as connection:
                existing = self._lookup_request_row(connection, request_id)
                if existing is not None:
                    existing_id, existing_kind, existing_created_at, existing_details = existing
                    if self._alphabet_context_matches(
                        existing_kind,
                        existing_details,
                        expected_context,
                    ):
                        return SavedAttemptOutcome(
                            persisted=True,
                            attempt_id=existing_id,
                            save_status="already_saved",
                            save_reason=None,
                            saved_at=existing_created_at,
                        )
                    raise HistoryError(
                        409,
                        "attempt_id_conflict",
                        "save_attempt_id is already associated with a different saved attempt.",
                    )

                cursor = connection.execute(
                    """
                    INSERT INTO attempts (
                        kind,
                        reference_sample_id,
                        recording_path,
                        landmarks_path,
                        created_at,
                        request_id
                    )
                    VALUES ('recognition', NULL, NULL, NULL, ?, ?)
                    """,
                    (now_utc, request_id),
                )
                attempt_id = int(cursor.lastrowid)
                connection.execute(
                    """
                    INSERT INTO attempt_results (attempt_id, vocabulary_id, details_json)
                    VALUES (?, NULL, ?)
                    """,
                    (attempt_id, details_json),
                )
                return SavedAttemptOutcome(
                    persisted=True,
                    attempt_id=attempt_id,
                    save_status="saved",
                    save_reason=None,
                    saved_at=now_utc,
                )
        except HistoryError:
            raise
        except sqlite3.IntegrityError:
            try:
                with self._database.read_only() as connection:
                    existing = self._lookup_request_row(connection, request_id)
            except (sqlite3.Error, StorageError, OSError):
                existing = None
            if existing is not None:
                existing_id, existing_kind, existing_created_at, existing_details = existing
                if self._alphabet_context_matches(existing_kind, existing_details, expected_context):
                    return SavedAttemptOutcome(
                        persisted=True,
                        attempt_id=existing_id,
                        save_status="already_saved",
                        save_reason=None,
                        saved_at=existing_created_at,
                    )
                raise HistoryError(
                    409,
                    "attempt_id_conflict",
                    "save_attempt_id is already associated with a different saved attempt.",
                ) from None
            raise HistoryError(
                503,
                "history_persistence_failed",
                "Unable to persist alphabet recognition attempt atomically.",
            ) from None
        except (sqlite3.Error, StorageError, OSError):
            raise HistoryError(
                503,
                "history_persistence_failed",
                "Unable to persist alphabet recognition attempt atomically.",
            ) from None

    def _build_summary_item(self, row: tuple[Any, ...]) -> dict[str, Any]:
        (
            attempt_id,
            kind,
            reference_sample_id,
            created_at,
            request_id,
            vocabulary_id,
            vocab_term,
            details_json,
        ) = row
        details = _parse_details_json(details_json)
        rec = details.get("recognition") if isinstance(details.get("recognition"), dict) else {}
        analysis = details.get("analysis") if isinstance(details.get("analysis"), dict) else {}
        target = details.get("target") if isinstance(details.get("target"), dict) else {}
        frame = details.get("frame") if isinstance(details.get("frame"), dict) else {}
        media = details.get("media") if isinstance(details.get("media"), dict) else {}

        source = str(details.get("source") or ("practice_evaluate" if kind == "practice" else "legacy"))
        is_mock = bool(rec.get("is_mock", False))
        raw_mode = rec.get("mode")
        mode: Literal["real", "mock"] | None = (
            raw_mode if raw_mode in ("real", "mock") else ("mock" if is_mock else ("real" if rec else None))
        )
        predicted_label = rec.get("label") if isinstance(rec.get("label"), str) else None
        predicted_display = (
            str(rec.get("display_label"))
            if isinstance(rec.get("display_label"), str) and rec.get("display_label")
            else (predicted_label or UNKNOWN_DISPLAY_LABEL)
        )
        confidence = None if is_mock else _safe_float(rec.get("confidence"))
        mock_score = _safe_float(rec.get("mock_score")) if is_mock else None
        score_is_synthetic = bool(rec.get("score_is_synthetic", is_mock))
        matches_target = rec.get("matches_target") if isinstance(rec.get("matches_target"), bool) else None

        analysis_status_raw = analysis.get("status") if kind == "practice" else None
        analysis_status = (
            analysis_status_raw if analysis_status_raw in ("ok", "insufficient_data") else None
        )
        overall_score = _safe_float(analysis.get("overall_score")) if kind == "practice" else None
        overall_provisional = (
            bool(analysis.get("provisional", True)) if kind == "practice" and analysis else None
        )

        target_vocab_id = _safe_int(target.get("vocabulary_id"))
        if target_vocab_id is None:
            target_vocab_id = _safe_int(vocabulary_id)
        target_term = (
            str(target.get("term"))
            if isinstance(target.get("term"), str)
            else (str(vocab_term) if isinstance(vocab_term, str) else None)
        )
        target_display = (
            str(target.get("display_label"))
            if isinstance(target.get("display_label"), str)
            else (target_term.replace("_", " ") if target_term else None)
        )
        ref_id = _safe_int(target.get("reference_id"))
        if ref_id is None:
            ref_id = _safe_int(reference_sample_id)

        clip_id = media.get("clip_id") if isinstance(media.get("clip_id"), str) else None
        if clip_id is None and isinstance(details.get("context"), dict):
            ctx_clip = details["context"].get("clip_id")
            if isinstance(ctx_clip, str):
                clip_id = ctx_clip

        frame_id = frame.get("frame_id") if isinstance(frame.get("frame_id"), str) else None
        pipeline_version = (
            analysis.get("pipeline_version")
            if isinstance(analysis.get("pipeline_version"), str)
            else (
                rec.get("pipeline_version")
                if isinstance(rec.get("pipeline_version"), str)
                else None
            )
        )
        config_version = (
            analysis.get("config_version")
            if isinstance(analysis.get("config_version"), str)
            else None
        )

        return {
            "id": int(attempt_id),
            "kind": str(kind),
            "created_at": normalize_utc_timestamp(created_at),
            "request_id": str(request_id) if isinstance(request_id, str) else None,
            "mode": mode,
            "is_mock": is_mock,
            "source": source,
            "target_vocabulary_id": target_vocab_id,
            "target_term": target_term,
            "target_display_label": target_display,
            "reference_id": ref_id,
            "clip_id": clip_id,
            "frame_id": frame_id,
            "recognition_status": (
                str(rec.get("status")) if isinstance(rec.get("status"), str) else None
            ),
            "predicted_label": predicted_label,
            "predicted_display_label": predicted_display,
            "confidence": confidence,
            "mock_score": mock_score,
            "score_is_synthetic": score_is_synthetic,
            "matches_target": matches_target,
            "analysis_status": analysis_status,
            "overall_score": overall_score,
            "overall_score_provisional": overall_provisional,
            "pipeline_version": pipeline_version,
            "config_version": config_version,
        }

    def list_history(
        self,
        *,
        kind: AttemptKind | None = None,
        limit: int = DEFAULT_HISTORY_LIMIT,
        offset: int = 0,
    ) -> dict[str, Any]:
        """Liệt kê lịch sử đã lưu với lọc loại, phân trang giới hạn và sắp xếp ổn định theo thời gian + ID."""
        try:
            with self._database.read_only() as connection:
                if kind is None:
                    total = int(connection.execute("SELECT COUNT(*) FROM attempts").fetchone()[0])
                    rows = connection.execute(
                        """
                        SELECT
                            a.id,
                            a.kind,
                            a.reference_sample_id,
                            a.created_at,
                            a.request_id,
                            ar.vocabulary_id,
                            v.term,
                            ar.details_json
                        FROM attempts a
                        LEFT JOIN attempt_results ar ON ar.attempt_id = a.id
                        LEFT JOIN vocabulary v ON v.id = ar.vocabulary_id
                        ORDER BY replace(a.created_at, ' ', 'T') DESC, a.id DESC
                        LIMIT ? OFFSET ?
                        """,
                        (limit, offset),
                    ).fetchall()
                else:
                    total = int(
                        connection.execute(
                            "SELECT COUNT(*) FROM attempts WHERE kind = ?",
                            (kind,),
                        ).fetchone()[0]
                    )
                    rows = connection.execute(
                        """
                        SELECT
                            a.id,
                            a.kind,
                            a.reference_sample_id,
                            a.created_at,
                            a.request_id,
                            ar.vocabulary_id,
                            v.term,
                            ar.details_json
                        FROM attempts a
                        LEFT JOIN attempt_results ar ON ar.attempt_id = a.id
                        LEFT JOIN vocabulary v ON v.id = ar.vocabulary_id
                        WHERE a.kind = ?
                        ORDER BY replace(a.created_at, ' ', 'T') DESC, a.id DESC
                        LIMIT ? OFFSET ?
                        """,
                        (kind, limit, offset),
                    ).fetchall()
        except (sqlite3.Error, StorageError, OSError):
            raise HistoryError(
                503,
                "database_unavailable",
                "Local history database is unavailable.",
            ) from None

        items = [self._build_summary_item(row) for row in rows]
        return {
            "items": items,
            "total": total,
            "limit": limit,
            "offset": offset,
            "kind": kind,
            "has_more": (offset + len(items)) < total,
            "empty": total == 0,
        }

    def _inspect_clip_landmarks_asset(self, clip_id: str | None) -> dict[str, Any]:
        if not clip_id or not _is_canonical_uuid(clip_id):
            return {
                "available": False,
                "status": "missing",
                "url": None,
                "reason": "Không có mã clip hợp lệ gắn với lượt luyện tập này.",
            }
        rel_ref = f"landmarks/{clip_id}.json"
        try:
            path = resolve_storage_path(self._storage_root, rel_ref)
        except StorageError:
            return {
                "available": False,
                "status": "unavailable",
                "url": None,
                "reason": "Không thể xác minh tài nguyên Landmarks clip trong phạm vi lưu trữ cục bộ.",
            }
        if not path.is_file():
            return {
                "available": False,
                "status": "missing_file",
                "url": None,
                "reason": "Tệp Landmarks của clip người dùng không còn tồn tại trên đĩa.",
            }
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {
                "available": False,
                "status": "incompatible",
                "url": None,
                "reason": "Tệp Landmarks của clip người dùng bị hỏng hoặc không đọc được.",
            }
        if not isinstance(payload, dict) or payload.get("id") != clip_id:
            return {
                "available": False,
                "status": "incompatible",
                "url": None,
                "reason": "Tệp Landmarks không khớp mã clip đã lưu.",
            }
        return {
            "available": True,
            "status": "available",
            "url": f"/api/vision/clips/{clip_id}/landmarks",
            "reason": None,
        }

    def _inspect_reference_assets(
        self,
        connection: sqlite3.Connection,
        reference_id: int | None,
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        if reference_id is None or reference_id < 1:
            missing = {
                "available": False,
                "status": "missing",
                "url": None,
                "reason": "Không có mẫu tham chiếu gắn với lượt này.",
            }
            return missing, dict(missing)

        row = connection.execute(
            "SELECT id, video_path, landmarks_path FROM reference_samples WHERE id = ?",
            (reference_id,),
        ).fetchone()
        if row is None:
            missing_row = {
                "available": False,
                "status": "missing",
                "url": None,
                "reason": "Mẫu tham chiếu không còn tồn tại trong Từ điển cục bộ.",
            }
            return missing_row, dict(missing_row)

        ref_id = int(row[0])
        video_insp = inspect_video_reference(self._storage_root, row[1])
        landmarks_insp = inspect_landmarks_reference(self._storage_root, row[2])

        video_asset = {
            "available": bool(video_insp.available),
            "status": video_insp.status,
            "url": f"/api/dictionary/references/{ref_id}/video" if video_insp.available else None,
            "reason": None if video_insp.available else (video_insp.reason or "Video mẫu không khả dụng."),
        }
        landmarks_asset = {
            "available": bool(landmarks_insp.available),
            "status": landmarks_insp.status,
            "url": (
                f"/api/dictionary/references/{ref_id}/landmarks"
                if landmarks_insp.available
                else None
            ),
            "reason": (
                None
                if landmarks_insp.available
                else (landmarks_insp.reason or "Tệp Landmarks mẫu không khả dụng.")
            ),
        }
        return landmarks_asset, video_asset

    def get_history_detail(self, attempt_id: int) -> dict[str, Any]:
        """Trả chi tiết một lượt lịch sử kèm kiểm tra tính sẵn sàng thực tế của asset (không lộ đường dẫn đĩa)."""
        try:
            with self._database.read_only() as connection:
                row = connection.execute(
                    """
                    SELECT
                        a.id,
                        a.kind,
                        a.reference_sample_id,
                        a.created_at,
                        a.request_id,
                        ar.vocabulary_id,
                        v.term,
                        ar.details_json
                    FROM attempts a
                    LEFT JOIN attempt_results ar ON ar.attempt_id = a.id
                    LEFT JOIN vocabulary v ON v.id = ar.vocabulary_id
                    WHERE a.id = ?
                    """,
                    (attempt_id,),
                ).fetchone()
                if row is None:
                    raise HistoryError(404, "attempt_not_found", "History attempt was not found.")

                summary = self._build_summary_item(row)
                details = _parse_details_json(row[7])
                kind = summary["kind"]

                if kind == "practice":
                    user_landmarks_asset = self._inspect_clip_landmarks_asset(summary["clip_id"])
                    ref_landmarks_asset, ref_video_asset = self._inspect_reference_assets(
                        connection,
                        summary["reference_id"],
                    )
                    media_detail = {
                        "image_persisted": False,
                        "video_persisted": False,
                        "user_video": {
                            "available": False,
                            "status": "unavailable",
                            "url": None,
                            "reason": USER_VIDEO_EPHEMERAL_REASON,
                        },
                        "user_landmarks": user_landmarks_asset,
                        "reference_landmarks": ref_landmarks_asset,
                        "reference_video": ref_video_asset,
                    }
                else:
                    not_stored = {
                        "available": False,
                        "status": "not_stored",
                        "url": None,
                        "reason": "Nhận diện chữ cái không lưu ảnh webcam, video hoặc Landmarks thô.",
                    }
                    media_detail = {
                        "image_persisted": False,
                        "video_persisted": False,
                        "user_video": dict(not_stored),
                        "user_landmarks": dict(not_stored),
                        "reference_landmarks": dict(not_stored),
                        "reference_video": dict(not_stored),
                    }
        except HistoryError:
            raise
        except (sqlite3.Error, StorageError, OSError):
            raise HistoryError(
                503,
                "database_unavailable",
                "Local history database is unavailable.",
            ) from None

        return {
            **summary,
            "target": details.get("target") if isinstance(details.get("target"), dict) else None,
            "frame": details.get("frame") if isinstance(details.get("frame"), dict) else None,
            "recognition": (
                details.get("recognition") if isinstance(details.get("recognition"), dict) else None
            ),
            "analysis": details.get("analysis") if isinstance(details.get("analysis"), dict) else None,
            "visualization": (
                details.get("visualization")
                if isinstance(details.get("visualization"), dict)
                else None
            ),
            "interpretation": (
                details.get("interpretation")
                if isinstance(details.get("interpretation"), dict)
                else None
            ),
            "media": media_detail,
        }

    def get_dashboard_summary(self) -> dict[str, Any]:
        """Tổng hợp số liệu thực tế từ SQLite và trạng thái runtime hiện hữu; tuyệt đối không sinh chỉ số giả."""
        try:
            with self._database.read_only() as connection:
                vocab_count = int(connection.execute("SELECT COUNT(*) FROM vocabulary").fetchone()[0])
                ref_count = int(
                    connection.execute("SELECT COUNT(*) FROM reference_samples").fetchone()[0]
                )
                rows = connection.execute(
                    """
                    SELECT
                        a.id,
                        a.kind,
                        a.reference_sample_id,
                        a.created_at,
                        a.request_id,
                        ar.vocabulary_id,
                        v.term,
                        ar.details_json
                    FROM attempts a
                    LEFT JOIN attempt_results ar ON ar.attempt_id = a.id
                    LEFT JOIN vocabulary v ON v.id = ar.vocabulary_id
                    ORDER BY replace(a.created_at, ' ', 'T') DESC, a.id DESC
                    """
                ).fetchall()
        except (sqlite3.Error, StorageError, OSError):
            raise HistoryError(
                503,
                "database_unavailable",
                "Local database is unavailable for dashboard summary.",
            ) from None

        summaries = [self._build_summary_item(row) for row in rows]

        recognition_attempts = 0
        practice_attempts = 0
        practice_real_mode = 0
        practice_mock_mode = 0
        practice_clf_unavailable = 0
        practice_clf_ok_real = 0
        practice_analysis_ok = 0
        practice_analysis_insufficient = 0
        recognition_real_valid = 0

        all_scores: list[float] = []
        real_mode_scores: list[float] = []
        mock_mode_scores: list[float] = []
        unscored_practice = 0

        latest_recognition: dict[str, Any] | None = None
        latest_practice: dict[str, Any] | None = None

        for item in summaries:
            if item["kind"] == "recognition":
                recognition_attempts += 1
                if latest_recognition is None:
                    latest_recognition = item
                if (
                    not item["is_mock"]
                    and item["recognition_status"] == "ok"
                    and item["predicted_label"] is not None
                ):
                    recognition_real_valid += 1
            elif item["kind"] == "practice":
                practice_attempts += 1
                if latest_practice is None:
                    latest_practice = item
                if item["mode"] == "mock" or item["is_mock"]:
                    practice_mock_mode += 1
                else:
                    practice_real_mode += 1
                    if item["recognition_status"] == "ok":
                        practice_clf_ok_real += 1
                    elif item["recognition_status"] == "unavailable":
                        practice_clf_unavailable += 1

                if item["analysis_status"] == "ok":
                    practice_analysis_ok += 1
                elif item["analysis_status"] == "insufficient_data":
                    practice_analysis_insufficient += 1

                score = item["overall_score"]
                if score is not None:
                    all_scores.append(score)
                    if item["mode"] == "mock" or item["is_mock"]:
                        mock_mode_scores.append(score)
                    else:
                        real_mode_scores.append(score)
                else:
                    unscored_practice += 1

        mean_overall = round(sum(all_scores) / len(all_scores), 2) if all_scores else None
        mean_real_mode = (
            round(sum(real_mode_scores) / len(real_mode_scores), 2) if real_mode_scores else None
        )
        mean_mock_mode = (
            round(sum(mock_mode_scores) / len(mock_mode_scores), 2) if mock_mode_scores else None
        )

        # Đọc năng lực runtime thực tế từ PracticeService và AlphabetService (chỉ-đọc, không giả dữ liệu).
        practice_ready_vocab = 0
        practice_ready_refs = 0
        vocab_real_available = False
        vocab_mock_available = True
        if self._practice_service is not None:
            try:
                cfg_view = self._practice_service.get_config()
                practice_ready_vocab = cfg_view.runtime.practice_ready_vocabulary_count
                practice_ready_refs = cfg_view.runtime.practice_ready_reference_count
                rec_modes = cfg_view.recognition_service.mode_status()
                vocab_real_available = bool(rec_modes.get("real", {}).get("available", False))
                vocab_mock_available = bool(rec_modes.get("mock", {}).get("available", False))
            except PracticeError:
                pass

        alphabet_model_available = False
        alphabet_adapter = "alphabet-classifier-unconfigured"
        alphabet_guides_available = 0
        hand_detector_available = False
        if self._alphabet_service is not None:
            alpha_cfg = self._alphabet_service.get_config_payload()
            model_info = alpha_cfg.get("model", {})
            guides_info = alpha_cfg.get("guides", {})
            detector_info = alpha_cfg.get("detector", {})
            if isinstance(model_info, dict):
                alphabet_model_available = bool(model_info.get("available", False))
                alphabet_adapter = str(model_info.get("adapter") or alphabet_adapter)
            if isinstance(guides_info, dict):
                alphabet_guides_available = int(guides_info.get("available_count", 0))
            if isinstance(detector_info, dict):
                hand_detector_available = detector_info.get("status") == "ready"

        notices: list[str] = []
        if len(summaries) == 0:
            notices.append(
                "Chưa có lượt nhận diện hoặc luyện tập nào được lưu trong lịch sử cục bộ."
            )
        if vocab_count == 0 or ref_count == 0:
            notices.append(
                "Từ điển runtime hiện chưa có từ vựng/mẫu tham chiếu thực tế; con số 15 từ vựng và 23 chữ cái chỉ là phạm vi mục tiêu, không phải dữ liệu đã nạp."
            )
        if not alphabet_model_available:
            notices.append(
                "Model phân loại chữ cái Alphabet thật chưa được bàn giao; tính năng lưu lịch sử nhận diện chữ cái chỉ khả dụng khi có kết quả hợp lệ từ model thật."
            )
        if not vocab_real_available:
            notices.append(
                "Model phân loại từ vựng Vocabulary thật chưa được bàn giao; các lượt Practice ở Real Mode ghi nhận classifier unavailable và tách biệt với điểm tương đồng provisional."
            )

        return {
            "generated_at": utc_now_iso(),
            "has_history": len(summaries) > 0,
            "counts": {
                "total_attempts": len(summaries),
                "recognition_attempts": recognition_attempts,
                "practice_attempts": practice_attempts,
                "practice_real_mode_attempts": practice_real_mode,
                "practice_mock_mode_attempts": practice_mock_mode,
                "practice_classifier_unavailable_attempts": practice_clf_unavailable,
                "practice_classifier_ok_real_attempts": practice_clf_ok_real,
                "practice_analysis_ok_attempts": practice_analysis_ok,
                "practice_analysis_insufficient_data_attempts": practice_analysis_insufficient,
                "recognition_real_valid_attempts": recognition_real_valid,
            },
            "practice_similarity": {
                "provisional": True,
                "calibration_status": "uncalibrated_provisional",
                "config_version": ANALYSIS_CONFIG_VERSION,
                "scored_attempt_count": len(all_scores),
                "unscored_attempt_count": unscored_practice,
                "mean_overall_score": mean_overall,
                "latest_overall_score": (
                    latest_practice["overall_score"] if latest_practice is not None else None
                ),
                "real_mode_scored_attempt_count": len(real_mode_scores),
                "real_mode_mean_overall_score": mean_real_mode,
                "mock_mode_scored_attempt_count": len(mock_mode_scores),
                "mock_mode_mean_overall_score": mean_mock_mode,
                "is_accuracy_metric": False,
                "notice": PRACTICE_SIMILARITY_SUMMARY_NOTICE,
            },
            "runtime_inventory": {
                "dictionary_vocabulary_count": vocab_count,
                "dictionary_reference_count": ref_count,
                "practice_ready_vocabulary_count": practice_ready_vocab,
                "practice_ready_reference_count": practice_ready_refs,
                "alphabet_guides_available_count": alphabet_guides_available,
                "vocabulary_scope_target_count": len(TARGET_VOCABULARY_CLASSES),
                "alphabet_scope_target_count": len(TARGET_ALPHABET_LETTERS),
                "scope_counts_are_not_runtime_data": True,
            },
            "models": {
                "alphabet_model_available": alphabet_model_available,
                "alphabet_adapter": alphabet_adapter,
                "vocabulary_real_model_available": vocab_real_available,
                "vocabulary_mock_mode_available": vocab_mock_available,
                "hand_detector_available": hand_detector_available,
            },
            "latest_attempt": summaries[0] if summaries else None,
            "latest_recognition_attempt": latest_recognition,
            "latest_practice_attempt": latest_practice,
            "recent_attempts": summaries[:RECENT_DASHBOARD_LIMIT],
            "notices": notices,
        }
