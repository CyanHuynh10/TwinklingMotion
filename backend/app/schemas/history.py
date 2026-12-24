from typing import Any, Literal

from pydantic import BaseModel


class HistoryErrorDetail(BaseModel):
    code: str
    message: str


class HistoryErrorResponse(BaseModel):
    detail: HistoryErrorDetail


class HistoryListItemSchema(BaseModel):
    """Tóm tắt một lượt nhận diện hoặc luyện tập đã lưu thực tế trong SQLite."""

    id: int
    kind: Literal["recognition", "practice"]
    created_at: str
    request_id: str | None
    mode: Literal["real", "mock"] | None
    is_mock: bool
    source: str
    target_vocabulary_id: int | None
    target_term: str | None
    target_display_label: str | None
    reference_id: int | None
    clip_id: str | None
    frame_id: str | None
    recognition_status: str | None
    predicted_label: str | None
    predicted_display_label: str
    confidence: float | None
    mock_score: float | None
    score_is_synthetic: bool
    matches_target: bool | None
    analysis_status: Literal["ok", "insufficient_data"] | None
    overall_score: float | None
    overall_score_provisional: bool | None
    pipeline_version: str | None
    config_version: str | None


class HistoryListResponse(BaseModel):
    """Danh sách lịch sử phân trang có giới hạn, sắp xếp ổn định theo thời gian UTC + ID."""

    items: list[HistoryListItemSchema]
    total: int
    limit: int
    offset: int
    kind: Literal["recognition", "practice"] | None
    has_more: bool
    empty: bool


class HistoryAssetAvailabilitySchema(BaseModel):
    """Trạng thái sẵn sàng thực tế của từng tài nguyên liên kết (chỉ trả URL API đã xác thực khi còn)."""

    available: bool
    status: str
    url: str | None
    reason: str | None


class HistoryMediaDetailSchema(BaseModel):
    """Tổng hợp tình trạng lưu trữ và sẵn sàng của media/Landmarks cho bản ghi lịch sử."""

    image_persisted: bool
    video_persisted: bool
    user_video: HistoryAssetAvailabilitySchema
    user_landmarks: HistoryAssetAvailabilitySchema
    reference_landmarks: HistoryAssetAvailabilitySchema
    reference_video: HistoryAssetAvailabilitySchema


class HistoryDetailResponse(HistoryListItemSchema):
    """Chi tiết một lượt lịch sử (vẫn tồn tại đầy đủ kể cả khi tài nguyên đĩa bị thiếu)."""

    target: dict[str, Any] | None
    frame: dict[str, Any] | None
    recognition: dict[str, Any] | None
    analysis: dict[str, Any] | None
    visualization: dict[str, Any] | None
    interpretation: dict[str, Any] | None
    media: HistoryMediaDetailSchema


class DashboardHistoryCountsSchema(BaseModel):
    total_attempts: int
    recognition_attempts: int
    practice_attempts: int
    practice_real_mode_attempts: int
    practice_mock_mode_attempts: int
    practice_classifier_unavailable_attempts: int
    practice_classifier_ok_real_attempts: int
    practice_analysis_ok_attempts: int
    practice_analysis_insufficient_data_attempts: int
    recognition_real_valid_attempts: int


class DashboardPracticeSimilaritySummarySchema(BaseModel):
    provisional: Literal[True] = True
    calibration_status: str
    config_version: str
    scored_attempt_count: int
    unscored_attempt_count: int
    mean_overall_score: float | None
    latest_overall_score: float | None
    real_mode_scored_attempt_count: int
    real_mode_mean_overall_score: float | None
    mock_mode_scored_attempt_count: int
    mock_mode_mean_overall_score: float | None
    is_accuracy_metric: Literal[False] = False
    notice: str


class DashboardRuntimeInventorySchema(BaseModel):
    dictionary_vocabulary_count: int
    dictionary_reference_count: int
    practice_ready_vocabulary_count: int
    practice_ready_reference_count: int
    alphabet_guides_available_count: int
    vocabulary_scope_target_count: int
    alphabet_scope_target_count: int
    scope_counts_are_not_runtime_data: Literal[True] = True


class DashboardModelStatusSchema(BaseModel):
    alphabet_model_available: bool
    alphabet_adapter: str
    vocabulary_real_model_available: bool
    vocabulary_mock_mode_available: bool
    hand_detector_available: bool


class DashboardSummaryResponse(BaseModel):
    """Thống kê Dashboard trung thực từ dữ liệu thực trong SQLite và cấu hình runtime."""

    generated_at: str
    has_history: bool
    counts: DashboardHistoryCountsSchema
    practice_similarity: DashboardPracticeSimilaritySummarySchema
    runtime_inventory: DashboardRuntimeInventorySchema
    models: DashboardModelStatusSchema
    latest_attempt: HistoryListItemSchema | None
    latest_recognition_attempt: HistoryListItemSchema | None
    latest_practice_attempt: HistoryListItemSchema | None
    recent_attempts: list[HistoryListItemSchema]
    notices: list[str]
