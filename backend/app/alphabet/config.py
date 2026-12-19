import os
from dataclasses import dataclass, fields
from math import isfinite


@dataclass(frozen=True)
class AlphabetConfig:
    """Cấu hình cho pipeline nhận diện chữ cái theo từng frame RGB và tra cứu guide."""

    max_bytes: int = 2 * 1024 * 1024
    min_width: int = 32
    min_height: int = 32
    max_width: int = 1920
    max_height: int = 1920
    timeout_seconds: float = 5.0
    max_num_hands: int = 2
    min_hand_detection_confidence: float = 0.5
    min_hand_presence_confidence: float = 0.5
    hand_model_reference: str = "models/hand_landmarker.task"
    guides_manifest_reference: str = "references/alphabet/guides.json"

    def __post_init__(self) -> None:
        if self.max_bytes <= 0 or self.max_bytes > 16 * 1024 * 1024:
            raise ValueError("Invalid alphabet setting max_bytes.")
        if self.min_width < 16 or self.min_height < 16:
            raise ValueError("Invalid alphabet minimum image dimensions.")
        if self.max_width < self.min_width or self.max_height < self.min_height:
            raise ValueError("Invalid alphabet maximum image dimensions.")
        if self.max_width > 4096 or self.max_height > 4096:
            raise ValueError("Alphabet maximum image dimensions exceed safe bounds.")
        if not isfinite(self.timeout_seconds) or self.timeout_seconds <= 0:
            raise ValueError("Invalid alphabet setting timeout_seconds.")
        if self.max_num_hands not in {1, 2}:
            raise ValueError("Alphabet max_num_hands must be 1 or 2.")
        for name in ("min_hand_detection_confidence", "min_hand_presence_confidence"):
            value = getattr(self, name)
            if not isfinite(value) or not (0.0 < value <= 1.0):
                raise ValueError(f"Invalid alphabet confidence setting {name}.")
        if not isinstance(self.hand_model_reference, str) or not self.hand_model_reference.strip():
            raise ValueError("Invalid alphabet setting hand_model_reference.")
        if not isinstance(self.guides_manifest_reference, str) or not self.guides_manifest_reference.strip():
            raise ValueError("Invalid alphabet setting guides_manifest_reference.")

    @classmethod
    def from_environment(cls) -> "AlphabetConfig":
        defaults = cls()
        values: dict[str, object] = {}
        for field_info in fields(defaults):
            variable = f"TWINKLING_MOTION_ALPHABET_{field_info.name.upper()}"
            if variable in os.environ:
                raw_value = os.environ[variable]
                target_type = type(getattr(defaults, field_info.name))
                try:
                    values[field_info.name] = raw_value.strip() if target_type is str else target_type(raw_value)
                except ValueError:
                    raise ValueError(f"Invalid alphabet setting {variable}.") from None
        return cls(**values)
