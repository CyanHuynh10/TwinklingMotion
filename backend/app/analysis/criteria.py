import math
from dataclasses import dataclass
from typing import Literal

import numpy as np

from .config import (
    ACTIVE_POSE_MOTION_NAMES,
    HAND_JOINT_TRIPLES_RELATIVE,
    LEFT_ARM_NAMES,
    RIGHT_ARM_NAMES,
    TORSO_NAMES,
    AnalysisConfig,
)
from .dtw import AlignedFramePair, DTWAlignmentResult

CriterionStatus = Literal["ok", "unavailable"]
SeverityLevel = Literal["low", "moderate", "high", "unavailable"]


@dataclass(frozen=True)
class CriterionEvaluation:
    """Kết quả đánh giá một tiêu chí độc lập trên cặp chuỗi đã căn chỉnh DTW."""

    name: str
    method: str
    status: CriterionStatus
    distance: float | None
    score: float | None
    unit: str
    coverage: float
    valid_observations: int
    total_observations: int
    weight: float
    distance_scale: float
    reason: str | None
    details: dict[str, float | int | str | None]


@dataclass(frozen=True)
class LandmarkDeviation:
    """Độ lệch định lượng của một mốc cụ thể để UI Phase 08 đánh dấu trên Skeleton."""

    name: str
    point_index: int
    mean_distance: float
    max_distance: float
    coverage: float


@dataclass(frozen=True)
class PeakFramePair:
    """Cặp khung đạt độ lệch lớn nhất của một nhóm mốc."""

    user_frame_index: int
    reference_frame_index: int
    user_timestamp_ms: float
    reference_timestamp_ms: float
    position_distance: float


@dataclass(frozen=True)
class GroupDeviation:
    """Tổng hợp sai lệch theo nhóm mốc có tên (không trộn tay trái/phải, không dùng mặt)."""

    group_name: str
    landmark_names: tuple[str, ...]
    landmark_indices: tuple[int, ...]
    status: CriterionStatus
    coverage: float
    position_distance: float | None
    position_score: float | None
    hand_shape_distance_rad: float | None
    hand_shape_score: float | None
    motion_direction_distance: float | None
    motion_direction_score: float | None
    motion_amplitude_distance: float | None
    motion_amplitude_score: float | None
    severity: SeverityLevel
    peak_frame_pair: PeakFramePair | None
    top_deviating_landmarks: tuple[LandmarkDeviation, ...]


@dataclass(frozen=True)
class FrameLandmarkError:
    """Sai lệch tại một khung cụ thể cho một mốc."""

    name: str
    point_index: int
    distance: float


@dataclass(frozen=True)
class RepresentativeFramePair:
    """Cặp thời điểm tiêu biểu phục vụ đối chiếu Skeleton ở Phase 08 (không sinh ảnh giả)."""

    kind: str
    user_frame_index: int
    reference_frame_index: int
    user_timestamp_ms: float
    reference_timestamp_ms: float
    metric_name: str
    metric_value: float
    metric_unit: str
    affected_groups: tuple[str, ...]
    affected_landmarks: tuple[FrameLandmarkError, ...]


@dataclass(frozen=True)
class FeedbackItem:
    """Phản hồi định lượng có căn cứ theo sai lệch so với mẫu tham chiếu đã chọn."""

    code: str
    criterion: str
    group: str | None
    severity: Literal["info", "low", "moderate", "high", "unavailable"]
    metric_name: str | None
    metric_value: float | None
    metric_unit: str | None
    message: str


@dataclass(frozen=True)
class MotionEvaluationResult:
    """Toàn bộ kết quả bốn tiêu chí, điểm tổng thể, sai lệch theo nhóm và phản hồi."""

    status: Literal["ok", "insufficient_data"]
    overall_score: float | None
    overall_reason: str | None
    criteria: dict[str, CriterionEvaluation]
    group_deviations: tuple[GroupDeviation, ...]
    representative_frame_pairs: tuple[RepresentativeFramePair, ...]
    feedback: tuple[FeedbackItem, ...]


def is_face_landmark(name: str) -> bool:
    lowered = name.strip().lower()
    return lowered.startswith("face.") or lowered.startswith("face_")


def map_distance_to_score(distance: float, scale: float) -> float:
    """
    Ánh xạ đơn điệu giảm distance (>= 0) sang thang điểm tương đồng [0, 100]:
        score = 100 * exp(-distance / scale)
    """
    if not math.isfinite(distance) or distance < 0.0:
        raise ValueError("Distance must be a finite non-negative number.")
    if not math.isfinite(scale) or scale <= 0.0:
        raise ValueError("Scale must be a finite positive number.")
    raw_score = 100.0 * math.exp(-distance / scale)
    return round(min(100.0, max(0.0, raw_score)), 2)


def classify_severity(score: float | None, config: AnalysisConfig) -> SeverityLevel:
    if score is None:
        return "unavailable"
    if score >= config.low_deviation_score_threshold:
        return "low"
    if score >= config.moderate_deviation_score_threshold:
        return "moderate"
    return "high"


def resolve_landmark_groups(point_order: tuple[str, ...]) -> dict[str, tuple[int, ...]]:
    """
    Giải nhóm mốc theo tên trong point_order (không khóa cứng 50 điểm),
    tuyệt đối loại trừ mọi mốc khuôn mặt và tách riêng tay trái/phải.
    """
    name_to_index = {name: idx for idx, name in enumerate(point_order) if not is_face_landmark(name)}
    groups: dict[str, list[int]] = {}

    left_hand = [idx for name, idx in name_to_index.items() if name.startswith("left_hand.")]
    right_hand = [idx for name, idx in name_to_index.items() if name.startswith("right_hand.")]
    left_arm = [name_to_index[name] for name in LEFT_ARM_NAMES if name in name_to_index]
    right_arm = [name_to_index[name] for name in RIGHT_ARM_NAMES if name in name_to_index]
    torso = [name_to_index[name] for name in TORSO_NAMES if name in name_to_index]

    assigned = set(left_hand) | set(right_hand) | set(left_arm) | set(right_arm) | set(torso)
    other_upper = [idx for name, idx in name_to_index.items() if idx not in assigned]

    if left_hand:
        groups["left_hand"] = left_hand
    if right_hand:
        groups["right_hand"] = right_hand
    if left_arm:
        groups["left_arm"] = left_arm
    if right_arm:
        groups["right_arm"] = right_arm
    if torso:
        groups["torso"] = torso
    if other_upper:
        groups["upper_body_other"] = other_upper

    return {key: tuple(indices) for key, indices in groups.items()}


