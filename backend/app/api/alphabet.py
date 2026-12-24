import asyncio
import re
from pathlib import Path
from uuid import UUID, uuid4

from anyio import fail_after
from fastapi import APIRouter, HTTPException, Query, Request, Response
from starlette.concurrency import run_in_threadpool
from starlette.requests import ClientDisconnect

from ..alphabet.config import AlphabetConfig
from ..alphabet.constants import SUPPORTED_IMAGE_MEDIA_TYPES
from ..alphabet.errors import AlphabetError
from ..alphabet.guides import AlphabetGuideRecord
from ..alphabet.service import AlphabetFrameResult, AlphabetService
from ..history.errors import HistoryError
from ..history.service import HistoryService, SavedAttemptOutcome
from ..schemas.alphabet import (
    AlphabetClassificationSchema,
    AlphabetConfigResponse,
    AlphabetDetectedHandSchema,
    AlphabetErrorResponse,
    AlphabetFrameDetectorSchema,
    AlphabetFrameImageSchema,
    AlphabetFrameResponse,
    AlphabetGuideLandmarkSchema,
    AlphabetGuideListItemSchema,
    AlphabetGuideListResponse,
    AlphabetGuideResponse,
    AlphabetGuideSkeletonSchema,
    AlphabetLandmarkPointSchema,
)

FRAME_ID_PATTERN = re.compile(r"^[A-Za-z0-9._:-]{1,64}$")
ALLOWED_FRAME_QUERY_PARAMS = frozenset({"input_mirrored", "frame_id", "save_attempt_id"})


def _parse_canonical_uuid_query(value: str) -> str:
    if "/" in value or "\\" in value or ".." in value:
        raise _http_error(
            400,
            "invalid_save_attempt_id",
            "save_attempt_id must be a valid canonical hyphenated UUID.",
        )
    try:
        parsed = UUID(value)
    except ValueError:
        raise _http_error(
            400,
            "invalid_save_attempt_id",
            "save_attempt_id must be a valid canonical hyphenated UUID.",
        ) from None
    if value.lower() != str(parsed):
        raise _http_error(
            400,
            "invalid_save_attempt_id",
            "save_attempt_id must be a canonical hyphenated UUID.",
        )
    return str(parsed)


