import asyncio
import ntpath
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Literal
from uuid import UUID, uuid4

from anyio import fail_after, open_file
from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool
from starlette.requests import ClientDisconnect

from ..core.storage import StorageError
from ..vision.clip import artifact_path, process_clip
from ..vision.config import VisionConfig
from ..vision.errors import VisionError
from ..vision.storage import vision_path


VIDEO_TYPES = ("video/mp4", "video/webm", "application/octet-stream")


class VideoMetadata(BaseModel):
    container: Literal["mp4", "webm"]
    width: int
    height: int
    fps: float
    frame_count: int
    duration_ms: float
    input_mirrored: bool


class ClipSummary(BaseModel):
    id: UUID
    status: Literal["ok", "insufficient_data"]
    pipeline_version: str
    video: VideoMetadata
    artifact_url: str


class ErrorDetail(BaseModel):
    code: str
    message: str


class ClipError(BaseModel):
    detail: ErrorDetail


def http_error(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status, detail={"code": code, "message": message})


def create_vision_router(storage_root: Path, config: VisionConfig) -> APIRouter:
    router = APIRouter(prefix="/api/vision", tags=["vision"])
    processing = asyncio.Lock()

    @router.post(
        "/clips", status_code=201, response_model=ClipSummary,
        responses={status: {"model": ClipError} for status in (400, 408, 413, 415, 422, 503)},
        openapi_extra={"requestBody": {"required": True, "content": {
            media_type: {"schema": {"type": "string", "format": "binary"}}
            for media_type in VIDEO_TYPES
        }}},
    )
    async def create_clip(
        request: Request,
        mirrored: bool = Query(
            False, description="True only if horizontal mirroring is baked into the uploaded pixels.",
        ),
        filename: str | None = Query(None, description="Optional basename. Never used for storage."),
    ):
        if filename is not None and (
            not filename or len(filename) > 255 or filename in {".", ".."}
            or "/" in filename or "\\" in filename or ntpath.splitdrive(filename)[0] or ntpath.isreserved(filename)
        ):
            raise http_error(400, "invalid_filename", "Expected a safe filename without a path.")
        media_type = request.headers.get("content-type", "").partition(";")[0].strip().lower()
        if media_type not in VIDEO_TYPES:
            raise http_error(415, "unsupported_media_type", "Send raw MP4 or WebM video bytes.")
        content_length = request.headers.get("content-length")
        if content_length is not None:
            try:
                size = int(content_length)
            except ValueError:
                size = -1
            if size < 0:
                raise http_error(400, "invalid_content_length", "Invalid Content-Length.")
            if size > config.max_bytes:
                raise http_error(413, "upload_size_limit", "Video exceeds the configured upload size.")
        if processing.locked():
            raise http_error(503, "processor_busy", "Another clip is being processed. Retry shortly.")

        async with processing:
            try:
                recordings = vision_path(storage_root, "recordings")
                recordings.mkdir(parents=True, exist_ok=True)
                with TemporaryDirectory(prefix=".clip-", dir=recordings) as staging:
                    upload = Path(staging) / "upload.bin"
                    size = 0
                    with fail_after(config.timeout_seconds):
                        async with await open_file(upload, "xb") as output:
                            async for chunk in request.stream():
                                size += len(chunk)
                                if size > config.max_bytes:
                                    raise VisionError(
                                        413, "upload_size_limit", "Video exceeds the configured upload size.",
                                    )
                                await output.write(chunk)
                    return await run_in_threadpool(process_clip, upload, storage_root, str(uuid4()), mirrored, config)
            except VisionError as error:
                raise http_error(error.status, error.code, str(error)) from None
            except ClientDisconnect:
                raise http_error(400, "upload_interrupted", "The video upload was interrupted.") from None
            except TimeoutError:
                raise http_error(408, "upload_timeout", "The video upload took too long.") from None
            except (OSError, StorageError):
                raise http_error(503, "storage_unavailable", "Local vision storage is unavailable.") from None

    @router.get(
        "/clips/{clip_id}/landmarks", response_class=FileResponse,
        responses={200: {"content": {"application/json": {}}}, 404: {"model": ClipError}},
    )
    def get_landmarks(clip_id: UUID):
        try:
            path = artifact_path(storage_root, str(clip_id))
            found = path.is_file()
        except (OSError, StorageError):
            found = False
        if not found:
            raise http_error(404, "clip_not_found", "No landmark artifact exists for this clip.")
        return FileResponse(path, media_type="application/json", headers={"Cache-Control": "no-store"})

    return router
