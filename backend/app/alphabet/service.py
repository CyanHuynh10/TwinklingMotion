from dataclasses import dataclass
from pathlib import Path

from .adapter import (
    AlphabetClassificationResult,
    AlphabetClassifierAdapter,
    AlphabetClassifierInput,
    UnconfiguredAlphabetAdapter,
    sanitize_classification_result,
)
from .config import AlphabetConfig
from .constants import (
    ALPHABET_PIPELINE_VERSION,
    EXCLUDED_ALPHABET_SCOPE,
    HAND_LANDMARK_NAMES,
    HAND_SKELETON_EDGES,
    SUPPORTED_IMAGE_MEDIA_TYPES,
    TARGET_ALPHABET_LETTERS,
    UNKNOWN_DISPLAY_LABEL,
)
from .detector import AlphabetHandDetector, HandDetectionOutput, MediaPipeHandDetector
from .errors import AlphabetError
from .guides import AlphabetGuideOverview, AlphabetGuideRecord, AlphabetGuideRepository

JPEG_SIGNATURE = b"\xff\xd8\xff"
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


@dataclass(frozen=True)
class DecodedImageFrame:
    """Ảnh RGB đã giải mã trong RAM từ JPEG/PNG hợp lệ."""

    rgb: object
    width: int
    height: int
    media_type: str
    byte_size: int


@dataclass(frozen=True)
class AlphabetFrameResult:
    """Kết quả tổng hợp cho một frame webcam gửi tới POST /api/alphabet/frame."""

    frame_id: str
    pipeline_version: str
    persisted: bool
    width: int
    height: int
    media_type: str
    byte_size: int
    input_mirrored: bool
    backend_flipped: bool
    coordinate_space: str
    detection: HandDetectionOutput
    classification: AlphabetClassificationResult


def decode_frame_image(payload: bytes, media_type: str, config: AlphabetConfig) -> DecodedImageFrame:
    """Xác thực chữ ký nhị phân và giải mã ảnh JPEG/PNG trong RAM, không ghi ra đĩa."""
    if media_type not in SUPPORTED_IMAGE_MEDIA_TYPES:
        raise AlphabetError(415, "unsupported_media_type", "Send raw JPEG or PNG image bytes.")
    if not payload:
        raise AlphabetError(400, "empty_frame", "Image frame body must not be empty.")
    if len(payload) > config.max_bytes:
        raise AlphabetError(413, "frame_size_limit", "Image frame exceeds the configured byte limit.")

    if media_type == "image/jpeg" and not payload.startswith(JPEG_SIGNATURE):
        raise AlphabetError(422, "invalid_image_signature", "Payload does not match JPEG header signature.")
    if media_type == "image/png" and not payload.startswith(PNG_SIGNATURE):
        raise AlphabetError(422, "invalid_image_signature", "Payload does not match PNG header signature.")

    try:
        import cv2
        import numpy as np
    except (ImportError, OSError) as error:
        raise AlphabetError(503, "image_decoder_unavailable", "OpenCV image decoder is unavailable.") from error

    buffer = np.frombuffer(payload, dtype=np.uint8)
    decoded_bgr = cv2.imdecode(buffer, cv2.IMREAD_COLOR)
    if decoded_bgr is None or decoded_bgr.ndim != 3 or decoded_bgr.shape[2] != 3:
        raise AlphabetError(422, "invalid_image_data", "Unable to decode a valid RGB image from payload.")

    height, width = int(decoded_bgr.shape[0]), int(decoded_bgr.shape[1])
    if (
        width < config.min_width
        or height < config.min_height
        or width > config.max_width
        or height > config.max_height
    ):
        raise AlphabetError(
            422,
            "invalid_image_dimensions",
            (
                f"Image dimensions ({width}x{height}) must be within "
                f"{config.min_width}x{config.min_height}..{config.max_width}x{config.max_height}."
            ),
        )

    rgb = np.ascontiguousarray(cv2.cvtColor(decoded_bgr, cv2.COLOR_BGR2RGB))
    return DecodedImageFrame(
        rgb=rgb,
        width=width,
        height=height,
        media_type=media_type,
        byte_size=len(payload),
    )


