import json
from collections.abc import Iterator
from pathlib import Path

from fastapi import APIRouter, Header, HTTPException, Path as ApiPath, Query, Response
from fastapi.responses import StreamingResponse
from starlette.concurrency import run_in_threadpool

from ..database.sqlite import Database
from ..dictionary.assets import parse_byte_range
from ..dictionary.errors import DictionaryError
from ..dictionary.service import (
    DEFAULT_LIST_LIMIT,
    MAX_LIST_LIMIT,
    MAX_QUERY_LENGTH,
    DictionaryService,
    ReferenceSampleView,
)
from ..schemas.dictionary import (
    DictionaryErrorResponse,
    ReferenceLandmarksResource,
    ReferenceSampleDetail,
    ReferenceVideoResource,
    VocabularyDetailResponse,
    VocabularyListResponse,
    VocabularySummary,
)

STREAM_CHUNK_BYTES = 64 * 1024


def _http_error(error: DictionaryError) -> HTTPException:
    return HTTPException(
        error.status,
        detail={"code": error.code, "message": str(error)},
        headers=error.headers or None,
    )


def _iter_file_range(path: Path, start: int, length: int) -> Iterator[bytes]:
    with path.open("rb") as stream:
        stream.seek(start)
        remaining = length
        while remaining > 0:
            chunk = stream.read(min(STREAM_CHUNK_BYTES, remaining))
            if not chunk:
                break
            remaining -= len(chunk)
            yield chunk


def serialize_reference_sample(sample: ReferenceSampleView) -> ReferenceSampleDetail:
    video_url = f"/api/dictionary/references/{sample.id}/video" if sample.video.available else None
    landmarks_url = (
        f"/api/dictionary/references/{sample.id}/landmarks" if sample.landmarks.available else None
    )
    return ReferenceSampleDetail(
        id=sample.id,
        vocabulary_id=sample.vocabulary_id,
        video=ReferenceVideoResource(
            configured=sample.video.configured,
            available=sample.video.available,
            status=sample.video.status,
            url=video_url,
            mime_type=sample.video.mime_type,
            size_bytes=sample.video.size_bytes,
            supports_range=sample.video.available,
            reason=sample.video.reason,
        ),
        landmarks=ReferenceLandmarksResource(
            configured=sample.landmarks.configured,
            available=sample.landmarks.available,
            status=sample.landmarks.status,
            url=landmarks_url,
            mime_type="application/json" if sample.landmarks.available else None,
            pipeline_version=sample.landmarks.pipeline_version,
            artifact_status=sample.landmarks.artifact_status,
            has_skeleton=sample.landmarks.has_skeleton,
            point_count=sample.landmarks.point_count,
            frame_count=sample.landmarks.frame_count,
            normalized_shape=(
                list(sample.landmarks.normalized_shape)
                if sample.landmarks.normalized_shape is not None
                else None
            ),
            reason=sample.landmarks.reason,
        ),
    )


_to_sample_detail = serialize_reference_sample


