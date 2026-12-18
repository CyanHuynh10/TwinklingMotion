import os
from dataclasses import dataclass
from typing import Literal

from ..vision.preprocessing import PIPELINE_VERSION

RecognitionMode = Literal["mock", "real"]
VALID_MODES: tuple[RecognitionMode, ...] = ("mock", "real")
DEFAULT_MODE_VARIABLE = "TWINKLING_MOTION_RECOGNITION_DEFAULT_MODE"
DEFAULT_MOCK_LABELS: tuple[str, ...] = (
    "mock_01",
    "mock_02",
    "mock_03",
    "mock_04",
    "mock_05",
    "mock_06",
    "mock_07",
    "mock_08",
    "mock_09",
    "mock_10",
)


@dataclass(frozen=True)
class RecognitionConfig:
    """Cấu hình adapter nhận diện có thể thay đổi khi bàn giao model ML ở Phase 10."""

    default_mode: RecognitionMode = "mock"
    supported_pipeline_versions: tuple[str, ...] = (PIPELINE_VERSION,)
    expected_coordinate_dims: int = 2
    min_valid_hand_frames: int = 2
    mock_labels: tuple[str, ...] = DEFAULT_MOCK_LABELS
    real_model_enabled: bool = False

    def __post_init__(self) -> None:
        if self.default_mode not in VALID_MODES:
            raise ValueError("Invalid recognition default_mode.")
        if not self.supported_pipeline_versions or any(
            not isinstance(version, str) or not version.strip()
            for version in self.supported_pipeline_versions
        ):
            raise ValueError("Invalid supported_pipeline_versions.")
        if isinstance(self.expected_coordinate_dims, bool) or self.expected_coordinate_dims < 2:
            raise ValueError("Invalid expected_coordinate_dims.")
        if isinstance(self.min_valid_hand_frames, bool) or self.min_valid_hand_frames < 1:
            raise ValueError("Invalid min_valid_hand_frames.")
        if not self.mock_labels or any(
            not isinstance(label, str) or not label.strip() for label in self.mock_labels
        ):
            raise ValueError("Invalid mock_labels.")

    @classmethod
    def from_environment(cls) -> "RecognitionConfig":
        configured_mode = os.environ.get(DEFAULT_MODE_VARIABLE)
        if configured_mode is None:
            return cls()
        mode = configured_mode.strip().lower()
        if mode not in VALID_MODES:
            raise ValueError(f"Invalid recognition setting {DEFAULT_MODE_VARIABLE}.")
        return cls(default_mode=mode)