def resolve_active_motion_indices(point_order: tuple[str, ...]) -> tuple[int, ...]:
    """
    Chọn tập mốc động phục vụ DTW và các tiêu chí chuyển động:
    ưu tiên hai bàn tay + khuỷu/cổ tay (tránh vai vốn là gốc chuẩn hóa), fallback toàn bộ mốc không phải mặt.
    """
    preferred: list[int] = []
    fallback: list[int] = []
    active_pose = set(ACTIVE_POSE_MOTION_NAMES)
    for idx, name in enumerate(point_order):
        if is_face_landmark(name):
            continue
        fallback.append(idx)
        if name.startswith("left_hand.") or name.startswith("right_hand.") or name in active_pose:
            preferred.append(idx)
    return tuple(preferred if preferred else fallback)


def resolve_hand_joint_triples(
    point_order: tuple[str, ...],
) -> dict[str, tuple[tuple[str, int, int, int], ...]]:
    """Giải các bộ ba khớp (joint_name, a_idx, vertex_idx, c_idx) riêng cho từng bàn tay từ point_order."""
    name_to_index = {name: idx for idx, name in enumerate(point_order)}
    result: dict[str, tuple[tuple[str, int, int, int], ...]] = {}
    for hand_group in ("left_hand", "right_hand"):
        triples: list[tuple[str, int, int, int]] = []
        for joint_name, a_rel, v_rel, c_rel in HAND_JOINT_TRIPLES_RELATIVE:
            a_name = f"{hand_group}.{a_rel}"
            v_name = f"{hand_group}.{v_rel}"
            c_name = f"{hand_group}.{c_rel}"
            if a_name in name_to_index and v_name in name_to_index and c_name in name_to_index:
                triples.append(
                    (
                        f"{hand_group}.{joint_name}",
                        name_to_index[a_name],
                        name_to_index[v_name],
                        name_to_index[c_name],
                    )
                )
        if triples:
            result[hand_group] = tuple(triples)
    return result


def _joint_angle_rad(
    point_a: np.ndarray,
    point_vertex: np.ndarray,
    point_c: np.ndarray,
    min_bone_norm: float,
) -> float | None:
    """Tính góc trong (radian, [0, pi]) tại đỉnh vertex; trả None nếu vector cạnh suy biến gần 0."""
    v1 = point_a - point_vertex
    v2 = point_c - point_vertex
    n1 = float(np.linalg.norm(v1))
    n2 = float(np.linalg.norm(v2))
    if not math.isfinite(n1) or not math.isfinite(n2) or n1 < min_bone_norm or n2 < min_bone_norm:
        return None
    cos_val = float(np.dot(v1, v2)) / (n1 * n2)
    if not math.isfinite(cos_val):
        return None
    clamped = min(1.0, max(-1.0, cos_val))
    return float(math.acos(clamped))


def evaluate_position(
    user_points: np.ndarray,
    user_mask: np.ndarray,
    ref_points: np.ndarray,
    ref_mask: np.ndarray,
    alignment: DTWAlignmentResult,
    active_indices: tuple[int, ...],
    all_group_indices: tuple[int, ...],
    config: AnalysisConfig,
) -> tuple[CriterionEvaluation, dict[int, list[float]], dict[int, int], list[tuple[AlignedFramePair, dict[int, float]]]]:
    """Tiêu chí 1: Vị trí — khoảng cách Euclidean trung bình trong hệ tọa độ đã chuẩn hóa."""
    active_set = set(active_indices)
    tracked_indices = tuple(sorted(set(all_group_indices) | active_set))
    per_point_errors: dict[int, list[float]] = {idx: [] for idx in tracked_indices}
    per_point_union: dict[int, int] = {idx: 0 for idx in tracked_indices}
    per_pair_errors: list[tuple[AlignedFramePair, dict[int, float]]] = []

    pair_mean_distances: list[float] = []
    common_total = 0
    union_total = 0

    for pair in alignment.path:
        u_idx = pair.user_frame_index
        r_idx = pair.reference_frame_index
        pair_dists: list[float] = []
        pair_point_map: dict[int, float] = {}
        for p_idx in tracked_indices:
            u_ok = bool(user_mask[u_idx, p_idx])
            r_ok = bool(ref_mask[r_idx, p_idx])
            if u_ok or r_ok:
                per_point_union[p_idx] += 1
                if p_idx in active_set:
                    union_total += 1
            if u_ok and r_ok:
                dist = float(np.linalg.norm(user_points[u_idx, p_idx] - ref_points[r_idx, p_idx]))
                if math.isfinite(dist):
                    per_point_errors[p_idx].append(dist)
                    pair_point_map[p_idx] = dist
                    if p_idx in active_set:
                        common_total += 1
                        pair_dists.append(dist)
        if pair_dists:
            pair_mean_distances.append(sum(pair_dists) / len(pair_dists))
        per_pair_errors.append((pair, pair_point_map))

    coverage = (common_total / union_total) if union_total > 0 else 0.0
    if not pair_mean_distances or common_total == 0:
        evaluation = CriterionEvaluation(
            name="position",
            method="euclidean_distance_normalized",
            status="unavailable",
            distance=None,
            score=None,
            unit="normalized_shoulder_width",
            coverage=round(coverage, 4),
            valid_observations=common_total,
            total_observations=union_total,
            weight=config.weight_position,
            distance_scale=config.position_distance_scale,
            reason="no_common_valid_landmarks",
            details={"aligned_pairs_evaluated": 0, "max_pair_distance": None},
        )
        return evaluation, per_point_errors, per_point_union, per_pair_errors

    if coverage < config.min_criterion_coverage:
        evaluation = CriterionEvaluation(
            name="position",
            method="euclidean_distance_normalized",
            status="unavailable",
            distance=None,
            score=None,
            unit="normalized_shoulder_width",
            coverage=round(coverage, 4),
            valid_observations=common_total,
            total_observations=union_total,
            weight=config.weight_position,
            distance_scale=config.position_distance_scale,
            reason="insufficient_landmark_coverage",
            details={
                "aligned_pairs_evaluated": len(pair_mean_distances),
                "min_required_coverage": config.min_criterion_coverage,
            },
        )
        return evaluation, per_point_errors, per_point_union, per_pair_errors

    mean_distance = sum(pair_mean_distances) / len(pair_mean_distances)
    max_pair_distance = max(pair_mean_distances)
    score = map_distance_to_score(mean_distance, config.position_distance_scale)
    evaluation = CriterionEvaluation(
        name="position",
        method="euclidean_distance_normalized",
        status="ok",
        distance=round(mean_distance, 6),
        score=score,
        unit="normalized_shoulder_width",
        coverage=round(coverage, 4),
        valid_observations=common_total,
        total_observations=union_total,
        weight=config.weight_position,
        distance_scale=config.position_distance_scale,
        reason=None,
        details={
            "aligned_pairs_evaluated": len(pair_mean_distances),
            "max_pair_distance": round(max_pair_distance, 6),
        },
    )
    return evaluation, per_point_errors, per_point_union, per_pair_errors


