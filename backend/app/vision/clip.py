import json
import os
from contextlib import ExitStack
from dataclasses import asdict
from math import isfinite
from pathlib import Path
from tempfile import TemporaryDirectory
from time import monotonic
from typing import BinaryIO

from .config import VisionConfig
from .detector import open_detector
from .errors import VisionError
from .preprocessing import PIPELINE_VERSION, POINT_ORDER, normalize, skeleton_frame
from .storage import vision_path


def artifact_path(storage_root: Path, clip_id: str) -> Path:
    return vision_path(storage_root, f"landmarks/{clip_id}.json")


def check_mp4_boxes(path: Path, deadline: float):
    length = path.stat().st_size
    boxes = set()
    with path.open("rb") as clip:
        offset = 0
        while offset < length:
            check_deadline(deadline)
            clip.seek(offset)
            header = clip.read(8)
            size = int.from_bytes(header[:4], "big")
            header_size = 8
            if size == 1:
                size = int.from_bytes(clip.read(8), "big")
                header_size = 16
            elif size == 0:
                size = length - offset
            if size < header_size or size > length - offset:
                raise VisionError(422, "invalid_video", "MP4 contains a truncated box.")
            boxes.add(header[4:])
            offset += size
    if not {b"mdat", b"moov"}.issubset(boxes):
        raise VisionError(422, "invalid_video", "MP4 media or metadata is missing.")


def ebml_element(clip: BinaryIO) -> tuple[int, int | None]:
    def vint(max_length: int, keep_marker: bool):
        first = clip.read(1)
        size = 9 - first[0].bit_length() if first else 9
        if size > max_length:
            raise VisionError(422, "invalid_video", "Invalid WebM container header.")
        tail = clip.read(size - 1)
        if len(tail) != size - 1:
            raise VisionError(422, "invalid_video", "Truncated WebM container header.")
        value = int.from_bytes(first + tail, "big")
        marker = 1 << (7 * size)
        return value if keep_marker else value ^ marker, marker - 1

    element, _ = vint(4, True)
    size, unknown = vint(8, False)
    return element, None if size == unknown else size


def check_webm_header(path: Path):
    length = path.stat().st_size
    with path.open("rb") as clip:
        _, header_size = ebml_element(clip)
        if header_size is None or clip.tell() + header_size > min(length, 4096):
            raise VisionError(422, "invalid_video", "Invalid WebM container header.")
        header_end = clip.tell() + header_size
        webm = False
        while clip.tell() < header_end:
            element, size = ebml_element(clip)
            if size is None or clip.tell() + size > header_end:
                raise VisionError(422, "invalid_video", "Truncated WebM container header.")
            if element == 0x4282:
                webm = clip.read(size) == b"webm"
            else:
                clip.seek(size, os.SEEK_CUR)
        if not webm:
            raise VisionError(415, "unsupported_video", "The EBML container is not WebM.")

        element, size = ebml_element(clip)
        if element != 0x18538067 or (size is not None and clip.tell() + size > length):
            raise VisionError(422, "invalid_video", "WebM media segment is missing or truncated.")


def video_format(path: Path, deadline: float) -> str:
    with path.open("rb") as clip:
        header = clip.read(12)
    if not header:
        raise VisionError(422, "empty_video", "The video is empty.")
    if header[4:8] == b"ftyp" and header[8:12] != b"qt  ":
        check_mp4_boxes(path, deadline)
        return "mp4"
    if header.startswith(b"\x1a\x45\xdf\xa3"):
        check_webm_header(path)
        return "webm"
    raise VisionError(415, "unsupported_video", "Only MP4 and WebM video are supported.")


def check_dimensions(width: int, height: int, config: VisionConfig):
    if width <= 0 or height <= 0:
        raise VisionError(422, "invalid_video", "Video dimensions are unavailable.")
    if width > config.max_width or height > config.max_height:
        raise VisionError(413, "video_dimensions_limit", "Video exceeds the configured dimensions.")


def check_deadline(deadline: float):
    if monotonic() > deadline:
        raise VisionError(408, "processing_timeout", "The clip took too long to process.")


