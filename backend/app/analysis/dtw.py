import math
from dataclasses import dataclass
from time import monotonic

import numpy as np

from .config import AnalysisConfig
from .errors import AnalysisError


@dataclass(frozen=True)
class AlignedFramePair:
    """Một cặp khung đã căn chỉnh theo đường đi DTW đơn điệu."""

    user_frame_index: int
    reference_frame_index: int
    user_timestamp_ms: float
    reference_timestamp_ms: float
    cost: float
    raw_position_distance: float
    common_landmark_count: int
    union_landmark_count: int
    overlap_ratio: float


@dataclass(frozen=True)
class AdvancingSegment:
    """Một bước thời gian đồng tiến (u_end > u_start và r_end > r_start) tách từ đường DTW."""

    user_start_index: int
    user_end_index: int
    reference_start_index: int
    reference_end_index: int
    user_start_timestamp_ms: float
    user_end_timestamp_ms: float
    reference_start_timestamp_ms: float
    reference_end_timestamp_ms: float


@dataclass(frozen=True)
class DTWAlignmentResult:
    """Kết quả căn chỉnh DTW giữa hai chuỗi Landmarks đã chuẩn hóa."""

    algorithm: str
    user_frame_count: int
    reference_frame_count: int
    user_valid_frame_count: int
    reference_valid_frame_count: int
    effective_window_ratio: float
    total_cost: float
    normalized_cost: float
    mean_pair_overlap: float
    path: tuple[AlignedFramePair, ...]
    advancing_segments: tuple[AdvancingSegment, ...]


def _check_deadline(deadline: float | None) -> None:
    if deadline is not None and monotonic() > deadline:
        raise AnalysisError(
            408,
            "analysis_timeout",
            "Motion analysis exceeded the maximum allowed execution time.",
        )


def extract_strictly_advancing_segments(
    path: tuple[AlignedFramePair, ...],
) -> tuple[AdvancingSegment, ...]:
    """
    Trích các đoạn thời gian đồng tiến thực sự (cả user và reference đều tăng chỉ số khung)
    từ đường đi DTW nhằm tránh vector 0 giả và độ dài lặp do lặp chỉ số khung.
    """
    if len(path) < 2:
        return ()

    segments: list[AdvancingSegment] = []
    anchor = path[0]
    for step in path[1:]:
        if (
            step.user_frame_index > anchor.user_frame_index
            and step.reference_frame_index > anchor.reference_frame_index
        ):
            segments.append(
                AdvancingSegment(
                    user_start_index=anchor.user_frame_index,
                    user_end_index=step.user_frame_index,
                    reference_start_index=anchor.reference_frame_index,
                    reference_end_index=step.reference_frame_index,
                    user_start_timestamp_ms=anchor.user_timestamp_ms,
                    user_end_timestamp_ms=step.user_timestamp_ms,
                    reference_start_timestamp_ms=anchor.reference_timestamp_ms,
                    reference_end_timestamp_ms=step.reference_timestamp_ms,
                )
            )
            anchor = step

    # Nếu đoạn cuối chỉ một phía tiến thêm vài khung, mở rộng đầu cuối của đoạn cuối cùng
    # để phủ trọn chuỗi mà vẫn bảo toàn điều kiện đồng tiến chặt (end > start cho cả hai phía).
    final_step = path[-1]
    if segments and (
        anchor.user_frame_index != final_step.user_frame_index
        or anchor.reference_frame_index != final_step.reference_frame_index
    ):
        last = segments[-1]
        if (
            final_step.user_frame_index > last.user_start_index
            and final_step.reference_frame_index > last.reference_start_index
        ):
            segments[-1] = AdvancingSegment(
                user_start_index=last.user_start_index,
                user_end_index=final_step.user_frame_index,
                reference_start_index=last.reference_start_index,
                reference_end_index=final_step.reference_frame_index,
                user_start_timestamp_ms=last.user_start_timestamp_ms,
                user_end_timestamp_ms=final_step.user_timestamp_ms,
                reference_start_timestamp_ms=last.reference_start_timestamp_ms,
                reference_end_timestamp_ms=final_step.reference_timestamp_ms,
            )

    return tuple(segments)