def evaluate_hand_shape(
    user_points: np.ndarray,
    user_mask: np.ndarray,
    ref_points: np.ndarray,
    ref_mask: np.ndarray,
    alignment: DTWAlignmentResult,
    point_order: tuple[str, ...],
    config: AnalysisConfig,
) -> tuple[
    CriterionEvaluation,
    dict[str, tuple[float | None, float | None]],
    tuple[AlignedFramePair, float, tuple[str, ...]] | None,
]:
    """Tiêu chí 2: Hình dạng bàn tay — phân tích góc khớp theo bộ ba giải phẫu riêng từng bàn tay."""
    triples_by_hand = resolve_hand_joint_triples(point_order)
    if not triples_by_hand:
        return (
            CriterionEvaluation(
                name="hand_shape",
                method="joint_angle_analysis",
                status="unavailable",
                distance=None,
                score=None,
                unit="radians",
                coverage=0.0,
                valid_observations=0,
                total_observations=0,
                weight=config.weight_hand_shape,
                distance_scale=config.hand_shape_distance_scale_rad,
                reason="no_configured_hand_joints_in_point_order",
                details={"degenerate_observations": 0, "mean_angle_diff_deg": None},
            ),
            {},
            None,
        )

    all_diffs: list[float] = []
    diffs_by_hand: dict[str, list[float]] = {hand: [] for hand in triples_by_hand}
    union_by_hand: dict[str, int] = {hand: 0 for hand in triples_by_hand}
    common_total = 0
    union_total = 0
    degenerate_count = 0

    peak_pair_info: tuple[AlignedFramePair, float, tuple[str, ...]] | None = None

    for pair in alignment.path:
        u_idx = pair.user_frame_index
        r_idx = pair.reference_frame_index
        pair_hand_diffs: dict[str, list[float]] = {}
        for hand_group, triples in triples_by_hand.items():
            for _, a_idx, v_idx, c_idx in triples:
                u_present = bool(user_mask[u_idx, a_idx] and user_mask[u_idx, v_idx] and user_mask[u_idx, c_idx])
                r_present = bool(ref_mask[r_idx, a_idx] and ref_mask[r_idx, v_idx] and ref_mask[r_idx, c_idx])
                if u_present or r_present:
                    union_total += 1
                    union_by_hand[hand_group] += 1
                if not (u_present and r_present):
                    continue
                u_angle = _joint_angle_rad(
                    user_points[u_idx, a_idx],
                    user_points[u_idx, v_idx],
                    user_points[u_idx, c_idx],
                    config.min_bone_norm,
                )
                r_angle = _joint_angle_rad(
                    ref_points[r_idx, a_idx],
                    ref_points[r_idx, v_idx],
                    ref_points[r_idx, c_idx],
                    config.min_bone_norm,
                )
                if u_angle is None or r_angle is None:
                    degenerate_count += 1
                    continue
                diff_rad = abs(u_angle - r_angle)
                if math.isfinite(diff_rad):
                    common_total += 1
                    all_diffs.append(diff_rad)
                    diffs_by_hand[hand_group].append(diff_rad)
                    pair_hand_diffs.setdefault(hand_group, []).append(diff_rad)

        if pair_hand_diffs:
            combined = [val for vals in pair_hand_diffs.values() for val in vals]
            pair_mean = sum(combined) / len(combined)
            ordered_hands = tuple(
                hand
                for hand, _ in sorted(
                    ((h, sum(v) / len(v)) for h, v in pair_hand_diffs.items()),
                    key=lambda item: item[1],
                    reverse=True,
                )
            )
            if peak_pair_info is None or pair_mean > peak_pair_info[1]:
                peak_pair_info = (pair, pair_mean, ordered_hands)

    coverage = (common_total / union_total) if union_total > 0 else 0.0
    hand_metrics: dict[str, tuple[float | None, float | None]] = {}
    for hand_group in triples_by_hand:
        hand_diffs = diffs_by_hand[hand_group]
        hand_union = union_by_hand[hand_group]
        hand_cov = (len(hand_diffs) / hand_union) if hand_union > 0 else 0.0
        if hand_diffs and hand_cov >= config.min_criterion_coverage:
            hand_mean = sum(hand_diffs) / len(hand_diffs)
            hand_metrics[hand_group] = (
                round(hand_mean, 6),
                map_distance_to_score(hand_mean, config.hand_shape_distance_scale_rad),
            )
        else:
            hand_metrics[hand_group] = (None, None)

    if common_total < config.min_hand_joint_observations:
        reason = (
            "degenerate_hand_geometry"
            if degenerate_count > 0 and common_total == 0
            else "insufficient_valid_hand_joints"
        )
        return (
            CriterionEvaluation(
                name="hand_shape",
                method="joint_angle_analysis",
                status="unavailable",
                distance=None,
                score=None,
                unit="radians",
                coverage=round(coverage, 4),
                valid_observations=common_total,
                total_observations=union_total,
                weight=config.weight_hand_shape,
                distance_scale=config.hand_shape_distance_scale_rad,
                reason=reason,
                details={
                    "degenerate_observations": degenerate_count,
                    "mean_angle_diff_deg": None,
                },
            ),
            hand_metrics,
            peak_pair_info,
        )

    if coverage < config.min_criterion_coverage:
        return (
            CriterionEvaluation(
                name="hand_shape",
                method="joint_angle_analysis",
                status="unavailable",
                distance=None,
                score=None,
                unit="radians",
                coverage=round(coverage, 4),
                valid_observations=common_total,
                total_observations=union_total,
                weight=config.weight_hand_shape,
                distance_scale=config.hand_shape_distance_scale_rad,
                reason="insufficient_hand_joint_coverage",
                details={
                    "degenerate_observations": degenerate_count,
                    "min_required_coverage": config.min_criterion_coverage,
                    "mean_angle_diff_deg": None,
                },
            ),
            hand_metrics,
            peak_pair_info,
        )

    mean_diff_rad = sum(all_diffs) / len(all_diffs)
    score = map_distance_to_score(mean_diff_rad, config.hand_shape_distance_scale_rad)
    evaluation = CriterionEvaluation(
        name="hand_shape",
        method="joint_angle_analysis",
        status="ok",
        distance=round(mean_diff_rad, 6),
        score=score,
        unit="radians",
        coverage=round(coverage, 4),
        valid_observations=common_total,
        total_observations=union_total,
        weight=config.weight_hand_shape,
        distance_scale=config.hand_shape_distance_scale_rad,
        reason=None,
        details={
            "mean_angle_diff_deg": round(math.degrees(mean_diff_rad), 2),
            "degenerate_observations": degenerate_count,
        },
    )
    return evaluation, hand_metrics, peak_pair_info