def decode(path: Path, container: str, storage_root: Path, mirrored: bool, config: VisionConfig, cv2, deadline: float):
    with ExitStack() as stack:
        capture = cv2.VideoCapture(str(path), cv2.CAP_FFMPEG, [cv2.CAP_PROP_N_THREADS, 2])
        stack.callback(capture.release)
        check_deadline(deadline)
        if not capture.isOpened():
            raise VisionError(422, "invalid_video", "Unable to open the video stream.")
        dimensions = (capture.get(cv2.CAP_PROP_FRAME_WIDTH), capture.get(cv2.CAP_PROP_FRAME_HEIGHT))
        if not all(isfinite(dimension) for dimension in dimensions):
            raise VisionError(422, "invalid_video", "Video dimensions are unavailable.")
        width, height = map(int, dimensions)
        check_dimensions(width, height, config)
        fps = capture.get(cv2.CAP_PROP_FPS)
        if not isfinite(fps) or fps <= 0:
            raise VisionError(422, "invalid_video", "Video frame rate is unavailable.")
        if fps > config.max_fps:
            raise VisionError(413, "video_fps_limit", "Video exceeds the configured frame rate.")
        reported_count = capture.get(cv2.CAP_PROP_FRAME_COUNT)
        if container == "mp4" and reported_count > 0:
            check_duration(reported_count, reported_count / fps, config)

        frames = []
        period = 1000 / fps
        decoder_origin = None
        detector = None
        detector_ms = -1
        while True:
            check_deadline(deadline)
            ok, bgr = capture.read()
            check_deadline(deadline)
            if not ok:
                break
            actual_height, actual_width = bgr.shape[:2]
            check_dimensions(actual_width, actual_height, config)
            if (actual_width, actual_height) != (width, height):
                raise VisionError(422, "invalid_video", "Video frame dimensions change within the clip.")

            decoder_ms = capture.get(cv2.CAP_PROP_POS_MSEC)
            previous = frames[-1].timestamp_ms if frames else -period
            if isfinite(decoder_ms) and decoder_ms >= 0 and decoder_origin is None:
                decoder_origin = decoder_ms - (previous + period)
            use_decoder = (
                decoder_origin is not None and isfinite(decoder_ms) and decoder_ms - decoder_origin > previous
            )
            timestamp_ms = decoder_ms - decoder_origin if use_decoder else previous + period
            check_duration(len(frames) + 1, (timestamp_ms + period) / 1000, config)
            if detector is None:
                detector = stack.enter_context(open_detector(storage_root, config))
            rgb = cv2.cvtColor(cv2.flip(bgr, 1) if mirrored else bgr, cv2.COLOR_BGR2RGB)
            detector_ms = max(round(timestamp_ms), detector_ms + 1)
            timestamp_source = "decoder" if use_decoder else "fps_estimate"
            try:
                frames.append(detector.frame(rgb, timestamp_ms, timestamp_source, detector_ms))
            except (ValueError, RuntimeError) as error:
                raise VisionError(503, "detector_error", "MediaPipe could not process the video frame.") from error

        if len(frames) < 2 or (container == "mp4" and 0 < len(frames) < reported_count):
            raise VisionError(422, "invalid_video", "Expected at least two complete video frames.")
        metadata = {
            "container": container, "width": width, "height": height, "fps": fps,
            "frame_count": len(frames), "duration_ms": frames[-1].timestamp_ms + period,
            "input_mirrored": mirrored,
        }
        return frames, metadata


def check_duration(frame_count: int, duration: float, config: VisionConfig):
    if frame_count > config.max_frames:
        raise VisionError(413, "video_frames_limit", "Video exceeds the configured frame count.")
    if duration > config.max_duration_seconds + 0.001:
        raise VisionError(413, "video_duration_limit", "Video exceeds the configured duration.")


def process_clip(path: Path, storage_root: Path, clip_id: str, mirrored: bool, config: VisionConfig) -> dict:
    deadline = monotonic() + config.timeout_seconds
    container = video_format(path, deadline)
    decoded_path = path.with_suffix(f".{container}")
    path.rename(decoded_path)
    try:
        import cv2
    except (ImportError, OSError) as error:
        raise VisionError(503, "decoder_unavailable", "Unable to load the OpenCV runtime.") from error
    try:
        frames, video = decode(decoded_path, container, storage_root, mirrored, config, cv2, deadline)
    except cv2.error as error:
        raise VisionError(422, "invalid_video", "OpenCV could not decode the video stream.") from error
    width, height = video["width"], video["height"]
    normalized = normalize(frames, width, height, config.target_frames, config.min_shoulder_scale_px)
    summary = {
        "id": clip_id, "status": normalized["status"], "pipeline_version": PIPELINE_VERSION,
        "video": video, "artifact_url": f"/api/vision/clips/{clip_id}/landmarks",
    }
    data = {
        **summary,
        "config": asdict(config),
        "point_order": POINT_ORDER,
        "raw": [
            {**asdict(frame), "mask": [point is not None for point in frame.points]}
            for frame in frames
        ],
        "normalized": normalized,
        "skeleton": [skeleton_frame(frame, width, height) for frame in frames],
    }
    destination = artifact_path(storage_root, clip_id)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix=".artifact-", dir=destination.parent) as staging:
        temporary = Path(staging) / "landmarks.json"
        with temporary.open("w", encoding="utf-8") as output:
            json.dump(data, output, allow_nan=False, separators=(",", ":"))
        check_deadline(deadline)
        # Xuất bản file hoàn chỉnh theo ID mới, không ghi đè artifact sẵn có.
        if os.name == "nt":
            temporary.rename(destination)
        else:
            os.link(temporary, destination)
    return summary