def align_sequences_dtw(
    user_points: np.ndarray,
    user_mask: np.ndarray,
    user_timestamps_ms: tuple[float, ...],
    ref_points: np.ndarray,
    ref_mask: np.ndarray,
    ref_timestamps_ms: tuple[float, ...],
    active_indices: tuple[int, ...],
    config: AnalysisConfig,
    *,
    deadline: float | None = None,
) -> DTWAlignmentResult:
    """
    Hàm thuần căn chỉnh hai chuỗi Landmarks đã chuẩn hóa bằng DTW có dải Sakoe-Chiba chuẩn hóa.

    - Không coi điểm bị mask là 0 và không thưởng cho việc thiếu dữ liệu (thêm phạt tỉ lệ
      phần mốc thiếu khi tính chi phí chọn đường đi DTW, đồng thời từ chối ô có độ trùng khớp
      thấp hơn ngưỡng).
    - Giữ nguyên chỉ số khung và timestamp gốc của từng chuỗi sau khi lọc khung rỗng hoàn toàn.
    - Trả đường đi đơn điệu, bị chặn và danh sách đoạn đồng tiến để tính tiêu chí chuyển động.
    """
    _check_deadline(deadline)

    if user_points.ndim != 3 or ref_points.ndim != 3:
        raise AnalysisError(422, "invalid_sequence_shape", "Normalized landmark sequences must be 3D.")
    t_user, p_user, d_user = user_points.shape
    t_ref, p_ref, d_ref = ref_points.shape
    if p_user != p_ref or d_user != d_ref or d_user < 2:
        raise AnalysisError(
            422,
            "incompatible_sequence_shape",
            "User and reference landmark arrays do not have compatible point or coordinate dimensions.",
        )
    if t_user < config.min_valid_frames or t_ref < config.min_valid_frames:
        raise AnalysisError(
            422,
            "dtw_alignment_failed",
            "Both sequences must contain at least two frames for DTW alignment.",
        )
    if t_user > config.max_frames_per_sequence or t_ref > config.max_frames_per_sequence:
        raise AnalysisError(
            422,
            "sequence_limit_exceeded",
            f"Sequence length exceeds the maximum supported limit of {config.max_frames_per_sequence} frames.",
        )
    if t_user * t_ref > config.max_dtw_cells:
        raise AnalysisError(
            422,
            "sequence_limit_exceeded",
            f"DTW alignment matrix size ({t_user}x{t_ref}) exceeds the limit of {config.max_dtw_cells} cells.",
        )
    if not active_indices:
        raise AnalysisError(
            422,
            "dtw_alignment_failed",
            "No active landmarks are available for DTW alignment.",
        )

    idx_array = np.asarray(active_indices, dtype=np.intp)
    u_active_pts = user_points[:, idx_array, :]
    r_active_pts = ref_points[:, idx_array, :]
    u_active_mask = user_mask[:, idx_array]
    r_active_mask = ref_mask[:, idx_array]

    min_common = min(config.min_common_landmarks_per_pair, len(active_indices))

    # Lọc các khung có ít nhất min_common mốc hợp lệ, giữ nguyên chỉ số khung gốc.
    u_valid_indices = [int(i) for i in range(t_user) if int(np.count_nonzero(u_active_mask[i])) >= min_common]
    r_valid_indices = [int(j) for j in range(t_ref) if int(np.count_nonzero(r_active_mask[j])) >= min_common]

    if len(u_valid_indices) < config.min_valid_frames or len(r_valid_indices) < config.min_valid_frames:
        raise AnalysisError(
            422,
            "dtw_alignment_failed",
            "Insufficient valid frames with active landmarks to perform DTW alignment.",
        )

    if (len(u_valid_indices) / t_user) < config.min_valid_frame_ratio or (
        len(r_valid_indices) / t_ref
    ) < config.min_valid_frame_ratio:
        raise AnalysisError(
            422,
            "dtw_alignment_failed",
            "Valid landmark frame ratio is below the minimum threshold required for reliable DTW alignment.",
        )

    n_u = len(u_valid_indices)
    n_r = len(r_valid_indices)

    # Đảm bảo hành lang dải Sakoe-Chiba chuẩn hóa luôn liên thông giữa (0, 0) và (n_u - 1, n_r - 1).
    min_connected_band = max(1.0 / max(n_u - 1, 1), 1.0 / max(n_r - 1, 1)) + 1e-9
    effective_window = min(1.0, max(config.dtw_window_ratio, min_connected_band))

    inf = math.inf
    pair_cost = np.full((n_u, n_r), inf, dtype=np.float64)
    pair_raw_dist = np.full((n_u, n_r), inf, dtype=np.float64)
    pair_common = np.zeros((n_u, n_r), dtype=np.int32)
    pair_union = np.zeros((n_u, n_r), dtype=np.int32)

    u_norm_pos = [i / max(n_u - 1, 1) for i in range(n_u)]
    r_norm_pos = [j / max(n_r - 1, 1) for j in range(n_r)]

    for i_idx, u_frame in enumerate(u_valid_indices):
        _check_deadline(deadline)
        u_pos = u_norm_pos[i_idx]
        u_m = u_active_mask[u_frame]
        u_p = u_active_pts[u_frame]
        for j_idx, r_frame in enumerate(r_valid_indices):
            if abs(u_pos - r_norm_pos[j_idx]) > effective_window:
                continue
            r_m = r_active_mask[r_frame]
            common = u_m & r_m
            common_cnt = int(np.count_nonzero(common))
            if common_cnt < min_common:
                continue
            union_cnt = int(np.count_nonzero(u_m | r_m))
            if union_cnt <= 0:
                continue
            overlap = common_cnt / union_cnt
            if overlap < config.min_pair_landmark_overlap:
                continue

            diff = u_p[common] - r_active_pts[r_frame][common]
            distances = np.linalg.norm(diff, axis=1)
            raw_dist = float(np.mean(distances))
            if not math.isfinite(raw_dist):
                continue

            # Cộng phạt khi thiếu mốc trùng khớp để DTW không ưu tiên cặp mất dữ liệu.
            adjusted_cost = raw_dist + (1.0 - overlap) * config.missing_landmark_cost_penalty
            pair_cost[i_idx, j_idx] = adjusted_cost
            pair_raw_dist[i_idx, j_idx] = raw_dist
            pair_common[i_idx, j_idx] = common_cnt
            pair_union[i_idx, j_idx] = union_cnt

    if not math.isfinite(pair_cost[0, 0]) or not math.isfinite(pair_cost[n_u - 1, n_r - 1]):
        raise AnalysisError(
            422,
            "dtw_alignment_failed",
            "Start or end frames do not share enough compatible valid landmarks for DTW alignment.",
        )

    dp = np.full((n_u, n_r), inf, dtype=np.float64)
    # 0 = start, 1 = diag (i-1, j-1), 2 = up (i-1, j), 3 = left (i, j-1)
    backptr = np.zeros((n_u, n_r), dtype=np.int8)
    dp[0, 0] = pair_cost[0, 0]

    for i_idx in range(n_u):
        _check_deadline(deadline)
        for j_idx in range(n_r):
            if i_idx == 0 and j_idx == 0:
                continue
            cell_cost = pair_cost[i_idx, j_idx]
            if not math.isfinite(cell_cost):
                continue

            best_prev = inf
            best_dir = 0
            # Ưu tiên bước chéo khi chi phí bằng nhau để tái lập đường chéo chuẩn với chuỗi giống hệt.
            if i_idx > 0 and j_idx > 0 and dp[i_idx - 1, j_idx - 1] < best_prev:
                best_prev = dp[i_idx - 1, j_idx - 1]
                best_dir = 1
            if i_idx > 0 and dp[i_idx - 1, j_idx] < best_prev:
                best_prev = dp[i_idx - 1, j_idx]
                best_dir = 2
            if j_idx > 0 and dp[i_idx, j_idx - 1] < best_prev:
                best_prev = dp[i_idx, j_idx - 1]
                best_dir = 3

            if math.isfinite(best_prev):
                dp[i_idx, j_idx] = cell_cost + best_prev
                backptr[i_idx, j_idx] = best_dir

    total_cost = float(dp[n_u - 1, n_r - 1])
    if not math.isfinite(total_cost):
        raise AnalysisError(
            422,
            "dtw_alignment_failed",
            "No valid monotonic DTW alignment path exists within the window and overlap constraints.",
        )

    reversed_path: list[AlignedFramePair] = []
    i_idx, j_idx = n_u - 1, n_r - 1
    while True:
        u_frame = u_valid_indices[i_idx]
        r_frame = r_valid_indices[j_idx]
        common_cnt = int(pair_common[i_idx, j_idx])
        union_cnt = int(pair_union[i_idx, j_idx])
        reversed_path.append(
            AlignedFramePair(
                user_frame_index=u_frame,
                reference_frame_index=r_frame,
                user_timestamp_ms=float(user_timestamps_ms[u_frame]),
                reference_timestamp_ms=float(ref_timestamps_ms[r_frame]),
                cost=float(pair_cost[i_idx, j_idx]),
                raw_position_distance=float(pair_raw_dist[i_idx, j_idx]),
                common_landmark_count=common_cnt,
                union_landmark_count=union_cnt,
                overlap_ratio=float(common_cnt / union_cnt),
            )
        )
        if i_idx == 0 and j_idx == 0:
            break
        direction = int(backptr[i_idx, j_idx])
        if direction == 1:
            i_idx -= 1
            j_idx -= 1
        elif direction == 2:
            i_idx -= 1
        elif direction == 3:
            j_idx -= 1
        else:
            raise AnalysisError(422, "dtw_alignment_failed", "Failed to reconstruct DTW alignment path.")

    reversed_path.reverse()
    if len(reversed_path) > config.max_path_entries:
        raise AnalysisError(
            422,
            "sequence_limit_exceeded",
            f"DTW alignment path length ({len(reversed_path)}) exceeds the maximum limit ({config.max_path_entries}).",
        )

    path = tuple(reversed_path)
    normalized_cost = total_cost / len(path)
    mean_overlap = sum(item.overlap_ratio for item in path) / len(path)
    advancing_segments = extract_strictly_advancing_segments(path)

    return DTWAlignmentResult(
        algorithm="dtw-sakoe-chiba-v1",
        user_frame_count=t_user,
        reference_frame_count=t_ref,
        user_valid_frame_count=n_u,
        reference_valid_frame_count=n_r,
        effective_window_ratio=effective_window,
        total_cost=total_cost,
        normalized_cost=normalized_cost,
        mean_pair_overlap=mean_overlap,
        path=path,
        advancing_segments=advancing_segments,
    )
