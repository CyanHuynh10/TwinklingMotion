import { findSkeletonFrameByTime } from './skeletonUtils';

export const PRACTICE_CRITERIA_ORDER = [
  {
    key: 'position',
    label: 'Vị trí',
    methodLabel: 'Euclidean Distance',
    description: 'Độ lệch vị trí không gian tương đối giữa các điểm Landmarks so với mẫu.',
  },
  {
    key: 'hand_shape',
    label: 'Hình dạng bàn tay',
    methodLabel: 'Joint Angle Analysis',
    description: 'Sai lệch góc khớp ngón tay và cấu hình bàn tay so với mẫu.',
  },
  {
    key: 'motion_direction',
    label: 'Hướng chuyển động',
    methodLabel: 'Motion Vector Cosine',
    description: 'Mức đồng hướng của quỹ đạo dịch chuyển các điểm đặc trưng.',
  },
  {
    key: 'motion_amplitude',
    label: 'Biên độ chuyển động',
    methodLabel: 'Landmark Displacement',
    description: 'Độ tương đồng về biên độ dịch chuyển tương đối của động tác.',
  },
];

const GROUP_LABELS_VI = {
  left_hand: 'Bàn tay trái',
  right_hand: 'Bàn tay phải',
  left_arm: 'Cánh tay trái',
  right_arm: 'Cánh tay phải',
  upper_body: 'Phần thân trên',
  shoulders: 'Hai vai',
  torso: 'Thân trên',
  pose: 'Khung thân trên',
};

const REPRESENTATIVE_KIND_LABELS_VI = {
  peak_position_deviation: 'Mốc lệch vị trí lớn nhất',
  peak_hand_shape_deviation: 'Mốc lệch hình dạng tay lớn nhất',
  peak_motion_direction_deviation: 'Mốc lệch hướng chuyển động',
  peak_motion_amplitude_deviation: 'Mốc lệch biên độ chuyển động',
  peak_motion_deviation: 'Mốc lệch chuyển động lớn nhất',
  median_alignment: 'Mốc căn chỉnh trung vị',
  midpoint: 'Mốc giữa động tác',
  start: 'Mốc đầu động tác',
  end: 'Mốc cuối động tác',
};

const SEVERITY_INFO = {
  high: { label: 'Sai lệch cao', variant: 'unreachable', rank: 3 },
  moderate: { label: 'Sai lệch trung bình', variant: 'degraded', rank: 2 },
  low: { label: 'Sai lệch thấp', variant: 'ok', rank: 1 },
  info: { label: 'Thông tin', variant: 'neutral', rank: 0 },
  unavailable: { label: 'Không đủ dữ liệu', variant: 'neutral', rank: 0 },
};

const AVAILABILITY_STATUS_VI = {
  available: { label: 'Sẵn sàng luyện tập', variant: 'ok' },
  missing: { label: 'Thiếu Landmarks', variant: 'neutral' },
  missing_file: { label: 'Thiếu tệp cục bộ', variant: 'degraded' },
  invalid_reference: { label: 'Liên kết không hợp lệ', variant: 'unreachable' },
  incompatible: { label: 'Không tương thích', variant: 'unreachable' },
  insufficient_data: { label: 'Không đủ dữ liệu', variant: 'degraded' },
  out_of_scope: { label: 'Ngoài phạm vi 15 lớp', variant: 'neutral' },
  unavailable: { label: 'Không khả dụng', variant: 'degraded' },
};

const RUNTIME_STATUS_VI = {
  empty: { label: 'Từ điển runtime trống', variant: 'neutral' },
  ready: { label: 'Sẵn sàng luyện tập', variant: 'ok' },
  partial: { label: 'Sẵn sàng một phần', variant: 'degraded' },
  no_eligible_references: { label: 'Chưa có mẫu đủ điều kiện', variant: 'degraded' },
};

