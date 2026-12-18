from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictInt


class AnalysisCompareRequest(BaseModel):
    """Yêu cầu đối chiếu clip đã chạy Vision với một mẫu từ điển theo ID (không nhận đường dẫn/tệp)."""

    model_config = ConfigDict(extra="forbid")

    clip_id: UUID = Field(description="Canonical UUID of a clip processed by POST /api/vision/clips.")
    reference_id: StrictInt = Field(
        ge=1,
        description="Positive integer ID of a reference sample in the local dictionary.",
    )


class AnalysisLimitsSchema(BaseModel):
    max_frames_per_sequence: int
    max_dtw_cells: int
    max_point_count: int
    max_analysis_seconds: float
    dtw_window_ratio: float
    min_valid_frames: int
    min_valid_frame_ratio: float
    min_common_landmarks_per_pair: int
    min_pair_landmark_overlap: float
    min_criterion_coverage: float


class AnalysisConfigResponse(BaseModel):
    """Cấu hình phân tích chuyển động hiện hành (chỉ-đọc, ghi rõ trạng thái provisional)."""

    config_version: str
    provisional: bool
    calibration_status: str
    score_mapping_formula: str
    score_interpretation: str
    supported_pipeline_versions: list[str]
    weights: dict[str, float]
    distance_scales: dict[str, float]
    limits: AnalysisLimitsSchema


class AnalysisCriterionResponse(BaseModel):
    """Kết quả chi tiết một tiêu chí phân tích (distance/score có thể null nếu unavailable)."""

    name: str
    method: str
    status: Literal["ok", "unavailable"]
    distance: float | None
    score: float | None
    unit: str
    coverage: float
    valid_observations: int
    total_observations: int
    weight: float
    distance_scale: float
    reason: str | None
    details: dict[str, float | int | str | None]


class AnalysisPathPointResponse(BaseModel):
    """Một cặp khung đã căn chỉnh DTW kèm chỉ số và timestamp gốc của hai chuỗi."""

    user_frame_index: int
    reference_frame_index: int
    user_timestamp_ms: float
    reference_timestamp_ms: float
    cost: float
    raw_position_distance: float
    common_landmark_count: int
    union_landmark_count: int
    overlap_ratio: float


class AnalysisAlignmentResponse(BaseModel):
    """Tóm tắt và đường đi căn chỉnh DTW phục vụ phát Skeleton đối chiếu ở Phase 08."""

    algorithm: str
    user_frame_count: int
    reference_frame_count: int
    user_valid_frame_count: int
    reference_valid_frame_count: int
    path_length: int
    strictly_advancing_segment_count: int
    effective_window_ratio: float
    total_cost: float
    normalized_cost: float
    cost_unit: str
    mean_pair_overlap: float
    path: list[AnalysisPathPointResponse]


class AnalysisLandmarkDeviationResponse(BaseModel):
    name: str
    point_index: int
    mean_distance: float
    max_distance: float
    coverage: float


class AnalysisPeakFramePairResponse(BaseModel):
    user_frame_index: int
    reference_frame_index: int
    user_timestamp_ms: float
    reference_timestamp_ms: float
    position_distance: float


class AnalysisGroupDeviationResponse(BaseModel):
    """Sai lệch theo từng nhóm mốc có tên để UI Phase 08 tô vùng sai lệch."""

    group_name: str
    landmark_names: list[str]
    landmark_indices: list[int]
    status: Literal["ok", "unavailable"]
    coverage: float
    position_distance: float | None
    position_score: float | None
    hand_shape_distance_rad: float | None
    hand_shape_score: float | None
    motion_direction_distance: float | None
    motion_direction_score: float | None
    motion_amplitude_distance: float | None
    motion_amplitude_score: float | None
    severity: Literal["low", "moderate", "high", "unavailable"]
    peak_frame_pair: AnalysisPeakFramePairResponse | None
    top_deviating_landmarks: list[AnalysisLandmarkDeviationResponse]


class AnalysisFrameLandmarkErrorResponse(BaseModel):
    name: str
    point_index: int
    distance: float


class AnalysisRepresentativeFramePairResponse(BaseModel):
    """Mốc khung tiêu biểu thực tế từ đường đi DTW để nhảy tới khi đối chiếu Skeleton."""

    kind: str
    user_frame_index: int
    reference_frame_index: int
    user_timestamp_ms: float
    reference_timestamp_ms: float
    metric_name: str
    metric_value: float
    metric_unit: str
    affected_groups: list[str]
    affected_landmarks: list[AnalysisFrameLandmarkErrorResponse]


class AnalysisFeedbackItemResponse(BaseModel):
    code: str
    criterion: str
    group: str | None
    severity: Literal["info", "low", "moderate", "high", "unavailable"]
    metric_name: str | None
    metric_value: float | None
    metric_unit: str | None
    message: str


class AnalysisMediaUrlsResponse(BaseModel):
    """URL API chỉ-đọc để UI Phase 08 tải Skeleton/video đối chiếu (không lộ đường dẫn đĩa)."""

    user_landmarks_url: str
    reference_landmarks_url: str
    reference_video_url: str | None
    user_has_skeleton: bool
    reference_has_skeleton: bool


class AnalysisCompareResponse(BaseModel):
    """Hợp đồng phản hồi đối chiếu chuyển động Phase 07 phục vụ trực quan hóa ở Phase 08."""

    status: Literal["ok", "insufficient_data"]
    clip_id: UUID
    reference_id: int
    vocabulary_id: int
    vocabulary_term: str
    pipeline_version: str
    config_version: str
    provisional: bool
    calibration_status: str
    score_interpretation: str
    overall_score: float | None
    overall_reason: str | None
    user_normalized_shape: list[int]
    reference_normalized_shape: list[int]
    media: AnalysisMediaUrlsResponse
    criteria: dict[str, AnalysisCriterionResponse]
    alignment: AnalysisAlignmentResponse
    group_deviations: list[AnalysisGroupDeviationResponse]
    representative_frame_pairs: list[AnalysisRepresentativeFramePairResponse]
    feedback: list[AnalysisFeedbackItemResponse]


class AnalysisErrorDetail(BaseModel):
    code: str
    message: str


class AnalysisErrorResponse(BaseModel):
    detail: AnalysisErrorDetail