def create_dictionary_router(
    database: Database,
    storage_root: Path,
    service: DictionaryService | None = None,
) -> APIRouter:
    router = APIRouter(prefix="/api/dictionary", tags=["dictionary"])
    dictionary_service = service or DictionaryService(database, storage_root)

    @router.get(
        "/vocabulary",
        response_model=VocabularyListResponse,
        responses={
            503: {"model": DictionaryErrorResponse},
        },
    )
    async def list_vocabulary(
        response: Response,
        q: str | None = Query(default=None, max_length=MAX_QUERY_LENGTH),
        limit: int = Query(default=DEFAULT_LIST_LIMIT, ge=1, le=MAX_LIST_LIMIT),
        offset: int = Query(default=0, ge=0, le=100_000),
    ) -> VocabularyListResponse:
        response.headers["Cache-Control"] = "no-store"
        try:
            listing = await run_in_threadpool(
                dictionary_service.list_vocabulary,
                q=q,
                limit=limit,
                offset=offset,
            )
        except DictionaryError as error:
            raise _http_error(error) from None

        return VocabularyListResponse(
            items=[
                VocabularySummary(
                    id=item.id,
                    term=item.term,
                    reference_count=item.reference_count,
                    available_video_count=item.available_video_count,
                    available_landmarks_count=item.available_landmarks_count,
                    has_video=item.has_video,
                    has_landmarks=item.has_landmarks,
                )
                for item in listing.items
            ],
            total=listing.total,
            limit=listing.limit,
            offset=listing.offset,
            query=listing.query,
            has_more=listing.has_more,
        )

    @router.get(
        "/vocabulary/{vocabulary_id}",
        response_model=VocabularyDetailResponse,
        responses={
            404: {"model": DictionaryErrorResponse},
            503: {"model": DictionaryErrorResponse},
        },
    )
    async def get_vocabulary_detail(
        response: Response,
        vocabulary_id: int = ApiPath(..., ge=1),
    ) -> VocabularyDetailResponse:
        response.headers["Cache-Control"] = "no-store"
        try:
            detail = await run_in_threadpool(dictionary_service.get_vocabulary_detail, vocabulary_id)
        except DictionaryError as error:
            raise _http_error(error) from None

        return VocabularyDetailResponse(
            id=detail.id,
            term=detail.term,
            reference_count=detail.reference_count,
            available_video_count=detail.available_video_count,
            available_landmarks_count=detail.available_landmarks_count,
            has_video=detail.has_video,
            has_landmarks=detail.has_landmarks,
            references=[_to_sample_detail(sample) for sample in detail.references],
        )

    @router.get(
        "/references/{reference_id}/video",
        responses={
            200: {
                "content": {"video/mp4": {}, "video/webm": {}},
                "description": "Reference video stream.",
            },
            206: {
                "content": {"video/mp4": {}, "video/webm": {}},
                "description": "Partial reference video stream for browser seeking.",
            },
            404: {"model": DictionaryErrorResponse},
            416: {"model": DictionaryErrorResponse},
            422: {"model": DictionaryErrorResponse},
            503: {"model": DictionaryErrorResponse},
        },
    )
    async def get_reference_video(
        reference_id: int = ApiPath(..., ge=1),
        range_header: str | None = Header(default=None, alias="Range"),
    ) -> StreamingResponse:
        try:
            asset = await run_in_threadpool(dictionary_service.get_reference_video, reference_id)
            if range_header is not None:
                start, end = parse_byte_range(range_header, asset.size_bytes)
                length = end - start + 1
                headers = {
                    "Accept-Ranges": "bytes",
                    "Content-Range": f"bytes {start}-{end}/{asset.size_bytes}",
                    "Content-Length": str(length),
                    "Content-Disposition": "inline",
                    "Cache-Control": "no-store",
                }
                return StreamingResponse(
                    _iter_file_range(asset.path, start, length),
                    status_code=206,
                    media_type=asset.mime_type,
                    headers=headers,
                )
        except DictionaryError as error:
            raise _http_error(error) from None

        headers = {
            "Accept-Ranges": "bytes",
            "Content-Length": str(asset.size_bytes),
            "Content-Disposition": "inline",
            "Cache-Control": "no-store",
        }
        return StreamingResponse(
            _iter_file_range(asset.path, 0, asset.size_bytes),
            status_code=200,
            media_type=asset.mime_type,
            headers=headers,
        )

    @router.get(
        "/references/{reference_id}/landmarks",
        responses={
            200: {
                "content": {"application/json": {}},
                "description": "Preserved reference landmarks artifact JSON.",
            },
            404: {"model": DictionaryErrorResponse},
            422: {"model": DictionaryErrorResponse},
            503: {"model": DictionaryErrorResponse},
        },
    )
    async def get_reference_landmarks(
        reference_id: int = ApiPath(..., ge=1),
    ) -> Response:
        try:
            payload = await run_in_threadpool(dictionary_service.get_reference_landmarks, reference_id)
        except DictionaryError as error:
            raise _http_error(error) from None

        return Response(
            content=json.dumps(payload, ensure_ascii=False, allow_nan=False),
            media_type="application/json",
            headers={"Cache-Control": "no-store"},
        )

    return router