def evaluate_motion_direction(
    user_points: np.ndarray,
    user_mask: np.ndarray,
    ref_points: np.ndarray,
    ref_mask: np.ndarray,
    alignment: DTWAlignmentResult,
    active_indices: tuple[int, ...],
    groups: dict[str, tuple[int, ...]],
    config: AnalysisConfig,
) -> tuple[CriterionEvaluation, dict[str, tuple[float | None, float | None]]]:
    """
    Tiêu chí 3: Hướng chuyển động — Motion Vector trên các đoạn thời gian đồng tiến của DTW.
    Khoảng cách hướng: 1 - cos(theta) ∈ [0, 2].
    - Cả hai đứng yên (< min_motion_step_norm): không bịa góc; nếu toàn chuỗi đứng yên trả unavailable.
    - Chỉ một phía đứng yên trong khi phía kia di chuyển: ghi nhận sai lệch hướng (distance = 1.0).
    """
    segments = alignment.advancing_segments
    if not segments:
        return (
            CriterionEvaluation(
                name="motion_direction",
                method="motion_vector_cosine_distance",
                status="unavailable",
                distance=None,
                score=None,
                unit="cosine_distance",
                coverage=0.0,
                valid_observations=0,
                total_observations=0,
                weight=config.weight_motion_direction,
                distance_scale=config.motion_direction_distance_scale,
                reason="insufficient_temporal_steps",
                details={"advancing_segments": 0, "both_static_observations": 0, "one_sided_static_observations": 0},
            ),
            {},
        )

    per_point_dir_dists: dict[int, list[float]] = {idx: [] for idx in active_indices}
    all_dir_dists: list[float] = []
    common_step_obs = 0
    union_step_obs = 0
    both_static_count = 0
    one_sided_static_count = 0

    for seg in segments:
        for p_idx in active_indices:
            u_ok = bool(user_mask[seg.user_start_index, p_idx] and user_mask[seg.user_end_index, p_idx])
            r_ok = bool(ref_mask[seg.reference_start_index, p_idx] and ref_mask[seg.reference_end_index, p_idx])
            if u_ok or r_ok:
                union_step_obs += 1
            if not (u_ok and r_ok):
                continue
            common_step_obs += 1

            v_u = user_points[seg.user_end_index, p_idx] - user_points[seg.user_start_index, p_idx]
            v_r = ref_points[seg.reference_end_index, p_idx] - ref_points[seg.reference_start_index, p_idx]
            norm_u = float(np.linalg.norm(v_u))
            norm_r = float(np.linalg.norm(v_r))
            if not math.isfinite(norm_u) or not math.isfinite(norm_r):
                continue

            u_moving = norm_u >= config.min_motion_step_norm
            r_moving = norm_r >= config.min_motion_step_norm
            if not u_moving and not r_moving:
                both_static_count += 1
                continue
            if u_moving != r_moving:
                one_sided_static_count += 1
                dist = config.one_sided_static_direction_distance
            else:
                cos_sim = float(np.dot(v_u, v_r)) / (norm_u * norm_r)
                if not math.isfinite(cos_sim):
                    continue
                clamped = min(1.0, max(-1.0, cos_sim))
                dist = 1.0 - clamped

            all_dir_dists.append(dist)
            per_point_dir_dists[p_idx].append(dist)

    coverage = (common_step_obs / union_step_obs) if union_step_obs > 0 else 0.0

    group_metrics: dict[str, tuple[float | None, float | None]] = {}
    for group_name, indices in groups.items():
        g_vals = [val for idx in indices for val in per_point_dir_dists.get(idx, ())]
        if g_vals:
            g_mean = sum(g_vals) / len(g_vals)
            group_metrics[group_name] = (
                round(g_mean, 6),
                map_distance_to_score(g_mean, config.motion_direction_distance_scale),
            )
        else:
            group_metrics[group_name] = (None, None)

    if common_step_obs == 0 or coverage < config.min_criterion_coverage:
        return (
            CriterionEvaluation(
                name="motion_direction",
                method="motion_vector_cosine_distance",
                status="unavailable",
                distance=None,
                score=None,
                unit="cosine_distance",
                coverage=round(coverage, 4),
                valid_observations=len(all_dir_dists),
                total_observations=union_step_obs,
                weight=config.weight_motion_direction,
                distance_scale=config.motion_direction_distance_scale,
                reason="insufficient_motion_step_coverage",
                details={
                    "advancing_segments": len(segments),
                    "both_static_observations": both_static_count,
                    "one_sided_static_observations": one_sided_static_count,
                },
            ),
            group_metrics,
        )

    if not all_dir_dists:
        return (
            CriterionEvaluation(
                name="motion_direction",
                method="motion_vector_cosine_distance",
                status="unavailable",
                distance=None,
                score=None,
                unit="cosine_distance",
                coverage=round(coverage, 4),
                valid_observations=0,
                total_observations=union_step_obs,
                weight=config.weight_motion_direction,
                distance_scale=config.motion_direction_distance_scale,
                reason="static_or_near_zero_motion",
                details={
                    "advancing_segments": len(segments),
                    "both_static_observations": both_static_count,
                    "one_sided_static_observations": one_sided_static_count,
                },
            ),
            group_metrics,
        )

    mean_dir_distance = sum(all_dir_dists) / len(all_dir_dists)
    score = map_distance_to_score(mean_dir_distance, config.motion_direction_distance_scale)
    mean_angle_deg = round(math.degrees(math.acos(min(1.0, max(-1.0, 1.0 - mean_dir_distance)))), 2)
    evaluation = CriterionEvaluation(
        name="motion_direction",
        method="motion_vector_cosine_distance",
        status="ok",
        distance=round(mean_dir_distance, 6),
        score=score,
        unit="cosine_distance",
        coverage=round(coverage, 4),
        valid_observations=len(all_dir_dists),
        total_observations=union_step_obs,
        weight=config.weight_motion_direction,
        distance_scale=config.motion_direction_distance_scale,
        reason=None,
        details={
            "advancing_segments": len(segments),
            "equivalent_angle_deg": mean_angle_deg,
            "both_static_observations": both_static_count,
            "one_sided_static_observations": one_sided_static_count,
        },
    )
    return evaluation, group_metrics


