import threading
from abc import ABC, abstractmethod
from dataclasses import dataclass
from math import isfinite
from pathlib import Path, PurePosixPath
from time import perf_counter
from typing import Literal

from ..core.storage import StorageError, resolve_storage_path
from .config import AlphabetConfig
from .constants import HAND_LANDMARK_NAMES, HAND_SKELETON_EDGES
from .errors import AlphabetError

HandednessLabel = Literal["left", "right", "unknown"]
DetectorRunStatus = Literal["hand_detected", "no_hand"]
DetectorReadyStatus = Literal["ready", "unavailable"]


@dataclass(frozen=True)
class HandLandmarkPoint:
    """Một điểm mốc bàn tay chuẩn hóa trong hệ tọa độ ảnh đầu vào."""

    index: int
    name: str
    x: float
    y: float
    z: float
    in_bounds: bool


@dataclass(frozen=True)
class DetectedHand:
    """Bàn tay được trích xuất bởi detector (lớp hiển thị Skeleton, không khóa thứ tự classifier)."""

    hand_index: int
    handedness: HandednessLabel
    handedness_score: float | None
    landmarks: tuple[HandLandmarkPoint | None, ...]
    skeleton_edges: tuple[tuple[int, int], ...]


@dataclass(frozen=True)
class HandDetectionOutput:
    """Kết quả thô từ detector bàn tay trên một khung ảnh RGB đơn lẻ."""

    detector_backend: str
    mediapipe_version: str | None
    status: DetectorRunStatus
    hands: tuple[DetectedHand, ...]
    processing_time_ms: float


@dataclass(frozen=True)
class DetectorAvailability:
    """Trạng thái sẵn sàng của detector bàn tay cục bộ."""

    status: DetectorReadyStatus
    backend: str
    mediapipe_version: str | None
    running_mode: str
    max_num_hands: int
    model_reference: str
    model_available: bool
    reason: str | None


class AlphabetHandDetector(ABC):
    """Giao diện detector bàn tay độc lập cho luồng Alphabet theo từng frame."""

    @abstractmethod
    def availability(self) -> DetectorAvailability:
        """Kiểm tra trạng thái sẵn sàng của detector và asset cục bộ."""

    @abstractmethod
    def detect(self, rgb_image) -> HandDetectionOutput:
        """Trích xuất Landmarks bàn tay từ mảng ảnh RGB (H, W, 3) uint8."""

    def close(self) -> None:
        """Giải phóng tài nguyên native của detector nếu có."""


def _resolve_model_asset(storage_root: Path, reference: str) -> Path:
    """Xác thực đường dẫn tệp detector nằm trong storage_root và không chuyển hướng symlink."""
    resolved = resolve_storage_path(storage_root, reference)
    expected = storage_root.absolute() / Path(*PurePosixPath(reference).parts)
    if resolved != expected:
        raise StorageError("Alphabet detector asset reference must not redirect.")
    return resolved


def _parse_landmark(index: int, raw_point) -> HandLandmarkPoint | None:
    x = getattr(raw_point, "x", None)
    y = getattr(raw_point, "y", None)
    z = getattr(raw_point, "z", None)
    if not all(isinstance(value, (int, float)) and isfinite(value) for value in (x, y, z)):
        return None
    fx = float(x)
    fy = float(y)
    fz = float(z)
    return HandLandmarkPoint(
        index=index,
        name=HAND_LANDMARK_NAMES[index],
        x=round(fx, 6),
        y=round(fy, 6),
        z=round(fz, 6),
        in_bounds=(0.0 <= fx <= 1.0 and 0.0 <= fy <= 1.0),
    )


def _parse_handedness(categories) -> tuple[HandednessLabel, float | None]:
    if not categories:
        return "unknown", None
    first = categories[0]
    raw_name = (getattr(first, "category_name", None) or "").strip().lower()
    side: HandednessLabel = raw_name if raw_name in {"left", "right"} else "unknown"
    raw_score = getattr(first, "score", None)
    if isinstance(raw_score, (int, float)) and isfinite(raw_score) and 0.0 <= raw_score <= 1.0:
        return side, round(float(raw_score), 4)
    return side, None


