from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictInt, field_validator

from .analysis import (
    AnalysisCompareResponse,
    AnalysisConfigResponse,
    AnalysisMediaUrlsResponse,
)
from .dictionary import ReferenceLandmarksResource, ReferenceVideoResource
from .recognition import RecognitionInputSummary, RecognitionModeStatus

ReferencePracticeAvailabilitySchema = Literal[
    "available",
    "missing",
    "missing_file",
    "invalid_reference",
    "incompatible",
    "insufficient_data",
    "out_of_scope",
    "unavailable",
]


class PracticeErrorDetail(BaseModel):
    code: str
    message: str


class PracticeErrorResponse(BaseModel):
    detail: PracticeErrorDetail


class PracticeScopeClassItem(BaseModel):
    canonical_class: str
    display_label: str


class PracticeScopeMetadata(BaseModel):
    """Siêu dữ liệu phạm vi 15 lớp VieSign-SI447 (không phải dữ liệu mẫu đã nạp vào DB runtime)."""

    dataset_partition: str
    target_class_count: int
    target_classes: list[PracticeScopeClassItem]
    is_runtime_data: Literal[False] = False
    matching_rule: str
    excluded_scope: list[str]


class PracticeMirrorPolicy(BaseModel):
    default_input_mirrored: bool
    backend_flips_input: bool
    guidance: str


class PracticeVisionInputConfig(BaseModel):
    clip_upload_url: str
    clip_landmarks_url_template: str
    supported_media_types: list[str]
    max_bytes: int
    max_duration_seconds: float
    max_frames: int
    mirror_policy: PracticeMirrorPolicy


class PracticeRecognitionCapabilities(BaseModel):
    default_mode: Literal["mock", "real"]
    explicit_mode_required_for_practice: Literal[True] = True
    recommended_practice_mode: Literal["real"] = "real"
    real_model_available: bool
    mock_mode_available: bool
    real_fallback_to_mock: Literal[False] = False
    supported_pipeline_versions: list[str]
    modes: dict[Literal["mock", "real"], RecognitionModeStatus]
    notice: str


class PracticeReferenceOption(BaseModel):
    id: int
    vocabulary_id: int
    practice_ready: bool
    availability_status: ReferencePracticeAvailabilitySchema
    reason: str | None
    video: ReferenceVideoResource
    landmarks: ReferenceLandmarksResource


class PracticeVocabularyOption(BaseModel):
    id: int
    term: str
    canonical_class: str | None
    in_scope: bool
    scope_status: Literal["in_scope", "out_of_scope"]
    scope_reason: str | None
    practice_ready: bool
    reference_count: int
    practice_ready_reference_count: int
    references: list[PracticeReferenceOption]


class PracticeRuntimeCatalog(BaseModel):
    status: Literal["empty", "ready", "partial", "no_eligible_references"]
    has_dictionary_data: bool
    total_dictionary_vocabulary: int
    in_scope_vocabulary_count: int
    out_of_scope_vocabulary_count: int
    practice_ready_vocabulary_count: int
    practice_ready_reference_count: int
    notice: str
    vocabulary: list[PracticeVocabularyOption]


class PracticeHistoryPersistenceConfig(BaseModel):
    """Cấu hình lưu lịch sử opt-in cho Practice Phase 10 (mặc định không lưu nếu không gửi save_attempt_id)."""

    mode: Literal["opt_in_per_request"] = "opt_in_per_request"
    default_persists: Literal[False] = False
    request_field: Literal["save_attempt_id"] = "save_attempt_id"
    idempotent_retry: Literal[True] = True
    persists_raw_user_video: Literal[False] = False
    notice: str


class PracticeConfigResponse(BaseModel):
    """Hợp đồng cấu hình tổng hợp cho trang Practice (mặc định chỉ-đọc, hỗ trợ lưu opt-in qua save_attempt_id)."""

    persists_attempts_or_history: Literal[False] = False
    history_persistence: PracticeHistoryPersistenceConfig
    unknown_display_label: str
    decoupled_classifier_and_analysis: Literal[True] = True
    scope: PracticeScopeMetadata
    vision: PracticeVisionInputConfig
    recognition: PracticeRecognitionCapabilities
    analysis: AnalysisConfigResponse
    runtime: PracticeRuntimeCatalog


