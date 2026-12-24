from typing import Literal

from pydantic import BaseModel


class AlphabetErrorDetail(BaseModel):
    code: str
    message: str


class AlphabetErrorResponse(BaseModel):
    detail: AlphabetErrorDetail


class AlphabetDetectorStatusSchema(BaseModel):
    status: Literal["ready", "unavailable"]
    backend: str
    mediapipe_version: str | None
    running_mode: str
    max_num_hands: int
    model_reference: str
    model_available: bool
    reason: str | None


class AlphabetModelStatusSchema(BaseModel):
    status: Literal["ready", "unavailable"]
    available: bool
    adapter: str
    input_spec_status: str
    uses_rgb_directly: bool
    reason: str | None


class AlphabetGuideOverviewSchema(BaseModel):
    status: Literal["ready", "partial", "unavailable"]
    total_target_letters: int
    available_count: int
    available_letters: list[str]
    source: str | None
    specification_version: str | None
    reason: str | None
    selection_filters_prediction: bool


class AlphabetFrameLimitsSchema(BaseModel):
    supported_media_types: list[str]
    max_bytes: int
    min_width: int
    min_height: int
    max_width: int
    max_height: int
    timeout_seconds: float
    max_in_flight_requests: int
    persists_frames_or_landmarks: bool


class AlphabetMirrorPolicySchema(BaseModel):
    default_input_mirrored: bool
    backend_flips_input: bool
    coordinate_space: str
    guidance: str


class AlphabetHistorySaveConfigSchema(BaseModel):
    """Cấu hình lưu lịch sử chủ động một lần cho kết quả nhận diện chữ cái thật hợp lệ."""

    supported: Literal[True] = True
    available: bool
    opt_in_query_param: Literal["save_attempt_id"] = "save_attempt_id"
    default_persists: Literal[False] = False
    requires_valid_real_prediction: Literal[True] = True
    persists_images_or_landmarks: Literal[False] = False
    reason: str | None
    notice: str


class AlphabetConfigResponse(BaseModel):
    pipeline_version: str
    target_letters: list[str]
    target_letter_count: int
    unknown_display_label: str
    excluded_scope: list[str]
    hand_landmark_names: list[str]
    hand_skeleton_edges: list[list[int]]
    detector: AlphabetDetectorStatusSchema
    model: AlphabetModelStatusSchema
    guides: AlphabetGuideOverviewSchema
    frame_limits: AlphabetFrameLimitsSchema
    mirror_policy: AlphabetMirrorPolicySchema
    history_save: AlphabetHistorySaveConfigSchema


class AlphabetLandmarkPointSchema(BaseModel):
    index: int
    name: str
    x: float
    y: float
    z: float
    in_bounds: bool


class AlphabetDetectedHandSchema(BaseModel):
    hand_index: int
    handedness: Literal["left", "right", "unknown"]
    handedness_score: float | None
    landmark_count: int
    landmarks: list[AlphabetLandmarkPointSchema | None]
    skeleton_edges: list[list[int]]


class AlphabetFrameImageSchema(BaseModel):
    width: int
    height: int
    media_type: str
    byte_size: int
    input_mirrored: bool
    backend_flipped: bool
    coordinate_space: str


class AlphabetFrameDetectorSchema(BaseModel):
    status: Literal["hand_detected", "no_hand"]
    backend: str
    mediapipe_version: str | None
    hand_count: int
    processing_time_ms: float
    hands: list[AlphabetDetectedHandSchema]


class AlphabetClassificationSchema(BaseModel):
    status: Literal[
        "ok",
        "no_hand",
        "model_unavailable",
        "invalid_prediction",
        "below_threshold",
    ]
    model_status: Literal["ready", "unavailable"]
    adapter: str
    input_spec_status: str
    label: str | None
    display_label: str
    confidence: float | None
    is_valid: bool
    reason: str | None
    notice: str


class AlphabetFrameResponse(BaseModel):
    frame_id: str
    pipeline_version: str
    persisted: bool
    attempt_id: int | None = None
    save_status: Literal["not_requested", "saved", "already_saved", "not_saved"] = "not_requested"
    save_reason: str | None = None
    saved_at: str | None = None
    image: AlphabetFrameImageSchema
    detector: AlphabetFrameDetectorSchema
    classification: AlphabetClassificationSchema


class AlphabetGuideLandmarkSchema(BaseModel):
    index: int
    name: str
    x: float
    y: float
    z: float


class AlphabetGuideSkeletonSchema(BaseModel):
    handedness: str
    landmarks: list[AlphabetGuideLandmarkSchema]
    skeleton_edges: list[list[int]]
    note: str | None


class AlphabetGuideResponse(BaseModel):
    letter: str
    supported_target: bool
    status: Literal["available", "unavailable"]
    available: bool
    source: str | None
    specification_version: str | None
    skeleton: AlphabetGuideSkeletonSchema | None
    reason: str | None
    message: str


class AlphabetGuideListItemSchema(BaseModel):
    letter: str
    status: Literal["available", "unavailable"]
    available: bool
    reason: str | None


class AlphabetGuideListResponse(BaseModel):
    status: Literal["ready", "partial", "unavailable"]
    total_target_letters: int
    available_count: int
    source: str | None
    specification_version: str | None
    reason: str | None
    selection_filters_prediction: bool
    items: list[AlphabetGuideListItemSchema]
