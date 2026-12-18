import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Film,
  Layers,
  Loader2,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { StatusBadge } from './StatusBadge';
import { VideoSkeletonPlayer } from './VideoSkeletonPlayer';
import { resolveApiBaseUrl } from '../services/apiConfig';
import {
  fetchReferenceLandmarks,
  getResourceStatusInfo,
  isAbortError,
  resolveDictionaryAssetUrl,
} from '../services/dictionaryService';
import { evaluateSkeletonOverlayCompatibility } from '../utils/skeletonUtils';

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return 'Không rõ';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatNormalizedShape(shape) {
  if (!Array.isArray(shape) || shape.length === 0) {
    return 'Không có';
  }
  return `[${shape.join(', ')}]`;
}

function resolveOptionalAssetUrl(resource, assetType, referenceId, apiBaseUrl) {
  if (!resource?.available) {
    return { url: null, blockedError: null };
  }
  try {
    const url = resolveDictionaryAssetUrl(resource.url, assetType, referenceId, apiBaseUrl);
    return { url, blockedError: null };
  } catch (error) {
    return {
      url: null,
      blockedError: error?.message || 'Đường dẫn tài nguyên nằm ngoài hợp đồng API cục bộ.',
    };
  }
}

/**
 * Thành phần hiển thị chi tiết một mẫu tham chiếu (video + lớp phủ Skeleton + metadata Landmarks).
 * Thiết kế tách biệt để tái sử dụng cho trang Từ điển (Phase 06) và Luyện tập (Phase 08).
 */
