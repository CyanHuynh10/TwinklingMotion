// Tiện ích tính toán đồng bộ Skeleton theo timestamp và chiếu tọa độ lên vùng video hiển thị

/**
 * Chọn khung Skeleton gần nhất với thời điểm video.currentTime (tính bằng giây).
 * Không giả định FPS cố định hay chỉ số index tuyến tính.
 */
export function findSkeletonFrameByTime(skeletonFrames, currentTimeSeconds) {
  if (!Array.isArray(skeletonFrames) || skeletonFrames.length === 0) {
    return { frame: null, index: -1 };
  }

  const safeSeconds =
    Number.isFinite(currentTimeSeconds) && currentTimeSeconds >= 0 ? currentTimeSeconds : 0;
  const targetMs = safeSeconds * 1000;

  let bestIndex = -1;
  let bestDiff = Infinity;

  for (let i = 0; i < skeletonFrames.length; i += 1) {
    const candidate = skeletonFrames[i];
    const ts = candidate?.timestamp_ms;
    if (!Number.isFinite(ts)) {
      continue;
    }
    const diff = Math.abs(ts - targetMs);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIndex = i;
    }
  }

  if (bestIndex === -1) {
    return { frame: null, index: -1 };
  }

  return {
    frame: skeletonFrames[bestIndex],
    index: bestIndex,
  };
}

/**
 * Tính vùng hiển thị thực tế của video khi dùng object-fit: contain (xử lý letterbox/pillarbox).
 */
export function computeVideoContentRect(containerWidth, containerHeight, videoWidth, videoHeight) {
  if (
    !Number.isFinite(containerWidth) ||
    !Number.isFinite(containerHeight) ||
    !Number.isFinite(videoWidth) ||
    !Number.isFinite(videoHeight) ||
    containerWidth <= 0 ||
    containerHeight <= 0 ||
    videoWidth <= 0 ||
    videoHeight <= 0
  ) {
    return null;
  }

  const containerAspect = containerWidth / containerHeight;
  const videoAspect = videoWidth / videoHeight;

  let drawWidth;
  let drawHeight;
  let offsetX;
  let offsetY;

  if (videoAspect > containerAspect) {
    drawWidth = containerWidth;
    drawHeight = containerWidth / videoAspect;
    offsetX = 0;
    offsetY = (containerHeight - drawHeight) / 2;
  } else {
    drawHeight = containerHeight;
    drawWidth = containerHeight * videoAspect;
    offsetX = (containerWidth - drawWidth) / 2;
    offsetY = 0;
  }

  return {
    offsetX,
    offsetY,
    drawWidth,
    drawHeight,
    scaleX: drawWidth / videoWidth,
    scaleY: drawHeight / videoHeight,
  };
}

/**
 * Chiếu một điểm [x, y] theo hệ tọa độ video gốc (video.width x video.height) sang tọa độ canvas.
 * Trả về null nếu điểm bị null, thiếu hoặc không hữu hạn (không vẽ điểm tưởng tượng).
 */
export function projectSkeletonPoint(
  point,
  videoWidth,
  videoHeight,
  contentRect,
  mirrorHorizontal = false
) {
  if (!contentRect || !Array.isArray(point) || point.length < 2) {
    return null;
  }

  const rawX = point[0];
  const rawY = point[1];
  if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) {
    return null;
  }

  const sourceX = mirrorHorizontal ? videoWidth - rawX : rawX;
  const sourceY = rawY;

  return {
    x: contentRect.offsetX + sourceX * contentRect.scaleX,
    y: contentRect.offsetY + sourceY * contentRect.scaleY,
  };
}

// Chọn màu trực quan theo nhóm tên điểm nếu point_order có sẵn; không phụ thuộc cứng số điểm
function getPointFillColor(pointIndex, pointOrder) {
  const name = Array.isArray(pointOrder) ? pointOrder[pointIndex] : null;
  if (typeof name === 'string') {
    if (name.startsWith('left_hand')) {
      return '#ffd43b'; // Vàng Neobrutalism cho tay trái
    }
    if (name.startsWith('right_hand')) {
      return '#74c0fc'; // Xanh cyan cho tay phải
    }
    if (name.startsWith('pose')) {
      return '#b2f2bb'; // Xanh lá nhạt cho thân trên
    }
  }
  return '#ffd43b';
}

function getEdgeStrokeColor(indexA, indexB, pointOrder) {
  const nameA = Array.isArray(pointOrder) ? pointOrder[indexA] : null;
  const nameB = Array.isArray(pointOrder) ? pointOrder[indexB] : null;
  if (typeof nameA === 'string' && typeof nameB === 'string') {
    if (nameA.startsWith('left_hand') && nameB.startsWith('left_hand')) {
      return '#ffd43b';
    }
    if (nameA.startsWith('right_hand') && nameB.startsWith('right_hand')) {
      return '#74c0fc';
    }
    if (nameA.startsWith('pose') && nameB.startsWith('pose')) {
      return '#b2f2bb';
    }
  }
  return '#ffffff';
}

