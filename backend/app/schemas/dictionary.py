from typing import Literal

from pydantic import BaseModel

ResourceAvailabilityStatus = Literal[
    "available",
    "missing",
    "missing_file",
    "invalid_reference",
    "incompatible",
    "unavailable",
]


class DictionaryErrorDetail(BaseModel):
    code: str
    message: str


class DictionaryErrorResponse(BaseModel):
    detail: DictionaryErrorDetail


class VocabularySummary(BaseModel):
    id: int
    term: str
    reference_count: int
    available_video_count: int
    available_landmarks_count: int
    has_video: bool
    has_landmarks: bool


class VocabularyListResponse(BaseModel):
    items: list[VocabularySummary]
    total: int
    limit: int
    offset: int
    query: str | None
    has_more: bool


class ReferenceVideoResource(BaseModel):
    configured: bool
    available: bool
    status: ResourceAvailabilityStatus
    url: str | None
    mime_type: str | None
    size_bytes: int | None
    supports_range: bool
    reason: str | None


class ReferenceLandmarksResource(BaseModel):
    configured: bool
    available: bool
    status: ResourceAvailabilityStatus
    url: str | None
    mime_type: str | None
    pipeline_version: str | None
    artifact_status: Literal["ok", "insufficient_data"] | None
    has_skeleton: bool
    point_count: int | None
    frame_count: int | None
    normalized_shape: list[int] | None
    reason: str | None


class ReferenceSampleDetail(BaseModel):
    id: int
    vocabulary_id: int
    video: ReferenceVideoResource
    landmarks: ReferenceLandmarksResource


class VocabularyDetailResponse(BaseModel):
    id: int
    term: str
    reference_count: int
    available_video_count: int
    available_landmarks_count: int
    has_video: bool
    has_landmarks: bool
    references: list[ReferenceSampleDetail]