class MediaPipeHandDetector(AlphabetHandDetector):
    """Detector bàn tay thực dùng MediaPipe Tasks HandLandmarker ở chế độ IMAGE cho từng frame."""

    backend_name = "mediapipe_hand_landmarker"
    running_mode_name = "IMAGE"

    def __init__(self, storage_root: Path, config: AlphabetConfig) -> None:
        self._storage_root = storage_root
        self._config = config
        self._lock = threading.Lock()
        self._mp = None
        self._landmarker = None
        self._loaded_model_path: Path | None = None

    def _import_mediapipe(self):
        try:
            import mediapipe as mp
        except (ImportError, OSError):
            return None
        return mp

    def _safe_model_path(self) -> tuple[Path | None, str | None]:
        try:
            path = _resolve_model_asset(self._storage_root, self._config.hand_model_reference)
        except StorageError:
            return None, "invalid_model_asset_reference"
        if not path.is_file():
            return None, "hand_detector_asset_missing"
        return path, None

    def availability(self) -> DetectorAvailability:
        mp = self._import_mediapipe()
        mp_version = getattr(mp, "__version__", None) if mp is not None else None
        path, path_error = self._safe_model_path()
        if mp is None:
            return DetectorAvailability(
                status="unavailable",
                backend=self.backend_name,
                mediapipe_version=None,
                running_mode=self.running_mode_name,
                max_num_hands=self._config.max_num_hands,
                model_reference=self._config.hand_model_reference,
                model_available=path is not None,
                reason="mediapipe_runtime_unavailable",
            )
        if path is None:
            return DetectorAvailability(
                status="unavailable",
                backend=self.backend_name,
                mediapipe_version=mp_version,
                running_mode=self.running_mode_name,
                max_num_hands=self._config.max_num_hands,
                model_reference=self._config.hand_model_reference,
                model_available=False,
                reason=path_error or "hand_detector_asset_missing",
            )
        return DetectorAvailability(
            status="ready",
            backend=self.backend_name,
            mediapipe_version=mp_version,
            running_mode=self.running_mode_name,
            max_num_hands=self._config.max_num_hands,
            model_reference=self._config.hand_model_reference,
            model_available=True,
            reason=None,
        )

    def _ensure_landmarker_locked(self):
        path, path_error = self._safe_model_path()
        if path is None:
            self._close_locked()
            message = (
                "Local MediaPipe hand detector asset is missing."
                if path_error == "hand_detector_asset_missing"
                else "Configured MediaPipe hand detector asset reference is invalid."
            )
            raise AlphabetError(503, "detector_unavailable", message)

        mp = self._import_mediapipe()
        if mp is None:
            self._close_locked()
            raise AlphabetError(503, "detector_unavailable", "Unable to load the MediaPipe runtime.")

        if self._landmarker is not None and self._loaded_model_path == path:
            return mp, self._landmarker

        self._close_locked()
        vision = mp.tasks.vision
        try:
            options = vision.HandLandmarkerOptions(
                base_options=mp.tasks.BaseOptions(model_asset_path=str(path)),
                running_mode=vision.RunningMode.IMAGE,
                num_hands=self._config.max_num_hands,
                min_hand_detection_confidence=self._config.min_hand_detection_confidence,
                min_hand_presence_confidence=self._config.min_hand_presence_confidence,
            )
            self._landmarker = vision.HandLandmarker.create_from_options(options)
            self._mp = mp
            self._loaded_model_path = path
        except (ValueError, RuntimeError, OSError) as error:
            self._close_locked()
            raise AlphabetError(
                503,
                "detector_unavailable",
                "Unable to initialize the local MediaPipe HandLandmarker task.",
            ) from error
        return mp, self._landmarker

    def detect(self, rgb_image) -> HandDetectionOutput:
        started = perf_counter()
        with self._lock:
            mp, landmarker = self._ensure_landmarker_locked()
            try:
                mp_image = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb_image)
                result = landmarker.detect(mp_image)
            except (ValueError, RuntimeError, OSError) as error:
                raise AlphabetError(
                    503,
                    "detector_failed",
                    "MediaPipe HandLandmarker failed to process the image frame.",
                ) from error
            mp_version = getattr(mp, "__version__", None)

        raw_hands = list(getattr(result, "hand_landmarks", None) or ())
        raw_handedness = list(getattr(result, "handedness", None) or ())

        detected_hands: list[DetectedHand] = []
        for idx, raw_landmarks in enumerate(raw_hands):
            if len(raw_landmarks) != len(HAND_LANDMARK_NAMES):
                continue
            parsed_points = tuple(
                _parse_landmark(point_index, raw_point)
                for point_index, raw_point in enumerate(raw_landmarks)
            )
            if not any(point is not None for point in parsed_points):
                continue
            edges = tuple(
                (start, end)
                for start, end in HAND_SKELETON_EDGES
                if parsed_points[start] is not None and parsed_points[end] is not None
            )
            categories = raw_handedness[idx] if idx < len(raw_handedness) else ()
            handedness, handedness_score = _parse_handedness(categories)
            detected_hands.append(
                DetectedHand(
                    hand_index=len(detected_hands),
                    handedness=handedness,
                    handedness_score=handedness_score,
                    landmarks=parsed_points,
                    skeleton_edges=edges,
                )
            )

        elapsed_ms = round((perf_counter() - started) * 1000.0, 2)
        status: DetectorRunStatus = "hand_detected" if detected_hands else "no_hand"
        return HandDetectionOutput(
            detector_backend=self.backend_name,
            mediapipe_version=mp_version,
            status=status,
            hands=tuple(detected_hands),
            processing_time_ms=elapsed_ms,
        )

    def _close_locked(self) -> None:
        if self._landmarker is not None:
            try:
                self._landmarker.close()
            except Exception:
                pass
        self._landmarker = None
        self._loaded_model_path = None

    def close(self) -> None:
        with self._lock:
            self._close_locked()