class PracticeEvaluateRequest(BaseModel):
    """Yêu cầu đánh giá một lượt luyện tập bằng ID hợp lệ và chế độ nhận diện tường minh (cấm path/trường lạ)."""

    model_config = ConfigDict(extra="forbid")

    clip_id: UUID = Field(
        description="Canonical UUID of a clip artifact created by POST /api/vision/clips."
    )
    vocabulary_id: StrictInt = Field(
        ge=1,
        description="Positive integer ID of the selected target vocabulary in Dictionary.",
    )
    reference_id: StrictInt = Field(
        ge=1,
        description="Positive integer ID of a reference sample belonging to vocabulary_id.",
    )
    mode: Literal["real", "mock"] = Field(
        description="Explicit Vocabulary recognition mode ('real' or 'mock'); never auto-falls back."
    )
    save_attempt_id: UUID | None = Field(
        default=None,
        description=(
            "Optional canonical UUID to opt in to saving this server-evaluated attempt into local SQLite "
            "history idempotently. Omit to keep evaluate read-only."
        ),
    )

    @field_validator("clip_id", "save_attempt_id", mode="before")
    @classmethod
    def _validate_canonical_uuid(cls, value: Any, info: Any) -> Any:
        field_name = getattr(info, "field_name", "uuid")
        if value is None and field_name == "save_attempt_id":
            return None
        if isinstance(value, UUID):
            return value
        if not isinstance(value, str):
            raise ValueError(f"{field_name} must be a canonical UUID string.")
        if "/" in value or "\\" in value or ".." in value:
            raise ValueError(
                f"{field_name} must not contain path separators or traversal segments."
            )
        try:
            parsed = UUID(value)
        except ValueError:
            raise ValueError(f"{field_name} must be a valid canonical UUID.") from None
        if value.lower() != str(parsed):
            raise ValueError(f"{field_name} must be a canonical hyphenated UUID.")
        return parsed


class PracticeTargetResponse(BaseModel):
    vocabulary_id: int
    term: str
    canonical_class: str
    display_label: str
    reference_id: int
    dataset_partition: str
    in_scope: bool


class PracticeRecognitionResponse(BaseModel):
    """Kết quả nhận diện từ vựng độc lập với đối chiếu chuyển động."""

    status: Literal["ok", "unavailable", "rejected"]
    mode: Literal["real", "mock"]
    is_mock: bool
    adapter: str
    pipeline_version: str | None
    label: str | None
    display_label: str
    confidence: float | None
    mock_score: float | None
    score_is_synthetic: bool
    score_note: str | None
    matches_target: bool | None
    input_summary: RecognitionInputSummary | None
    reason: str | None
    notice: str


class PracticeVisualizationMetadata(BaseModel):
    """Hướng dẫn đồng bộ timeline và truy xuất media thực tế cho giao diện đối chiếu Skeleton."""

    frame_index_space: Literal["normalized_sequence"] = "normalized_sequence"
    video_sync_key: Literal["timestamp_ms"] = "timestamp_ms"
    do_not_index_raw_skeleton_with_normalized_index: Literal[True] = True
    user_video_source: Literal["browser_local_blob"] = "browser_local_blob"
    reference_video_supports_range: bool
    user_normalized_frame_count: int
    reference_normalized_frame_count: int
    media: AnalysisMediaUrlsResponse
    guidance: str


class PracticeInterpretationMetadata(BaseModel):
    similarity_is_not_sign_correctness: Literal[True] = True
    recognition_decoupled_from_similarity: Literal[True] = True
    pass_fail_threshold_configured: Literal[False] = False
    notice: str


class PracticeEvaluateResponse(BaseModel):
    """Hợp đồng phản hồi hoàn chỉnh cho một lượt luyện tập Practice (hỗ trợ lưu lịch sử opt-in Phase 10)."""

    clip_id: UUID
    persisted: bool = False
    attempt_id: int | None = None
    save_status: Literal["not_requested", "saved", "already_saved"] = "not_requested"
    saved_at: str | None = None
    target: PracticeTargetResponse
    recognition: PracticeRecognitionResponse
    analysis: AnalysisCompareResponse
    visualization: PracticeVisualizationMetadata
    interpretation: PracticeInterpretationMetadata
