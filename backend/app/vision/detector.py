from contextlib import ExitStack, contextmanager
from math import isfinite
from pathlib import Path

from .config import VisionConfig
from .errors import VisionError
from .preprocessing import HAND_NAMES, POSE_INDICES, Frame, Landmark
from .storage import vision_path


def valid_landmark(point, min_visibility: float | None = None) -> Landmark | None:
    if not all(value is not None and isfinite(value) for value in (point.x, point.y, point.z)):
        return None
    if not (0 <= point.x <= 1 and 0 <= point.y <= 1):
        return None
    visibility = point.visibility
    presence = point.presence
    if min_visibility is not None and (
        visibility is None or not isfinite(visibility) or visibility < min_visibility
        or (presence is not None and (not isfinite(presence) or presence < min_visibility))
    ):
        return None
    return Landmark(
        point.x, point.y, point.z,
        None if min_visibility is None else visibility,
        None if min_visibility is None else presence,
    )


class Detector:
    def __init__(self, media_pipe, pose, hands, config: VisionConfig):
        self.media_pipe = media_pipe
        self.pose = pose
        self.hands = hands
        self.config = config

    def frame(self, rgb, timestamp_ms: float, timestamp_source: str, detector_ms: int) -> Frame:
        image = self.media_pipe.Image(image_format=self.media_pipe.ImageFormat.SRGB, data=rgb)
        pose = self.pose.detect_for_video(image, detector_ms).pose_landmarks
        points = tuple(
            valid_landmark(pose[0][index], self.config.min_pose_visibility) if pose else None
            for index in POSE_INDICES
        )
        hands = self.hands.detect_for_video(image, detector_ms)
        sides = {}
        scores = {}
        for categories, landmarks in zip(hands.handedness, hands.hand_landmarks, strict=True):
            if not categories:
                continue
            category = categories[0]
            side = (category.category_name or "").lower()
            if (side not in {"left", "right"} or category.score is None or not isfinite(category.score)
                    or category.score < self.config.min_handedness_score):
                continue
            if side not in scores or category.score > scores[side]:
                scores[side] = category.score
                sides[side] = tuple(valid_landmark(point) for point in landmarks)
        absent = (None,) * len(HAND_NAMES)
        hand_points = sides.get("left", absent) + sides.get("right", absent)
        return Frame(timestamp_ms, timestamp_source, points + hand_points, scores)


@contextmanager
def open_detector(storage_root: Path, config: VisionConfig):
    hand_path = vision_path(storage_root, "models/hand_landmarker.task")
    pose_path = vision_path(storage_root, "models/pose_landmarker_lite.task")
    if not hand_path.is_file() or not pose_path.is_file():
        raise VisionError(503, "detector_unavailable", "Local MediaPipe task files are missing.")
    try:
        import mediapipe as mp
    except (ImportError, OSError) as error:
        raise VisionError(503, "detector_unavailable", "Unable to load the MediaPipe runtime.") from error
    vision = mp.tasks.vision
    with ExitStack() as stack:
        try:
            hand = stack.enter_context(vision.HandLandmarker.create_from_options(vision.HandLandmarkerOptions(
                base_options=mp.tasks.BaseOptions(model_asset_path=str(hand_path)),
                running_mode=vision.RunningMode.VIDEO, num_hands=2,
                min_hand_detection_confidence=config.detector_confidence,
                min_hand_presence_confidence=config.detector_confidence,
                min_tracking_confidence=config.detector_confidence,
            )))
            pose = stack.enter_context(vision.PoseLandmarker.create_from_options(vision.PoseLandmarkerOptions(
                base_options=mp.tasks.BaseOptions(model_asset_path=str(pose_path)),
                running_mode=vision.RunningMode.VIDEO, num_poses=1,
                min_pose_detection_confidence=config.detector_confidence,
                min_pose_presence_confidence=config.detector_confidence,
                min_tracking_confidence=config.detector_confidence,
            )))
        except (ValueError, RuntimeError, OSError) as error:
            raise VisionError(503, "detector_unavailable", "Unable to initialize local MediaPipe tasks.") from error
        yield Detector(mp, pose, hand, config)
