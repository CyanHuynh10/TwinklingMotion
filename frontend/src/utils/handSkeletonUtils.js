import { computeVideoContentRect } from './skeletonUtils';

// Tiện ích tính kích thước capture khung hình và vẽ Hand Skeleton (0-2 bàn tay) từ MediaPipe Hands

const DEFAULT_PREFERRED_LONG_EDGE = 640;

/**
 * Tính kích thước capture cho canvas ẩn:
 * - Giữ nguyên tỷ lệ khung hình webcam
 * - Ưu tiên cạnh dài 640px (ví dụ 640x480 cho webcam 4:3 hoặc 640x360 cho 16:9)
 * - Bảo đảm nằm trong frame_limits của backend (min/max width & height)
 */
export function computeCaptureDimensions(videoWidth, videoHeight, frameLimits = null) {
  if (
    !Number.isFinite(videoWidth) ||
    !Number.isFinite(videoHeight) ||
    videoWidth <= 0 ||
    videoHeight <= 0
  ) {
    return null;
  }

  const minWidth = Number.isFinite(frameLimits?.min_width) ? frameLimits.min_width : 32;
  const minHeight = Number.isFinite(frameLimits?.min_height) ? frameLimits.min_height : 32;
  const maxWidth = Number.isFinite(frameLimits?.max_width) ? frameLimits.max_width : 1920;
  const maxHeight = Number.isFinite(frameLimits?.max_height) ? frameLimits.max_height : 1920;

  if (videoWidth < minWidth || videoHeight < minHeight) {
    return null;
  }

  const maxAllowedLongEdge = Math.min(DEFAULT_PREFERRED_LONG_EDGE, maxWidth, maxHeight);
  let scale = 1;

  const currentLongEdge = Math.max(videoWidth, videoHeight);
  if (currentLongEdge > maxAllowedLongEdge) {
    scale = maxAllowedLongEdge / currentLongEdge;
  }

  if (videoWidth * scale > maxWidth) {
    scale = Math.min(scale, maxWidth / videoWidth);
  }
  if (videoHeight * scale > maxHeight) {
    scale = Math.min(scale, maxHeight / videoHeight);
  }

  let width = Math.max(1, Math.round(videoWidth * scale));
  let height = Math.max(1, Math.round(videoHeight * scale));

  // Không ép vượt giới hạn max nếu làm tròn lên 1px
  if (width > maxWidth) {
    width = maxWidth;
  }
  if (height > maxHeight) {
    height = maxHeight;
  }

  if (width < minWidth || height < minHeight) {
    return null;
  }

  return { width, height };
}

/**
 * Kiểm tra tính hợp lệ của một mốc bàn tay chuẩn hóa (0..1) trước khi chiếu và vẽ.
 * Tránh nối điểm lỗi, điểm NaN/null hoặc điểm ngoài khung hình (in_bounds === false).
 */
export function isValidHandLandmark(landmark) {
  if (!landmark || typeof landmark !== 'object') {
    return false;
  }
  if (!Number.isInteger(landmark.index) || landmark.index < 0) {
    return false;
  }
  if (!Number.isFinite(landmark.x) || !Number.isFinite(landmark.y)) {
    return false;
  }
  if (landmark.in_bounds === false) {
    return false;
  }
  if (landmark.x < 0 || landmark.x > 1 || landmark.y < 0 || landmark.y > 1) {
    return false;
  }
  return true;
}

/**
 * Chiếu một mốc bàn tay chuẩn hóa [0..1] sang tọa độ canvas khớp đúng vùng video thực tế (object-fit: contain).
 */
export function projectNormalizedHandLandmark(landmark, contentRect, mirrorHorizontal = false) {
  if (!contentRect || !isValidHandLandmark(landmark)) {
    return null;
  }
  const normalizedX = mirrorHorizontal ? 1 - landmark.x : landmark.x;
  return {
    index: landmark.index,
    x: contentRect.offsetX + normalizedX * contentRect.drawWidth,
    y: contentRect.offsetY + landmark.y * contentRect.drawHeight,
  };
}

