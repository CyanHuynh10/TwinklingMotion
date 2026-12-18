import json
import re
from dataclasses import dataclass
from math import isfinite
from pathlib import Path
from time import monotonic
from typing import Any

from ..core.storage import StorageError
from ..vision.clip import video_format
from ..vision.errors import VisionError
from .errors import DictionaryError
from .storage import resolve_reference_path

MAX_LANDMARKS_JSON_BYTES = 64 * 1024 * 1024
VIDEO_MIME_BY_CONTAINER = {
    "mp4": "video/mp4",
    "webm": "video/webm",
}
RANGE_HEADER_PATTERN = re.compile(r"^bytes=(\d*)-(\d*)$")


@dataclass(frozen=True)
class VideoInspection:
    configured: bool
    available: bool
    status: str  # available | missing | missing_file | invalid_reference | incompatible | unavailable
    mime_type: str | None
    size_bytes: int | None
    reason: str | None
    resolved_path: Path | None = None


@dataclass(frozen=True)
class LandmarksInspection:
    configured: bool
    available: bool
    status: str  # available | missing | missing_file | invalid_reference | incompatible | unavailable
    pipeline_version: str | None
    artifact_status: str | None
    has_skeleton: bool
    point_count: int | None
    frame_count: int | None
    normalized_shape: tuple[int, int, int] | None
    reason: str | None
    payload: dict[str, Any] | None = None