def evaluate_motion_amplitude(
    user_points: np.ndarray,
    user_mask: np.ndarray,
    ref_points: np.ndarray,
    ref_mask: np.ndarray,
    alignment: DTWAlignmentResult,
    active_indices: tuple[int, ...],
    groups: dict[str, tuple[int, ...]],
    config: AnalysisConfig,
) -> tuple[CriterionEvaluation, dict[str, tuple[float | None, float | None]]]:
    """
    Tiêu chí 4: Biên độ chuyển động — Landmark Displacement tương đối trên các đoạn đồng tiến DTW.
    Không chia cho thời gian (không chấm tốc độ), không cộng độ dài lặp DTW và độc lập với dịch chuyển tĩnh.
    Với mỗi mốc p có tổng dịch chuyển đáng kể:
        e_amp(p) = sum_s | ||Δp_user,s|| - ||Δp_ref,s|| | / sum_s max(||Δp_user,s||, ||Δp_ref,s||) ∈ [0, 1].
    """
    segments = alignment.advancing_segments
    if not segments:
        return (
            CriterionEvaluation(
                name="motion_amplitude",
                method="relative_landmark_displacement",
                status="unavailable",
                distance=None,
                score=None,
                unit="relative_displacement_ratio",
                coverage=0.0,
                valid_observations=0,
                total_observations=0,
                weight=config.weight_motion_amplitude,
                distance_scale=config.motion_amplitude_distance_scale,
                reason="insufficient_temporal_steps",
                details={
                    "advancing_segments": 0,
                    "mean_user_displacement": None,
                    "mean_reference_displacement": None,
                    "amplitude_ratio": None,
                },
            ),
            {},
        )

    common_step_obs = 0
    union_step_obs = 0
    per_point_error: dict[int, float] = {}
    user_disps: list[float] = []
    ref_disps: list[float] = []
    static_landmarks = 0

    for p_idx in active_indices:
        num = 0.0
        den = 0.0
        u_total = 0.0
        r_total = 0.0
        valid_steps = 0
        for seg in segments:
            u_ok = bool(user_mask[seg.user_start_index, p_idx] and user_mask[seg.user_end_index, p_idx])
            r_ok = bool(ref_mask[seg.reference_start_index, p_idx] and ref_mask[seg.reference_end_index, p_idx])
            if u_ok or r_ok:
                union_step_obs += 1
            if not (u_ok and r_ok):
                continue
            common_step_obs += 1
            valid_steps += 1
            d_u = float(np.linalg.norm(user_points[seg.user_end_index, p_idx] - user_points[seg.user_start_index, p_idx]))
            d_r = float(np.linalg.norm(ref_points[seg.reference_end_index, p_idx] - ref_points[seg.reference_start_index, p_idx]))
            if not math.isfinite(d_u) or not math.isfinite(d_r):
                continue
            u_total += d_u
            r_total += d_r
            num += abs(d_u - d_r)
            den += max(d_u, d_r)

        if valid_steps == 0:
            continue
        if den < config.min_total_displacement:
            static_landmarks += 1
            continue
        per_point_error[p_idx] = min(1.0, max(0.0, num / den))
        user_disps.append(u_total)
        ref_disps.append(r_total)

    coverage = (common_step_obs / union_step_obs) if union_step_obs > 0 else 0.0

    group_metrics: dict[str, tuple[float | None, float | None]] = {}
    for group_name, indices in groups.items():
        g_vals = [per_point_error[idx] for idx in indices if idx in per_point_error]
        if g_vals:
            g_mean = sum(g_vals) / len(g_vals)
            group_metrics[group_name] = (
                round(g_mean, 6),
                map_distance_to_score(g_mean, config.motion_amplitude_distance_scale),
            )
        else:
            group_metrics[group_name] = (None, None)

    if common_step_obs == 0 or coverage < config.min_criterion_coverage:
        return (
            CriterionEvaluation(
                name="motion_amplitude",
                method="relative_landmark_displacement",
                status="unavailable",
                distance=None,
                score=None,
                unit="relative_displacement_ratio",
                coverage=round(coverage, 4),
                valid_observations=len(per_point_error),
                total_observations=union_step_obs,
                weight=config.weight_motion_amplitude,
                distance_scale=config.motion_amplitude_distance_scale,
                reason="insufficient_displacement_coverage",
                details={
                    "advancing_segments": len(segments),
                    "static_landmarks": static_landmarks,
                    "mean_user_displacement": None,
                    "mean_reference_displacement": None,
                    "amplitude_ratio": None,
                },
            ),
            group_metrics,
        )

    if not per_point_error:
        return (
            CriterionEvaluation(
                name="motion_amplitude",
                method="relative_landmark_displacement",
                status="unavailable",
                distance=None,
                score=None,
                unit="relative_displacement_ratio",
                coverage=round(coverage, 4),
                valid_observations=0,
                total_observations=union_step_obs,
                weight=config.weight_motion_amplitude,
                distance_scale=config.motion_amplitude_distance_scale,
                reason="static_or_near_zero_displacement",
                details={
                    "advancing_segments": len(segments),
                    "static_landmarks": static_landmarks,
                    "mean_user_displacement": 0.0,
                    "mean_reference_displacement": 0.0,
                    "amplitude_ratio": None,
                },
            ),
            group_metrics,
        )

    mean_amp_error = sum(per_point_error.values()) / len(per_point_error)
    mean_u_disp = sum(user_disps) / len(user_disps)
    mean_r_disp = sum(ref_disps) / len(ref_disps)
    amp_ratio = round(mean_u_disp / mean_r_disp, 4) if mean_r_disp > 1e-9 else None
    score = map_distance_to_score(mean_amp_error, config.motion_amplitude_distance_scale)
    evaluation = CriterionEvaluation(
        name="motion_amplitude",
        method="relative_landmark_displacement",
        status="ok",
        distance=round(mean_amp_error, 6),
        score=score,
        unit="relative_displacement_ratio",
        coverage=round(coverage, 4),
        valid_observations=len(per_point_error),
        total_observations=union_step_obs,
        weight=config.weight_motion_amplitude,
        distance_scale=config.motion_amplitude_distance_scale,
        reason=None,
        details={
            "advancing_segments": len(segments),
            "static_landmarks": static_landmarks,
            "mean_user_displacement": round(mean_u_disp, 6),
            "mean_reference_displacement": round(mean_r_disp, 6),
            "amplitude_ratio": amp_ratio,
        },
    )
    return evaluation, group_metrics