function getHandColor(hand, handIdx) {
  const side = typeof hand?.handedness === 'string' ? hand.handedness.toLowerCase() : '';
  if (side === 'left') {
    return '#ffd43b'; // Vàng Neobrutalism
  }
  if (side === 'right') {
    return '#74c0fc'; // Xanh cyan Neobrutalism
  }
  return handIdx % 2 === 0 ? '#ffd43b' : '#74c0fc';
}

/**
 * Vẽ Skeleton bàn tay trực tiếp (0-2 tay) lên canvas phủ khớp vùng video.
 * - Chỉ vẽ từ detector.hands[].landmarks và hand.skeleton_edges thực tế.
 * - Không vẽ điểm vai/khuỷu tay và không tự sinh mốc khi thiếu.
 * - Cắt (clip) gọn theo vùng hiển thị video để không tràn ra viền letterbox.
 */
export function drawLiveHandsSkeleton(
  ctx,
  hands,
  {
    containerWidth,
    containerHeight,
    sourceWidth,
    sourceHeight,
    mirrorHorizontal = false,
    visible = true,
  }
) {
  if (!ctx) {
    return {
      handCount: 0,
      validLandmarkCount: 0,
      drawnEdgesCount: 0,
      skippedOutOfBoundsCount: 0,
    };
  }

  ctx.clearRect(0, 0, containerWidth, containerHeight);

  if (!visible || !Array.isArray(hands) || hands.length === 0) {
    return {
      handCount: 0,
      validLandmarkCount: 0,
      drawnEdgesCount: 0,
      skippedOutOfBoundsCount: 0,
    };
  }

  const contentRect = computeVideoContentRect(
    containerWidth,
    containerHeight,
    sourceWidth,
    sourceHeight
  );
  if (!contentRect) {
    return {
      handCount: 0,
      validLandmarkCount: 0,
      drawnEdgesCount: 0,
      skippedOutOfBoundsCount: 0,
    };
  }

  let validLandmarkCount = 0;
  let drawnEdgesCount = 0;
  let skippedOutOfBoundsCount = 0;
  let renderedHands = 0;

  ctx.save();
  ctx.beginPath();
  ctx.rect(contentRect.offsetX, contentRect.offsetY, contentRect.drawWidth, contentRect.drawHeight);
  ctx.clip();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const jointRadius = Math.max(3.2, Math.min(5.2, contentRect.drawWidth / 120));

  for (let h = 0; h < hands.length; h += 1) {
    const hand = hands[h];
    const landmarks = Array.isArray(hand?.landmarks) ? hand.landmarks : [];
    const edges = Array.isArray(hand?.skeleton_edges) ? hand.skeleton_edges : [];
    if (landmarks.length === 0) {
      continue;
    }

    const color = getHandColor(hand, h);
    const pointMap = new Map();

    for (let i = 0; i < landmarks.length; i += 1) {
      const lm = landmarks[i];
      if (lm && typeof lm === 'object' && lm.in_bounds === false) {
        skippedOutOfBoundsCount += 1;
        continue;
      }
      const projected = projectNormalizedHandLandmark(lm, contentRect, mirrorHorizontal);
      if (projected) {
        pointMap.set(projected.index, projected);
      } else {
        skippedOutOfBoundsCount += 1;
      }
    }

    if (pointMap.size === 0) {
      continue;
    }

    renderedHands += 1;
    validLandmarkCount += pointMap.size;

    // Vẽ cạnh nối chỉ khi cả 2 đầu mút tồn tại hợp lệ
    for (let e = 0; e < edges.length; e += 1) {
      const edge = edges[e];
      if (!Array.isArray(edge) || edge.length < 2) {
        continue;
      }
      const pA = pointMap.get(edge[0]);
      const pB = pointMap.get(edge[1]);
      if (!pA || !pB) {
        continue;
      }

      ctx.beginPath();
      ctx.moveTo(pA.x, pA.y);
      ctx.lineTo(pB.x, pB.y);
      ctx.strokeStyle = '#141414';
      ctx.lineWidth = 4.6;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(pA.x, pA.y);
      ctx.lineTo(pB.x, pB.y);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.5;
      ctx.stroke();

      drawnEdgesCount += 1;
    }

    // Vẽ các khớp điểm bàn tay
    for (const pt of pointMap.values()) {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, jointRadius, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 1.8;
      ctx.strokeStyle = '#141414';
      ctx.stroke();
    }
  }

  ctx.restore();

  return {
    handCount: renderedHands,
    validLandmarkCount,
    drawnEdgesCount,
    skippedOutOfBoundsCount,
  };
}

