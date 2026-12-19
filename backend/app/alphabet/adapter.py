from abc import ABC, abstractmethod
from dataclasses import dataclass
from math import isfinite
from typing import Literal

from .constants import TARGET_ALPHABET_LETTER_SET, UNKNOWN_DISPLAY_LABEL
from .detector import DetectedHand

ClassificationStatus = Literal[
    "ok",
    "no_hand",
    "model_unavailable",
    "invalid_prediction",
    "below_threshold",
]
ModelAvailabilityStatus = Literal["ready", "unavailable"]

UNCONFIGURED_MODEL_REASON = (
    "Chưa có model phân loại chữ cái Alphabet được bàn giao từ luồng ML (dataset audit chưa đạt)."
)
UNCONFIGURED_MODEL_NOTICE = (
    "Chưa có model phân loại chữ cái chính thức; hệ thống chỉ trích xuất Landmarks/Skeleton "
    "và trả kết quả Chưa xác định."
)


@dataclass(frozen=True)
class AlphabetClassifierInput:
    """Đầu vào chuẩn cho Alphabet classifier: chỉ nhận Landmarks bàn tay, tuyệt đối không nhận pixel RGB."""

    hands: tuple[DetectedHand, ...]
    image_width: int
    image_height: int
    input_mirrored: bool


@dataclass(frozen=True)
class AlphabetClassificationResult:
    """Kết quả chuẩn hóa từ Alphabet classifier adapter độc lập với luồng clip Vocabulary."""

    status: ClassificationStatus
    model_status: ModelAvailabilityStatus
    adapter: str
    input_spec_status: str
    label: str | None
    display_label: str
    confidence: float | None
    is_valid: bool
    reason: str | None
    notice: str


class AlphabetClassifierAdapter(ABC):
    """Giao diện adapter phân loại chữ cái tĩnh độc lập; không dùng lại adapter clip."""

    adapter_name: str
    input_spec_status: str = "pending_ml_handoff"

    @abstractmethod
    def is_available(self) -> bool:
        """Trả về True chỉ khi model Alphabet hợp lệ đã được bàn giao và nạp thành công."""

    @abstractmethod
    def unavailable_reason(self) -> str | None:
        """Mô tả lý do model Alphabet chưa khả dụng (nếu có)."""

    @abstractmethod
    def classify(self, classifier_input: AlphabetClassifierInput) -> AlphabetClassificationResult:
        """Dự đoán một chữ cái trong 23 lớp mục tiêu từ Landmarks bàn tay đã trích xuất."""


class UnconfiguredAlphabetAdapter(AlphabetClassifierAdapter):
    """Adapter mặc định ở Phase 08 khi chưa có model ML bàn giao; không giả lập dự đoán."""

    adapter_name: str = "alphabet-classifier-unconfigured"
    input_spec_status: str = "pending_ml_handoff"

    def is_available(self) -> bool:
        return False

    def unavailable_reason(self) -> str | None:
        return UNCONFIGURED_MODEL_REASON

    def classify(self, classifier_input: AlphabetClassifierInput) -> AlphabetClassificationResult:
        return AlphabetClassificationResult(
            status="model_unavailable",
            model_status="unavailable",
            adapter=self.adapter_name,
            input_spec_status=self.input_spec_status,
            label=None,
            display_label=UNKNOWN_DISPLAY_LABEL,
            confidence=None,
            is_valid=False,
            reason="model_unavailable",
            notice=UNCONFIGURED_MODEL_NOTICE,
        )


def sanitize_classification_result(
    adapter: AlphabetClassifierAdapter,
    result: AlphabetClassificationResult,
) -> AlphabetClassificationResult:
    """Bảo vệ hợp đồng đầu ra: chỉ chấp nhận nhãn thuộc 23 chữ cái mục tiêu và confidence hợp lệ [0, 1]."""
    model_status: ModelAvailabilityStatus = "ready" if adapter.is_available() else "unavailable"

    if not adapter.is_available() or result.status == "model_unavailable":
        return AlphabetClassificationResult(
            status="model_unavailable",
            model_status="unavailable",
            adapter=adapter.adapter_name,
            input_spec_status=adapter.input_spec_status,
            label=None,
            display_label=UNKNOWN_DISPLAY_LABEL,
            confidence=None,
            is_valid=False,
            reason="model_unavailable",
            notice=result.notice or UNCONFIGURED_MODEL_NOTICE,
        )

    if result.status in {"no_hand", "below_threshold"}:
        return AlphabetClassificationResult(
            status=result.status,
            model_status=model_status,
            adapter=adapter.adapter_name,
            input_spec_status=adapter.input_spec_status,
            label=None,
            display_label=UNKNOWN_DISPLAY_LABEL,
            confidence=None,
            is_valid=False,
            reason=result.reason or result.status,
            notice=result.notice,
        )

    valid_label = isinstance(result.label, str) and result.label in TARGET_ALPHABET_LETTER_SET
    valid_confidence = (
        isinstance(result.confidence, (int, float))
        and not isinstance(result.confidence, bool)
        and isfinite(result.confidence)
        and 0.0 <= float(result.confidence) <= 1.0
    )

    if result.status == "ok" and valid_label and valid_confidence:
        return AlphabetClassificationResult(
            status="ok",
            model_status=model_status,
            adapter=adapter.adapter_name,
            input_spec_status=adapter.input_spec_status,
            label=result.label,
            display_label=result.label,
            confidence=round(float(result.confidence), 4),
            is_valid=True,
            reason=None,
            notice=result.notice,
        )

    return AlphabetClassificationResult(
        status="invalid_prediction",
        model_status=model_status,
        adapter=adapter.adapter_name,
        input_spec_status=adapter.input_spec_status,
        label=None,
        display_label=UNKNOWN_DISPLAY_LABEL,
        confidence=None,
        is_valid=False,
        reason="invalid_classifier_output",
        notice="Kết quả phân loại không hợp lệ hoặc ngoài danh sách 23 chữ cái mục tiêu.",
    )