def _build_group_deviations(
    point_order: tuple[str, ...],
    groups: dict[str, tuple[int, ...]],
    per_point_errors: dict[int, list[float]],
    per_point_union: dict[int, int],
    per_pair_errors: list[tuple[AlignedFramePair, dict[int, float]]],
    hand_shape_by_group: dict[str, tuple[float | None, float | None]],
    direction_by_group: dict[str, tuple[float | None, float | None]],
    amplitude_by_group: dict[str, tuple[float | None, float | None]],
    config: AnalysisConfig,
) -> tuple[GroupDeviation, ...]:
    group_results: list[GroupDeviation] = []

    for group_name, indices in groups.items():
        landmark_names = tuple(point_order[idx] for idx in indices)
        common_cnt = sum(len(per_point_errors.get(idx, ())) for idx in indices)
        union_cnt = sum(per_point_union.get(idx, 0) for idx in indices)
        coverage = (common_cnt / union_cnt) if union_cnt > 0 else 0.0

        all_pos = [val for idx in indices for val in per_point_errors.get(idx, ())]
        pos_dist = round(sum(all_pos) / len(all_pos), 6) if all_pos else None
        pos_score = map_distance_to_score(pos_dist, config.position_distance_scale) if pos_dist is not None else None

        hs_dist, hs_score = hand_shape_by_group.get(group_name, (None, None))
        dir_dist, dir_score = direction_by_group.get(group_name, (None, None))
        amp_dist, amp_score = amplitude_by_group.get(group_name, (None, None))

        available_scores = [s for s in (pos_score, hs_score, dir_score, amp_score) if s is not None]
        group_status: CriterionStatus = "ok" if available_scores else "unavailable"
        worst_score = min(available_scores) if available_scores else None
        severity = classify_severity(worst_score, config)

        peak_pair: PeakFramePair | None = None
        for pair, point_map in per_pair_errors:
            vals = [point_map[idx] for idx in indices if idx in point_map]
            if not vals:
                continue
            mean_val = sum(vals) / len(vals)
            if peak_pair is None or mean_val > peak_pair.position_distance:
                peak_pair = PeakFramePair(
                    user_frame_index=pair.user_frame_index,
                    reference_frame_index=pair.reference_frame_index,
                    user_timestamp_ms=pair.user_timestamp_ms,
                    reference_timestamp_ms=pair.reference_timestamp_ms,
                    position_distance=round(mean_val, 6),
                )

        landmark_devs: list[LandmarkDeviation] = []
        for idx in indices:
            vals = per_point_errors.get(idx, [])
            if not vals:
                continue
            u_cnt = per_point_union.get(idx, len(vals))
            landmark_devs.append(
                LandmarkDeviation(
                    name=point_order[idx],
                    point_index=idx,
                    mean_distance=round(sum(vals) / len(vals), 6),
                    max_distance=round(max(vals), 6),
                    coverage=round(len(vals) / u_cnt, 4) if u_cnt > 0 else 0.0,
                )
            )
        landmark_devs.sort(key=lambda item: (-item.mean_distance, item.point_index))

        group_results.append(
            GroupDeviation(
                group_name=group_name,
                landmark_names=landmark_names,
                landmark_indices=indices,
                status=group_status,
                coverage=round(coverage, 4),
                position_distance=pos_dist,
                position_score=pos_score,
                hand_shape_distance_rad=hs_dist,
                hand_shape_score=hs_score,
                motion_direction_distance=dir_dist,
                motion_direction_score=dir_score,
                motion_amplitude_distance=amp_dist,
                motion_amplitude_score=amp_score,
                severity=severity,
                peak_frame_pair=peak_pair,
                top_deviating_landmarks=tuple(landmark_devs[: config.max_top_landmarks_per_group]),
            )
        )

    return tuple(group_results)