/**
 * Thống kê nhanh số điểm hợp lệ của một khung Skeleton để hiển thị trạng thái trung thực.
 */
export function summarizeSkeletonFrame(frame) {
  const points = Array.isArray(frame?.points_px) ? frame.points_px : [];
  let validPointsCount = 0;
  for (let i = 0; i < points.length; i += 1) {
    const pt = points[i];
    if (Array.isArray(pt) && pt.length >= 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
      validPointsCount += 1;
    }
  }
  return {
    totalPointsCount: points.length,
    validPointsCount,
    timestampMs: Number.isFinite(frame?.timestamp_ms) ? frame.timestamp_ms : null,
  };
}

function getHighlightSeverityColor(severity) {
  if (severity === 'high') {
    return '#ff6b6b';
  }
  if (severity === 'moderate') {
    return '#ffa94d';
  }
  if (severity === 'low') {
    return '#ffe066';
  }
  return null;
}

function getHighlightEntry(highlightMap, pointIndex) {
  if (!highlightMap) {
    return null;
  }
  if (highlightMap instanceof Map) {
    return highlightMap.get(pointIndex) || null;
  }
  if (typeof highlightMap === 'object') {
    return highlightMap[pointIndex] || null;
  }
  return null;
}

function getStrongerSeverity(sevA, sevB) {
  const rank = { high: 3, moderate: 2, low: 1 };
  const rA = rank[sevA] || 0;
  const rB = rank[sevB] || 0;
  if (rA === 0 && rB === 0) {
    return null;
  }
  return rA >= rB ? sevA : sevB;
}

/**
 * Vẽ 1 khung Skeleton thật lên canvas 2D theo đúng kích thước video, vùng letterbox và trạng thái lật ngang.
 * Hỗ trợ tùy chọn highlightMap (pointIndex -> { severity, isPeakPoint }) để đánh dấu vùng/điểm sai lệch.
 */
export function drawSkeletonFrame(
  ctx,
  frame,
  {
    containerWidth,
    containerHeight,
    videoWidth,
    videoHeight,
    mirrorHorizontal = false,
    pointOrder = null,
    visible = true,
    highlightMap = null,
  }
) {
  if (!ctx) {
    return { validPointsCount: 0, drawnEdgesCount: 0, totalPointsCount: 0, highlightedPointsCount: 0 };
  }

  ctx.clearRect(0, 0, containerWidth, containerHeight);

  if (!visible || !frame || !Array.isArray(frame.points_px)) {
    return {
      validPointsCount: 0,
      drawnEdgesCount: 0,
      totalPointsCount: Array.isArray(frame?.points_px) ? frame.points_px.length : 0,
      highlightedPointsCount: 0,
    };
  }

  const contentRect = computeVideoContentRect(
    containerWidth,
    containerHeight,
    videoWidth,
    videoHeight
  );
  if (!contentRect) {
    return {
      validPointsCount: 0,
      drawnEdgesCount: 0,
      totalPointsCount: frame.points_px.length,
      highlightedPointsCount: 0,
    };
  }

  const projectedPoints = frame.points_px.map((point) =>
    projectSkeletonPoint(point, videoWidth, videoHeight, contentRect, mirrorHorizontal)
  );

  const validPointsCount = projectedPoints.filter(Boolean).length;
  if (validPointsCount === 0) {
    return {
      validPointsCount: 0,
      drawnEdgesCount: 0,
      totalPointsCount: frame.points_px.length,
      highlightedPointsCount: 0,
    };
  }

  const edges = Array.isArray(frame.edges) ? frame.edges : [];
  let drawnEdgesCount = 0;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Vẽ đoạn nối (edge) chỉ khi cả 2 đầu mút đều hợp lệ
  for (let i = 0; i < edges.length; i += 1) {
    const edge = edges[i];
    if (!Array.isArray(edge) || edge.length < 2) {
      continue;
    }
    const idxA = edge[0];
    const idxB = edge[1];
    if (
      !Number.isInteger(idxA) ||
      !Number.isInteger(idxB) ||
      idxA < 0 ||
      idxB < 0 ||
      idxA >= projectedPoints.length ||
      idxB >= projectedPoints.length
    ) {
      continue;
    }
    const pA = projectedPoints[idxA];
    const pB = projectedPoints[idxB];
    if (!pA || !pB) {
      continue;
    }

    const hlA = getHighlightEntry(highlightMap, idxA);
    const hlB = getHighlightEntry(highlightMap, idxB);
    const edgeSeverity = getStrongerSeverity(hlA?.severity, hlB?.severity);
    const edgeHighlightColor =
      edgeSeverity === 'high' || edgeSeverity === 'moderate'
        ? getHighlightSeverityColor(edgeSeverity)
        : null;

    // Viền mực đen tăng tương phản trên mọi nền video
    ctx.beginPath();
    ctx.moveTo(pA.x, pA.y);
    ctx.lineTo(pB.x, pB.y);
    ctx.strokeStyle = '#141414';
    ctx.lineWidth = edgeHighlightColor ? 6.0 : 4.5;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(pA.x, pA.y);
    ctx.lineTo(pB.x, pB.y);
    ctx.strokeStyle = edgeHighlightColor || getEdgeStrokeColor(idxA, idxB, pointOrder);
    ctx.lineWidth = edgeHighlightColor ? 3.4 : 2.4;
    ctx.stroke();

    drawnEdgesCount += 1;
  }

  // Vẽ các khớp điểm hợp lệ (bỏ qua toàn bộ điểm null/NaN)
  const radius = Math.max(3, Math.min(5.2, contentRect.drawWidth / 120));
  let highlightedPointsCount = 0;
  for (let i = 0; i < projectedPoints.length; i += 1) {
    const pt = projectedPoints[i];
    if (!pt) {
      continue;
    }
    const hl = getHighlightEntry(highlightMap, i);
    const hlColor = hl ? getHighlightSeverityColor(hl.severity) : null;

    if (hl && hlColor) {
      highlightedPointsCount += 1;
      const haloRadius = hl.isPeakPoint ? radius + 5.5 : radius + 3.2;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, haloRadius, 0, Math.PI * 2);
      ctx.fillStyle = hl.severity === 'high' ? 'rgba(255, 107, 107, 0.35)' : 'rgba(255, 169, 77, 0.32)';
      ctx.fill();
      ctx.lineWidth = hl.isPeakPoint ? 2.4 : 1.6;
      ctx.strokeStyle = hlColor;
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.arc(pt.x, pt.y, hl?.isPeakPoint ? radius + 1.5 : radius, 0, Math.PI * 2);
    ctx.fillStyle = hlColor || getPointFillColor(i, pointOrder);
    ctx.fill();
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = '#141414';
    ctx.stroke();
  }

  ctx.restore();

  return {
    validPointsCount,
    drawnEdgesCount,
    totalPointsCount: frame.points_px.length,
    highlightedPointsCount,
  };
}

