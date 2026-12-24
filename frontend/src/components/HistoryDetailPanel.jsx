import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Compass,
  Cpu,
  Eye,
  Film,
  FlaskConical,
  Hand,
  Info,
  Layers,
  Loader2,
  Move,
  RefreshCw,
  ShieldAlert,
  Target,
} from 'lucide-react';
import { StatusBadge } from './StatusBadge';
import { VideoSkeletonPlayer } from './VideoSkeletonPlayer';
import { resolveApiBaseUrl } from '../services/apiConfig';
import { fetchReferenceLandmarks, isAbortError } from '../services/dictionaryService';
import { formatUtcTimestampVi, resolveHistoryDetailMedia } from '../services/historyService';
import { fetchVisionArtifact } from '../services/recognitionService';
import {
  PRACTICE_CRITERIA_ORDER,
  formatCoveragePercent,
  formatGroupLabelVi,
  formatNullableScore,
  getSeverityInfo,
} from '../utils/practiceComparisonUtils';

const CRITERION_ICONS = {
  position: Target,
  hand_shape: Hand,
  motion_direction: Compass,
  motion_amplitude: Move,
};

function getAssetStatusBadge(asset) {
  if (!asset || typeof asset !== 'object') {
    return { variant: 'neutral', label: 'Không rõ' };
  }
  if (asset.available === true) {
    return { variant: 'ok', label: 'Khả dụng' };
  }
  if (asset.status === 'missing_file') {
    return { variant: 'unreachable', label: 'Thiếu tệp trên đĩa' };
  }
  if (asset.status === 'not_stored') {
    return { variant: 'neutral', label: 'Không lưu trữ' };
  }
  if (asset.status === 'incompatible') {
    return { variant: 'degraded', label: 'Không tương thích' };
  }
  if (asset.status === 'missing') {
    return { variant: 'neutral', label: 'Chưa có' };
  }
  return { variant: 'neutral', label: 'Không khả dụng' };
}

function formatClassifierStatusVi(status) {
  if (status === 'ok') {
    return 'Hợp lệ (ok)';
  }
  if (status === 'unavailable') {
    return 'Chưa có model (unavailable)';
  }
  if (status === 'rejected') {
    return 'Từ chối nhận diện (rejected)';
  }
  if (status === 'model_unavailable') {
    return 'Chưa có model thật';
  }
  if (status === 'no_hand') {
    return 'Không phát hiện tay';
  }
  if (status === 'below_threshold') {
    return 'Dưới ngưỡng tin cậy';
  }
  return status || 'Không xác định';
}

