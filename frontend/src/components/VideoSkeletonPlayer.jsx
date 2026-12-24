import { useCallback, useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, FlipHorizontal2, Layers } from 'lucide-react';
import {
  drawSkeletonFrame,
  findSkeletonFrameByTime,
  summarizeSkeletonFrame,
} from '../utils/skeletonUtils';
import '../styles/media-player.css';

/**
 * Khung phát video kèm lớp phủ Skeleton thật đồng bộ theo timestamp_ms.
 * - Hỗ trợ play / pause / seek / resize cho cả video dọc và ngang.
 * - Khi bật lật ngang khung xem, cả video và tọa độ Skeleton đều lật đồng nhất (chỉ hiển thị).
 */
export function VideoSkeletonPlayer({
  videoUrl,
  artifact = null,
  clipSummary = null,
  showSkeleton = undefined,
  onToggleShowSkeleton = null,
  mirrorPreview = false,
  onToggleMirrorPreview = null,
  onMetadataLoaded = null,
  onVideoError = null,
  emptyOverlayText = 'Chưa có dữ liệu Skeleton từ backend.',
  mirrorNoteText = 'Lật gương chỉ áp dụng đồng bộ cho khung xem & Skeleton, không thay đổi pixel tệp gửi lên.',
  videoAriaLabel = 'Khung xem trước video ký hiệu',
  externalTimeMs = null,
  seekSeq = 0,
  highlightMap = null,
  skeletonOnly = false,
  showHighlightLegend = false,
  stageBadgeText = null,
}) {
  const stageRef = useRef(null);
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const rafIdRef = useRef(null);
  const pendingSeekSecRef = useRef(null);

  const [internalShowOverlay, setInternalShowOverlay] = useState(
    typeof showSkeleton === 'boolean' ? showSkeleton : true
  );
  const isControlledOverlay = typeof showSkeleton === 'boolean';
  const showOverlay = isControlledOverlay ? showSkeleton : internalShowOverlay;

  const handleToggleOverlay = () => {
    if (typeof onToggleShowSkeleton === 'function') {
      onToggleShowSkeleton();
      return;
    }
    setInternalShowOverlay((prev) => !prev);
  };
  const [frameStatus, setFrameStatus] = useState({
    index: -1,
    totalFrames: 0,
    timestampMs: null,
    validPointsCount: 0,
    totalPointsCount: 0,
    drawnEdgesCount: 0,
    highlightedPointsCount: 0,
  });

  const skeletonFrames = Array.isArray(artifact?.skeleton) ? artifact.skeleton : null;
  const pointOrder = Array.isArray(artifact?.point_order) ? artifact.point_order : null;
  const videoMeta = artifact?.video || clipSummary?.video || null;
  const isSkeletonOnlyMode = Boolean(skeletonOnly || !videoUrl);

  const renderOverlay = useCallback(
    (overrideTimeSeconds = null) => {
      const canvas = canvasRef.current;
      const stage = stageRef.current;
      const video = videoRef.current;

      if (!canvas || !stage) {
        return;
      }

      // Dùng kích thước vùng nội dung bên trong viền (clientWidth/clientHeight) để khớp 1:1 với <video> và <canvas>
      const rect = stage.getBoundingClientRect();
      const cssWidth = Math.max(0, stage.clientWidth || rect.width);
      const cssHeight = Math.max(0, stage.clientHeight || rect.height);
      const dpr = Math.max(1, globalThis.devicePixelRatio || 1);

      const targetWidth = Math.round(cssWidth * dpr);
      const targetHeight = Math.round(cssHeight * dpr);
      if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
        canvas.width = targetWidth;
        canvas.height = targetHeight;
      }

      const ctx = canvas.getContext ? canvas.getContext('2d') : null;
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }

      if (!skeletonFrames || skeletonFrames.length === 0) {
        if (ctx) {
          ctx.clearRect(0, 0, cssWidth, cssHeight);
        }
        setFrameStatus((prev) =>
          prev.totalFrames === 0 && prev.index === -1
            ? prev
            : {
                index: -1,
                totalFrames: 0,
                timestampMs: null,
                validPointsCount: 0,
                totalPointsCount: 0,
                drawnEdgesCount: 0,
                highlightedPointsCount: 0,
              }
        );
        return;
      }

      let currentTime = 0;
      if (typeof overrideTimeSeconds === 'number' && Number.isFinite(overrideTimeSeconds)) {
        currentTime = Math.max(0, overrideTimeSeconds);
      } else if (
        !isSkeletonOnlyMode &&
        video &&
        !video.paused &&
        !video.ended &&
        Number.isFinite(video.currentTime)
      ) {
        currentTime = video.currentTime;
      } else if (typeof externalTimeMs === 'number' && Number.isFinite(externalTimeMs) && externalTimeMs >= 0) {
        currentTime = externalTimeMs / 1000;
      } else if (video && Number.isFinite(video.currentTime)) {
        currentTime = video.currentTime;
      }

      const { frame, index } = findSkeletonFrameByTime(skeletonFrames, currentTime);

      const sourceWidth =
        (videoMeta && Number.isFinite(videoMeta.width) && videoMeta.width > 0
          ? videoMeta.width
          : video?.videoWidth) || 0;
      const sourceHeight =
        (videoMeta && Number.isFinite(videoMeta.height) && videoMeta.height > 0
          ? videoMeta.height
          : video?.videoHeight) || 0;

      const summary = summarizeSkeletonFrame(frame);
      const drawStats = ctx
        ? drawSkeletonFrame(ctx, frame, {
            containerWidth: cssWidth,
            containerHeight: cssHeight,
            videoWidth: sourceWidth,
            videoHeight: sourceHeight,
            mirrorHorizontal: mirrorPreview,
            pointOrder,
            visible: showOverlay,
            highlightMap,
          })
        : {
            validPointsCount: summary.validPointsCount,
            drawnEdgesCount: 0,
            totalPointsCount: summary.totalPointsCount,
            highlightedPointsCount: 0,
          };

      setFrameStatus((prev) => {
        const nextValid = summary.validPointsCount;
        const nextEdges = showOverlay ? drawStats.drawnEdgesCount : 0;
        const nextHighlighted = showOverlay ? drawStats.highlightedPointsCount || 0 : 0;
        if (
          prev.index === index &&
          prev.totalFrames === skeletonFrames.length &&
          prev.timestampMs === summary.timestampMs &&
          prev.validPointsCount === nextValid &&
          prev.totalPointsCount === summary.totalPointsCount &&
          prev.drawnEdgesCount === nextEdges &&
          prev.highlightedPointsCount === nextHighlighted
        ) {
          return prev;
        }
        return {
          index,
          totalFrames: skeletonFrames.length,
          timestampMs: summary.timestampMs,
          validPointsCount: nextValid,
          totalPointsCount: summary.totalPointsCount,
          drawnEdgesCount: nextEdges,
          highlightedPointsCount: nextHighlighted,
        };
      });
    },
    [
      externalTimeMs,
      highlightMap,
      isSkeletonOnlyMode,
      mirrorPreview,
      pointOrder,
      showOverlay,
      skeletonFrames,
      videoMeta,
    ]
  );

  // Đồng bộ tua video theo externalTimeMs (timestamp_ms thực từ đường đi DTW)
  useEffect(() => {
    if (typeof externalTimeMs !== 'number' || !Number.isFinite(externalTimeMs) || externalTimeMs < 0) {
      pendingSeekSecRef.current = null;
      return;
    }

    const targetSec = externalTimeMs / 1000;
    const video = videoRef.current;

    if (video && !isSkeletonOnlyMode) {
      try {
        if (!video.paused && typeof video.pause === 'function') {
          video.pause();
        }
      } catch {
        // Bỏ qua trong jsdom
      }

      if (typeof video.readyState === 'number' && video.readyState >= 1) {
        try {
          const clamped =
            Number.isFinite(video.duration) && video.duration > 0
              ? Math.min(targetSec, video.duration)
              : targetSec;
          video.currentTime = clamped;
          pendingSeekSecRef.current = null;
        } catch {
          pendingSeekSecRef.current = targetSec;
        }
      } else {
        pendingSeekSecRef.current = targetSec;
        try {
          video.currentTime = targetSec;
        } catch {
          // Sẽ áp dụng lại ngay khi loadedmetadata phát ra
        }
      }
    }

    renderOverlay(targetSec);
  }, [externalTimeMs, seekSeq, isSkeletonOnlyMode, renderOverlay]);

  // Đồng bộ theo sự kiện video + requestAnimationFrame khi đang phát
  useEffect(() => {
    const video = videoRef.current;
    renderOverlay();

    const stopLoop = () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };

    const tick = () => {
      renderOverlay();
      if (video && !video.paused && !video.ended) {
        rafIdRef.current = requestAnimationFrame(tick);
      } else {
        rafIdRef.current = null;
      }
    };

    const handlePlay = () => {
      stopLoop();
      rafIdRef.current = requestAnimationFrame(tick);
    };

    const handleSyncEvent = () => {
      renderOverlay();
    };

    const handlePauseOrEnd = () => {
      stopLoop();
      renderOverlay();
    };

    if (video) {
      video.addEventListener('play', handlePlay);
      video.addEventListener('pause', handlePauseOrEnd);
      video.addEventListener('ended', handlePauseOrEnd);
      video.addEventListener('timeupdate', handleSyncEvent);
      video.addEventListener('seeked', handleSyncEvent);
      video.addEventListener('loadedmetadata', handleSyncEvent);
      video.addEventListener('loadeddata', handleSyncEvent);
    }

    let resizeObserver = null;
    if (typeof ResizeObserver === 'function' && stageRef.current) {
      resizeObserver = new ResizeObserver(() => {
        renderOverlay();
      });
      resizeObserver.observe(stageRef.current);
    }

    window.addEventListener('resize', handleSyncEvent);

    return () => {
      stopLoop();
      if (video) {
        video.removeEventListener('play', handlePlay);
        video.removeEventListener('pause', handlePauseOrEnd);
        video.removeEventListener('ended', handlePauseOrEnd);
        video.removeEventListener('timeupdate', handleSyncEvent);
        video.removeEventListener('seeked', handleSyncEvent);
        video.removeEventListener('loadedmetadata', handleSyncEvent);
        video.removeEventListener('loadeddata', handleSyncEvent);
      }
      if (resizeObserver) {
        resizeObserver.disconnect();
      }
      window.removeEventListener('resize', handleSyncEvent);
    };
  }, [renderOverlay, videoUrl]);

  // Dừng playback khi đổi nguồn video hoặc khi rời khỏi thành phần để tránh phát ngầm
  useEffect(() => {
    const video = videoRef.current;
    return () => {
      if (video && !video.paused && typeof video.pause === 'function') {
        try {
          video.pause();
        } catch {
          // Bỏ qua trong môi trường jsdom chưa hỗ trợ đầy đủ HTMLMediaElement.pause
        }
      }
    };
  }, [videoUrl]);

  const handleLoadedMetadata = (event) => {
    const video = event.currentTarget;
    if (pendingSeekSecRef.current !== null && Number.isFinite(pendingSeekSecRef.current)) {
      try {
        const clamped =
          Number.isFinite(video.duration) && video.duration > 0
            ? Math.min(pendingSeekSecRef.current, video.duration)
            : pendingSeekSecRef.current;
        video.currentTime = clamped;
      } catch {
        // Bỏ qua lỗi seek sớm
      }
      pendingSeekSecRef.current = null;
    }
    if (typeof onMetadataLoaded === 'function') {
      onMetadataLoaded({
        duration: Number.isFinite(video.duration) ? video.duration : null,
        width: video.videoWidth || null,
        height: video.videoHeight || null,
      });
    }
    renderOverlay();
  };

  const handleVideoError = () => {
    if (typeof onVideoError === 'function') {
      onVideoError();
    }
  };

  const hasSkeleton = Boolean(skeletonFrames && skeletonFrames.length > 0);
  const currentFrameMissingPoints = hasSkeleton && frameStatus.validPointsCount === 0;

  return (
    <div className="media-player-wrap">
      <div
        className={`media-stage ${isSkeletonOnlyMode ? 'media-stage--skeleton-only' : ''}`.trim()}
        ref={stageRef}
      >
        {!isSkeletonOnlyMode && videoUrl && (
          <video
            ref={videoRef}
            className={`media-video ${mirrorPreview ? 'is-mirrored' : ''}`.trim()}
            data-mirrored={mirrorPreview ? 'true' : 'false'}
            src={videoUrl}
            controls
            playsInline
            preload="metadata"
            onLoadedMetadata={handleLoadedMetadata}
            onError={handleVideoError}
            aria-label={videoAriaLabel}
          />
        )}
        <canvas
          ref={canvasRef}
          className="skeleton-canvas"
          data-testid="skeleton-canvas"
          data-overlay-visible={showOverlay ? 'true' : 'false'}
          data-mirrored={mirrorPreview ? 'true' : 'false'}
          data-skeleton-only={isSkeletonOnlyMode ? 'true' : 'false'}
          aria-hidden="true"
        />
        {(stageBadgeText || isSkeletonOnlyMode) && (
          <span className="media-stage-badge" data-testid="media-stage-badge">
            {stageBadgeText || 'Chỉ Skeleton (không có video)'}
          </span>
        )}
      </div>

      <div className="media-toolbar">
        <div className="media-toolbar-actions">
          <button
            type="button"
            className={`neo-btn neo-btn--sm ${showOverlay ? 'neo-btn--cyan' : 'neo-btn--secondary'}`}
            aria-pressed={showOverlay}
            onClick={handleToggleOverlay}
            disabled={!hasSkeleton}
          >
            {showOverlay ? (
              <Eye size={15} strokeWidth={2.5} aria-hidden="true" />
            ) : (
              <EyeOff size={15} strokeWidth={2.5} aria-hidden="true" />
            )}
            <span>{showOverlay ? 'Đang hiện Skeleton' : 'Đang ẩn Skeleton'}</span>
          </button>

          {typeof onToggleMirrorPreview === 'function' && (
            <button
              type="button"
              className={`neo-btn neo-btn--sm ${
                mirrorPreview ? 'neo-btn--cyan' : 'neo-btn--secondary'
              }`}
              aria-pressed={mirrorPreview}
              onClick={onToggleMirrorPreview}
            >
              <FlipHorizontal2 size={15} strokeWidth={2.5} aria-hidden="true" />
              <span>
                {mirrorPreview ? 'Lật gương khung xem: Bật' : 'Lật gương khung xem: Tắt'}
              </span>
            </button>
          )}
        </div>

        <div className="skeleton-telemetry" role="status" aria-live="polite">
          <Layers size={14} strokeWidth={2.5} aria-hidden="true" />
          {!hasSkeleton ? (
            <span>{emptyOverlayText}</span>
          ) : (
            <span>
              Khung {frameStatus.index + 1}/{frameStatus.totalFrames}
              {' · '}
              {frameStatus.timestampMs !== null
                ? `${Math.round(frameStatus.timestampMs)} ms`
                : '0 ms'}
              {' · '}
              {frameStatus.validPointsCount}/{frameStatus.totalPointsCount} điểm hợp lệ
            </span>
          )}
        </div>
      </div>

      {hasSkeleton && (
        <div className="skeleton-legend" aria-label="Chú thích màu Skeleton">
          <span className="legend-chip">
            <span className="legend-dot legend-dot--pose" aria-hidden="true" />
            Thân trên
          </span>
          <span className="legend-chip">
            <span className="legend-dot legend-dot--left" aria-hidden="true" />
            Tay trái
          </span>
          <span className="legend-chip">
            <span className="legend-dot legend-dot--right" aria-hidden="true" />
            Tay phải
          </span>
          {showHighlightLegend && (
            <>
              <span className="legend-chip">
                <span className="legend-dot legend-dot--sev-high" aria-hidden="true" />
                Sai lệch cao
              </span>
              <span className="legend-chip">
                <span className="legend-dot legend-dot--sev-moderate" aria-hidden="true" />
                Sai lệch trung bình
              </span>
            </>
          )}
          {mirrorPreview && <span className="legend-note">{mirrorNoteText}</span>}
        </div>
      )}

      {currentFrameMissingPoints && showOverlay && (
        <p className="inline-hint inline-hint--warn" role="status">
          Khung hình tại thời điểm này không phát hiện điểm bàn tay/thân trên hợp lệ; lớp phủ không vẽ điểm giả.
        </p>
      )}
    </div>
  );
}