class AlphabetService:
    """Điều phối cấu hình, trích xuất Landmarks bàn tay, phân loại độc lập và tra cứu guide Alphabet."""

    def __init__(
        self,
        storage_root: Path,
        config: AlphabetConfig,
        detector: AlphabetHandDetector | None = None,
        adapter: AlphabetClassifierAdapter | None = None,
        guides: AlphabetGuideRepository | None = None,
    ) -> None:
        self._storage_root = storage_root
        self._config = config
        self._detector = detector or MediaPipeHandDetector(storage_root, config)
        self._adapter = adapter or UnconfiguredAlphabetAdapter()
        self._guides = guides or AlphabetGuideRepository(storage_root, config)

    @property
    def config(self) -> AlphabetConfig:
        return self._config

    @property
    def adapter_is_mock(self) -> bool:
        return bool(getattr(self._adapter, "is_mock", False)) or (
            "mock" in (self._adapter.adapter_name or "").lower()
        )

    def get_config_payload(self) -> dict[str, object]:
        detector_info = self._detector.availability()
        guide_info = self._guides.overview()
        model_available = self._adapter.is_available()
        history_save_available = bool(model_available and not self.adapter_is_mock)
        if history_save_available:
            history_save_reason = None
            history_save_notice = (
                "Có thể chủ động lưu một lần kết quả nhận diện chữ cái thật hợp lệ bằng cách gửi "
                "save_attempt_id (UUID) kèm khung hình kế tiếp; hệ thống không tự lưu từng frame "
                "và không lưu ảnh webcam hay Landmarks thô."
            )
        elif self.adapter_is_mock:
            history_save_reason = "mock_adapter_not_allowed"
            history_save_notice = (
                "Không cho phép lưu kết quả nhận diện chữ cái giả lập vào lịch sử thật."
            )
        else:
            history_save_reason = "model_unavailable"
            history_save_notice = (
                "Chức năng lưu lịch sử nhận diện chữ cái hiện tạm khóa vì chưa có model phân loại "
                "Alphabet thật được bàn giao."
            )
        return {
            "pipeline_version": ALPHABET_PIPELINE_VERSION,
            "target_letters": list(TARGET_ALPHABET_LETTERS),
            "target_letter_count": len(TARGET_ALPHABET_LETTERS),
            "unknown_display_label": UNKNOWN_DISPLAY_LABEL,
            "excluded_scope": list(EXCLUDED_ALPHABET_SCOPE),
            "hand_landmark_names": list(HAND_LANDMARK_NAMES),
            "hand_skeleton_edges": [list(edge) for edge in HAND_SKELETON_EDGES],
            "detector": {
                "status": detector_info.status,
                "backend": detector_info.backend,
                "mediapipe_version": detector_info.mediapipe_version,
                "running_mode": detector_info.running_mode,
                "max_num_hands": detector_info.max_num_hands,
                "model_reference": detector_info.model_reference,
                "model_available": detector_info.model_available,
                "reason": detector_info.reason,
            },
            "model": {
                "status": "ready" if model_available else "unavailable",
                "available": model_available,
                "adapter": self._adapter.adapter_name,
                "input_spec_status": self._adapter.input_spec_status,
                "uses_rgb_directly": False,
                "reason": self._adapter.unavailable_reason(),
            },
            "guides": {
                "status": guide_info.status,
                "total_target_letters": guide_info.total_target_letters,
                "available_count": guide_info.available_count,
                "available_letters": list(guide_info.available_letters),
                "source": guide_info.source,
                "specification_version": guide_info.specification_version,
                "reason": guide_info.reason,
                "selection_filters_prediction": False,
            },
            "frame_limits": {
                "supported_media_types": list(SUPPORTED_IMAGE_MEDIA_TYPES),
                "max_bytes": self._config.max_bytes,
                "min_width": self._config.min_width,
                "min_height": self._config.min_height,
                "max_width": self._config.max_width,
                "max_height": self._config.max_height,
                "timeout_seconds": self._config.timeout_seconds,
                "max_in_flight_requests": 1,
                "persists_frames_or_landmarks": False,
            },
            "mirror_policy": {
                "default_input_mirrored": False,
                "backend_flips_input": False,
                "coordinate_space": "input_image_normalized",
                "guidance": (
                    "Send unmirrored raw webcam frames with input_mirrored=false. "
                    "If preview mirror is toggled on in UI, apply the same horizontal transform "
                    "to both video and skeleton canvas once so pixels are never double-flipped."
                ),
            },
            "history_save": {
                "supported": True,
                "available": history_save_available,
                "opt_in_query_param": "save_attempt_id",
                "default_persists": False,
                "requires_valid_real_prediction": True,
                "persists_images_or_landmarks": False,
                "reason": history_save_reason,
                "notice": history_save_notice,
            },
        }

    def process_frame(
        self,
        payload: bytes,
        media_type: str,
        *,
        frame_id: str,
        input_mirrored: bool,
    ) -> AlphabetFrameResult:
        # Giải mã ảnh RGB trong RAM (không lưu ảnh webcam hoặc landmarks vào storage/DB).
        decoded = decode_frame_image(payload, media_type, self._config)
        detection = self._detector.detect(decoded.rgb)

        # Tách biệt hoàn toàn lớp hiển thị Skeleton với adapter phân loại; chỉ truyền Landmarks, không truyền RGB.
        if not self._adapter.is_available():
            classification = sanitize_classification_result(
                self._adapter,
                self._adapter.classify(
                    AlphabetClassifierInput(
                        hands=detection.hands,
                        image_width=decoded.width,
                        image_height=decoded.height,
                        input_mirrored=input_mirrored,
                    )
                ),
            )
        elif not detection.hands:
            classification = AlphabetClassificationResult(
                status="no_hand",
                model_status="ready",
                adapter=self._adapter.adapter_name,
                input_spec_status=self._adapter.input_spec_status,
                label=None,
                display_label=UNKNOWN_DISPLAY_LABEL,
                confidence=None,
                is_valid=False,
                reason="no_hand_detected",
                notice="Không phát hiện bàn tay hợp lệ trong khung hình.",
            )
        else:
            raw_classification = self._adapter.classify(
                AlphabetClassifierInput(
                    hands=detection.hands,
                    image_width=decoded.width,
                    image_height=decoded.height,
                    input_mirrored=input_mirrored,
                )
            )
            classification = sanitize_classification_result(self._adapter, raw_classification)

        return AlphabetFrameResult(
            frame_id=frame_id,
            pipeline_version=ALPHABET_PIPELINE_VERSION,
            persisted=False,
            width=decoded.width,
            height=decoded.height,
            media_type=decoded.media_type,
            byte_size=decoded.byte_size,
            input_mirrored=input_mirrored,
            backend_flipped=False,
            coordinate_space="input_image_normalized",
            detection=detection,
            classification=classification,
        )

    def list_guides(self) -> tuple[AlphabetGuideOverview, tuple[AlphabetGuideRecord, ...]]:
        return self._guides.list_guides()

    def get_guide(self, letter: str) -> AlphabetGuideRecord:
        return self._guides.get_guide(letter)

    def close(self) -> None:
        self._detector.close()
