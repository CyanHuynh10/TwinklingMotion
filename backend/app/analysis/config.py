import math
import os
from dataclasses import dataclass

from ..vision.preprocessing import PIPELINE_VERSION

ANALYSIS_CONFIG_VERSION = "0.1.0-provisional"
ANALYSIS_CALIBRATION_STATUS = "uncalibrated_provisional"
SCORE_INTERPRETATION = (
    "Provisional relative similarity score (0-100) compared against the selected reference sample "
    "using uncalibrated default parameters; not a sign recognition probability or an expert VSL "
    "correctness judgment."
)

# Bộ ba khớp giải phẫu (a, vertex, c) trên từng bàn tay (21 điểm chuẩn MediaPipe Hands).
# Khai báo theo tên mốc tương đối trong từng bàn tay, tuyệt đối không trộn tay trái/phải.
HAND_JOINT_TRIPLES_RELATIVE: tuple[tuple[str, str, str, str], ...] = (
    ("thumb_cmc", "wrist", "thumb_cmc", "thumb_mcp"),
    ("thumb_mcp", "thumb_cmc", "thumb_mcp", "thumb_ip"),
    ("thumb_ip", "thumb_mcp", "thumb_ip", "thumb_tip"),
    ("index_mcp", "wrist", "index_mcp", "index_pip"),
    ("index_pip", "index_mcp", "index_pip", "index_dip"),
    ("index_dip", "index_pip", "index_dip", "index_tip"),
    ("middle_mcp", "wrist", "middle_mcp", "middle_pip"),
    ("middle_pip", "middle_mcp", "middle_pip", "middle_dip"),
    ("middle_dip", "middle_pip", "middle_dip", "middle_tip"),
    ("ring_mcp", "wrist", "ring_mcp", "ring_pip"),
    ("ring_pip", "ring_mcp", "ring_pip", "ring_dip"),
    ("ring_dip", "ring_pip", "ring_dip", "ring_tip"),
    ("pinky_mcp", "wrist", "pinky_mcp", "pinky_pip"),
    ("pinky_pip", "pinky_mcp", "pinky_pip", "pinky_dip"),
    ("pinky_dip", "pinky_pip", "pinky_dip", "pinky_tip"),
)

# Nhóm mốc theo vùng cơ thể (giải động theo tên trong point_order, loại trừ hoàn toàn mốc khuôn mặt).
LEFT_ARM_NAMES = ("pose.left_shoulder", "pose.left_elbow", "pose.left_wrist")
RIGHT_ARM_NAMES = ("pose.right_shoulder", "pose.right_elbow", "pose.right_wrist")
TORSO_NAMES = ("pose.left_hip", "pose.right_hip")
ACTIVE_POSE_MOTION_NAMES = (
    "pose.left_elbow",
    "pose.right_elbow",
    "pose.left_wrist",
    "pose.right_wrist",
)

CRITERION_NAMES = (
    "position",
    "hand_shape",
    "motion_direction",
    "motion_amplitude",
)


def _env_float(name: str, default: float, *, min_value: float, max_value: float) -> float:
    raw = os.environ.get(name)
    if raw is None:
        return default
    try:
        parsed = float(raw)
    except ValueError:
        raise ValueError(f"{name} must be a valid float.") from None
    if not math.isfinite(parsed) or parsed < min_value or parsed > max_value:
        raise ValueError(f"{name} must be within [{min_value}, {max_value}].")
    return parsed


def _env_int(name: str, default: int, *, min_value: int, max_value: int) -> int:
    raw = os.environ.get(name)
    if raw is None:
        return default
    try:
        parsed = int(raw)
    except ValueError:
        raise ValueError(f"{name} must be a valid integer.") from None
    if parsed < min_value or parsed > max_value:
        raise ValueError(f"{name} must be within [{min_value}, {max_value}].")
    return parsed