/**
 * Vẽ Skeleton hướng dẫn tĩnh từ payload guide.skeleton (khi backend có dữ liệu bàn giao hợp lệ).
 * Tự căn giữa và giữ đúng tỷ lệ các mốc vào khung canvas hướng dẫn.
 */
export function drawGuideHandSkeleton(ctx, skeleton, { width, height }) {
  if (!ctx) {
    return { validLandmarkCount: 0, drawnEdgesCount: 0 };
  }

  ctx.clearRect(0, 0, width, height);

  const landmarks = Array.isArray(skeleton?.landmarks) ? skeleton.landmarks : [];
  const edges = Array.isArray(skeleton?.skeleton_edges) ? skeleton.skeleton_edges : [];
  if (landmarks.length === 0 || width <= 0 || height <= 0) {
    return { validLandmarkCount: 0, drawnEdgesCount: 0 };
  }

  const validLandmarks = landmarks.filter((lm) => isValidHandLandmark(lm));
  if (validLandmarks.length === 0) {
    return { validLandmarkCount: 0, drawnEdgesCount: 0 };
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const lm of validLandmarks) {
    if (lm.x < minX) minX = lm.x;
    if (lm.x > maxX) maxX = lm.x;
    if (lm.y < minY) minY = lm.y;
    if (lm.y > maxY) maxY = lm.y;
  }

  const spanX = Math.max(0.05, maxX - minX);
  const spanY = Math.max(0.05, maxY - minY);
  const padding = Math.min(width, height) * 0.14;
  const availW = Math.max(10, width - padding * 2);
  const availH = Math.max(10, height - padding * 2);
  const scale = Math.min(availW / spanX, availH / spanY);
  const offsetX = (width - spanX * scale) / 2 - minX * scale;
  const offsetY = (height - spanY * scale) / 2 - minY * scale;

  const pointMap = new Map();
  for (const lm of validLandmarks) {
    pointMap.set(lm.index, {
      index: lm.index,
      x: offsetX + lm.x * scale,
      y: offsetY + lm.y * scale,
    });
  }

  const color = getHandColor(skeleton, 0);
  let drawnEdgesCount = 0;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (let i = 0; i < edges.length; i += 1) {
    const edge = edges[i];
    if (!Array.isArray(edge) || edge.length < 2) {
      continue;
    }
    const pA = pointMap.get(edge[0]);
    const pB = pointMap.get(edge[1]);
    if (!pA || !pB) {
      continue;
    }

    ctx.beginPath();
    ctx.moveTo(pA.x, pA.y);
    ctx.lineTo(pB.x, pB.y);
    ctx.strokeStyle = '#141414';
    ctx.lineWidth = 4.6;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(pA.x, pA.y);
    ctx.lineTo(pB.x, pB.y);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.6;
    ctx.stroke();

    drawnEdgesCount += 1;
  }

  for (const pt of pointMap.values()) {
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = '#141414';
    ctx.stroke();
  }

  ctx.restore();

  return {
    validLandmarkCount: pointMap.size,
    drawnEdgesCount,
  };
}
