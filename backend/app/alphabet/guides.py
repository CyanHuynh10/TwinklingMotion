import json
from dataclasses import dataclass
from math import isfinite
from pathlib import Path, PurePosixPath
from typing import Literal

from ..core.storage import StorageError, resolve_storage_path
from .config import AlphabetConfig
from .constants import (
    HAND_LANDMARK_NAMES,
    HAND_SKELETON_EDGES,
    TARGET_ALPHABET_LETTER_SET,
    TARGET_ALPHABET_LETTERS,
)
from .errors import AlphabetError

GuideAvailabilityStatus = Literal["available", "unavailable"]
GuideSummaryStatus = Literal["ready", "partial", "unavailable"]


@dataclass(frozen=True)
class GuideLandmarkPoint:
    """Một điểm mốc chuẩn hóa trong mẫu hướng dẫn Skeleton đã được phê duyệt."""

    index: int
    name: str
    x: float
    y: float
    z: float


@dataclass(frozen=True)
class AlphabetGuideSkeleton:
    """Dữ liệu Skeleton hướng dẫn hợp lệ cho một chữ cái."""

    handedness: str
    landmarks: tuple[GuideLandmarkPoint, ...]
    skeleton_edges: tuple[tuple[int, int], ...]
    note: str | None


@dataclass(frozen=True)
class AlphabetGuideRecord:
    """Kết quả tra cứu hướng dẫn Skeleton cho một chữ cái mục tiêu."""

    letter: str
    supported_target: bool
    status: GuideAvailabilityStatus
    available: bool
    source: str | None
    specification_version: str | None
    skeleton: AlphabetGuideSkeleton | None
    reason: str | None
    message: str


@dataclass(frozen=True)
class AlphabetGuideOverview:
    """Tổng quan trạng thái nguồn hướng dẫn cho toàn bộ 23 chữ cái mục tiêu."""

    status: GuideSummaryStatus
    total_target_letters: int
    available_count: int
    available_letters: tuple[str, ...]
    source: str | None
    specification_version: str | None
    reason: str | None


def normalize_target_letter(raw_letter: str) -> str:
    """Chuẩn hóa và xác thực chữ cái yêu cầu thuộc đúng 23 chữ cái mục tiêu."""
    if not isinstance(raw_letter, str):
        raise AlphabetError(404, "unsupported_alphabet_letter", "Unsupported alphabet letter.")
    normalized = raw_letter.strip().upper()
    if normalized not in TARGET_ALPHABET_LETTER_SET:
        raise AlphabetError(
            404,
            "unsupported_alphabet_letter",
            "Letter is outside the 23 supported static VSL alphabet targets.",
        )
    return normalized


def _resolve_manifest_path(storage_root: Path, reference: str) -> Path:
    resolved = resolve_storage_path(storage_root, reference)
    expected = storage_root.absolute() / Path(*PurePosixPath(reference).parts)
    if resolved != expected:
        raise StorageError("Alphabet guides manifest reference must not redirect.")
    return resolved


def _parse_guide_skeleton(raw_entry: object) -> AlphabetGuideSkeleton | None:
    if not isinstance(raw_entry, dict):
        return None
    raw_landmarks = raw_entry.get("landmarks")
    if not isinstance(raw_landmarks, list) or len(raw_landmarks) != len(HAND_LANDMARK_NAMES):
        return None

    parsed_points: list[GuideLandmarkPoint] = []
    for index, item in enumerate(raw_landmarks):
        if not isinstance(item, dict):
            return None
        x = item.get("x")
        y = item.get("y")
        z = item.get("z", 0.0)
        if not all(
            isinstance(value, (int, float)) and not isinstance(value, bool) and isfinite(value)
            for value in (x, y, z)
        ):
            return None
        fx, fy, fz = float(x), float(y), float(z)
        if not (0.0 <= fx <= 1.0 and 0.0 <= fy <= 1.0):
            return None
        parsed_points.append(
            GuideLandmarkPoint(
                index=index,
                name=HAND_LANDMARK_NAMES[index],
                x=round(fx, 6),
                y=round(fy, 6),
                z=round(fz, 6),
            )
        )

    raw_edges = raw_entry.get("edges")
    if raw_edges is None:
        edges = HAND_SKELETON_EDGES
    else:
        if not isinstance(raw_edges, list) or not raw_edges:
            return None
        validated_edges: list[tuple[int, int]] = []
        for pair in raw_edges:
            if (
                not isinstance(pair, list)
                or len(pair) != 2
                or not all(isinstance(v, int) and not isinstance(v, bool) for v in pair)
                or not (0 <= pair[0] < len(HAND_LANDMARK_NAMES) and 0 <= pair[1] < len(HAND_LANDMARK_NAMES))
                or pair[0] == pair[1]
            ):
                return None
            validated_edges.append((pair[0], pair[1]))
        edges = tuple(validated_edges)

    raw_handedness = raw_entry.get("handedness", "unknown")
    handedness = raw_handedness if raw_handedness in {"left", "right", "either", "unknown"} else "unknown"
    raw_note = raw_entry.get("note")
    note = raw_note.strip() if isinstance(raw_note, str) and raw_note.strip() else None

    return AlphabetGuideSkeleton(
        handedness=handedness,
        landmarks=tuple(parsed_points),
        skeleton_edges=edges,
        note=note,
    )


