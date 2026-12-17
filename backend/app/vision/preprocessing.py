from dataclasses import dataclass
from math import hypot


PIPELINE_VERSION = "0.1.0-provisional"
POSE_INDICES = (11, 12, 13, 14, 15, 16, 23, 24)
POSE_NAMES = (
    "left_shoulder", "right_shoulder", "left_elbow", "right_elbow",
    "left_wrist", "right_wrist", "left_hip", "right_hip",
)
HAND_NAMES = (
    "wrist", "thumb_cmc", "thumb_mcp", "thumb_ip", "thumb_tip",
    "index_mcp", "index_pip", "index_dip", "index_tip", "middle_mcp",
    "middle_pip", "middle_dip", "middle_tip", "ring_mcp", "ring_pip",
    "ring_dip", "ring_tip", "pinky_mcp", "pinky_pip", "pinky_dip", "pinky_tip",
)
GROUPS = {"pose": POSE_NAMES, "left_hand": HAND_NAMES, "right_hand": HAND_NAMES}
POINT_ORDER = tuple(f"{group}.{name}" for group, names in GROUPS.items() for name in names)
HAND_EDGES = (
    (0, 1), (1, 2), (2, 3), (3, 4), (0, 5), (5, 6), (6, 7), (7, 8),
    (5, 9), (9, 10), (10, 11), (11, 12), (9, 13), (13, 14), (14, 15),
    (15, 16), (13, 17), (0, 17), (17, 18), (18, 19), (19, 20),
)
SKELETON_EDGES = (
    (0, 1), (0, 2), (2, 4), (1, 3), (3, 5), (0, 6), (1, 7), (6, 7),
) + tuple((start + offset, end + offset) for offset in (8, 29) for start, end in HAND_EDGES)


@dataclass(frozen=True)
class Landmark:
    x: float
    y: float
    z: float
    visibility: float | None = None
    presence: float | None = None


@dataclass(frozen=True)
class Frame:
    timestamp_ms: float
    timestamp_source: str
    points: tuple[Landmark | None, ...]
    handedness_scores: dict[str, float]


def normalize(frames: list[Frame], width: int, height: int, target_frames: int, min_scale_px: float) -> dict:
    spatial_frames = []
    for frame in frames:
        left, right = frame.points[:2]
        scale = None
        anchor = None
        reason = "missing_shoulders"
        if left is not None and right is not None:
            anchor = ((left.x + right.x) * width / 2, (left.y + right.y) * height / 2)
            scale = hypot((left.x - right.x) * width, (left.y - right.y) * height)
            reason = None if scale >= min_scale_px else "shoulder_scale_too_small"
        points = [
            [(point.x * width - anchor[0]) / scale, (point.y * height - anchor[1]) / scale]
            if reason is None and point is not None else None
            for point in frame.points
        ]
        spatial_frames.append({"anchor_px": anchor, "scale_px": scale, "reason": reason, "points": points})

    # Chỉ nội suy giữa hai khung liên tiếp có điểm hợp lệ để giữ khoảng mất dữ liệu.
    timeline = [frame.timestamp_ms for frame in frames]
    start, end = timeline[0], timeline[-1]
    timestamps = [start + (end - start) * index / (target_frames - 1) for index in range(target_frames)]
    timestamps[-1] = end
    samples = []
    cursor = 0
    for timestamp in timestamps:
        while cursor + 1 < len(timeline) and timeline[cursor + 1] <= timestamp:
            cursor += 1
        before = spatial_frames[cursor]["points"]
        if abs(timeline[cursor] - timestamp) <= 1e-6:
            samples.append(before)
            continue
        after = spatial_frames[cursor + 1]["points"]
        if abs(timeline[cursor + 1] - timestamp) <= 1e-6:
            samples.append(after)
            continue
        fraction = (timestamp - timeline[cursor]) / (timeline[cursor + 1] - timeline[cursor])
        samples.append([
            [a[axis] + fraction * (b[axis] - a[axis]) for axis in range(2)]
            if a is not None and b is not None else None
            for a, b in zip(before, after, strict=True)
        ])
    valid_times = sum(any(point is not None for point in sample[8:]) for sample in samples)
    return {
        "status": "ok" if valid_times >= 2 else "insufficient_data",
        "shape": [target_frames, len(POINT_ORDER), 2],
        "timestamps_ms": timestamps,
        "points": samples,
        "mask": [[point is not None for point in sample] for sample in samples],
        "spatial_frames": spatial_frames,
    }


def skeleton_frame(frame: Frame, width: int, height: int) -> dict:
    points = [
        [point.x * (width - 1), point.y * (height - 1)] if point is not None else None
        for point in frame.points
    ]
    return {
        "timestamp_ms": frame.timestamp_ms,
        "points_px": points,
        "edges": [(a, b) for a, b in SKELETON_EDGES if points[a] is not None and points[b] is not None],
    }