export function formatGroupLabelVi(groupName) {
  if (typeof groupName !== 'string' || !groupName.trim()) {
    return 'Nhóm không xác định';
  }
  return GROUP_LABELS_VI[groupName] || groupName;
}

export function formatRepresentativeKindVi(kind) {
  if (typeof kind !== 'string' || !kind.trim()) {
    return 'Mốc tiêu biểu';
  }
  return REPRESENTATIVE_KIND_LABELS_VI[kind] || kind;
}

export function getSeverityInfo(severity) {
  return (
    SEVERITY_INFO[severity] || {
      label: typeof severity === 'string' && severity ? severity : 'Không xác định',
      variant: 'neutral',
      rank: 0,
    }
  );
}

export function getAvailabilityStatusInfo(status) {
  return (
    AVAILABILITY_STATUS_VI[status] || {
      label: typeof status === 'string' && status ? status : 'Không khả dụng',
      variant: 'neutral',
    }
  );
}

export function getRuntimeStatusInfo(status) {
  return (
    RUNTIME_STATUS_VI[status] || {
      label: 'Chưa xác định',
      variant: 'neutral',
    }
  );
}

/**
 * Định dạng điểm tương đồng 0-100; tuyệt đối không biến null/undefined thành 0 hoặc 100.
 */
export function formatNullableScore(score) {
  if (typeof score !== 'number' || !Number.isFinite(score)) {
    return null;
  }
  return score.toFixed(2);
}

export function formatCoveragePercent(coverage) {
  if (typeof coverage !== 'number' || !Number.isFinite(coverage)) {
    return '—';
  }
  return `${Math.round(Math.max(0, Math.min(1, coverage)) * 100)}%`;
}

export function formatTimestampMs(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) {
    return '0 ms';
  }
  return `${Math.round(ms)} ms`;
}

/**
 * Tra cứu khung Skeleton gốc bằng timestamp_ms thực của cặp DTW.
 * Tuyệt đối không dùng normalized frame index để truy cập mảng raw skeleton[].
 */
export function resolveRawSkeletonFrameByTimestamp(rawSkeletonFrames, timestampMs) {
  if (!Array.isArray(rawSkeletonFrames) || rawSkeletonFrames.length === 0) {
    return { frame: null, index: -1 };
  }
  const safeMs = typeof timestampMs === 'number' && Number.isFinite(timestampMs) && timestampMs >= 0
    ? timestampMs
    : 0;
  return findSkeletonFrameByTime(rawSkeletonFrames, safeMs / 1000);
}

/**
 * Tìm vị trí bước k trong alignment.path khớp cặp khung DTW (ưu tiên khớp đúng cặp chỉ số normalized,
 * sau đó gần nhất theo tổng sai số timestamp_ms).
 */
