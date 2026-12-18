from pathlib import Path
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response
from starlette.concurrency import run_in_threadpool

from ..recognition.adapter import RecognitionService
from ..recognition.config import RecognitionConfig
from ..recognition.errors import RecognitionError
from ..schemas.recognition import (
    RecognitionErrorResponse,
    RecognitionInputSummary,
    RecognitionModeStatus,
    RecognitionRequest,
    RecognitionResponse,
    RecognitionStatusResponse,
)


def _http_error(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status, detail={"code": code, "message": message})


def create_recognition_router(
    storage_root: Path,
    config: RecognitionConfig,
    service: RecognitionService | None = None,
) -> APIRouter:
    router = APIRouter(prefix="/api/recognition", tags=["recognition"])
    recognition_service = service or RecognitionService(storage_root, config)

    @router.get(
        "/status",
        response_model=RecognitionStatusResponse,
    )
    def get_recognition_status(response: Response) -> RecognitionStatusResponse:
        response.headers["Cache-Control"] = "no-store"
        mode_map = {
            mode_name: RecognitionModeStatus(**info)
            for mode_name, info in recognition_service.mode_status().items()
        }
        return RecognitionStatusResponse(
            default_mode=recognition_service.config.default_mode,
            supported_pipeline_versions=list(recognition_service.config.supported_pipeline_versions),
            modes=mode_map,
        )

    @router.post(
        "",
        response_model=RecognitionResponse,
        responses={
            404: {"model": RecognitionErrorResponse},
            422: {"model": RecognitionErrorResponse},
            503: {"model": RecognitionErrorResponse},
        },
    )
    async def recognize_clip(payload: RecognitionRequest) -> RecognitionResponse:
        try:
            result = await run_in_threadpool(
                recognition_service.recognize_clip,
                str(payload.clip_id),
                payload.mode,
            )
        except RecognitionError as error:
            raise _http_error(error.status, error.code, str(error)) from None

        return RecognitionResponse(
            clip_id=UUID(result.clip_id),
            status=result.status,
            mode=result.mode,
            is_mock=result.is_mock,
            adapter=result.adapter,
            pipeline_version=result.pipeline_version,
            label=result.label,
            mock_score=result.mock_score,
            score_is_synthetic=result.score_is_synthetic,
            score_note=result.score_note,
            rejection_reason=result.rejection_reason,
            input_summary=RecognitionInputSummary(
                normalized_shape=list(result.normalized_shape),
                raw_frame_count=result.raw_frame_count,
                valid_hand_frames=result.valid_hand_frames,
            ),
            notice=result.notice,
        )

    return router