@dataclass(frozen=True)
class AnalysisConfig:
    """Cấu hình phân tích chuyển động có phiên bản và đánh dấu thử nghiệm (chưa hiệu chỉnh bằng VSL thật)."""

    config_version: str = ANALYSIS_CONFIG_VERSION
    provisional: bool = True
    calibration_status: str = ANALYSIS_CALIBRATION_STATUS
    supported_pipeline_versions: tuple[str, ...] = (PIPELINE_VERSION,)

    # Giới hạn tài nguyên và độ phức tạp DTW để tránh treo API.
    max_frames_per_sequence: int = 128
    max_dtw_cells: int = 16_384
    max_point_count: int = 256
    max_analysis_seconds: float = 5.0
    max_path_entries: int = 256
    max_representative_pairs: int = 3
    max_top_landmarks_per_group: int = 5
    max_feedback_items: int = 8

    # Tham số căn chỉnh DTW.
    # dtw_window_ratio: dải ràng buộc Sakoe-Chiba chuẩn hóa theo tiến độ [0, 1] của hai chuỗi.
    dtw_window_ratio: float = 0.35
    min_valid_frames: int = 2
    min_valid_frame_ratio: float = 0.40
    min_common_landmarks_per_pair: int = 2
    min_pair_landmark_overlap: float = 0.35
    missing_landmark_cost_penalty: float = 0.50

    # Ngưỡng độ phủ tối thiểu và xử lý hình học suy biến / đứng yên cho bốn tiêu chí.
    min_criterion_coverage: float = 0.40
    min_hand_joint_observations: int = 3
    min_bone_norm: float = 1e-4
    min_motion_step_norm: float = 0.02
    min_total_displacement: float = 0.05
    one_sided_static_direction_distance: float = 1.0

    # Thang ánh xạ đơn điệu distance -> 0..100 theo công thức 100 * exp(-distance / scale).
    # Toàn bộ giá trị là thử nghiệm (provisional), cần hiệu chỉnh thực nghiệm khi có dữ liệu VSL thật.
    position_distance_scale: float = 0.50
    hand_shape_distance_scale_rad: float = math.pi / 3.0
    motion_direction_distance_scale: float = 0.75
    motion_amplitude_distance_scale: float = 0.50

    # Trọng số thử nghiệm bằng nhau cho bốn tiêu chí (tổng = 1.0).
    weight_position: float = 0.25
    weight_hand_shape: float = 0.25
    weight_motion_direction: float = 0.25
    weight_motion_amplitude: float = 0.25

    # Ngưỡng phân mức hiển thị sai lệch (chỉ hỗ trợ trực quan hóa tương đối, không kết luận đúng/sai VSL).
    low_deviation_score_threshold: float = 80.0
    moderate_deviation_score_threshold: float = 55.0

    def __post_init__(self) -> None:
        weights = (
            self.weight_position,
            self.weight_hand_shape,
            self.weight_motion_direction,
            self.weight_motion_amplitude,
        )
        if any(not math.isfinite(w) or w <= 0.0 for w in weights):
            raise ValueError("All criterion weights must be positive finite numbers.")
        if abs(sum(weights) - 1.0) > 1e-6:
            raise ValueError("Criterion weights must sum to 1.0.")

        scales = (
            self.position_distance_scale,
            self.hand_shape_distance_scale_rad,
            self.motion_direction_distance_scale,
            self.motion_amplitude_distance_scale,
        )
        if any(not math.isfinite(s) or s <= 0.0 for s in scales):
            raise ValueError("All distance scales must be positive finite numbers.")

        if self.max_frames_per_sequence < 2:
            raise ValueError("max_frames_per_sequence must be at least 2.")
        if self.max_dtw_cells < 4:
            raise ValueError("max_dtw_cells must be at least 4.")
        if not (0.0 < self.dtw_window_ratio <= 1.0):
            raise ValueError("dtw_window_ratio must be in (0, 1].")
        if self.max_analysis_seconds <= 0.0 or not math.isfinite(self.max_analysis_seconds):
            raise ValueError("max_analysis_seconds must be positive and finite.")

    @property
    def weights(self) -> dict[str, float]:
        return {
            "position": self.weight_position,
            "hand_shape": self.weight_hand_shape,
            "motion_direction": self.weight_motion_direction,
            "motion_amplitude": self.weight_motion_amplitude,
        }

    @property
    def distance_scales(self) -> dict[str, float]:
        return {
            "position": self.position_distance_scale,
            "hand_shape": self.hand_shape_distance_scale_rad,
            "motion_direction": self.motion_direction_distance_scale,
            "motion_amplitude": self.motion_amplitude_distance_scale,
        }

    @classmethod
    def from_environment(cls) -> "AnalysisConfig":
        raw_pipelines = os.environ.get("TWINKLING_MOTION_ANALYSIS_PIPELINES")
        pipelines = (
            tuple(item.strip() for item in raw_pipelines.split(",") if item.strip())
            if raw_pipelines is not None
            else (PIPELINE_VERSION,)
        )
        if not pipelines:
            raise ValueError("TWINKLING_MOTION_ANALYSIS_PIPELINES must not be empty.")
        return cls(
            supported_pipeline_versions=pipelines,
            max_frames_per_sequence=_env_int(
                "TWINKLING_MOTION_ANALYSIS_MAX_FRAMES", 128, min_value=2, max_value=512
            ),
            max_dtw_cells=_env_int(
                "TWINKLING_MOTION_ANALYSIS_MAX_DTW_CELLS", 16_384, min_value=4, max_value=262_144
            ),
            max_analysis_seconds=_env_float(
                "TWINKLING_MOTION_ANALYSIS_TIMEOUT_SECONDS", 5.0, min_value=0.05, max_value=30.0
            ),
            dtw_window_ratio=_env_float(
                "TWINKLING_MOTION_ANALYSIS_DTW_WINDOW_RATIO", 0.35, min_value=0.05, max_value=1.0
            ),
        )