class AlphabetGuideRepository:
    """Kho chỉ-đọc tra cứu hướng dẫn Skeleton cho 23 chữ cái; không sinh mẫu giả và không nhận dữ liệu người dùng."""

    def __init__(self, storage_root: Path, config: AlphabetConfig) -> None:
        self._storage_root = storage_root
        self._config = config

    def _load_approved_manifest(
        self,
    ) -> tuple[dict[str, AlphabetGuideSkeleton], str | None, str | None, str | None]:
        try:
            manifest_path = _resolve_manifest_path(
                self._storage_root,
                self._config.guides_manifest_reference,
            )
        except StorageError:
            return {}, None, None, "invalid_guide_manifest_reference"

        if not manifest_path.is_file():
            return {}, None, None, "guide_not_handed_off"

        try:
            raw = json.loads(manifest_path.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError):
            return {}, None, None, "guide_manifest_invalid"

        # Chỉ chấp nhận manifest có nguồn chính thức được phê duyệt và đặc tả rõ ràng.
        if (
            not isinstance(raw, dict)
            or raw.get("source_approved") is not True
            or not isinstance(raw.get("source"), str)
            or not raw["source"].strip()
            or not isinstance(raw.get("specification_version"), str)
            or not raw["specification_version"].strip()
            or not isinstance(raw.get("guides"), dict)
        ):
            return {}, None, None, "guide_manifest_unapproved_or_invalid"

        source = raw["source"].strip()
        spec_version = raw["specification_version"].strip()
        valid_guides: dict[str, AlphabetGuideSkeleton] = {}
        for key, entry in raw["guides"].items():
            if not isinstance(key, str):
                continue
            normalized_key = key.strip().upper()
            if normalized_key not in TARGET_ALPHABET_LETTER_SET:
                continue
            parsed = _parse_guide_skeleton(entry)
            if parsed is not None:
                valid_guides[normalized_key] = parsed

        if not valid_guides:
            return {}, source, spec_version, "guide_manifest_empty"

        return valid_guides, source, spec_version, None

    def overview(self) -> AlphabetGuideOverview:
        guides, source, spec_version, reason = self._load_approved_manifest()
        available_letters = tuple(letter for letter in TARGET_ALPHABET_LETTERS if letter in guides)
        count = len(available_letters)
        total = len(TARGET_ALPHABET_LETTERS)
        if count == 0:
            status: GuideSummaryStatus = "unavailable"
        elif count == total:
            status = "ready"
        else:
            status = "partial"
        return AlphabetGuideOverview(
            status=status,
            total_target_letters=total,
            available_count=count,
            available_letters=available_letters,
            source=source if count > 0 else None,
            specification_version=spec_version if count > 0 else None,
            reason=None if count == total else (reason or "partial_guides_available"),
        )

    def list_guides(self) -> tuple[AlphabetGuideOverview, tuple[AlphabetGuideRecord, ...]]:
        guides, source, spec_version, manifest_reason = self._load_approved_manifest()
        records = tuple(
            self._build_record(letter, guides.get(letter), source, spec_version, manifest_reason)
            for letter in TARGET_ALPHABET_LETTERS
        )
        return self.overview(), records

    def get_guide(self, raw_letter: str) -> AlphabetGuideRecord:
        letter = normalize_target_letter(raw_letter)
        guides, source, spec_version, manifest_reason = self._load_approved_manifest()
        return self._build_record(letter, guides.get(letter), source, spec_version, manifest_reason)

    def _build_record(
        self,
        letter: str,
        skeleton: AlphabetGuideSkeleton | None,
        source: str | None,
        spec_version: str | None,
        manifest_reason: str | None,
    ) -> AlphabetGuideRecord:
        if skeleton is not None:
            return AlphabetGuideRecord(
                letter=letter,
                supported_target=True,
                status="available",
                available=True,
                source=source,
                specification_version=spec_version,
                skeleton=skeleton,
                reason=None,
                message=f"Đã nạp Skeleton hướng dẫn hợp lệ cho chữ {letter}.",
            )
        reason = manifest_reason or "guide_not_handed_off"
        return AlphabetGuideRecord(
            letter=letter,
            supported_target=True,
            status="unavailable",
            available=False,
            source=None,
            specification_version=None,
            skeleton=None,
            reason=reason,
            message=f"Chưa có dữ liệu Skeleton hướng dẫn chính thức cho chữ {letter}.",
        )
