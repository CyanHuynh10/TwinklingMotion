import hashlib
import json
from abc import ABC, abstractmethod
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from .artifact import RecognitionInput, load_clip_artifact
from .config import VALID_MODES, RecognitionConfig, RecognitionMode
from .errors import RecognitionError

MOCK_SCORE_NOTE = (
    "Synthetic deterministic score for Mock Mode contract testing only; "
    "not a real ML probability or motion quality score."
)
MOCK_NOTICE = (
    "Mock Mode active: synthetic test label and score for local workflow verification only; "
    "not real VSL classification."
)
REAL_UNAVAILABLE_MESSAGE = (
    "Real Mode is unavailable because no trained sign recognition model has been handed off or configured."
)


@dataclass(frozen=True)
class RecognitionResult:
    """Kết quả suy luận chuẩn hóa từ Model Adapter (Mock hoặc điểm mở rộng Real)."""

    clip_id: str
    status: Literal["ok", "rejected"]
    mode: RecognitionMode
    is_mock: bool
    adapter: str
    pipeline_version: str
    label: str | None
    mock_score: float | None
    score_is_synthetic: bool
    score_note: str
    rejection_reason: str | None
    normalized_shape: tuple[int, int, int]
    raw_frame_count: int
    valid_hand_frames: int
    notice: str


class RecognitionAdapter(ABC):
    """Interface suy luận chung giữa Mock Adapter và Real Model Adapter."""

    mode: RecognitionMode
    is_mock: bool
    adapter_name: str

    @abstractmethod
    def is_available(self) -> bool:
        """Trả về True nếu adapter sẵn sàng xử lý yêu cầu."""

    @abstractmethod
    def unavailable_reason(self) -> str | None:
        """Mô tả lý do adapter chưa khả dụng (nếu có)."""

    @abstractmethod
    def predict(self, clip_input: RecognitionInput) -> RecognitionResult:
        """Thực hiện nhận diện trên dữ liệu Landmarks đã được xác thực."""


class MockRecognitionAdapter(RecognitionAdapter):
    """Adapter giả lập xác định để kiểm thử luồng nhận diện khi chưa có model ML thật."""

    mode: RecognitionMode = "mock"
    is_mock: bool = True
    adapter_name: str = "mock-deterministic-v1"

    def __init__(self, config: RecognitionConfig) -> None:
        self._config = config

    def is_available(self) -> bool:
        return True

    def unavailable_reason(self) -> str | None:
        return None

    def predict(self, clip_input: RecognitionInput) -> RecognitionResult:
        # Tạo dấu vân tay xác định từ dữ liệu chuẩn hóa và mask để tái lập cùng kết quả mock cho cùng clip.
        quantized_points = [
            [
                [round(coord, 4) for coord in point] if point is not None else None
                for point in frame
            ]
            for frame in clip_input.normalized_points
        ]
        fingerprint_payload = {
            "pipeline_version": clip_input.pipeline_version,
            "shape": list(clip_input.normalized_shape),
            "mask": [list(row) for row in clip_input.normalized_mask],
            "points": quantized_points,
        }
        digest = hashlib.sha256(
            json.dumps(fingerprint_payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
        ).digest()

        label_index = int.from_bytes(digest[:4], "big") % len(self._config.mock_labels)
        synthetic_unit = int.from_bytes(digest[4:8], "big") / 0xFFFFFFFF
        mock_score = round(0.5 + synthetic_unit * 0.49, 4)

        return RecognitionResult(
            clip_id=clip_input.clip_id,
            status="ok",
            mode="mock",
            is_mock=True,
            adapter=self.adapter_name,
            pipeline_version=clip_input.pipeline_version,
            label=self._config.mock_labels[label_index],
            mock_score=mock_score,
            score_is_synthetic=True,
            score_note=MOCK_SCORE_NOTE,
            rejection_reason=None,
            normalized_shape=clip_input.normalized_shape,
            raw_frame_count=clip_input.raw_frame_count,
            valid_hand_frames=clip_input.valid_hand_frames,
            notice=MOCK_NOTICE,
        )


class RealRecognitionAdapter(RecognitionAdapter):
    """Điểm mở rộng Real Mode cho Phase 10; không tự chạy detector làm model phân loại và không fallback mock."""

    mode: RecognitionMode = "real"
    is_mock: bool = False
    adapter_name: str = "real-model-unconfigured"

    def __init__(self, config: RecognitionConfig) -> None:
        self._config = config

    def is_available(self) -> bool:
        return False

    def unavailable_reason(self) -> str | None:
        return REAL_UNAVAILABLE_MESSAGE

    def predict(self, clip_input: RecognitionInput) -> RecognitionResult:
        raise RecognitionError(503, "real_model_unavailable", REAL_UNAVAILABLE_MESSAGE)


class RecognitionService:
    """Điều phối chọn adapter theo mode và đọc artifact an toàn cho API nhận diện."""

    def __init__(
        self,
        storage_root: Path,
        config: RecognitionConfig,
        adapters: Mapping[RecognitionMode, RecognitionAdapter] | None = None,
    ) -> None:
        self._storage_root = storage_root
        self._config = config
        self._adapters: dict[RecognitionMode, RecognitionAdapter] = (
            dict(adapters)
            if adapters is not None
            else {
                "mock": MockRecognitionAdapter(config),
                "real": RealRecognitionAdapter(config),
            }
        )

    @property
    def config(self) -> RecognitionConfig:
        return self._config

    def mode_status(self) -> dict[RecognitionMode, dict[str, object]]:
        status: dict[RecognitionMode, dict[str, object]] = {}
        for mode in VALID_MODES:
            adapter = self._adapters[mode]
            status[mode] = {
                "available": adapter.is_available(),
                "is_mock": adapter.is_mock,
                "adapter": adapter.adapter_name,
                "reason": adapter.unavailable_reason(),
            }
        return status

    def recognize_clip(self, clip_id: str, mode: str | None = None) -> RecognitionResult:
        selected_mode = self._config.default_mode if mode is None else mode
        if selected_mode not in VALID_MODES:
            raise RecognitionError(
                422,
                "invalid_mode",
                "Recognition mode must be 'mock' or 'real'.",
            )

        adapter = self._adapters[selected_mode]
        if not adapter.is_available():
            raise RecognitionError(
                503,
                "real_model_unavailable",
                adapter.unavailable_reason() or REAL_UNAVAILABLE_MESSAGE,
            )

        clip_input = load_clip_artifact(self._storage_root, clip_id, self._config)
        return adapter.predict(clip_input)