export function findAlignmentPathIndexForPair(path, targetPair) {
  if (!Array.isArray(path) || path.length === 0 || !targetPair) {
    return 0;
  }

  const exactIndex = path.findIndex(
    (item) =>
      item.user_frame_index === targetPair.user_frame_index &&
      item.reference_frame_index === targetPair.reference_frame_index
  );
  if (exactIndex !== -1) {
    return exactIndex;
  }

  const targetUserMs = Number.isFinite(targetPair.user_timestamp_ms) ? targetPair.user_timestamp_ms : 0;
  const targetRefMs = Number.isFinite(targetPair.reference_timestamp_ms)
    ? targetPair.reference_timestamp_ms
    : 0;

  let bestIdx = 0;
  let bestDiff = Infinity;
  for (let i = 0; i < path.length; i += 1) {
    const item = path[i];
    const diff =
      Math.abs((item.user_timestamp_ms ?? 0) - targetUserMs) +
      Math.abs((item.reference_timestamp_ms ?? 0) - targetRefMs);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Tạo bảng đánh dấu điểm sai lệch (pointIndex -> { severity, isPeakPoint, groupNames })
 * từ group_deviations và representative_frame_pairs khớp cặp DTW đang chọn.
 * Chỉ đánh dấu chỉ số được backend cung cấp, không tự suy đoán hay gán vùng không có bằng chứng.
 */
export function buildDeviationHighlightMap({
  groupDeviations = [],
  representativeFramePairs = [],
  selectedPair = null,
  focusedGroupName = null,
} = {}) {
  const map = new Map();

  const upsert = (pointIndex, severity, { isPeakPoint = false, groupName = null } = {}) => {
    if (!Number.isInteger(pointIndex) || pointIndex < 0) {
      return;
    }
    const sevInfo = SEVERITY_INFO[severity];
    if (!sevInfo || sevInfo.rank <= 0) {
      return;
    }

    const existing = map.get(pointIndex);
    if (!existing) {
      map.set(pointIndex, {
        severity,
        isPeakPoint: Boolean(isPeakPoint),
        groupNames: groupName ? [groupName] : [],
      });
      return;
    }

    const existingRank = SEVERITY_INFO[existing.severity]?.rank || 0;
    const nextSeverity = sevInfo.rank > existingRank ? severity : existing.severity;
    const nextGroups =
      groupName && !existing.groupNames.includes(groupName)
        ? [...existing.groupNames, groupName]
        : existing.groupNames;

    map.set(pointIndex, {
      severity: nextSeverity,
      isPeakPoint: existing.isPeakPoint || Boolean(isPeakPoint),
      groupNames: nextGroups,
    });
  };

  // 1. Đánh dấu vùng sai lệch từ group_deviations (chỉ các nhóm status="ok" và severity high/moderate)
  if (Array.isArray(groupDeviations)) {
    for (const group of groupDeviations) {
      if (!group || group.status !== 'ok' || group.severity === 'unavailable') {
        continue;
      }
      if (focusedGroupName && group.group_name !== focusedGroupName) {
        continue;
      }
      if (group.severity === 'high' || group.severity === 'moderate') {
        const indices = Array.isArray(group.landmark_indices) ? group.landmark_indices : [];
        for (const idx of indices) {
          upsert(idx, group.severity, { groupName: group.group_name });
        }
      }

      // Đánh dấu nổi bật top_deviating_landmarks nếu trùng mốc peak_frame_pair của nhóm
      const peak = group.peak_frame_pair;
      const matchesGroupPeak =
        Boolean(peak && selectedPair) &&
        peak.user_frame_index === selectedPair.user_frame_index &&
        peak.reference_frame_index === selectedPair.reference_frame_index;

      if (matchesGroupPeak && Array.isArray(group.top_deviating_landmarks)) {
        const peakSeverity = group.severity === 'high' ? 'high' : 'moderate';
        for (const lm of group.top_deviating_landmarks) {
          if (lm && Number.isInteger(lm.point_index)) {
            upsert(lm.point_index, peakSeverity, {
              isPeakPoint: true,
              groupName: group.group_name,
            });
          }
        }
      }
    }
  }

  // 2. Đánh dấu các điểm affected_landmarks của representative_frame_pairs khớp đúng cặp DTW đang chọn
  if (selectedPair && Array.isArray(representativeFramePairs)) {
    for (const rep of representativeFramePairs) {
      if (!rep) {
        continue;
      }
      const samePair =
        rep.user_frame_index === selectedPair.user_frame_index &&
        rep.reference_frame_index === selectedPair.reference_frame_index;
      if (!samePair) {
        continue;
      }
      if (
        focusedGroupName &&
        Array.isArray(rep.affected_groups) &&
        rep.affected_groups.length > 0 &&
        !rep.affected_groups.includes(focusedGroupName)
      ) {
        continue;
      }
      const affected = Array.isArray(rep.affected_landmarks) ? rep.affected_landmarks : [];
      for (const lm of affected) {
        if (lm && Number.isInteger(lm.point_index)) {
          upsert(lm.point_index, 'high', { isPeakPoint: true });
        }
      }
    }
  }

  return map;
}