/**
 * Kiểm tra tương thích giữa artifact Landmarks và metadata video trước khi bật lớp phủ Skeleton.
 * Không giả định cố định số điểm (ví dụ 50) hay shape [32,50,2]; chỉ xác minh dữ liệu thật có đủ
 * khung skeleton hợp lệ (timestamp_ms, points_px) và kích thước video.width/height tương thích.
 */
export function evaluateSkeletonOverlayCompatibility(artifact, loadedVideoMeta = null) {
  if (!artifact || typeof artifact !== 'object') {
    return {
      compatible: false,
      reasonCode: 'no_artifact',
      messageVi: 'Chưa có artifact Landmarks để phủ Skeleton.',
    };
  }

  const skeleton = artifact.skeleton;
  if (!Array.isArray(skeleton) || skeleton.length === 0) {
    return {
      compatible: false,
      reasonCode: 'no_skeleton',
      messageVi:
        'Artifact Landmarks không chứa dữ liệu khung Skeleton để vẽ lớp phủ; chỉ hiển thị metadata thực.',
    };
  }

  const hasValidSkeletonFrame = skeleton.some(
    (frame) =>
      frame &&
      typeof frame === 'object' &&
      Number.isFinite(frame.timestamp_ms) &&
      Array.isArray(frame.points_px)
  );
  if (!hasValidSkeletonFrame) {
    return {
      compatible: false,
      reasonCode: 'invalid_skeleton_frames',
      messageVi:
        'Các khung Skeleton trong artifact thiếu timestamp_ms hoặc points_px hợp lệ nên không bật lớp phủ.',
    };
  }

  const artWidth = artifact.video?.width;
  const artHeight = artifact.video?.height;
  if (
    !Number.isFinite(artWidth) ||
    !Number.isFinite(artHeight) ||
    artWidth <= 0 ||
    artHeight <= 0
  ) {
    return {
      compatible: false,
      reasonCode: 'missing_video_dimensions',
      messageVi:
        'Artifact thiếu thông số kích thước video.width/video.height hợp lệ nên không phủ Skeleton để tránh sai tọa độ.',
    };
  }

  const actualWidth = loadedVideoMeta?.width;
  const actualHeight = loadedVideoMeta?.height;
  if (
    Number.isFinite(actualWidth) &&
    Number.isFinite(actualHeight) &&
    actualWidth > 0 &&
    actualHeight > 0
  ) {
    const widthDiff = Math.abs(artWidth - actualWidth);
    const heightDiff = Math.abs(artHeight - actualHeight);
    if (widthDiff > 1 || heightDiff > 1) {
      return {
        compatible: false,
        reasonCode: 'video_dimension_mismatch',
        messageVi: `Kích thước video thực tế (${actualWidth}×${actualHeight}) không khớp metadata artifact (${artWidth}×${artHeight}); đã tắt lớp phủ Skeleton để tránh lệch tọa độ.`,
      };
    }
  }

  return {
    compatible: true,
    reasonCode: 'ok',
    messageVi: null,
  };
}