def _build_representative_pairs(
    point_order: tuple[str, ...],
    groups: dict[str, tuple[int, ...]],
    active_indices: tuple[int, ...],
    per_pair_errors: list[tuple[AlignedFramePair, dict[int, float]]],
    peak_hand_shape_pair: tuple[AlignedFramePair, float, tuple[str, ...]] | None,
    config: AnalysisConfig,
) -> tuple[RepresentativeFramePair, ...]:
    """Chọn các cặp khung tiêu biểu từ đường đi DTW thực để UI Phase 08 nhảy tới mốc tương ứng."""
    if not per_pair_errors:
        return ()

    active_set = set(active_indices)
    index_to_group: dict[int, str] = {}
    for group_name, indices in groups.items():
        for idx in indices:
            index_to_group[idx] = group_name

    def _summarize_pair(
        kind: str,
        pair: AlignedFramePair,
        point_map: dict[int, float],
        metric_name: str,
        metric_value: float,
        metric_unit: str,
        forced_groups: tuple[str, ...] | None = None,
    ) -> RepresentativeFramePair:
        active_map = {idx: dist for idx, dist in point_map.items() if idx in active_set}
        sorted_landmarks = sorted(active_map.items(), key=lambda item: (-item[1], item[0]))
        top_landmarks = tuple(
            FrameLandmarkError(name=point_order[idx], point_index=idx, distance=round(dist, 6))
            for idx, dist in sorted_landmarks[:6]
        )
        if forced_groups is not None:
            affected_groups = forced_groups
        else:
            group_scores: dict[str, list[float]] = {}
            for idx, dist in active_map.items():
                g_name = index_to_group.get(idx)
                if g_name is not None:
                    group_scores.setdefault(g_name, []).append(dist)
            affected_groups = tuple(
                g_name
                for g_name, _ in sorted(
                    ((g, sum(vals) / len(vals)) for g, vals in group_scores.items()),
                    key=lambda item: (-item[1], item[0]),
                )[:3]
            )
        return RepresentativeFramePair(
            kind=kind,
            user_frame_index=pair.user_frame_index,
            reference_frame_index=pair.reference_frame_index,
            user_timestamp_ms=pair.user_timestamp_ms,
            reference_timestamp_ms=pair.reference_timestamp_ms,
            metric_name=metric_name,
            metric_value=round(metric_value, 6),
            metric_unit=metric_unit,
            affected_groups=affected_groups,
            affected_landmarks=top_landmarks,
        )

    selected: list[RepresentativeFramePair] = []
    used_keys: set[tuple[int, int]] = set()
    pair_lookup = {(pair.user_frame_index, pair.reference_frame_index): pmap for pair, pmap in per_pair_errors}

    # 1) Cặp khung có độ lệch vị trí lớn nhất trên nhóm mốc động.
    scored_pos_pairs = []
    for pair, pmap in per_pair_errors:
        active_vals = [dist for idx, dist in pmap.items() if idx in active_set]
        if active_vals:
            scored_pos_pairs.append((pair, pmap, sum(active_vals) / len(active_vals)))
    if scored_pos_pairs:
        peak_pair, peak_map, peak_val = max(scored_pos_pairs, key=lambda item: item[2])
        selected.append(
            _summarize_pair(
                "peak_position_deviation",
                peak_pair,
                peak_map,
                "position_distance",
                peak_val,
                "normalized_shoulder_width",
            )
        )
        used_keys.add((peak_pair.user_frame_index, peak_pair.reference_frame_index))

    # 2) Cặp khung có độ lệch góc khớp bàn tay lớn nhất (nếu khác cặp vị trí).
    if peak_hand_shape_pair is not None and len(selected) < config.max_representative_pairs:
        hs_pair, hs_val, hs_groups = peak_hand_shape_pair
        key = (hs_pair.user_frame_index, hs_pair.reference_frame_index)
        if key not in used_keys:
            selected.append(
                _summarize_pair(
                    "peak_hand_shape_deviation",
                    hs_pair,
                    pair_lookup.get(key, {}),
                    "hand_shape_angle_diff_rad",
                    hs_val,
                    "radians",
                    forced_groups=hs_groups,
                )
            )
            used_keys.add(key)

    # 3) Cặp khung trung vị theo tiến độ căn chỉnh để đối chiếu tổng thể.
    if len(selected) < config.max_representative_pairs:
        mid_pair, mid_map = per_pair_errors[len(per_pair_errors) // 2]
        key = (mid_pair.user_frame_index, mid_pair.reference_frame_index)
        if key not in used_keys:
            mid_active = [dist for idx, dist in mid_map.items() if idx in active_set]
            mid_val = (sum(mid_active) / len(mid_active)) if mid_active else mid_pair.raw_position_distance
            selected.append(
                _summarize_pair(
                    "median_alignment",
                    mid_pair,
                    mid_map,
                    "position_distance",
                    mid_val,
                    "normalized_shoulder_width",
                )
            )

    return tuple(selected[: config.max_representative_pairs])


def _group_label_vi(group_name: str) -> str:
    labels = {
        "left_hand": "bàn tay trái",
        "right_hand": "bàn tay phải",
        "left_arm": "cánh tay trái",
        "right_arm": "cánh tay phải",
        "torso": "thân trên",
        "upper_body_other": "nhóm mốc thân trên",
    }
    return labels.get(group_name, group_name)


def _criterion_label_vi(criterion_name: str) -> str:
    labels = {
        "position": "vị trí",
        "hand_shape": "hình dạng bàn tay",
        "motion_direction": "hướng chuyển động",
        "motion_amplitude": "biên độ chuyển động",
    }
    return labels.get(criterion_name, criterion_name)


def _build_feedback(
    overall_status: Literal["ok", "insufficient_data"],
    overall_score: float | None,
    criteria: dict[str, CriterionEvaluation],
    group_deviations: tuple[GroupDeviation, ...],
    config: AnalysisConfig,
) -> tuple[FeedbackItem, ...]:
    """Sinh phản hồi tiếng Việt có căn cứ định lượng từ sai lệch so với mẫu; không tuyên bố đúng/sai VSL."""
    items: list[FeedbackItem] = []

    # 1) Thông báo rõ từng tiêu chí không đủ dữ liệu đo.
    for name, crit in criteria.items():
        if crit.status != "ok":
            items.append(
                FeedbackItem(
                    code="criterion_unavailable",
                    criterion=name,
                    group=None,
                    severity="unavailable",
                    metric_name="coverage",
                    metric_value=crit.coverage,
                    metric_unit="ratio",
                    message=(
                        f"Không thể tính tiêu chí {_criterion_label_vi(name)} "
                        f"(lý do: {crit.reason}, độ phủ hợp lệ: {crit.coverage:.0%})."
                    ),
                )
            )

    # 2) Phản hồi định lượng cho các tiêu chí có sai lệch đáng kể so với mẫu.
    pos = criteria["position"]
    if pos.status == "ok" and pos.score is not None and pos.distance is not None:
        if pos.score < config.low_deviation_score_threshold:
            worst_group = max(
                (g for g in group_deviations if g.position_distance is not None),
                key=lambda g: g.position_distance or 0.0,
                default=None,
            )
            group_text = f" tại nhóm {_group_label_vi(worst_group.group_name)}" if worst_group else ""
            peak_text = ""
            if worst_group and worst_group.peak_frame_pair is not None:
                pk = worst_group.peak_frame_pair
                peak_text = (
                    f" (lớn nhất {pk.position_distance:.2f} độ rộng vai ở mốc "
                    f"{pk.user_timestamp_ms:.0f} ms của clip so với {pk.reference_timestamp_ms:.0f} ms của mẫu)"
                )
            items.append(
                FeedbackItem(
                    code="position_deviation",
                    criterion="position",
                    group=worst_group.group_name if worst_group else None,
                    severity=classify_severity(pos.score, config),
                    metric_name="position_distance",
                    metric_value=pos.distance,
                    metric_unit=pos.unit,
                    message=(
                        f"Độ lệch vị trí trung bình là {pos.distance:.2f} độ rộng vai so với mẫu"
                        f"{group_text}{peak_text}."
                    ),
                )
            )

    hs = criteria["hand_shape"]
    if hs.status == "ok" and hs.score is not None and hs.distance is not None:
        if hs.score < config.low_deviation_score_threshold:
            worst_hand = max(
                (g for g in group_deviations if g.hand_shape_distance_rad is not None),
                key=lambda g: g.hand_shape_distance_rad or 0.0,
                default=None,
            )
            deg_val = hs.details.get("mean_angle_diff_deg")
            hand_text = f" ở {_group_label_vi(worst_hand.group_name)}" if worst_hand else ""
            items.append(
                FeedbackItem(
                    code="hand_shape_deviation",
                    criterion="hand_shape",
                    group=worst_hand.group_name if worst_hand else None,
                    severity=classify_severity(hs.score, config),
                    metric_name="hand_shape_distance_rad",
                    metric_value=hs.distance,
                    metric_unit=hs.unit,
                    message=(
                        f"Góc khớp bàn tay lệch trung bình {deg_val}° ({hs.distance:.2f} rad) so với mẫu{hand_text}."
                    ),
                )
            )

    direction = criteria["motion_direction"]
    if direction.status == "ok" and direction.score is not None and direction.distance is not None:
        if direction.score < config.low_deviation_score_threshold:
            eq_deg = direction.details.get("equivalent_angle_deg")
            items.append(
                FeedbackItem(
                    code="motion_direction_deviation",
                    criterion="motion_direction",
                    group=None,
                    severity=classify_severity(direction.score, config),
                    metric_name="motion_direction_distance",
                    metric_value=direction.distance,
                    metric_unit=direction.unit,
                    message=(
                        f"Hướng chuyển động lệch trung bình {direction.distance:.2f} theo khoảng cách cosine "
                        f"(tương đương góc khoảng {eq_deg}°) so với quỹ đạo mẫu."
                    ),
                )
            )

    amp = criteria["motion_amplitude"]
    if amp.status == "ok" and amp.score is not None and amp.distance is not None:
        if amp.score < config.low_deviation_score_threshold:
            ratio = amp.details.get("amplitude_ratio")
            if isinstance(ratio, (int, float)) and ratio < 0.85:
                code = "motion_amplitude_smaller"
                trend = f"nhỏ hơn mẫu (tỉ lệ dịch chuyển trung bình {ratio:.2f}x)"
            elif isinstance(ratio, (int, float)) and ratio > 1.15:
                code = "motion_amplitude_larger"
                trend = f"lớn hơn mẫu (tỉ lệ dịch chuyển trung bình {ratio:.2f}x)"
            else:
                code = "motion_amplitude_deviation"
                trend = f"khác phân bố dịch chuyển theo nhịp mẫu (sai lệch tương đối {amp.distance:.0%})"
            items.append(
                FeedbackItem(
                    code=code,
                    criterion="motion_amplitude",
                    group=None,
                    severity=classify_severity(amp.score, config),
                    metric_name="motion_amplitude_distance",
                    metric_value=amp.distance,
                    metric_unit=amp.unit,
                    message=f"Biên độ chuyển động {trend}, độ lệch tương đối {amp.distance:.2f}.",
                )
            )

    # 3) Nếu tất cả tiêu chí đều đạt mức tương đồng cao so với mẫu, thêm một mục tóm tắt định lượng trung tính.
    if overall_status == "ok" and overall_score is not None and not items:
        items.append(
            FeedbackItem(
                code="high_similarity_to_reference",
                criterion="overall",
                group=None,
                severity="info",
                metric_name="overall_score",
                metric_value=overall_score,
                metric_unit="score_0_100",
                message=(
                    f"Mức tương đồng tổng thể đạt {overall_score:.1f}/100 so với mẫu tham chiếu đã chọn "
                    f"(cấu hình thử nghiệm {config.config_version}, chưa hiệu chỉnh bằng dữ liệu VSL thật)."
                ),
            )
        )

    return tuple(items[: config.max_feedback_items])


def evaluate_motion_criteria(
    user_points: np.ndarray,
    user_mask: np.ndarray,
    ref_points: np.ndarray,
    ref_mask: np.ndarray,
    point_order: tuple[str, ...],
    alignment: DTWAlignmentResult,
    config: AnalysisConfig,
) -> MotionEvaluationResult:
    """Chạy toàn bộ bốn tiêu chí, tổng hợp điểm 0–100 (nullable), nhóm sai lệch và phản hồi."""
    active_indices = resolve_active_motion_indices(point_order)
    groups = resolve_landmark_groups(point_order)
    all_group_indices = tuple(sorted({idx for indices in groups.values() for idx in indices}))

    pos_eval, per_point_errors, per_point_union, per_pair_errors = evaluate_position(
        user_points, user_mask, ref_points, ref_mask, alignment, active_indices, all_group_indices, config
    )
    hs_eval, hs_by_group, peak_hs_pair = evaluate_hand_shape(
        user_points, user_mask, ref_points, ref_mask, alignment, point_order, config
    )
    dir_eval, dir_by_group = evaluate_motion_direction(
        user_points, user_mask, ref_points, ref_mask, alignment, active_indices, groups, config
    )
    amp_eval, amp_by_group = evaluate_motion_amplitude(
        user_points, user_mask, ref_points, ref_mask, alignment, active_indices, groups, config
    )

    criteria = {
        "position": pos_eval,
        "hand_shape": hs_eval,
        "motion_direction": dir_eval,
        "motion_amplitude": amp_eval,
    }

    missing_criteria = [name for name, crit in criteria.items() if crit.status != "ok" or crit.score is None]
    if missing_criteria:
        overall_status: Literal["ok", "insufficient_data"] = "insufficient_data"
        overall_score: float | None = None
        overall_reason: str | None = (
            "Overall similarity score is omitted because required criteria are unavailable: "
            + ", ".join(missing_criteria)
            + "."
        )
    else:
        overall_status = "ok"
        weighted = sum(float(crit.score) * crit.weight for crit in criteria.values())
        overall_score = round(min(100.0, max(0.0, weighted)), 2)
        overall_reason = None

    group_deviations = _build_group_deviations(
        point_order,
        groups,
        per_point_errors,
        per_point_union,
        per_pair_errors,
        hs_by_group,
        dir_by_group,
        amp_by_group,
        config,
    )
    representative_pairs = _build_representative_pairs(
        point_order,
        groups,
        active_indices,
        per_pair_errors,
        peak_hs_pair,
        config,
    )
    feedback = _build_feedback(overall_status, overall_score, criteria, group_deviations, config)

    return MotionEvaluationResult(
        status=overall_status,
        overall_score=overall_score,
        overall_reason=overall_reason,
        criteria=criteria,
        group_deviations=group_deviations,
        representative_frame_pairs=representative_pairs,
        feedback=feedback,
    )
