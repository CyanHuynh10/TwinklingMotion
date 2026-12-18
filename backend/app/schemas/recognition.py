from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class RecognitionRequest(BaseModel):
    """Yêu cầu nhận diện một ký hiệu đơn lẻ dựa trên clip UUID đã xử lý ở Phase 04."""

    model_config = ConfigDict(extra="forbid")

    clip_id: UUID = Field(description="UUID of a clip artifact created by POST /api/vision/clips.")
    mode: str | None = Field(
        default=None,
        description="Inference mode: 'mock' (default local mock mode) or 'real' (Phase 10 model).",
        json_schema_extra={"enum": ["mock", "real"]},
    )


class RecognitionInputSummary(BaseModel):
    """Tóm tắt metadata đầu vào đã xác thực từ artifact Phase 04."""

    normalized_shape: list[int]
    raw_frame_count: int
    valid_hand_frames: int


class RecognitionResponse(BaseModel):
    """Phản hồi nhận diện chuẩn hóa, tách rõ cờ giả lập Mock Mode và điểm mở rộng Real Mode."""

    clip_id: UUID
    status: Literal["ok", "rejected"]
    mode: Literal["mock", "real"]
    is_mock: bool
    adapter: str
    pipeline_version: str
    label: str | None
    mock_score: float | None
    score_is_synthetic: bool
    score_note: str
    rejection_reason: str | None
    input_summary: RecognitionInputSummary
    notice: str


class RecognitionModeStatus(BaseModel):
    """Trạng thái khả dụng của từng chế độ suy luận."""

    available: bool
    is_mock: bool
    adapter: str
    reason: str | None


class RecognitionStatusResponse(BaseModel):
    """Thông tin cấu hình hiện hành của dịch vụ nhận diện (chỉ đọc)."""

    default_mode: Literal["mock", "real"]
    supported_pipeline_versions: list[str]
    modes: dict[Literal["mock", "real"], RecognitionModeStatus]


class RecognitionErrorDetail(BaseModel):
    code: str
    message: str


class RecognitionErrorResponse(BaseModel):
    detail: RecognitionErrorDetail
