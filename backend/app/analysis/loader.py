import json
import sqlite3
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal
from uuid import UUID

import numpy as np

from ..core.storage import StorageError
from ..database.sqlite import Database
from ..dictionary.assets import (
    MAX_LANDMARKS_JSON_BYTES,
    inspect_landmarks_reference,
    inspect_video_reference,
    validate_reference_landmarks_payload,
)
from ..vision.clip import artifact_path
from .config import AnalysisConfig
from .errors import AnalysisError


@dataclass(frozen=True)
class MotionSequence:
    """Chuỗi Landmarks đã xác thực và chuyển sang mảng bất biến để đối chiếu."""

    source_kind: Literal["clip", "reference"]
    pipeline_version: str
    artifact_status: str
    point_order: tuple[str, ...]
    normalized_shape: tuple[int, int, int]
    timestamps_ms: tuple[float, ...]
    points: np.ndarray
    mask: np.ndarray
    has_skeleton: bool


@dataclass(frozen=True)
class LoadedReference:
    """Thông tin mẫu từ điển và chuỗi Landmarks đã xác thực (không lộ đường dẫn cục bộ)."""

    reference_id: int
    vocabulary_id: int
    vocabulary_term: str
    has_video: bool
    sequence: MotionSequence


def _reject_non_finite(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant: {token}")


def _payload_to_sequence(
    payload: dict[str, Any],
    source_kind: Literal["clip", "reference"],
    pipeline_version: str,
    artifact_status: str,
    has_skeleton: bool,
    normalized_shape: tuple[int, int, int],
    config: AnalysisConfig,
) -> MotionSequence:
    if artifact_status == "insufficient_data":
        code = "clip_insufficient_data" if source_kind == "clip" else "reference_insufficient_data"
        label = "Clip" if source_kind == "clip" else "Reference sample"
        raise AnalysisError(
            422,
            code,
            f"{label} artifact status is 'insufficient_data' and cannot be compared.",
        )

    time_steps, point_count, dims = normalized_shape
    if time_steps < config.min_valid_frames:
        code = "clip_insufficient_data" if source_kind == "clip" else "reference_insufficient_data"
        raise AnalysisError(
            422,
            code,
            f"Normalized sequence requires at least {config.min_valid_frames} frames.",
        )
    if point_count > config.max_point_count:
        raise AnalysisError(
            422,
            "sequence_limit_exceeded",
            f"Artifact landmark count ({point_count}) exceeds the limit ({config.max_point_count}).",
        )
    if time_steps > config.max_frames_per_sequence:
        raise AnalysisError(
            422,
            "sequence_limit_exceeded",
            f"Artifact frame count ({time_steps}) exceeds the limit ({config.max_frames_per_sequence}).",
        )

    point_order = tuple(payload["point_order"])
    normalized = payload["normalized"]
    timestamps_ms = tuple(float(ts) for ts in normalized["timestamps_ms"])

    # Đặt tọa độ bị mask là NaN trong mảng nội bộ để tuyệt đối không bao giờ vô tình tính điểm thiếu như [0, 0].
    points_array = np.full((time_steps, point_count, dims), np.nan, dtype=np.float64)
    mask_array = np.zeros((time_steps, point_count), dtype=bool)
    for t_idx, (row_pts, row_mask) in enumerate(zip(normalized["points"], normalized["mask"], strict=True)):
        for p_idx, (coords, present) in enumerate(zip(row_pts, row_mask, strict=True)):
            if present:
                points_array[t_idx, p_idx] = coords
                mask_array[t_idx, p_idx] = True

    points_array.setflags(write=False)
    mask_array.setflags(write=False)

    return MotionSequence(
        source_kind=source_kind,
        pipeline_version=pipeline_version,
        artifact_status=artifact_status,
        point_order=point_order,
        normalized_shape=normalized_shape,
        timestamps_ms=timestamps_ms,
        points=points_array,
        mask=mask_array,
        has_skeleton=has_skeleton,
    )


def load_clip_sequence(
    storage_root: Path,
    clip_id: str,
    config: AnalysisConfig,
) -> tuple[str, MotionSequence]:
    """Đọc và xác thực chỉ-đọc artifact của clip người dùng theo UUID chuẩn."""
    if not isinstance(clip_id, str):
        raise AnalysisError(422, "invalid_clip_id", "Clip ID must be a valid UUID.")
    try:
        parsed_uuid = UUID(clip_id)
    except ValueError:
        raise AnalysisError(422, "invalid_clip_id", "Clip ID must be a valid UUID.") from None
    canonical_id = str(parsed_uuid)
    if clip_id.lower() != canonical_id:
        raise AnalysisError(422, "invalid_clip_id", "Clip ID must be a canonical UUID.")

    try:
        path = artifact_path(storage_root, canonical_id)
        exists = path.is_file()
    except (OSError, StorageError):
        raise AnalysisError(503, "storage_unavailable", "Local landmark storage is unavailable.") from None

    if not exists:
        raise AnalysisError(404, "clip_not_found", "No landmark artifact exists for this clip.")

    try:
        size_bytes = path.stat().st_size
        if size_bytes <= 0 or size_bytes > MAX_LANDMARKS_JSON_BYTES:
            raise AnalysisError(
                422,
                "invalid_clip_artifact",
                "Clip landmark artifact is empty or exceeds the maximum supported size.",
            )
        raw_text = path.read_text(encoding="utf-8")
    except AnalysisError:
        raise
    except UnicodeDecodeError:
        raise AnalysisError(422, "invalid_clip_artifact", "Clip landmark artifact is not valid UTF-8 JSON.") from None
    except OSError:
        raise AnalysisError(503, "storage_unavailable", "Unable to read the local clip landmark artifact.") from None

    try:
        payload = json.loads(raw_text, parse_constant=_reject_non_finite)
    except (json.JSONDecodeError, ValueError):
        raise AnalysisError(
            422,
            "invalid_clip_artifact",
            "Clip landmark artifact is corrupted or contains non-finite values.",
        ) from None

    if not isinstance(payload, dict):
        raise AnalysisError(422, "invalid_clip_artifact", "Clip landmark artifact root must be a JSON object.")

    artifact_id = payload.get("id")
    if not isinstance(artifact_id, str) or artifact_id.lower() != canonical_id:
        raise AnalysisError(422, "invalid_clip_artifact", "Clip artifact ID does not match requested clip_id.")

    try:
        (
            pipeline_version,
            artifact_status,
            has_skeleton,
            _point_count,
            _frame_count,
            normalized_shape,
        ) = validate_reference_landmarks_payload(payload)
    except ValueError as error:
        raise AnalysisError(422, "invalid_clip_artifact", f"Clip landmark artifact is invalid: {error}") from None

    sequence = _payload_to_sequence(
        payload,
        "clip",
        pipeline_version,
        artifact_status,
        has_skeleton,
        normalized_shape,
        config,
    )
    return canonical_id, sequence


def load_reference_sequence(
    database: Database,
    storage_root: Path,
    reference_id: int,
    config: AnalysisConfig,
) -> LoadedReference:
    """Tra cứu chỉ-đọc SQLite theo reference_id và tải an toàn artifact Landmarks mẫu tham chiếu."""
    if not isinstance(reference_id, int) or isinstance(reference_id, bool) or reference_id < 1:
        raise AnalysisError(422, "invalid_reference_id", "Reference ID must be a positive integer.")

    try:
        with database.read_only() as connection:
            row = connection.execute(
                """
                SELECT r.id, r.vocabulary_id, v.term, r.video_path, r.landmarks_path
                FROM reference_samples AS r
                JOIN vocabulary AS v ON v.id = r.vocabulary_id
                WHERE r.id = ?
                """,
                (reference_id,),
            ).fetchone()
    except (sqlite3.Error, StorageError, OSError):
        raise AnalysisError(503, "database_unavailable", "Local dictionary database is unavailable.") from None

    if row is None:
        raise AnalysisError(404, "reference_not_found", "Reference sample was not found.")

    rec_id = int(row[0])
    vocab_id = int(row[1])
    vocab_term = str(row[2])
    video_path = row[3]
    landmarks_path = row[4]

    inspection = inspect_landmarks_reference(storage_root, landmarks_path, include_payload=True)
    if not inspection.available or inspection.payload is None or inspection.normalized_shape is None:
        status_map = {
            "missing": (404, "reference_landmarks_not_configured"),
            "missing_file": (404, "reference_landmarks_file_missing"),
            "invalid_reference": (422, "invalid_reference_path"),
            "incompatible": (422, "invalid_reference_artifact"),
            "unavailable": (503, "storage_unavailable"),
        }
        http_status, error_code = status_map.get(inspection.status, (503, "storage_unavailable"))
        raise AnalysisError(
            http_status,
            error_code,
            inspection.reason or "Reference landmarks artifact is unavailable.",
        )

    sequence = _payload_to_sequence(
        inspection.payload,
        "reference",
        inspection.pipeline_version or "",
        inspection.artifact_status or "",
        inspection.has_skeleton,
        inspection.normalized_shape,
        config,
    )
    video_inspection = inspect_video_reference(storage_root, video_path)

    return LoadedReference(
        reference_id=rec_id,
        vocabulary_id=vocab_id,
        vocabulary_term=vocab_term,
        has_video=video_inspection.available,
        sequence=sequence,
    )


def validate_sequence_compatibility(
    clip_sequence: MotionSequence,
    reference_sequence: MotionSequence,
    config: AnalysisConfig,
) -> None:
    """Kiểm tra chặt chẽ tương thích đặc tả giữa clip và mẫu tham chiếu; không ép khớp pipeline lệch."""
    if clip_sequence.pipeline_version != reference_sequence.pipeline_version:
        raise AnalysisError(
            422,
            "incompatible_pipeline_version",
            (
                f"Clip pipeline_version '{clip_sequence.pipeline_version}' does not match "
                f"reference pipeline_version '{reference_sequence.pipeline_version}'."
            ),
        )

    if (
        config.supported_pipeline_versions
        and clip_sequence.pipeline_version not in config.supported_pipeline_versions
    ):
        raise AnalysisError(
            422,
            "incompatible_pipeline_version",
            f"Unsupported pipeline_version '{clip_sequence.pipeline_version}' for motion analysis.",
        )

    if clip_sequence.point_order != reference_sequence.point_order:
        raise AnalysisError(
            422,
            "incompatible_point_order",
            "Clip and reference landmark point_order do not match; automatic reordering or hand swapping is forbidden.",
        )

    clip_dims = clip_sequence.normalized_shape[2]
    ref_dims = reference_sequence.normalized_shape[2]
    if clip_dims != ref_dims or clip_dims < 2:
        raise AnalysisError(
            422,
            "incompatible_coordinate_dims",
            f"Clip coordinate dimensions ({clip_dims}) do not match reference dimensions ({ref_dims}).",
        )

    t_u = clip_sequence.normalized_shape[0]
    t_r = reference_sequence.normalized_shape[0]
    if t_u * t_r > config.max_dtw_cells:
        raise AnalysisError(
            422,
            "sequence_limit_exceeded",
            f"DTW alignment matrix size ({t_u}x{t_r}) exceeds the configured limit ({config.max_dtw_cells}).",
        )
