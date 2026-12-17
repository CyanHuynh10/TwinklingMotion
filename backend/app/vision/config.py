import os
from dataclasses import dataclass, fields
from math import isfinite


@dataclass(frozen=True)
class VisionConfig:
    max_bytes: int = 32 * 1024 * 1024
    max_duration_seconds: float = 12.0
    max_fps: float = 60.0
    max_width: int = 1920
    max_height: int = 1920
    max_frames: int = 360
    timeout_seconds: float = 90.0
    target_frames: int = 32
    min_shoulder_scale_px: float = 2.0
    min_pose_visibility: float = 0.5
    min_handedness_score: float = 0.5
    detector_confidence: float = 0.5

    def __post_init__(self):
        for field in fields(self):
            value = getattr(self, field.name)
            if not isfinite(value) or value <= 0:
                raise ValueError(f"Invalid vision setting {field.name}.")
        if not 2 <= self.target_frames <= 360 or self.max_frames < 2:
            raise ValueError("Invalid vision frame count.")
        if max(self.min_pose_visibility, self.min_handedness_score, self.detector_confidence) > 1:
            raise ValueError("Vision confidence thresholds must be at most one.")

    @classmethod
    def from_environment(cls):
        defaults = cls()
        values = {}
        for field in fields(defaults):
            variable = f"TWINKLING_MOTION_VISION_{field.name.upper()}"
            if variable in os.environ:
                try:
                    values[field.name] = type(getattr(defaults, field.name))(os.environ[variable])
                except ValueError:
                    raise ValueError(f"Invalid vision setting {variable}.") from None
        return cls(**values)
