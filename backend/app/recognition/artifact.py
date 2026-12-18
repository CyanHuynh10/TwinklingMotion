import json
from dataclasses import dataclass
from math import isfinite
from pathlib import Path
from typing import Any
from uuid import UUID

from ..core.storage import StorageError
from ..vision.clip import artifact_path
from .config import RecognitionConfig
from .errors import RecognitionError


@dataclass(frozen=True)
class RecognitionInput:
    """Dữ liệu đầu vào bất biến đã xác thực từ artifact Phase 04 để truyền vào Model Adapter."""

    clip_id: str
    pipeline_version: str
    point_order: tuple[str, ...]
    normalized_shape: tuple[int, int, int]
    normalized_points: tuple[tuple[tuple[float, ...] | None, ...], ...]
    normalized_mask: tuple[tuple[bool, ...], ...]
    raw_frame_count: int
    valid_hand_frames: int


def _reject_non_finite(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant: {token}")


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _is_finite_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and isfinite(value)


def _validate_raw_frames(raw: Any, point_count: int) -> int:
    if not isinstance(raw, list) or len(raw) < 2:
        raise RecognitionError(422, "invalid_artifact", "Artifact raw frames are missing or incomplete.")

    previous_ts: float | None = None
    for frame in raw:
        if not isinstance(frame, dict):
            raise RecognitionError(422, "invalid_artifact", "Artifact raw frame entry is invalid.")
        timestamp = frame.get("timestamp_ms")
        if not _is_finite_number(timestamp) or timestamp < 0:
            raise RecognitionError(422, "invalid_artifact", "Artifact raw frame timestamp is invalid.")
        if previous_ts is not None and timestamp < previous_ts:
            raise RecognitionError(422, "invalid_artifact", "Artifact raw timestamps are not monotonic.")
        previous_ts = float(timestamp)

        points = frame.get("points")
        mask = frame.get("mask")
        if (
            not isinstance(points, list)
            or not isinstance(mask, list)
            or len(points) != point_count
            or len(mask) != point_count
        ):
            raise RecognitionError(422, "invalid_artifact", "Artifact raw points or mask shape is invalid.")

        for point, present in zip(points, mask, strict=True):
            if not isinstance(present, bool):
                raise RecognitionError(422, "invalid_artifact", "Artifact raw mask must contain booleans.")
            if present:
                if not isinstance(point, dict):
                    raise RecognitionError(422, "invalid_artifact", "Artifact raw point entry is invalid.")
                for axis in ("x", "y", "z"):
                    if not _is_finite_number(point.get(axis)):
                        raise RecognitionError(
                            422, "invalid_artifact", "Artifact raw landmark contains non-finite coordinates."
                        )
                for optional_field in ("visibility", "presence"):
                    optional_value = point.get(optional_field)
                    if optional_value is not None and not _is_finite_number(optional_value):
                        raise RecognitionError(
                            422, "invalid_artifact", "Artifact raw landmark metadata is non-finite."
                        )
            elif point is not None:
                raise RecognitionError(422, "invalid_artifact", "Artifact raw mask does not match points.")

    return len(raw)


def _validate_normalized(
    normalized: Any,
    point_order: tuple[str, ...],
    top_status: str,
    config: RecognitionConfig,
) -> tuple[
    tuple[int, int, int],
    tuple[tuple[tuple[float, ...] | None, ...], ...],
    tuple[tuple[bool, ...], ...],
    int,
]:
    if not isinstance(normalized, dict):
        raise RecognitionError(422, "invalid_artifact", "Artifact normalized section is missing.")

    norm_status = normalized.get("status")
    if norm_status not in ("ok", "insufficient_data"):
        raise RecognitionError(422, "invalid_artifact", "Artifact normalized status is invalid.")
    if norm_status != top_status:
        raise RecognitionError(422, "invalid_artifact", "Artifact status does not match normalized status.")

    shape = normalized.get("shape")
    if not isinstance(shape, list) or len(shape) != 3 or not all(_is_int(dim) for dim in shape):
        raise RecognitionError(422, "invalid_artifact", "Artifact normalized shape is invalid.")

    # Không khóa cứng [32, 50, 2]; chỉ kiểm tra nhất quán động với point_order và cấu hình adapter.
    time_steps, point_count, dims = shape
    if time_steps < 2 or point_count != len(point_order) or dims != config.expected_coordinate_dims:
        raise RecognitionError(
            422,
            "invalid_artifact",
            "Artifact normalized shape is incompatible with point_order or adapter dimensions.",
        )

    timestamps = normalized.get("timestamps_ms")
    if not isinstance(timestamps, list) or len(timestamps) != time_steps:
        raise RecognitionError(422, "invalid_artifact", "Artifact normalized timestamps are invalid.")
    previous_ts: float | None = None
    for ts in timestamps:
        if not _is_finite_number(ts) or ts < 0:
            raise RecognitionError(422, "invalid_artifact", "Artifact normalized timestamp is non-finite.")
        if previous_ts is not None and ts < previous_ts:
            raise RecognitionError(422, "invalid_artifact", "Artifact normalized timestamps are not monotonic.")
        previous_ts = float(ts)

    points = normalized.get("points")
    mask = normalized.get("mask")
    if (
        not isinstance(points, list)
        or not isinstance(mask, list)
        or len(points) != time_steps
        or len(mask) != time_steps
    ):
        raise RecognitionError(422, "invalid_artifact", "Artifact normalized points or mask length mismatch.")

    validated_points: list[tuple[tuple[float, ...] | None, ...]] = []
    validated_mask: list[tuple[bool, ...]] = []
    for frame_points, frame_mask in zip(points, mask, strict=True):
        if (
            not isinstance(frame_points, list)
            or not isinstance(frame_mask, list)
            or len(frame_points) != point_count
            or len(frame_mask) != point_count
        ):
            raise RecognitionError(422, "invalid_artifact", "Artifact normalized frame row shape mismatch.")
        row_points: list[tuple[float, ...] | None] = []
        row_mask: list[bool] = []
        for coords, present in zip(frame_points, frame_mask, strict=True):
            if not isinstance(present, bool):
                raise RecognitionError(422, "invalid_artifact", "Artifact normalized mask must contain booleans.")
            if present:
                if (
                    not isinstance(coords, list)
                    or len(coords) != dims
                    or not all(_is_finite_number(value) for value in coords)
                ):
                    raise RecognitionError(
                        422, "invalid_artifact", "Artifact normalized coordinates are invalid or non-finite."
                    )
                row_points.append(tuple(float(value) for value in coords))
            else:
                if coords is not None:
                    raise RecognitionError(
                        422, "invalid_artifact", "Artifact normalized mask does not match point nullability."
                    )
                row_points.append(None)
            row_mask.append(present)
        validated_points.append(tuple(row_points))
        validated_mask.append(tuple(row_mask))

    if norm_status == "insufficient_data":
        raise RecognitionError(
            422,
            "insufficient_data",
            "Clip does not contain sufficient normalized hand landmarks for recognition.",
        )

    hand_indices = tuple(
        index
        for index, name in enumerate(point_order)
        if name.startswith("left_hand.") or name.startswith("right_hand.")
    )
    checked_indices = hand_indices if hand_indices else tuple(range(point_count))
    valid_hand_frames = sum(
        1 for row_mask in validated_mask if any(row_mask[index] for index in checked_indices)
    )
    if valid_hand_frames < config.min_valid_hand_frames:
        raise RecognitionError(
            422,
            "insufficient_data",
            "Clip does not contain enough valid hand frames for recognition.",
        )

    return (
        (time_steps, point_count, dims),
        tuple(validated_points),
        tuple(validated_mask),
        valid_hand_frames,
    )


def load_clip_artifact(
    storage_root: Path,
    clip_id: str,
    config: RecognitionConfig,
) -> RecognitionInput:
    """Đọc và xác thực artifact JSON của clip từ storage an toàn, tuyệt đối không sửa dữ liệu gốc."""
    if not isinstance(clip_id, str):
        raise RecognitionError(422, "invalid_clip_id", "Clip ID must be a valid UUID.")
    try:
        parsed_uuid = UUID(clip_id)
    except ValueError:
        raise RecognitionError(422, "invalid_clip_id", "Clip ID must be a valid UUID.") from None
    canonical_id = str(parsed_uuid)
    if clip_id.lower() != canonical_id:
        raise RecognitionError(422, "invalid_clip_id", "Clip ID must be a canonical UUID.")

    try:
        path = artifact_path(storage_root, canonical_id)
        exists = path.is_file()
    except (OSError, StorageError):
        raise RecognitionError(503, "storage_unavailable", "Local landmark storage is unavailable.") from None

    if not exists:
        raise RecognitionError(404, "clip_not_found", "No landmark artifact exists for this clip.")

    try:
        raw_text = path.read_text(encoding="utf-8")
    except OSError:
        raise RecognitionError(503, "storage_unavailable", "Unable to read the local landmark artifact.") from None
    except UnicodeDecodeError:
        raise RecognitionError(422, "invalid_artifact", "Landmark artifact is not valid UTF-8 JSON.") from None

    try:
        payload = json.loads(raw_text, parse_constant=_reject_non_finite)
    except (json.JSONDecodeError, ValueError):
        raise RecognitionError(422, "invalid_artifact", "Landmark artifact is corrupted or contains non-finite values.") from None

    if not isinstance(payload, dict):
        raise RecognitionError(422, "invalid_artifact", "Landmark artifact root must be a JSON object.")

    artifact_id = payload.get("id")
    if not isinstance(artifact_id, str) or artifact_id.lower() != canonical_id:
        raise RecognitionError(422, "invalid_artifact", "Landmark artifact ID does not match requested clip_id.")

    pipeline_version = payload.get("pipeline_version")
    if not isinstance(pipeline_version, str) or not pipeline_version.strip():
        raise RecognitionError(422, "invalid_artifact", "Landmark artifact pipeline_version is missing.")
    if pipeline_version not in config.supported_pipeline_versions:
        raise RecognitionError(
            422,
            "incompatible_pipeline_version",
            f"Unsupported artifact pipeline_version '{pipeline_version}'.",
        )

    top_status = payload.get("status")
    if top_status not in ("ok", "insufficient_data"):
        raise RecognitionError(422, "invalid_artifact", "Landmark artifact status is invalid.")

    raw_point_order = payload.get("point_order")
    if (
        not isinstance(raw_point_order, list)
        or not raw_point_order
        or any(not isinstance(name, str) or not name.strip() for name in raw_point_order)
        or len(set(raw_point_order)) != len(raw_point_order)
    ):
        raise RecognitionError(422, "invalid_artifact", "Landmark artifact point_order is invalid.")
    point_order = tuple(raw_point_order)

    raw_frame_count = _validate_raw_frames(payload.get("raw"), len(point_order))
    normalized_shape, normalized_points, normalized_mask, valid_hand_frames = _validate_normalized(
        payload.get("normalized"),
        point_order,
        top_status,
        config,
    )

    return RecognitionInput(
        clip_id=canonical_id,
        pipeline_version=pipeline_version,
        point_order=point_order,
        normalized_shape=normalized_shape,
        normalized_points=normalized_points,
        normalized_mask=normalized_mask,
        raw_frame_count=raw_frame_count,
        valid_hand_frames=valid_hand_frames,
    )
