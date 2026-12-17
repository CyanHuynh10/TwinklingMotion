import asyncio
import json
import os
import shutil
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from backend.app.core.settings import Settings
from backend.app.main import create_app
from backend.app.vision.config import VisionConfig
from backend.app.vision.preprocessing import POINT_ORDER, Frame, Landmark, normalize, skeleton_frame


def sample_frame(timestamp, points):
    return Frame(timestamp, "decoder", tuple(points + [None] * (len(POINT_ORDER) - len(points))), {})


class PreprocessingTests(unittest.TestCase):
    def test_translation_scale_and_interpolation_without_crossing_gaps(self):
        a = Landmark(.2, .4, 0)
        b = Landmark(.4, .4, 0)
        hand = Landmark(.5, .5, 0)
        first = [a, b] + [None] * 6 + [hand]
        shifted = [Landmark(p.x * 1.5 + .15, p.y * 1.5 + .05, p.z) if p else None for p in first]
        frames = [sample_frame(0, first), sample_frame(40, shifted), sample_frame(80, [a, a]), sample_frame(120, [])]
        result = normalize(frames, 100, 80, 7, 2)
        self.assertEqual(result["shape"], [7, 50, 2])
        self.assertEqual(result["timestamps_ms"], [0, 20, 40, 60, 80, 100, 120])
        self.assertEqual(result["status"], "ok")
        for row in result["points"][:3]:
            self.assertAlmostEqual(row[8][0], 1.0)
            self.assertAlmostEqual(row[8][1], .4)
        self.assertEqual([row[8] for row in result["mask"]], [True, True, True, False, False, False, False])
        self.assertEqual(result["spatial_frames"][2]["reason"], "shoulder_scale_too_small")
        self.assertEqual(result["spatial_frames"][3]["reason"], "missing_shoulders")
        self.assertEqual(normalize(frames[2:], 100, 80, 4, 2)["status"], "insufficient_data")

    def test_skeleton_only_connects_valid_points(self):
        frame = sample_frame(123.5, [Landmark(0, .5, 0), Landmark(1, .5, 0), None, Landmark(1, 1, 0)])
        skeleton = skeleton_frame(frame, 101, 51)
        self.assertEqual(skeleton["timestamp_ms"], 123.5)
        self.assertEqual(skeleton["points_px"][:4], [[0, 25], [100, 25], None, [100, 50]])
        self.assertEqual(skeleton["edges"], [(0, 1), (1, 3)])


class VisionApiTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.storage = self.folder / "storage"
        self.app = create_app(Settings(storage_root=self.storage, vision=VisionConfig(target_frames=9)))

    def request(self, method, path, chunks=(), *, query="", media_type="video/mp4", extra_headers=()):
        scope = {
            "type": "http", "asgi": {"spec_version": "2.4"}, "http_version": "1.1",
            "method": method, "path": path, "query_string": query.encode(),
            "headers": [(b"content-type", media_type.encode()), *extra_headers],
        }
        messages = []
        source = iter(chunks)

        async def receive():
            chunk = next(source, None)
            return {"type": "http.request", "body": chunk or b"", "more_body": chunk is not None}

        async def send(message):
            messages.append(message)

        asyncio.run(self.app(scope, receive, send))
        raw = b"".join(message.get("body", b"") for message in messages[1:])
        return messages[0]["status"], dict(messages[0]["headers"]), json.loads(raw) if raw.startswith(b"{") else raw

    def clip_bytes(self):
        import cv2
        import numpy as np

        video_path = self.folder / "blank.mp4"
        writer = cv2.VideoWriter(str(video_path), cv2.VideoWriter_fourcc(*"mp4v"), 10, (96, 64))
        self.assertTrue(writer.isOpened())
        try:
            for index in range(5):
                frame = np.full((64, 96, 3), index * 40, dtype=np.uint8)
                frame[:, 48:] += 20
                writer.write(frame)
        finally:
            writer.release()
        return video_path.read_bytes()

    def assert_uploads_clean(self):
        self.assertEqual(list((self.storage / "recordings").glob("*")), [])

    def test_error_and_limit_responses_clean_up(self):
        clip = self.clip_bytes()
        cases = (
            ((), "", "video/mp4", 422, "empty_video"),
            ((b"not video",), "", "video/mp4", 415, "unsupported_video"),
            ((clip[:-3],), "", "video/mp4", 422, "invalid_video"),
            ((clip,), "filename=..%5Coutside.mp4", "video/mp4", 400, "invalid_filename"),
            ((clip,), "filename=C%3Aoutside.mp4", "video/mp4", 400, "invalid_filename"),
            ((clip,), "", "text/plain", 415, "unsupported_media_type"),
            ((clip,), "", "video/mp4", 503, "detector_unavailable"),
        )
        for chunks, query, media_type, expected_status, code in cases:
            with self.subTest(code=code):
                status, _, body = self.request("POST", "/api/vision/clips", chunks, query=query, media_type=media_type)
                self.assertEqual((status, body["detail"]["code"]), (expected_status, code))
                self.assert_uploads_clean()
        for config, chunks, code in (
            (VisionConfig(max_bytes=8), (clip[:8], clip[8:]), "upload_size_limit"),
            (VisionConfig(max_width=90), (clip,), "video_dimensions_limit"),
            (VisionConfig(max_fps=8), (clip,), "video_fps_limit"),
            (VisionConfig(max_frames=2), (clip,), "video_frames_limit"),
            (VisionConfig(max_duration_seconds=.2), (clip,), "video_duration_limit"),
        ):
            with self.subTest(code=code):
                self.app = create_app(Settings(storage_root=self.storage, vision=config))
                status, _, body = self.request("POST", "/api/vision/clips", chunks)
                self.assertEqual((status, body["detail"]["code"]), (413, code))
                self.assert_uploads_clean()
        self.assertFalse((self.storage / "landmarks").exists())

    def test_decode_order_artifact_and_cors(self):
        intensities = []
        flipped = []

        class EmptyDetector:
            def frame(self, rgb, timestamp, source, detector_ms):
                intensities.append(rgb.mean())
                flipped.append(rgb[:, :48].mean() > rgb[:, 48:].mean())
                return Frame(timestamp, source, (None,) * len(POINT_ORDER), {})

        with patch("backend.app.vision.clip.open_detector") as fake_detector:
            fake_detector.return_value.__enter__.return_value = EmptyDetector()
            status, _, summary = self.request(
                "POST", "/api/vision/clips", (self.clip_bytes(),), query="filename=test.mp4&mirrored=true",
            )
        self.assertEqual(status, 201, summary)
        self.assertEqual(summary["status"], "insufficient_data")
        self.assertEqual(summary["video"]["frame_count"], 5)
        self.assertTrue(summary["video"]["input_mirrored"])
        self.assertTrue(all(flipped))
        self.assertEqual(intensities, sorted(set(intensities)))
        status, response_headers, data = self.request("GET", summary["artifact_url"])
        self.assertEqual(status, 200)
        self.assertEqual(response_headers[b"cache-control"], b"no-store")
        timestamps = [frame["timestamp_ms"] for frame in data["raw"]]
        for timestamp, expected in zip(timestamps, (0, 100, 200, 300, 400), strict=True):
            self.assertAlmostEqual(timestamp, expected)
        self.assertEqual(timestamps, [frame["timestamp_ms"] for frame in data["skeleton"]])
        self.assertFalse(any(frame["edges"] for frame in data["skeleton"]))
        self.assertEqual(data["normalized"]["shape"], [9, 50, 2])
        self.assertEqual([path.name for path in (self.storage / "landmarks").iterdir()], [f"{summary['id']}.json"])
        self.assert_uploads_clean()
        self.assertEqual(self.request("GET", "/api/vision/clips/00000000-0000-0000-0000-000000000000/landmarks")[0], 404)
        self.assertEqual(self.request("GET", "/api/vision/clips/database.sqlite3/landmarks")[0], 422)

        for origin, expected in ((b"http://localhost:5173", 200), (b"https://example.com", 400)):
            status, headers, _ = self.request("OPTIONS", "/api/vision/clips", extra_headers=(
                (b"origin", origin), (b"access-control-request-method", b"POST"),
                (b"access-control-request-headers", b"content-type"),
            ))
            self.assertEqual(status, expected)
            self.assertEqual(headers.get(b"access-control-allow-origin"), origin if expected == 200 else None)

    @unittest.skipUnless(os.environ.get("TWINKLING_MOTION_TEST_ASSETS"), "Local detector assets and a licensed video are required.")
    def test_real_mediapipe_on_webm_and_blank_mp4(self):
        assets = Path(os.environ["TWINKLING_MOTION_TEST_ASSETS"])
        models = self.storage / "models"
        models.mkdir(parents=True)
        for name in ("hand_landmarker.task", "pose_landmarker_lite.task"):
            shutil.copyfile(assets / name, models / name)
        clip = (assets / "Signer.webm").read_bytes()
        status, _, error = self.request("POST", "/api/vision/clips", (clip[:-80],), media_type="video/webm")
        self.assertEqual((status, error["detail"]["code"]), (422, "invalid_video"))
        status, _, summary = self.request("POST", "/api/vision/clips", (clip,), media_type="video/webm")
        self.assertEqual(status, 201, summary)
        self.assertEqual(summary["status"], "ok")
        _, _, data = self.request("GET", summary["artifact_url"])
        self.assertTrue(any(all((any(f["mask"][:8]), any(f["mask"][8:29]), any(f["mask"][29:]))) for f in data["raw"]))
        self.assertTrue(all(a["timestamp_ms"] < b["timestamp_ms"] for a, b in zip(data["raw"], data["raw"][1:])))
        self.assertTrue(any(frame["edges"] for frame in data["skeleton"]))

        status, _, summary = self.request("POST", "/api/vision/clips", (self.clip_bytes(),))
        self.assertEqual(status, 201, summary)
        self.assertEqual(summary["status"], "insufficient_data")
        _, _, data = self.request("GET", summary["artifact_url"])
        self.assertFalse(any(any(frame["mask"]) for frame in data["raw"]))
        self.assert_uploads_clean()