def _http_error(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(
        status_code=status,
        detail={"code": code, "message": message},
        headers={"Cache-Control": "no-store"},
    )


def _serialize_frame_result(
    result: AlphabetFrameResult,
    save_outcome: SavedAttemptOutcome | None = None,
) -> AlphabetFrameResponse:
    hands_payload = [
        AlphabetDetectedHandSchema(
            hand_index=hand.hand_index,
            handedness=hand.handedness,
            handedness_score=hand.handedness_score,
            landmark_count=sum(1 for point in hand.landmarks if point is not None),
            landmarks=[
                (
                    AlphabetLandmarkPointSchema(
                        index=point.index,
                        name=point.name,
                        x=point.x,
                        y=point.y,
                        z=point.z,
                        in_bounds=point.in_bounds,
                    )
                    if point is not None
                    else None
                )
                for point in hand.landmarks
            ],
            skeleton_edges=[[start, end] for start, end in hand.skeleton_edges],
        )
        for hand in result.detection.hands
    ]

    return AlphabetFrameResponse(
        frame_id=result.frame_id,
        pipeline_version=result.pipeline_version,
        persisted=save_outcome.persisted if save_outcome is not None else result.persisted,
        attempt_id=save_outcome.attempt_id if save_outcome is not None else None,
        save_status=save_outcome.save_status if save_outcome is not None else "not_requested",
        save_reason=save_outcome.save_reason if save_outcome is not None else None,
        saved_at=save_outcome.saved_at if save_outcome is not None else None,
        image=AlphabetFrameImageSchema(
            width=result.width,
            height=result.height,
            media_type=result.media_type,
            byte_size=result.byte_size,
            input_mirrored=result.input_mirrored,
            backend_flipped=result.backend_flipped,
            coordinate_space=result.coordinate_space,
        ),
        detector=AlphabetFrameDetectorSchema(
            status=result.detection.status,
            backend=result.detection.detector_backend,
            mediapipe_version=result.detection.mediapipe_version,
            hand_count=len(hands_payload),
            processing_time_ms=result.detection.processing_time_ms,
            hands=hands_payload,
        ),
        classification=AlphabetClassificationSchema(
            status=result.classification.status,
            model_status=result.classification.model_status,
            adapter=result.classification.adapter,
            input_spec_status=result.classification.input_spec_status,
            label=result.classification.label,
            display_label=result.classification.display_label,
            confidence=result.classification.confidence,
            is_valid=result.classification.is_valid,
            reason=result.classification.reason,
            notice=result.classification.notice,
        ),
    )


def _serialize_guide_record(record: AlphabetGuideRecord) -> AlphabetGuideResponse:
    skeleton_payload = None
    if record.skeleton is not None:
        skeleton_payload = AlphabetGuideSkeletonSchema(
            handedness=record.skeleton.handedness,
            landmarks=[
                AlphabetGuideLandmarkSchema(
                    index=point.index,
                    name=point.name,
                    x=point.x,
                    y=point.y,
                    z=point.z,
                )
                for point in record.skeleton.landmarks
            ],
            skeleton_edges=[[start, end] for start, end in record.skeleton.skeleton_edges],
            note=record.skeleton.note,
        )
    return AlphabetGuideResponse(
        letter=record.letter,
        supported_target=record.supported_target,
        status=record.status,
        available=record.available,
        source=record.source,
        specification_version=record.specification_version,
        skeleton=skeleton_payload,
        reason=record.reason,
        message=record.message,
    )


def create_alphabet_router(
    storage_root: Path,
    config: AlphabetConfig,
    service: AlphabetService | None = None,
    *,
    history_service: HistoryService | None = None,
) -> APIRouter:
    router = APIRouter(prefix="/api/alphabet", tags=["alphabet"])
    alphabet_service = service or AlphabetService(storage_root, config)
    processing = asyncio.Lock()

    @router.get("/config", response_model=AlphabetConfigResponse)
    def get_alphabet_config(response: Response) -> AlphabetConfigResponse:
        response.headers["Cache-Control"] = "no-store"
        return AlphabetConfigResponse(**alphabet_service.get_config_payload())

    @router.get("/guides", response_model=AlphabetGuideListResponse)
    def list_alphabet_guides(response: Response) -> AlphabetGuideListResponse:
        response.headers["Cache-Control"] = "no-store"
        overview, records = alphabet_service.list_guides()
        return AlphabetGuideListResponse(
            status=overview.status,
            total_target_letters=overview.total_target_letters,
            available_count=overview.available_count,
            source=overview.source,
            specification_version=overview.specification_version,
            reason=overview.reason,
            selection_filters_prediction=False,
            items=[
                AlphabetGuideListItemSchema(
                    letter=record.letter,
                    status=record.status,
                    available=record.available,
                    reason=record.reason,
                )
                for record in records
            ],
        )

    @router.get(
        "/guides/{letter}",
        response_model=AlphabetGuideResponse,
        responses={404: {"model": AlphabetErrorResponse}},
    )
    def get_alphabet_guide(letter: str, response: Response) -> AlphabetGuideResponse:
        response.headers["Cache-Control"] = "no-store"
        try:
            record = alphabet_service.get_guide(letter)
        except AlphabetError as error:
            raise _http_error(error.status, error.code, str(error)) from None
        return _serialize_guide_record(record)

    @router.post(
        "/frame",
        response_model=AlphabetFrameResponse,
        responses={
            status: {"model": AlphabetErrorResponse}
            for status in (400, 408, 409, 413, 415, 422, 503)
        },
        openapi_extra={
            "requestBody": {
                "required": True,
                "content": {
                    media_type: {"schema": {"type": "string", "format": "binary"}}
                    for media_type in SUPPORTED_IMAGE_MEDIA_TYPES
                },
            }
        },
    )
    async def process_alphabet_frame(
        request: Request,
        response: Response,
        input_mirrored: bool = Query(
            False,
            description=(
                "True only when horizontal mirroring is already baked into the uploaded frame pixels. "
                "Default is false; backend never flips pixels."
            ),
        ),
        frame_id: str | None = Query(
            None,
            description=(
                "Optional correlation token (1..64 safe ASCII characters) echoed back so frontend "
                "can ignore stale results. Generated automatically if omitted."
            ),
        ),
        save_attempt_id: str | None = Query(
            None,
            description=(
                "Optional canonical UUID for one-shot opt-in persistence of a valid real Alphabet "
                "classification result produced by the server. Omit during live streaming."
            ),
        ),
    ) -> AlphabetFrameResponse:
        response.headers["Cache-Control"] = "no-store"

        # Từ chối mọi query parameter không được định nghĩa (bao gồm mọi nỗ lực truyền nhãn lọc dự đoán).
        unexpected_params = set(request.query_params.keys()) - ALLOWED_FRAME_QUERY_PARAMS
        if unexpected_params:
            raise _http_error(
                400,
                "unexpected_query_parameter",
                "Only 'input_mirrored', 'frame_id', and optional 'save_attempt_id' query parameters are accepted.",
            )

        if frame_id is not None and not FRAME_ID_PATTERN.fullmatch(frame_id):
            raise _http_error(
                400,
                "invalid_frame_id",
                "frame_id must be 1..64 ASCII characters from [A-Za-z0-9._:-].",
            )
        canonical_save_id = (
            _parse_canonical_uuid_query(save_attempt_id) if save_attempt_id is not None else None
        )
        correlation_id = frame_id if frame_id is not None else str(uuid4())

        media_type = request.headers.get("content-type", "").partition(";")[0].strip().lower()
        if media_type not in SUPPORTED_IMAGE_MEDIA_TYPES:
            raise _http_error(
                415,
                "unsupported_media_type",
                "Send raw JPEG (image/jpeg) or PNG (image/png) image bytes.",
            )

        content_length = request.headers.get("content-length")
        if content_length is not None:
            try:
                declared_size = int(content_length)
            except ValueError:
                declared_size = -1
            if declared_size < 0:
                raise _http_error(400, "invalid_content_length", "Invalid Content-Length header.")
            if declared_size > alphabet_service.config.max_bytes:
                raise _http_error(
                    413,
                    "frame_size_limit",
                    "Image frame exceeds the configured byte limit.",
                )

        # Thiết kế cho một request in-flight từ frontend; từ chối nhanh khi khung trước chưa xử lý xong.
        if processing.locked():
            raise _http_error(
                503,
                "processor_busy",
                "Another alphabet frame is currently being processed. Keep only one request in flight.",
            )

        async with processing:
            try:
                buffer = bytearray()
                with fail_after(alphabet_service.config.timeout_seconds):
                    async for chunk in request.stream():
                        if not chunk:
                            continue
                        if len(buffer) + len(chunk) > alphabet_service.config.max_bytes:
                            raise AlphabetError(
                                413,
                                "frame_size_limit",
                                "Image frame exceeds the configured byte limit.",
                            )
                        buffer.extend(chunk)
                    result = await run_in_threadpool(
                        alphabet_service.process_frame,
                        bytes(buffer),
                        media_type,
                        frame_id=correlation_id,
                        input_mirrored=input_mirrored,
                    )
            except AlphabetError as error:
                raise _http_error(error.status, error.code, str(error)) from None
            except ClientDisconnect:
                raise _http_error(400, "frame_upload_interrupted", "Frame upload was interrupted.") from None
            except TimeoutError:
                raise _http_error(408, "frame_timeout", "Alphabet frame processing timed out.") from None

        save_outcome: SavedAttemptOutcome | None = None
        if canonical_save_id is not None:
            if history_service is None:
                raise _http_error(
                    503,
                    "history_service_unavailable",
                    "History persistence service is not configured for alphabet recognition.",
                )
            try:
                save_outcome = await run_in_threadpool(
                    history_service.save_alphabet_attempt,
                    request_id=canonical_save_id,
                    frame_result=result,
                    explicit_frame_id=(frame_id is not None),
                    adapter_is_mock=alphabet_service.adapter_is_mock,
                )
            except HistoryError as error:
                raise _http_error(error.status, error.code, str(error)) from None

        return _serialize_frame_result(result, save_outcome=save_outcome)

    return router