def _reject_non_finite(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant: {token}")


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _is_finite_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and isfinite(value)


def ensure_storage_root(storage_root: Path) -> Path:
    root = storage_root.absolute()
    try:
        if root.resolve() != root:
            raise DictionaryError(503, "storage_unavailable", "Local storage root is unavailable.")
    except (OSError, RuntimeError):
        raise DictionaryError(503, "storage_unavailable", "Local storage root is unavailable.") from None
    return root


def _validate_raw_frames(raw: Any, point_count: int) -> int:
    if not isinstance(raw, list) or not raw:
        raise ValueError("Reference landmarks raw frames must be a non-empty list when present.")

    previous_ts: float | None = None
    for frame in raw:
        if not isinstance(frame, dict):
            raise ValueError("Reference landmarks raw frame entry is invalid.")
        timestamp = frame.get("timestamp_ms")
        if not _is_finite_number(timestamp) or timestamp < 0:
            raise ValueError("Reference landmarks raw frame timestamp is invalid.")
        if previous_ts is not None and timestamp < previous_ts:
            raise ValueError("Reference landmarks raw timestamps are not monotonic.")
        previous_ts = float(timestamp)

        points = frame.get("points")
        mask = frame.get("mask")
        if (
            not isinstance(points, list)
            or not isinstance(mask, list)
            or len(points) != point_count
            or len(mask) != point_count
        ):
            raise ValueError("Reference landmarks raw points or mask shape is invalid.")

        for point, present in zip(points, mask, strict=True):
            if not isinstance(present, bool):
                raise ValueError("Reference landmarks raw mask must contain booleans.")
            if present:
                if not isinstance(point, dict):
                    raise ValueError("Reference landmarks raw point entry is invalid.")
                for axis in ("x", "y", "z"):
                    if not _is_finite_number(point.get(axis)):
                        raise ValueError("Reference landmarks raw point coordinates must be finite.")
                for optional_field in ("visibility", "presence"):
                    optional_value = point.get(optional_field)
                    if optional_value is not None and not _is_finite_number(optional_value):
                        raise ValueError("Reference landmarks raw point metadata must be finite.")
            elif point is not None:
                raise ValueError("Reference landmarks raw mask does not match point nullability.")
    return len(raw)


def _validate_normalized(
    normalized: Any,
    point_count: int,
    top_status: str,
) -> tuple[int, int, int]:
    if not isinstance(normalized, dict):
        raise ValueError("Reference landmarks artifact is missing the normalized section.")

    norm_status = normalized.get("status")
    if norm_status not in ("ok", "insufficient_data"):
        raise ValueError("Reference landmarks normalized status is invalid.")
    if norm_status != top_status:
        raise ValueError("Reference landmarks status does not match normalized status.")

    shape = normalized.get("shape")
    if not isinstance(shape, list) or len(shape) != 3 or not all(_is_int(dim) for dim in shape):
        raise ValueError("Reference landmarks normalized shape is invalid.")
    time_steps, shape_points, dims = shape
    if time_steps < 1 or shape_points != point_count or dims < 2:
        raise ValueError("Reference landmarks normalized shape does not match point_order.")

    timestamps = normalized.get("timestamps_ms")
    if not isinstance(timestamps, list) or len(timestamps) != time_steps:
        raise ValueError("Reference landmarks normalized timestamps are invalid.")
    previous_ts: float | None = None
    for ts in timestamps:
        if not _is_finite_number(ts) or ts < 0:
            raise ValueError("Reference landmarks normalized timestamp is invalid.")
        if previous_ts is not None and ts < previous_ts:
            raise ValueError("Reference landmarks normalized timestamps are not monotonic.")
        previous_ts = float(ts)

    points = normalized.get("points")
    mask = normalized.get("mask")
    if (
        not isinstance(points, list)
        or not isinstance(mask, list)
        or len(points) != time_steps
        or len(mask) != time_steps
    ):
        raise ValueError("Reference landmarks normalized points or mask length mismatch.")

    for row_points, row_mask in zip(points, mask, strict=True):
        if (
            not isinstance(row_points, list)
            or not isinstance(row_mask, list)
            or len(row_points) != shape_points
            or len(row_mask) != shape_points
        ):
            raise ValueError("Reference landmarks normalized row shape mismatch.")
        for coords, present in zip(row_points, row_mask, strict=True):
            if not isinstance(present, bool):
                raise ValueError("Reference landmarks normalized mask must contain booleans.")
            if present:
                if (
                    not isinstance(coords, list)
                    or len(coords) != dims
                    or not all(_is_finite_number(value) for value in coords)
                ):
                    raise ValueError("Reference landmarks normalized coordinates are invalid.")
            elif coords is not None:
                raise ValueError("Reference landmarks normalized mask does not match nullability.")

    return (time_steps, shape_points, dims)


def _validate_skeleton(skeleton: Any, point_count: int) -> int:
    if not isinstance(skeleton, list):
        raise ValueError("Reference landmarks skeleton section must be a list when present.")

    previous_ts: float | None = None
    for frame in skeleton:
        if not isinstance(frame, dict):
            raise ValueError("Reference landmarks skeleton frame entry is invalid.")
        timestamp = frame.get("timestamp_ms")
        if not _is_finite_number(timestamp) or timestamp < 0:
            raise ValueError("Reference landmarks skeleton timestamp is invalid.")
        if previous_ts is not None and timestamp < previous_ts:
            raise ValueError("Reference landmarks skeleton timestamps are not monotonic.")
        previous_ts = float(timestamp)

        points_px = frame.get("points_px")
        if not isinstance(points_px, list) or len(points_px) != point_count:
            raise ValueError("Reference landmarks skeleton points_px length does not match point_order.")
        for coords in points_px:
            if coords is None:
                continue
            if (
                not isinstance(coords, list)
                or len(coords) != 2
                or not all(_is_finite_number(value) for value in coords)
            ):
                raise ValueError("Reference landmarks skeleton pixel coordinates are invalid.")

        edges = frame.get("edges")
        if not isinstance(edges, list):
            raise ValueError("Reference landmarks skeleton edges must be a list.")
        for edge in edges:
            if (
                not isinstance(edge, list)
                or len(edge) != 2
                or not _is_int(edge[0])
                or not _is_int(edge[1])
                or not (0 <= edge[0] < point_count and 0 <= edge[1] < point_count)
            ):
                raise ValueError("Reference landmarks skeleton edge index is out of range.")
    return len(skeleton)


def validate_reference_landmarks_payload(payload: Any) -> tuple[str, str, bool, int, int | None, tuple[int, int, int]]:
    """Xác thực cấu trúc artifact Landmarks tham chiếu mà không khóa cứng 50 điểm hay pipeline_version."""
    if not isinstance(payload, dict):
        raise ValueError("Reference landmarks artifact root must be a JSON object.")

    pipeline_version = payload.get("pipeline_version")
    if not isinstance(pipeline_version, str) or not pipeline_version.strip():
        raise ValueError("Reference landmarks artifact pipeline_version is missing.")

    artifact_status = payload.get("status")
    if artifact_status not in ("ok", "insufficient_data"):
        raise ValueError("Reference landmarks artifact status is invalid.")

    raw_point_order = payload.get("point_order")
    if (
        not isinstance(raw_point_order, list)
        or not raw_point_order
        or any(not isinstance(name, str) or not name.strip() for name in raw_point_order)
        or len(set(raw_point_order)) != len(raw_point_order)
    ):
        raise ValueError("Reference landmarks artifact point_order is invalid.")
    point_count = len(raw_point_order)

    normalized_shape = _validate_normalized(payload.get("normalized"), point_count, artifact_status)

    raw_frame_count: int | None = None
    if payload.get("raw") is not None:
        raw_frame_count = _validate_raw_frames(payload["raw"], point_count)

    skeleton_count = 0
    if payload.get("skeleton") is not None:
        skeleton_count = _validate_skeleton(payload["skeleton"], point_count)

    video_frame_count: int | None = None
    video_section = payload.get("video")
    if video_section is not None:
        if not isinstance(video_section, dict):
            raise ValueError("Reference landmarks video metadata must be an object when present.")
        width = video_section.get("width")
        height = video_section.get("height")
        if not _is_finite_number(width) or width <= 0 or not _is_finite_number(height) or height <= 0:
            raise ValueError("Reference landmarks video dimensions are invalid.")
        fc = video_section.get("frame_count")
        if fc is not None:
            if not _is_int(fc) or fc < 1:
                raise ValueError("Reference landmarks video frame_count is invalid.")
            video_frame_count = fc

    frame_count = video_frame_count or (skeleton_count if skeleton_count > 0 else raw_frame_count) or normalized_shape[0]
    return (
        pipeline_version,
        artifact_status,
        skeleton_count > 0,
        point_count,
        frame_count,
        normalized_shape,
    )


def inspect_video_reference(storage_root: Path, video_path: str | None) -> VideoInspection:
    """Kiểm tra trạng thái khả dụng của tệp video tham chiếu mà không sửa file và không lộ đường dẫn."""
    if video_path is None:
        return VideoInspection(
            configured=False,
            available=False,
            status="missing",
            mime_type=None,
            size_bytes=None,
            reason="No reference video is configured for this sample.",
        )

    try:
        ensure_storage_root(storage_root)
    except DictionaryError:
        return VideoInspection(
            configured=True,
            available=False,
            status="unavailable",
            mime_type=None,
            size_bytes=None,
            reason="Local reference storage is unavailable.",
        )

    try:
        resolved = resolve_reference_path(storage_root, video_path)
    except StorageError:
        return VideoInspection(
            configured=True,
            available=False,
            status="invalid_reference",
            mime_type=None,
            size_bytes=None,
            reason="Reference video path is invalid or outside the allowed reference storage boundary.",
        )

    try:
        if not resolved.is_file():
            return VideoInspection(
                configured=True,
                available=False,
                status="missing_file",
                mime_type=None,
                size_bytes=None,
                reason="Reference video file is missing from local storage.",
            )
        size_bytes = resolved.stat().st_size
        container = video_format(resolved, monotonic() + 5.0)
    except VisionError as error:
        return VideoInspection(
            configured=True,
            available=False,
            status="incompatible",
            mime_type=None,
            size_bytes=None,
            reason=f"Reference video is unreadable or unsupported ({error.code}).",
        )
    except OSError:
        return VideoInspection(
            configured=True,
            available=False,
            status="unavailable",
            mime_type=None,
            size_bytes=None,
            reason="Unable to access the local reference video file.",
        )

    mime_type = VIDEO_MIME_BY_CONTAINER.get(container)
    if not mime_type or size_bytes <= 0:
        return VideoInspection(
            configured=True,
            available=False,
            status="incompatible",
            mime_type=None,
            size_bytes=None,
            reason="Reference video container is not supported.",
        )

    return VideoInspection(
        configured=True,
        available=True,
        status="available",
        mime_type=mime_type,
        size_bytes=size_bytes,
        reason=None,
        resolved_path=resolved,
    )


def inspect_landmarks_reference(
    storage_root: Path,
    landmarks_path: str | None,
    *,
    include_payload: bool = False,
) -> LandmarksInspection:
    """Đọc và xác thực chỉ-đọc artifact JSON Landmarks tham chiếu, không sửa/ghi đè artifact gốc."""
    if landmarks_path is None:
        return LandmarksInspection(
            configured=False,
            available=False,
            status="missing",
            pipeline_version=None,
            artifact_status=None,
            has_skeleton=False,
            point_count=None,
            frame_count=None,
            normalized_shape=None,
            reason="No reference landmarks artifact is configured for this sample.",
        )

    try:
        ensure_storage_root(storage_root)
    except DictionaryError:
        return LandmarksInspection(
            configured=True,
            available=False,
            status="unavailable",
            pipeline_version=None,
            artifact_status=None,
            has_skeleton=False,
            point_count=None,
            frame_count=None,
            normalized_shape=None,
            reason="Local reference storage is unavailable.",
        )

    try:
        resolved = resolve_reference_path(storage_root, landmarks_path)
    except StorageError:
        return LandmarksInspection(
            configured=True,
            available=False,
            status="invalid_reference",
            pipeline_version=None,
            artifact_status=None,
            has_skeleton=False,
            point_count=None,
            frame_count=None,
            normalized_shape=None,
            reason="Reference landmarks path is invalid or outside the allowed reference storage boundary.",
        )

    try:
        if not resolved.is_file():
            return LandmarksInspection(
                configured=True,
                available=False,
                status="missing_file",
                pipeline_version=None,
                artifact_status=None,
                has_skeleton=False,
                point_count=None,
                frame_count=None,
                normalized_shape=None,
                reason="Reference landmarks artifact file is missing from local storage.",
            )
        size_bytes = resolved.stat().st_size
        if size_bytes <= 0 or size_bytes > MAX_LANDMARKS_JSON_BYTES:
            return LandmarksInspection(
                configured=True,
                available=False,
                status="incompatible",
                pipeline_version=None,
                artifact_status=None,
                has_skeleton=False,
                point_count=None,
                frame_count=None,
                normalized_shape=None,
                reason="Reference landmarks artifact is empty or exceeds the maximum supported size.",
            )
        raw_text = resolved.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        return LandmarksInspection(
            configured=True,
            available=False,
            status="incompatible",
            pipeline_version=None,
            artifact_status=None,
            has_skeleton=False,
            point_count=None,
            frame_count=None,
            normalized_shape=None,
            reason="Reference landmarks artifact is not valid UTF-8 JSON.",
        )
    except OSError:
        return LandmarksInspection(
            configured=True,
            available=False,
            status="unavailable",
            pipeline_version=None,
            artifact_status=None,
            has_skeleton=False,
            point_count=None,
            frame_count=None,
            normalized_shape=None,
            reason="Unable to read the local reference landmarks artifact.",
        )

    try:
        payload = json.loads(raw_text, parse_constant=_reject_non_finite)
        (
            pipeline_version,
            artifact_status,
            has_skeleton,
            point_count,
            frame_count,
            normalized_shape,
        ) = validate_reference_landmarks_payload(payload)
    except (json.JSONDecodeError, ValueError) as error:
        return LandmarksInspection(
            configured=True,
            available=False,
            status="incompatible",
            pipeline_version=None,
            artifact_status=None,
            has_skeleton=False,
            point_count=None,
            frame_count=None,
            normalized_shape=None,
            reason=f"Reference landmarks artifact is incompatible or unreadable: {error}",
        )

    return LandmarksInspection(
        configured=True,
        available=True,
        status="available",
        pipeline_version=pipeline_version,
        artifact_status=artifact_status,
        has_skeleton=has_skeleton,
        point_count=point_count,
        frame_count=frame_count,
        normalized_shape=normalized_shape,
        reason=None,
        payload=payload if include_payload else None,
    )


def parse_byte_range(range_header: str, total_size: int) -> tuple[int, int]:
    """Phân tích một HTTP Byte Range đơn lẻ (bytes=start-end, bytes=start-, bytes=-suffix)."""
    if total_size <= 0:
        raise DictionaryError(
            416,
            "invalid_range",
            "Requested byte range cannot be satisfied.",
            headers={"Content-Range": f"bytes */{total_size}"},
        )

    match = RANGE_HEADER_PATTERN.match(range_header.strip())
    if not match:
        raise DictionaryError(
            416,
            "invalid_range",
            "Only a single valid byte range is supported.",
            headers={"Content-Range": f"bytes */{total_size}"},
        )

    start_text, end_text = match.groups()
    if not start_text and not end_text:
        raise DictionaryError(
            416,
            "invalid_range",
            "Byte range must specify a start or suffix length.",
            headers={"Content-Range": f"bytes */{total_size}"},
        )

    if not start_text:
        suffix = int(end_text)
        if suffix <= 0:
            raise DictionaryError(
                416,
                "invalid_range",
                "Suffix byte range must be positive.",
                headers={"Content-Range": f"bytes */{total_size}"},
            )
        start = max(0, total_size - suffix)
        end = total_size - 1
        return start, end

    start = int(start_text)
    if start >= total_size:
        raise DictionaryError(
            416,
            "invalid_range",
            "Requested byte range start is past the end of the video.",
            headers={"Content-Range": f"bytes */{total_size}"},
        )

    end = int(end_text) if end_text else total_size - 1
    if end < start:
        raise DictionaryError(
            416,
            "invalid_range",
            "Requested byte range end precedes start.",
            headers={"Content-Range": f"bytes */{total_size}"},
        )

    return start, min(end, total_size - 1)