export function HistoryDetailPanel({
  detail,
  apiBaseUrl = resolveApiBaseUrl(),
  fetchImpl = globalThis.fetch,
}) {
  const [viewerMode, setViewerMode] = useState(null); // null | 'user_skeleton' | 'reference'
  const [assetLoadState, setAssetLoadState] = useState({
    status: 'idle', // idle | loading | ready | error
    userArtifact: null,
    refArtifact: null,
    error: null,
  });
  const [refVideoError, setRefVideoError] = useState(false);

  const assetAbortRef = useRef(null);
  const assetSeqRef = useRef(0);

  const resolvedMedia = useMemo(
    () => resolveHistoryDetailMedia(detail, { apiBaseUrl }),
    [apiBaseUrl, detail]
  );

  // Reset media viewer khi đổi sang bản ghi khác
  useEffect(() => {
    assetSeqRef.current += 1;
    if (assetAbortRef.current) {
      assetAbortRef.current.abort();
      assetAbortRef.current = null;
    }
    setViewerMode(null);
    setRefVideoError(false);
    setAssetLoadState({
      status: 'idle',
      userArtifact: null,
      refArtifact: null,
      error: null,
    });
    return () => {
      assetSeqRef.current += 1;
      if (assetAbortRef.current) {
        assetAbortRef.current.abort();
        assetAbortRef.current = null;
      }
    };
  }, [detail?.id]);

  if (!detail) {
    return null;
  }

  const isPractice = detail.kind === 'practice';
  const isMock = detail.is_mock === true || detail.recognition?.is_mock === true;
  const analysis = detail.analysis || null;
  const recognition = detail.recognition || null;
  const criteriaMap = analysis?.criteria || {};
  const groupDeviations = Array.isArray(analysis?.group_deviations) ? analysis.group_deviations : [];
  const feedbackItems = Array.isArray(analysis?.feedback) ? analysis.feedback : [];
  const overallDisplay = formatNullableScore(detail.overall_score);

  const handleOpenUserSkeleton = async () => {
    if (!resolvedMedia.userLandmarksRawPath) {
      return;
    }
    if (viewerMode === 'user_skeleton' && assetLoadState.status === 'ready') {
      setViewerMode(null);
      return;
    }
    if (assetAbortRef.current) {
      assetAbortRef.current.abort();
    }
    const seq = assetSeqRef.current + 1;
    assetSeqRef.current = seq;
    const controller = new AbortController();
    assetAbortRef.current = controller;

    setViewerMode('user_skeleton');
    setAssetLoadState({ status: 'loading', userArtifact: null, refArtifact: null, error: null });

    try {
      const artifact = await fetchVisionArtifact({
        artifactUrl: resolvedMedia.userLandmarksRawPath,
        apiBaseUrl,
        fetchImpl,
        signal: controller.signal,
      });
      if (assetSeqRef.current !== seq) {
        return;
      }
      setAssetLoadState({
        status: 'ready',
        userArtifact: artifact,
        refArtifact: null,
        error: null,
      });
    } catch (error) {
      if (isAbortError(error) || assetSeqRef.current !== seq) {
        return;
      }
      setAssetLoadState({
        status: 'error',
        userArtifact: null,
        refArtifact: null,
        error: error?.message || 'Không thể tải tệp Landmarks clip người dùng từ backend.',
      });
    } finally {
      if (assetAbortRef.current === controller) {
        assetAbortRef.current = null;
      }
    }
  };

  const handleOpenReferencePreview = async () => {
    const canRefVideo = Boolean(resolvedMedia.referenceVideoUrl);
    const canRefLandmarks = Boolean(resolvedMedia.referenceLandmarksRawPath);
    if (!canRefVideo && !canRefLandmarks) {
      return;
    }
    if (viewerMode === 'reference' && assetLoadState.status === 'ready') {
      setViewerMode(null);
      return;
    }
    if (assetAbortRef.current) {
      assetAbortRef.current.abort();
    }
    const seq = assetSeqRef.current + 1;
    assetSeqRef.current = seq;
    const controller = new AbortController();
    assetAbortRef.current = controller;

    setViewerMode('reference');
    setRefVideoError(false);

    if (!canRefLandmarks) {
      setAssetLoadState({
        status: 'ready',
        userArtifact: null,
        refArtifact: null,
        error: null,
      });
      return;
    }

    setAssetLoadState({ status: 'loading', userArtifact: null, refArtifact: null, error: null });

    try {
      const refArtifact = await fetchReferenceLandmarks({
        landmarksUrl: resolvedMedia.referenceLandmarksRawPath,
        referenceId: detail.reference_id,
        apiBaseUrl,
        fetchImpl,
        signal: controller.signal,
      });
      if (assetSeqRef.current !== seq) {
        return;
      }
      setAssetLoadState({
        status: 'ready',
        userArtifact: null,
        refArtifact,
        error: null,
      });
    } catch (error) {
      if (isAbortError(error) || assetSeqRef.current !== seq) {
        return;
      }
      setAssetLoadState({
        status: 'error',
        userArtifact: null,
        refArtifact: null,
        error: error?.message || 'Không thể tải tệp Landmarks mẫu tham chiếu.',
      });
    } finally {
      if (assetAbortRef.current === controller) {
        assetAbortRef.current = null;
      }
    }
  };

  const mediaSlots = [
    {
      key: 'user_video',
      title: 'Video người dùng',
      asset: detail.media?.user_video,
      urlError: null,
    },
    {
      key: 'user_landmarks',
      title: 'Landmarks clip người dùng',
      asset: detail.media?.user_landmarks,
      urlError: resolvedMedia.userLandmarksUrlError,
    },
    {
      key: 'reference_video',
      title: 'Video mẫu tham chiếu',
      asset: detail.media?.reference_video,
      urlError: resolvedMedia.referenceVideoUrlError,
    },
    {
      key: 'reference_landmarks',
      title: 'Landmarks mẫu tham chiếu',
      asset: detail.media?.reference_landmarks,
      urlError: resolvedMedia.referenceLandmarksUrlError,
    },
  ];

  const canPreviewUserSkeleton =
    isPractice &&
    detail.media?.user_landmarks?.available === true &&
    Boolean(resolvedMedia.userLandmarksUrl);
  const canPreviewReference =
    isPractice &&
    ((detail.media?.reference_video?.available === true && Boolean(resolvedMedia.referenceVideoUrl)) ||
      (detail.media?.reference_landmarks?.available === true &&
        Boolean(resolvedMedia.referenceLandmarksUrl)));

  return (
    <div className="history-detail-stack" data-testid="history-detail-panel">
      {/* Tóm tắt định danh bản ghi */}
      <div className="history-detail-section">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            flexWrap: 'wrap',
          }}
        >
          <h4 className="history-detail-subheading">
            Bản ghi #{detail.id} · {isPractice ? 'Luyện tập từ vựng' : 'Nhận diện chữ cái'}
          </h4>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            <StatusBadge
              variant={isPractice ? 'ok' : 'loading'}
              label={isPractice ? 'Luyện tập (Practice)' : 'Nhận diện (Recognition)'}
            />
            {isMock ? (
              <StatusBadge variant="degraded" label="Mock Mode · Synthetic" />
            ) : (
              <StatusBadge variant="neutral" label="Real Mode" />
            )}
          </div>
        </div>

        <dl className="meta-list">
          <div className="meta-item">
            <dt className="meta-label">Thời gian lưu</dt>
            <dd className="meta-value" data-testid="history-detail-time">
              {formatUtcTimestampVi(detail.created_at)}
            </dd>
          </div>
          <div className="meta-item">
            <dt className="meta-label">{isPractice ? 'Từ vựng mục tiêu' : 'Chữ cái nhận diện'}</dt>
            <dd className="meta-value" data-testid="history-detail-target">
              {isPractice
                ? `${detail.target_display_label || detail.target_term || '—'}${
                    detail.reference_id ? ` (Mẫu #${detail.reference_id})` : ''
                  }`
                : detail.predicted_display_label || 'Chưa xác định'}
            </dd>
          </div>
          <div className="meta-item">
            <dt className="meta-label">Nguồn &amp; Pipeline</dt>
            <dd className="meta-value">
              {detail.source} · {detail.pipeline_version || '—'}
            </dd>
          </div>
          <div className="meta-item">
            <dt className="meta-label">Mã yêu cầu (idempotency)</dt>
            <dd className="meta-value">{detail.request_id || 'Không có (bản ghi v1)'}</dd>
          </div>
        </dl>
      </div>

      {/* Khối kết quả phân loại (Classifier) — tách riêng Mock/Synthetic với Real */}
      <div className="history-detail-section" data-testid="history-detail-classifier">
        <h4 className="history-detail-subheading">
          <Cpu size={16} strokeWidth={2.5} aria-hidden="true" />
          <span>Kết quả phân loại (Classifier)</span>
        </h4>

        {isMock && (
          <div className="mock-banner" role="note" data-testid="history-detail-mock-banner">
            <div className="mock-banner-head">
              <FlaskConical size={17} strokeWidth={2.5} aria-hidden="true" />
              <strong>Chế độ giả lập (Mock Mode · Synthetic)</strong>
            </div>
            <p className="mock-banner-text">
              Kết quả phân loại của lượt này là nhãn giả lập{' '}
              <code className="code-inline">{detail.predicted_label || 'mock'}</code> kèm điểm
              synthetic (<code className="code-inline">mock_score</code>), không phải độ tin cậy
              của mô hình thật.
            </p>
          </div>
        )}

        <dl className="meta-list">
          <div className="meta-item">
            <dt className="meta-label">Trạng thái Classifier</dt>
            <dd className="meta-value">{formatClassifierStatusVi(detail.recognition_status)}</dd>
          </div>
          <div className="meta-item">
            <dt className="meta-label">{isMock ? 'Nhãn giả lập' : 'Nhãn dự đoán'}</dt>
            <dd className="meta-value" data-testid="history-detail-predicted-label">
              {detail.predicted_display_label || 'Chưa xác định'}
            </dd>
          </div>
          <div className="meta-item">
            <dt className="meta-label">
              {isMock ? 'Điểm tổng hợp giả lập (mock_score · synthetic)' : 'Độ tin cậy (confidence)'}
            </dt>
            <dd className="meta-value" data-testid="history-detail-confidence">
              {isMock
                ? typeof detail.mock_score === 'number' && Number.isFinite(detail.mock_score)
                  ? `${detail.mock_score.toFixed(3)} (synthetic)`
                  : '—'
                : typeof detail.confidence === 'number' && Number.isFinite(detail.confidence)
                  ? `${(detail.confidence * 100).toFixed(1)}%`
                  : 'Không có dữ liệu (—)'}
            </dd>
          </div>
          {isPractice ? (
            <div className="meta-item">
              <dt className="meta-label">Đối chiếu với từ mục tiêu</dt>
              <dd className="meta-value">
                {isMock
                  ? 'Không áp dụng cho Mock'
                  : detail.matches_target === true
                    ? 'Khớp từ mục tiêu'
                    : detail.matches_target === false
                      ? 'Khác từ mục tiêu'
                      : 'Chưa xác định (—)'}
              </dd>
            </div>
          ) : (
            <div className="meta-item">
              <dt className="meta-label">Khung hình &amp; Bàn tay</dt>
              <dd className="meta-value">
                {detail.frame_id || '—'}
                {Number.isInteger(detail.frame?.hand_count)
                  ? ` · ${detail.frame.hand_count} bàn tay`
                  : ''}
              </dd>
            </div>
          )}
        </dl>

        {recognition?.notice && <p className="result-notice-vi">{recognition.notice}</p>}
      </div>

      {/* Khối phân tích tương đồng 4 tiêu chí cho Practice */}
      {isPractice && analysis && (
        <div className="history-detail-section" data-testid="history-detail-analysis">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              flexWrap: 'wrap',
            }}
          >
            <h4 className="history-detail-subheading">
              <Target size={16} strokeWidth={2.5} aria-hidden="true" />
              <span>Phân tích mức tương đồng 4 tiêu chí (DTW · Provisional)</span>
            </h4>
            <StatusBadge
              variant={analysis.status === 'ok' ? 'ok' : 'degraded'}
              label={
                overallDisplay !== null
                  ? `${overallDisplay} / 100 (provisional)`
                  : 'Không đủ dữ liệu'
              }
            />
          </div>

          <div className="practice-interpretation-box" role="note">
            <div className="practice-interpretation-head">
              <Info size={16} strokeWidth={2.5} aria-hidden="true" />
              <strong>Điểm tương đồng tạm thời — Không phải độ chính xác (accuracy)</strong>
            </div>
            <p className="practice-interpretation-text">
              {detail.interpretation?.notice ||
                'Điểm tương đồng 0–100 chỉ đo mức độ gần với mẫu tham chiếu theo tham số provisional; nếu thiếu dữ liệu ở một tiêu chí, điểm tổng thể giữ trạng thái Không đủ dữ liệu (null) và không quy đổi thành 0.'}
            </p>
            {overallDisplay === null && analysis.overall_reason && (
              <p className="practice-overall-reason" data-testid="history-detail-overall-reason">
                Lý do chưa có điểm tổng thể: {analysis.overall_reason}
              </p>
            )}
          </div>

          <div className="grid-2" aria-label="Bốn tiêu chí phân tích đã lưu">
            {PRACTICE_CRITERIA_ORDER.map((meta) => {
              const Icon = CRITERION_ICONS[meta.key] || Target;
              const item = criteriaMap[meta.key] || null;
              const formattedScore = formatNullableScore(item?.score);
              const isUnavailable = !item || item.status !== 'ok' || formattedScore === null;

              return (
                <div
                  key={meta.key}
                  className={`practice-criterion-card ${isUnavailable ? 'is-unavailable' : ''}`.trim()}
                  data-testid={`history-criterion-${meta.key}`}
                >
                  <div className="practice-criterion-head">
                    <span className="practice-criterion-title">
                      <Icon size={15} strokeWidth={2.5} aria-hidden="true" />
                      <span>{meta.label}</span>
                    </span>
                    <StatusBadge
                      variant={isUnavailable ? 'neutral' : 'ok'}
                      label={isUnavailable ? 'Không đủ dữ liệu' : `${formattedScore} / 100`}
                    />
                  </div>
                  <div className="practice-criterion-meta">
                    <span>{meta.methodLabel}</span>
                    <span>Độ phủ: {formatCoveragePercent(item?.coverage)}</span>
                  </div>
                  {isUnavailable && item?.reason && (
                    <p className="practice-criterion-reason">Lý do: {item.reason}</p>
                  )}
                </div>
              );
            })}
          </div>

          {groupDeviations.length > 0 && (
            <div>
              <h5 className="sample-subheading">Tóm tắt sai lệch theo nhóm bộ phận</h5>
              <div className="grid-2">
                {groupDeviations.map((group) => {
                  const sev = getSeverityInfo(group.severity);
                  return (
                    <div key={group.group_name} className="practice-group-card">
                      <div className="practice-group-head">
                        <strong>{formatGroupLabelVi(group.group_name)}</strong>
                        <StatusBadge variant={sev.variant} label={sev.label} />
                      </div>
                      <p className="practice-group-meta">
                        Độ phủ: {formatCoveragePercent(group.coverage)} · Vị trí:{' '}
                        {formatNullableScore(group.position_score) ?? '—'} · Hình dạng tay:{' '}
                        {formatNullableScore(group.hand_shape_score) ?? '—'}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {feedbackItems.length > 0 && (
            <div>
              <h5 className="sample-subheading">Phản hồi chi tiết đã lưu</h5>
              <ul className="practice-feedback-list" data-testid="history-detail-feedback-list">
                {feedbackItems.map((fb, idx) => {
                  const sev = getSeverityInfo(fb.severity);
                  return (
                    <li
                      key={`${fb.code || 'fb'}-${fb.group || 'all'}-${idx}`}
                      className="practice-feedback-item"
                    >
                      <div className="practice-feedback-head">
                        <StatusBadge variant={sev.variant} label={sev.label} />
                        {fb.group && (
                          <span className="practice-feedback-group">
                            {formatGroupLabelVi(fb.group)}
                          </span>
                        )}
                      </div>
                      <p className="practice-feedback-msg">{fb.message}</p>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* Khối trạng thái tài nguyên thực tế (media availability) */}
      <div className="history-detail-section" data-testid="history-detail-media">
        <h4 className="history-detail-subheading">
          <Film size={16} strokeWidth={2.5} aria-hidden="true" />
          <span>Trạng thái tài nguyên liên kết (kiểm tra thực tế từ server)</span>
        </h4>

        {!isPractice && (
          <div className="dict-alert dict-alert--info" role="note">
            <div className="dict-alert-head">
              <Info size={16} strokeWidth={2.5} aria-hidden="true" />
              <strong>Không lưu ảnh webcam, video hay Landmarks thô</strong>
            </div>
            <p className="dict-alert-desc">
              Bản ghi Nhận diện chữ cái chỉ lưu chữ cái dự đoán hợp lệ, độ tin cậy và siêu dữ liệu
              khung hình theo đúng chính sách quyền riêng tư cục bộ.
            </p>
          </div>
        )}

        <div className="history-asset-grid">
          {mediaSlots.map((slot) => {
            const badge = getAssetStatusBadge(slot.asset);
            return (
              <div
                key={slot.key}
                className="history-asset-card"
                data-testid={`history-asset-${slot.key}`}
              >
                <div className="history-asset-head">
                  <strong>{slot.title}</strong>
                  <StatusBadge variant={badge.variant} label={badge.label} />
                </div>
                {slot.urlError ? (
                  <p className="history-asset-reason" role="alert">
                    <ShieldAlert
                      size={14}
                      strokeWidth={2.5}
                      style={{ verticalAlign: 'text-bottom', marginRight: '4px' }}
                      aria-hidden="true"
                    />
                    {slot.urlError}
                  </p>
                ) : (
                  <p className="history-asset-reason">
                    {slot.asset?.available
                      ? 'Tệp hiện còn khả dụng qua API nội bộ đã xác thực.'
                      : slot.asset?.reason || 'Tài nguyên không khả dụng hoặc không được lưu.'}
                  </p>
                )}
              </div>
            );
          })}
        </div>

        {/* Xem tài nguyên thật khi server xác nhận available và URL hợp lệ — KHÔNG dựng player giả */}
        {(canPreviewUserSkeleton || canPreviewReference) && (
          <div className="control-row" style={{ marginTop: '4px' }}>
            {canPreviewUserSkeleton && (
              <button
                type="button"
                className={`neo-btn neo-btn--sm ${
                  viewerMode === 'user_skeleton' ? 'neo-btn--cyan' : 'neo-btn--secondary'
                }`}
                onClick={handleOpenUserSkeleton}
                data-testid="history-preview-user-skeleton-btn"
              >
                <Layers size={14} strokeWidth={2.5} aria-hidden="true" />
                <span>
                  {viewerMode === 'user_skeleton'
                    ? 'Đóng Skeleton clip người dùng'
                    : 'Xem Skeleton clip người dùng'}
                </span>
              </button>
            )}
            {canPreviewReference && (
              <button
                type="button"
                className={`neo-btn neo-btn--sm ${
                  viewerMode === 'reference' ? 'neo-btn--cyan' : 'neo-btn--secondary'
                }`}
                onClick={handleOpenReferencePreview}
                data-testid="history-preview-reference-btn"
              >
                <Eye size={14} strokeWidth={2.5} aria-hidden="true" />
                <span>
                  {viewerMode === 'reference' ? 'Đóng mẫu tham chiếu' : 'Xem mẫu tham chiếu khả dụng'}
                </span>
              </button>
            )}
          </div>
        )}

        {viewerMode && assetLoadState.status === 'loading' && (
          <div className="dict-alert dict-alert--loading" role="status" aria-live="polite">
            <div className="dict-alert-head">
              <Loader2 size={16} strokeWidth={2.5} className="spin-icon" aria-hidden="true" />
              <strong>Đang tải dữ liệu Skeleton đã xác thực từ backend...</strong>
            </div>
          </div>
        )}

        {viewerMode && assetLoadState.status === 'error' && assetLoadState.error && (
          <div className="dict-alert dict-alert--error" role="alert">
            <div className="dict-alert-head">
              <AlertTriangle size={16} strokeWidth={2.5} aria-hidden="true" />
              <strong>Không thể tải tài nguyên hiển thị</strong>
            </div>
            <p className="dict-alert-desc">{assetLoadState.error}</p>
            <button
              type="button"
              className="neo-btn neo-btn--sm neo-btn--secondary"
              style={{ marginTop: '8px' }}
              onClick={
                viewerMode === 'user_skeleton' ? handleOpenUserSkeleton : handleOpenReferencePreview
              }
            >
              <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
              <span>Thử lại</span>
            </button>
          </div>
        )}

        {viewerMode === 'user_skeleton' &&
          assetLoadState.status === 'ready' &&
          assetLoadState.userArtifact && (
            <div data-testid="history-user-skeleton-player">
              <VideoSkeletonPlayer
                videoUrl={null}
                skeletonOnly
                artifact={assetLoadState.userArtifact}
                stageBadgeText="Chỉ Skeleton clip người dùng (video gốc không được lưu)"
                emptyOverlayText="Tệp Landmarks không chứa khung Skeleton hợp lệ."
                videoAriaLabel="Skeleton clip người dùng trong lịch sử"
              />
            </div>
          )}

        {viewerMode === 'reference' && assetLoadState.status === 'ready' && (
          <div data-testid="history-reference-player">
            {resolvedMedia.referenceVideoUrl && !refVideoError ? (
              <VideoSkeletonPlayer
                videoUrl={resolvedMedia.referenceVideoUrl}
                artifact={assetLoadState.refArtifact}
                onVideoError={() => setRefVideoError(true)}
                emptyOverlayText="Mẫu tham chiếu này hiện chỉ có video (không có Landmarks khả dụng)."
                videoAriaLabel="Video mẫu tham chiếu trong lịch sử"
              />
            ) : assetLoadState.refArtifact ? (
              <VideoSkeletonPlayer
                videoUrl={null}
                skeletonOnly
                artifact={assetLoadState.refArtifact}
                stageBadgeText="Chỉ Skeleton mẫu tham chiếu (không có tệp video)"
                emptyOverlayText="Không có dữ liệu Skeleton mẫu tương thích."
                videoAriaLabel="Skeleton mẫu tham chiếu trong lịch sử"
              />
            ) : (
              <div className="dict-alert dict-alert--info" role="status">
                <div className="dict-alert-head">
                  <Film size={16} strokeWidth={2.5} aria-hidden="true" />
                  <strong>Không thể phát video mẫu tham chiếu</strong>
                </div>
                <p className="dict-alert-desc">
                  Tệp video mẫu không còn khả dụng hoặc không phát được và không có Skeleton thay
                  thế.
                </p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