export function ReferenceSampleViewer({
  sample,
  vocabularyTerm = '',
  apiBaseUrl = resolveApiBaseUrl(),
  fetchImpl = globalThis.fetch,
}) {
  const [mirrorPreview, setMirrorPreview] = useState(false);
  const [loadedVideoMeta, setLoadedVideoMeta] = useState(null);
  const [videoPlaybackError, setVideoPlaybackError] = useState(false);
  const [videoReloadKey, setVideoReloadKey] = useState(0);

  const [landmarksState, setLandmarksState] = useState({
    status: 'idle', // idle | loading | success | error | blocked
    data: null,
    error: null,
  });

  const landmarksAbortRef = useRef(null);
  const landmarksSeqRef = useRef(0);

  const sampleId = sample?.id ?? null;

  const videoResolution = useMemo(
    () => resolveOptionalAssetUrl(sample?.video, 'video', sampleId, apiBaseUrl),
    [sample?.video, sampleId, apiBaseUrl]
  );

  const landmarksResolution = useMemo(
    () => resolveOptionalAssetUrl(sample?.landmarks, 'landmarks', sampleId, apiBaseUrl),
    [sample?.landmarks, sampleId, apiBaseUrl]
  );

  const loadLandmarks = useCallback(async () => {
    if (landmarksAbortRef.current) {
      landmarksAbortRef.current.abort();
      landmarksAbortRef.current = null;
    }

    const requestSeq = landmarksSeqRef.current + 1;
    landmarksSeqRef.current = requestSeq;

    if (!sample?.landmarks?.available) {
      setLandmarksState({ status: 'idle', data: null, error: null });
      return;
    }

    if (landmarksResolution.blockedError || !landmarksResolution.url) {
      setLandmarksState({
        status: 'blocked',
        data: null,
        error: {
          code: 'invalid_asset_url',
          message:
            landmarksResolution.blockedError ||
            'Đường dẫn Landmarks không đúng hợp đồng API cục bộ nên đã bị chặn.',
        },
      });
      return;
    }

    const controller = new AbortController();
    landmarksAbortRef.current = controller;
    setLandmarksState({ status: 'loading', data: null, error: null });

    try {
      const artifact = await fetchReferenceLandmarks({
        landmarksUrl: sample.landmarks.url,
        referenceId: sampleId,
        apiBaseUrl,
        fetchImpl,
        signal: controller.signal,
      });

      if (landmarksSeqRef.current !== requestSeq) {
        return;
      }

      setLandmarksState({
        status: 'success',
        data: artifact,
        error: null,
      });
    } catch (error) {
      if (isAbortError(error) || landmarksSeqRef.current !== requestSeq) {
        return;
      }
      setLandmarksState({
        status: 'error',
        data: null,
        error: {
          code: error?.code || 'landmarks_error',
          httpStatus: error?.httpStatus ?? null,
          message: error?.message || 'Không thể tải tệp JSON Landmarks tham chiếu.',
        },
      });
    }
  }, [
    apiBaseUrl,
    fetchImpl,
    landmarksResolution.blockedError,
    landmarksResolution.url,
    sample?.landmarks?.available,
    sample?.landmarks?.url,
    sampleId,
  ]);

  // Reset toàn bộ trạng thái phát và tải lại Landmarks mỗi khi đổi mẫu tham chiếu
  useEffect(() => {
    setMirrorPreview(false);
    setLoadedVideoMeta(null);
    setVideoPlaybackError(false);
    setVideoReloadKey(0);
    loadLandmarks();

    return () => {
      landmarksSeqRef.current += 1;
      if (landmarksAbortRef.current) {
        landmarksAbortRef.current.abort();
        landmarksAbortRef.current = null;
      }
    };
  }, [sampleId, loadLandmarks]);

  if (!sample) {
    return null;
  }

  const videoStatusInfo = getResourceStatusInfo(sample.video?.status, 'video');
  const landmarksStatusInfo = getResourceStatusInfo(sample.landmarks?.status, 'landmarks');

  const loadedArtifact = landmarksState.status === 'success' ? landmarksState.data : null;
  const overlayCompatibility = loadedArtifact
    ? evaluateSkeletonOverlayCompatibility(loadedArtifact, loadedVideoMeta)
    : null;

  const canRenderVideoPlayer = Boolean(sample.video?.available && videoResolution.url);
  const compatibleArtifactForOverlay =
    canRenderVideoPlayer && overlayCompatibility?.compatible ? loadedArtifact : null;

  let emptyOverlayText = 'Mẫu này không có dữ liệu Skeleton tương thích để phủ lên video.';
  if (!sample.landmarks?.available) {
    emptyOverlayText =
      sample.landmarks?.status === 'missing'
        ? 'Mẫu chỉ có video, không cấu hình Landmarks đi kèm.'
        : `Không có Landmarks khả dụng (${landmarksStatusInfo.label.toLowerCase()}).`;
  } else if (landmarksState.status === 'loading') {
    emptyOverlayText = 'Đang tải dữ liệu Landmarks tham chiếu...';
  } else if (landmarksState.status === 'error' || landmarksState.status === 'blocked') {
    emptyOverlayText = 'Không tải được dữ liệu Landmarks; chỉ phát video mẫu.';
  } else if (overlayCompatibility && !overlayCompatibility.compatible) {
    emptyOverlayText = 'Artifact Landmarks không đủ dữ liệu Skeleton tương thích để vẽ lớp phủ.';
  }

  // Tổng hợp metadata thực tế (tuyệt đối không hardcode 50 điểm hay [32,50,2])
  const effectivePipelineVersion =
    loadedArtifact?.pipeline_version ?? sample.landmarks?.pipeline_version ?? null;
  const effectiveArtifactStatus =
    loadedArtifact?.status ?? sample.landmarks?.artifact_status ?? null;
  const effectivePointCount = Array.isArray(loadedArtifact?.point_order)
    ? loadedArtifact.point_order.length
    : Number.isInteger(sample.landmarks?.point_count)
      ? sample.landmarks.point_count
      : null;
  const effectiveFrameCount = Array.isArray(loadedArtifact?.skeleton)
    ? loadedArtifact.skeleton.length
    : Number.isInteger(sample.landmarks?.frame_count)
      ? sample.landmarks.frame_count
      : null;
  const effectiveNormalizedShape = Array.isArray(loadedArtifact?.normalized?.shape)
    ? loadedArtifact.normalized.shape
    : Array.isArray(sample.landmarks?.normalized_shape)
      ? sample.landmarks.normalized_shape
      : null;
  const effectiveHasSkeleton =
    loadedArtifact !== null
      ? Boolean(Array.isArray(loadedArtifact.skeleton) && loadedArtifact.skeleton.length > 0)
      : Boolean(sample.landmarks?.has_skeleton);

  const artifactVideoWidth = loadedArtifact?.video?.width;
  const artifactVideoHeight = loadedArtifact?.video?.height;
  const hasArtifactVideoDims =
    Number.isFinite(artifactVideoWidth) &&
    Number.isFinite(artifactVideoHeight) &&
    artifactVideoWidth > 0 &&
    artifactVideoHeight > 0;

  return (
    <div className="sample-viewer" data-testid="reference-sample-viewer">
      {/* Trạng thái tổng quan 2 tài nguyên của mẫu */}
      <div className="resource-status-grid">
        <div className="resource-status-box">
          <div className="resource-status-head">
            <span className="resource-status-title">
              <Film size={16} strokeWidth={2.5} aria-hidden="true" />
              Video mẫu
            </span>
            <StatusBadge
              variant={videoResolution.blockedError ? 'unreachable' : videoStatusInfo.variant}
              label={videoResolution.blockedError ? 'URL bị chặn' : videoStatusInfo.label}
            />
          </div>
          <p className="resource-status-desc">
            {videoResolution.blockedError || videoStatusInfo.description}
          </p>
          {sample.video?.available && !videoResolution.blockedError && (
            <p className="resource-status-meta">
              {sample.video.mime_type || 'video'} · {formatBytes(sample.video.size_bytes)} ·{' '}
              {sample.video.supports_range ? 'Hỗ trợ HTTP Range' : 'Không hỗ trợ Range'}
            </p>
          )}
        </div>

        <div className="resource-status-box">
          <div className="resource-status-head">
            <span className="resource-status-title">
              <Layers size={16} strokeWidth={2.5} aria-hidden="true" />
              Landmarks tham chiếu
            </span>
            <StatusBadge
              variant={landmarksResolution.blockedError ? 'unreachable' : landmarksStatusInfo.variant}
              label={landmarksResolution.blockedError ? 'URL bị chặn' : landmarksStatusInfo.label}
            />
          </div>
          <p className="resource-status-desc">
            {landmarksResolution.blockedError || landmarksStatusInfo.description}
          </p>
          {sample.landmarks?.available && !landmarksResolution.blockedError && (
            <p className="resource-status-meta">
              {effectivePipelineVersion ? `Pipeline ${effectivePipelineVersion}` : 'Chưa rõ pipeline'}
              {effectivePointCount !== null ? ` · ${effectivePointCount} điểm` : ''}
            </p>
          )}
        </div>
      </div>

      {/* Khu vực phát video mẫu + lớp phủ Skeleton */}
      {videoResolution.blockedError && (
        <div className="dict-alert dict-alert--error" role="alert">
          <div className="dict-alert-head">
            <ShieldAlert size={18} strokeWidth={2.5} aria-hidden="true" />
            <strong>Đã chặn đường dẫn video ngoài hợp đồng API</strong>
          </div>
          <p className="dict-alert-desc">{videoResolution.blockedError}</p>
        </div>
      )}

      {canRenderVideoPlayer && (
        <div className="sample-player-section">
          <VideoSkeletonPlayer
            key={`${sampleId}-${videoReloadKey}`}
            videoUrl={videoResolution.url}
            artifact={compatibleArtifactForOverlay}
            mirrorPreview={mirrorPreview}
            onToggleMirrorPreview={() => setMirrorPreview((prev) => !prev)}
            onMetadataLoaded={(meta) => {
              setLoadedVideoMeta(meta);
              setVideoPlaybackError(false);
            }}
            onVideoError={() => setVideoPlaybackError(true)}
            emptyOverlayText={emptyOverlayText}
            mirrorNoteText="Lật gương chỉ áp dụng cho hiển thị khung xem & Skeleton, không làm thay đổi video hoặc dữ liệu Landmarks gốc."
            videoAriaLabel={
              vocabularyTerm
                ? `Video mẫu cho từ vựng ${vocabularyTerm}`
                : 'Trình phát video mẫu ký hiệu'
            }
          />

          {videoPlaybackError && (
            <div className="dict-alert dict-alert--error" role="alert">
              <div className="dict-alert-head">
                <AlertTriangle size={18} strokeWidth={2.5} aria-hidden="true" />
                <strong>Không thể phát video mẫu</strong>
              </div>
              <p className="dict-alert-desc">
                Trình duyệt không giải mã được video hoặc endpoint phát video trả lỗi (ví dụ 404, 416,
                422, 503 hoặc codec không tương thích).
              </p>
              <button
                type="button"
                className="neo-btn neo-btn--sm neo-btn--secondary"
                onClick={() => {
                  setVideoPlaybackError(false);
                  setVideoReloadKey((prev) => prev + 1);
                }}
              >
                <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
                <span>Thử tải lại video</span>
              </button>
            </div>
          )}

          {overlayCompatibility && !overlayCompatibility.compatible && (
            <p className="inline-hint inline-hint--warn" role="status">
              {overlayCompatibility.messageVi}
            </p>
          )}
        </div>
      )}

      {!sample.video?.available && (
        <div className="dict-alert dict-alert--info" role="status">
          <div className="dict-alert-head">
            <Film size={18} strokeWidth={2.5} aria-hidden="true" />
            <strong>Không có video mẫu khả dụng ({videoStatusInfo.label})</strong>
          </div>
          <p className="dict-alert-desc">
            {videoStatusInfo.description}{' '}
            {sample.landmarks?.available
              ? 'Giao diện chỉ hiển thị metadata Landmarks thực tế bên dưới và không dựng video hoặc lớp phủ Skeleton giả.'
              : 'Mẫu hiện không có tệp video để phát.'}
          </p>
        </div>
      )}

      {/* Trạng thái tải và lỗi của JSON Landmarks */}
      {landmarksState.status === 'loading' && (
        <div className="dict-alert dict-alert--loading" role="status" aria-live="polite">
          <div className="dict-alert-head">
            <Loader2 size={18} strokeWidth={2.5} className="spin-icon" aria-hidden="true" />
            <strong>Đang tải artifact JSON Landmarks...</strong>
          </div>
        </div>
      )}

      {(landmarksState.status === 'error' || landmarksState.status === 'blocked') && (
        <div className="dict-alert dict-alert--error" role="alert">
          <div className="dict-alert-head">
            <AlertTriangle size={18} strokeWidth={2.5} aria-hidden="true" />
            <strong>Không thể tải dữ liệu Landmarks tham chiếu</strong>
          </div>
          <p className="dict-alert-desc">{landmarksState.error?.message}</p>
          {landmarksState.error?.code && (
            <p className="dict-alert-code">
              Mã lỗi: <code className="code-inline">{landmarksState.error.code}</code>
              {landmarksState.error.httpStatus ? ` (HTTP ${landmarksState.error.httpStatus})` : ''}
            </p>
          )}
          {landmarksState.status === 'error' && (
            <button
              type="button"
              className="neo-btn neo-btn--sm neo-btn--secondary"
              onClick={loadLandmarks}
            >
              <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
              <span>Thử lại tải Landmarks</span>
            </button>
          )}
        </div>
      )}

      {/* Bảng metadata thực tế từ API detail & JSON Landmarks */}
      {(sample.landmarks?.available || loadedArtifact) && (
        <div className="sample-metadata-block" aria-label="Metadata Landmarks thực tế">
          <h4 className="sample-subheading">Thông số Landmarks thực tế</h4>
          <dl className="meta-list meta-list--compact">
            <div className="meta-item">
              <dt className="meta-label">Phiên bản pipeline</dt>
              <dd className="meta-value">{effectivePipelineVersion ?? 'Không có'}</dd>
            </div>
            <div className="meta-item">
              <dt className="meta-label">Trạng thái artifact</dt>
              <dd className="meta-value">{effectiveArtifactStatus ?? 'Không có'}</dd>
            </div>
            <div className="meta-item">
              <dt className="meta-label">Số điểm (point_count)</dt>
              <dd className="meta-value">
                {effectivePointCount !== null ? String(effectivePointCount) : 'Không có'}
              </dd>
            </div>
            <div className="meta-item">
              <dt className="meta-label">Số khung (frame_count)</dt>
              <dd className="meta-value">
                {effectiveFrameCount !== null ? String(effectiveFrameCount) : 'Không có'}
              </dd>
            </div>
            <div className="meta-item">
              <dt className="meta-label">normalized_shape</dt>
              <dd className="meta-value">{formatNormalizedShape(effectiveNormalizedShape)}</dd>
            </div>
            <div className="meta-item">
              <dt className="meta-label">Dữ liệu Skeleton</dt>
              <dd className="meta-value">
                {effectiveHasSkeleton ? 'Có khung Skeleton' : 'Không có khung Skeleton'}
              </dd>
            </div>
            {hasArtifactVideoDims && (
              <div className="meta-item meta-item--wide">
                <dt className="meta-label">Kích thước video trong artifact</dt>
                <dd className="meta-value">
                  {artifactVideoWidth} × {artifactVideoHeight} px
                  {Number.isFinite(loadedArtifact?.video?.fps)
                    ? ` · ${loadedArtifact.video.fps} FPS`
                    : ''}
                  {Number.isFinite(loadedArtifact?.video?.duration_ms)
                    ? ` · ${Math.round(loadedArtifact.video.duration_ms)} ms`
                    : ''}
                </dd>
              </div>
            )}
          </dl>
        </div>
      )}
    </div>
  );
}
