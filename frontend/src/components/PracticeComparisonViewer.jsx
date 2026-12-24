import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Film,
  Layers,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  SlidersHorizontal,
} from 'lucide-react';
import { NeoCard } from './NeoCard';
import { StatusBadge } from './StatusBadge';
import { VideoSkeletonPlayer } from './VideoSkeletonPlayer';
import { resolveApiBaseUrl } from '../services/apiConfig';
import { fetchReferenceLandmarks, isAbortError } from '../services/dictionaryService';
import { fetchVisionArtifact } from '../services/recognitionService';
import { resolvePracticeMediaUrls } from '../services/practiceService';
import { evaluateSkeletonOverlayCompatibility } from '../utils/skeletonUtils';
import {
  buildDeviationHighlightMap,
  findAlignmentPathIndexForPair,
  formatGroupLabelVi,
  formatRepresentativeKindVi,
  formatTimestampMs,
  resolveRawSkeletonFrameByTimestamp,
} from '../utils/practiceComparisonUtils';

const PATH_PLAYBACK_STEP_MS = 220;

/**
 * Khung đối chiếu song song Video & Skeleton theo đường đi DTW thực:
 * - Xác thực mọi URL media từ visualization.media đúng origin API và ID.
 * - Đồng bộ tua bằng user_timestamp_ms và reference_timestamp_ms (tuyệt đối không dùng normalized index truy cập raw skeleton).
 * - Hỗ trợ fallback Skeleton-only khi artifact hợp lệ nhưng không có video, hoặc thông báo thiếu media rõ ràng.
 * - Tô nổi bật vùng/điểm sai lệch theo group_deviations và representative_frame_pairs trên Skeleton người dùng.
 */
export function PracticeComparisonViewer({
  evaluation,
  userLocalVideoUrl = null,
  initialUserArtifact = null,
  selectedPathIndex = 0,
  seekSeq = 0,
  focusedGroupName = null,
  onSelectPathIndex,
  onSelectFocusGroup,
  defaultShowSkeleton = true,
  defaultMirrorPreview = false,
  apiBaseUrl = resolveApiBaseUrl(),
  fetchImpl = globalThis.fetch,
}) {
  const [userShowSkeleton, setUserShowSkeleton] = useState(defaultShowSkeleton);
  const [refShowSkeleton, setRefShowSkeleton] = useState(defaultShowSkeleton);
  const [userMirror, setUserMirror] = useState(defaultMirrorPreview);
  const [refMirror, setRefMirror] = useState(false);
  const [isPathPlaying, setIsPathPlaying] = useState(false);

  const userToggledRef = useRef({
    userShowSkeleton: false,
    refShowSkeleton: false,
    userMirror: false,
  });

  useEffect(() => {
    if (!userToggledRef.current.userShowSkeleton) {
      setUserShowSkeleton(defaultShowSkeleton);
    }
    if (!userToggledRef.current.refShowSkeleton) {
      setRefShowSkeleton(defaultShowSkeleton);
    }
  }, [defaultShowSkeleton]);

  useEffect(() => {
    if (!userToggledRef.current.userMirror) {
      setUserMirror(defaultMirrorPreview);
    }
  }, [defaultMirrorPreview]);
  const [userVideoError, setUserVideoError] = useState(false);
  const [refVideoError, setRefVideoError] = useState(false);
  const [userLoadedMeta, setUserLoadedMeta] = useState(null);
  const [refLoadedMeta, setRefLoadedMeta] = useState(null);

  const [artifactsState, setArtifactsState] = useState({
    status: 'idle', // idle | loading | ready | error
    userArtifact: null,
    userError: null,
    refArtifact: null,
    refError: null,
  });

  const abortRef = useRef(null);
  const seqRef = useRef(0);
  const playbackTimerRef = useRef(null);

  const clipId = evaluation?.clip_id || null;
  const referenceId = evaluation?.target?.reference_id ?? null;
  const media = evaluation?.visualization?.media || evaluation?.analysis?.media || null;
  const alignmentPath = useMemo(
    () => (Array.isArray(evaluation?.analysis?.alignment?.path) ? evaluation.analysis.alignment.path : []),
    [evaluation]
  );
  const representativePairs = useMemo(
    () =>
      Array.isArray(evaluation?.analysis?.representative_frame_pairs)
        ? evaluation.analysis.representative_frame_pairs
        : [],
    [evaluation]
  );
  const groupDeviations = useMemo(
    () =>
      Array.isArray(evaluation?.analysis?.group_deviations)
        ? evaluation.analysis.group_deviations
        : [],
    [evaluation]
  );

  const resolvedMedia = useMemo(
    () =>
      resolvePracticeMediaUrls(media, {
        clipId,
        referenceId,
        apiBaseUrl,
      }),
    [media, clipId, referenceId, apiBaseUrl]
  );

  const safePathIndex =
    alignmentPath.length > 0
      ? Math.max(0, Math.min(alignmentPath.length - 1, selectedPathIndex))
      : 0;
  const activePair = alignmentPath[safePathIndex] || null;

  const stopPathPlayback = useCallback(() => {
    if (playbackTimerRef.current !== null) {
      clearInterval(playbackTimerRef.current);
      playbackTimerRef.current = null;
    }
    setIsPathPlaying(false);
  }, []);

  const loadComparisonArtifacts = useCallback(async () => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }

    const requestSeq = seqRef.current + 1;
    seqRef.current = requestSeq;

    if (!evaluation || !media) {
      setArtifactsState({
        status: 'idle',
        userArtifact: null,
        userError: null,
        refArtifact: null,
        refError: null,
      });
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;

    setArtifactsState((prev) => ({
      ...prev,
      status: 'loading',
      userError: resolvedMedia.userLandmarksError,
      refError: resolvedMedia.referenceLandmarksError,
    }));

    const canReuseUserArtifact =
      Boolean(initialUserArtifact) &&
      typeof initialUserArtifact?.clip_id === 'string' &&
      typeof clipId === 'string' &&
      initialUserArtifact.clip_id.toLowerCase() === clipId.toLowerCase() &&
      Array.isArray(initialUserArtifact.skeleton);

    const userPromise = resolvedMedia.userLandmarksError
      ? Promise.resolve({ data: null, error: resolvedMedia.userLandmarksError })
      : canReuseUserArtifact
        ? Promise.resolve({ data: initialUserArtifact, error: null })
        : resolvedMedia.userLandmarksUrl && media.user_landmarks_url
          ? fetchVisionArtifact({
              artifactUrl: media.user_landmarks_url,
              apiBaseUrl,
              fetchImpl,
              signal: controller.signal,
            })
              .then((data) => ({ data, error: null }))
              .catch((err) => {
                if (isAbortError(err)) {
                  throw err;
                }
                return { data: null, error: err?.message || 'Không thể tải Landmarks clip người dùng.' };
              })
          : Promise.resolve({ data: null, error: 'Không có URL Landmarks clip người dùng.' });

    const refPromise = resolvedMedia.referenceLandmarksError
      ? Promise.resolve({ data: null, error: resolvedMedia.referenceLandmarksError })
      : resolvedMedia.referenceLandmarksUrl && media.reference_landmarks_url
        ? fetchReferenceLandmarks({
            landmarksUrl: media.reference_landmarks_url,
            referenceId,
            apiBaseUrl,
            fetchImpl,
            signal: controller.signal,
          })
            .then((data) => ({ data, error: null }))
            .catch((err) => {
              if (isAbortError(err)) {
                throw err;
              }
              return { data: null, error: err?.message || 'Không thể tải Landmarks mẫu tham chiếu.' };
            })
        : Promise.resolve({ data: null, error: 'Không có URL Landmarks mẫu tham chiếu.' });

    try {
      const [userRes, refRes] = await Promise.all([userPromise, refPromise]);
      if (seqRef.current !== requestSeq) {
        return;
      }
      setArtifactsState({
        status: userRes.error && refRes.error ? 'error' : 'ready',
        userArtifact: userRes.data,
        userError: userRes.error,
        refArtifact: refRes.data,
        refError: refRes.error,
      });
    } catch (err) {
      if (isAbortError(err) || seqRef.current !== requestSeq) {
        return;
      }
      setArtifactsState({
        status: 'error',
        userArtifact: null,
        userError: err?.message || 'Không thể tải dữ liệu Skeleton đối chiếu.',
        refArtifact: null,
        refError: null,
      });
    }
  }, [
    apiBaseUrl,
    clipId,
    evaluation,
    fetchImpl,
    initialUserArtifact,
    media,
    referenceId,
    resolvedMedia.referenceLandmarksError,
    resolvedMedia.referenceLandmarksUrl,
    resolvedMedia.userLandmarksError,
    resolvedMedia.userLandmarksUrl,
  ]);

  useEffect(() => {
    stopPathPlayback();
    setUserVideoError(false);
    setRefVideoError(false);
    setUserLoadedMeta(null);
    setRefLoadedMeta(null);
    loadComparisonArtifacts();

    return () => {
      seqRef.current += 1;
      stopPathPlayback();
      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
      }
    };
  }, [clipId, referenceId, loadComparisonArtifacts, stopPathPlayback]);

  // Chế độ phát tuần tự theo từng cặp trong đường đi DTW (không giả định 2 video cùng độ dài/tốc độ)
  useEffect(() => {
    if (!isPathPlaying || alignmentPath.length <= 1) {
      if (playbackTimerRef.current !== null) {
        clearInterval(playbackTimerRef.current);
        playbackTimerRef.current = null;
      }
      return undefined;
    }

    let current = safePathIndex;
    playbackTimerRef.current = setInterval(() => {
      current += 1;
      if (current >= alignmentPath.length) {
        stopPathPlayback();
        return;
      }
      if (typeof onSelectPathIndex === 'function') {
        onSelectPathIndex(current);
      }
    }, PATH_PLAYBACK_STEP_MS);

    return () => {
      if (playbackTimerRef.current !== null) {
        clearInterval(playbackTimerRef.current);
        playbackTimerRef.current = null;
      }
    };
  }, [alignmentPath.length, isPathPlaying, onSelectPathIndex, safePathIndex, stopPathPlayback]);

  const highlightMap = useMemo(
    () =>
      buildDeviationHighlightMap({
        groupDeviations,
        representativeFramePairs: representativePairs,
        selectedPair: activePair,
        focusedGroupName,
      }),
    [activePair, focusedGroupName, groupDeviations, representativePairs]
  );

  if (!evaluation) {
    return null;
  }

  const userArtifact = artifactsState.userArtifact;
  const refArtifact = artifactsState.refArtifact;

  const userCompat = userArtifact
    ? evaluateSkeletonOverlayCompatibility(userArtifact, userVideoError ? null : userLoadedMeta)
    : null;
  const refCompat = refArtifact
    ? evaluateSkeletonOverlayCompatibility(refArtifact, refVideoError ? null : refLoadedMeta)
    : null;

  const userHasValidVideo = Boolean(userLocalVideoUrl && !userVideoError);
  const refHasValidVideo = Boolean(resolvedMedia.referenceVideoUrl && !refVideoError);
  const userHasValidSkeleton = Boolean(userCompat?.compatible);
  const refHasValidSkeleton = Boolean(refCompat?.compatible);

  // Ánh xạ khung raw skeleton thực tế theo timestamp_ms (KHÔNG dùng normalized index)
  const matchedUserRaw = activePair
    ? resolveRawSkeletonFrameByTimestamp(userArtifact?.skeleton, activePair.user_timestamp_ms)
    : { frame: null, index: -1 };
  const matchedRefRaw = activePair
    ? resolveRawSkeletonFrameByTimestamp(refArtifact?.skeleton, activePair.reference_timestamp_ms)
    : { frame: null, index: -1 };

  const activeRepPair =
    activePair &&
    representativePairs.find(
      (rep) =>
        rep.user_frame_index === activePair.user_frame_index &&
        rep.reference_frame_index === activePair.reference_frame_index
    );

  const handleManualPathChange = (nextIndex) => {
    stopPathPlayback();
    if (typeof onSelectPathIndex === 'function') {
      onSelectPathIndex(nextIndex);
    }
  };

  const togglePathPlayback = () => {
    if (alignmentPath.length <= 1) {
      return;
    }
    if (isPathPlaying) {
      stopPathPlayback();
      return;
    }
    if (safePathIndex >= alignmentPath.length - 1 && typeof onSelectPathIndex === 'function') {
      onSelectPathIndex(0);
    }
    setIsPathPlaying(true);
  };

  return (
    <NeoCard
      title="Đối chiếu Video & Skeleton theo đường đi DTW"
      icon={Layers}
      accent="lavender"
      action={
        <StatusBadge
          variant={artifactsState.status === 'loading' ? 'loading' : 'ok'}
          label={
            artifactsState.status === 'loading'
              ? 'Đang tải Skeleton...'
              : `${alignmentPath.length} cặp khung DTW`
          }
        />
      }
    >
      <div className="practice-comparison-stack" data-testid="practice-comparison-viewer">
        {artifactsState.status === 'loading' && (
          <div className="dict-alert dict-alert--loading" role="status" aria-live="polite">
            <div className="dict-alert-head">
              <Loader2 size={18} strokeWidth={2.5} className="spin-icon" aria-hidden="true" />
              <strong>Đang tải dữ liệu Skeleton người dùng và mẫu tham chiếu...</strong>
            </div>
          </div>
        )}

        {/* Thanh điều khiển cặp khung DTW bằng timestamp_ms thật */}
        {alignmentPath.length > 0 && activePair && (
          <div className="dtw-controls-panel" data-testid="dtw-controls-panel">
            <div className="dtw-controls-head">
              <div className="dtw-controls-title">
                <SlidersHorizontal size={16} strokeWidth={2.5} aria-hidden="true" />
                <strong>
                  Cặp khung DTW {safePathIndex + 1} / {alignmentPath.length}
                </strong>
              </div>

              <div className="dtw-controls-actions">
                <button
                  type="button"
                  className={`neo-btn neo-btn--sm ${isPathPlaying ? 'neo-btn--cyan' : ''}`}
                  onClick={togglePathPlayback}
                  disabled={alignmentPath.length <= 1}
                >
                  {isPathPlaying ? (
                    <>
                      <Pause size={14} strokeWidth={2.5} aria-hidden="true" />
                      <span>Tạm dừng theo đường DTW</span>
                    </>
                  ) : (
                    <>
                      <Play size={14} strokeWidth={2.5} aria-hidden="true" />
                      <span>Phát từng cặp DTW</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  className="neo-btn neo-btn--sm neo-btn--secondary"
                  onClick={loadComparisonArtifacts}
                >
                  <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
                  <span>Tải lại Skeleton</span>
                </button>
              </div>
            </div>

            <div className="dtw-slider-row">
              <label htmlFor="dtw-pair-slider" className="sr-only-input">
                Chọn cặp khung căn chỉnh DTW
              </label>
              <input
                id="dtw-pair-slider"
                type="range"
                className="dtw-range-input"
                min={0}
                max={Math.max(0, alignmentPath.length - 1)}
                step={1}
                value={safePathIndex}
                onChange={(event) => handleManualPathChange(Number(event.target.value))}
                aria-label="Thanh chọn cặp khung căn chỉnh DTW"
              />
            </div>

            <dl className="dtw-telemetry-grid">
              <div className="meta-item">
                <dt className="meta-label">Mốc clip của bạn (timestamp thật)</dt>
                <dd className="meta-value" data-testid="dtw-user-timestamp">
                  {formatTimestampMs(activePair.user_timestamp_ms)}
                  {matchedUserRaw.index >= 0 && (
                    <span className="dtw-sub-meta">
                      {' '}
                      · Raw #{matchedUserRaw.index + 1}/{userArtifact.skeleton.length} (Norm #
                      {activePair.user_frame_index})
                    </span>
                  )}
                </dd>
              </div>
              <div className="meta-item">
                <dt className="meta-label">Mốc mẫu tham chiếu (timestamp thật)</dt>
                <dd className="meta-value" data-testid="dtw-ref-timestamp">
                  {formatTimestampMs(activePair.reference_timestamp_ms)}
                  {matchedRefRaw.index >= 0 && (
                    <span className="dtw-sub-meta">
                      {' '}
                      · Raw #{matchedRefRaw.index + 1}/{refArtifact.skeleton.length} (Norm #
                      {activePair.reference_frame_index})
                    </span>
                  )}
                </dd>
              </div>
              <div className="meta-item">
                <dt className="meta-label">Độ lệch vị trí cặp khung</dt>
                <dd className="meta-value">
                  {Number(activePair.raw_position_distance).toFixed(3)} · Điểm chung:{' '}
                  {activePair.common_landmark_count}/{activePair.union_landmark_count}
                </dd>
              </div>
            </dl>

            {/* Các mốc tiêu biểu từ representative_frame_pairs */}
            {representativePairs.length > 0 && (
              <div className="dtw-rep-row" role="group" aria-label="Các mốc khung tiêu biểu">
                <span className="dtw-rep-label">Mốc tiêu biểu:</span>
                {representativePairs.map((rep, idx) => {
                  const targetIdx = findAlignmentPathIndexForPair(alignmentPath, rep);
                  const isCurrent = targetIdx === safePathIndex;
                  return (
                    <button
                      key={`${rep.kind}-${idx}`}
                      type="button"
                      className={`neo-btn neo-btn--sm ${
                        isCurrent ? 'neo-btn--cyan' : 'neo-btn--secondary'
                      }`}
                      aria-pressed={isCurrent}
                      onClick={() => handleManualPathChange(targetIdx)}
                    >
                      {formatRepresentativeKindVi(rep.kind)} ({formatTimestampMs(rep.user_timestamp_ms)}{' '}
                      ↔ {formatTimestampMs(rep.reference_timestamp_ms)})
                    </button>
                  );
                })}
              </div>
            )}

            {/* Lọc highlight vùng sai lệch */}
            {groupDeviations.some((g) => g.status === 'ok') && (
              <div className="dtw-rep-row" role="group" aria-label="Lọc vùng sai lệch trên Skeleton">
                <span className="dtw-rep-label">Tô vùng sai lệch:</span>
                <button
                  type="button"
                  className={`neo-btn neo-btn--sm ${
                    focusedGroupName === null ? 'neo-btn--cyan' : 'neo-btn--secondary'
                  }`}
                  aria-pressed={focusedGroupName === null}
                  onClick={() => onSelectFocusGroup && onSelectFocusGroup(null)}
                >
                  Tất cả nhóm lệch
                </button>
                {groupDeviations
                  .filter((g) => g.status === 'ok')
                  .map((g) => (
                    <button
                      key={g.group_name}
                      type="button"
                      className={`neo-btn neo-btn--sm ${
                        focusedGroupName === g.group_name ? 'neo-btn--cyan' : 'neo-btn--secondary'
                      }`}
                      aria-pressed={focusedGroupName === g.group_name}
                      onClick={() =>
                        onSelectFocusGroup &&
                        onSelectFocusGroup(focusedGroupName === g.group_name ? null : g.group_name)
                      }
                    >
                      {formatGroupLabelVi(g.group_name)}
                    </button>
                  ))}
              </div>
            )}

            {activeRepPair && Array.isArray(activeRepPair.affected_landmarks) && activeRepPair.affected_landmarks.length > 0 && (
              <p className="inline-hint inline-hint--warn" role="status">
                <strong>Điểm lệch nổi bật tại cặp này:</strong>{' '}
                {activeRepPair.affected_landmarks
                  .slice(0, 5)
                  .map((lm) => `${lm.name} (#${lm.point_index}: ${Number(lm.distance).toFixed(2)})`)
                  .join(', ')}
              </p>
            )}
          </div>
        )}

        {/* Hai khung đối chiếu song song: Người dùng vs Mẫu tham chiếu */}
        <div className="practice-compare-grid">
          {/* Cột trái: Clip người dùng */}
          <section className="practice-compare-pane" aria-label="Khung clip và Skeleton của bạn">
            <div className="practice-pane-head">
              <h4 className="sample-subheading">Clip của bạn (tô vùng sai lệch)</h4>
              <StatusBadge
                variant={userHasValidVideo ? 'ok' : userHasValidSkeleton ? 'degraded' : 'neutral'}
                label={
                  userHasValidVideo
                    ? 'Video local + Skeleton'
                    : userHasValidSkeleton
                      ? 'Chỉ Skeleton'
                      : 'Thiếu media'
                }
              />
            </div>

            {resolvedMedia.userLandmarksError && (
              <div className="dict-alert dict-alert--error" role="alert">
                <div className="dict-alert-head">
                  <ShieldAlert size={16} strokeWidth={2.5} aria-hidden="true" />
                  <strong>Đã chặn URL Landmarks người dùng không hợp lệ</strong>
                </div>
                <p className="dict-alert-desc">{resolvedMedia.userLandmarksError}</p>
              </div>
            )}

            {artifactsState.userError && !resolvedMedia.userLandmarksError && (
              <div className="dict-alert dict-alert--error" role="alert">
                <div className="dict-alert-head">
                  <AlertTriangle size={16} strokeWidth={2.5} aria-hidden="true" />
                  <strong>Không tải được Skeleton người dùng</strong>
                </div>
                <p className="dict-alert-desc">{artifactsState.userError}</p>
              </div>
            )}

            {userHasValidVideo || userHasValidSkeleton ? (
              <VideoSkeletonPlayer
                videoUrl={userHasValidVideo ? userLocalVideoUrl : null}
                skeletonOnly={!userHasValidVideo && userHasValidSkeleton}
                artifact={userHasValidSkeleton ? userArtifact : null}
                showSkeleton={userShowSkeleton}
                onToggleShowSkeleton={() => {
                  userToggledRef.current.userShowSkeleton = true;
                  setUserShowSkeleton((prev) => !prev);
                }}
                mirrorPreview={userMirror}
                onToggleMirrorPreview={() => {
                  userToggledRef.current.userMirror = true;
                  setUserMirror((prev) => !prev);
                }}
                onMetadataLoaded={(meta) => {
                  setUserLoadedMeta(meta);
                  setUserVideoError(false);
                }}
                onVideoError={() => setUserVideoError(true)}
                externalTimeMs={activePair ? activePair.user_timestamp_ms : null}
                seekSeq={seekSeq}
                highlightMap={highlightMap}
                showHighlightLegend={highlightMap.size > 0}
                stageBadgeText={
                  !userHasValidVideo && userHasValidSkeleton
                    ? 'Chỉ Skeleton người dùng (không có video)'
                    : null
                }
                emptyOverlayText="Không có dữ liệu Skeleton người dùng tương thích."
                videoAriaLabel="Video thực hành của người dùng đối chiếu DTW"
              />
            ) : (
              <div className="dict-alert dict-alert--info" role="status">
                <div className="dict-alert-head">
                  <Film size={16} strokeWidth={2.5} aria-hidden="true" />
                  <strong>Không có video hoặc Skeleton người dùng khả dụng</strong>
                </div>
                <p className="dict-alert-desc">
                  Không thể dựng hình đối chiếu do thiếu cả video local lẫn artifact Skeleton hợp lệ.
                </p>
              </div>
            )}
          </section>

          {/* Cột phải: Mẫu tham chiếu */}
          <section className="practice-compare-pane" aria-label="Khung mẫu tham chiếu">
            <div className="practice-pane-head">
              <h4 className="sample-subheading">
                Mẫu tham chiếu ({evaluation.target?.term} · #{evaluation.target?.reference_id})
              </h4>
              <StatusBadge
                variant={refHasValidVideo ? 'ok' : refHasValidSkeleton ? 'degraded' : 'neutral'}
                label={
                  refHasValidVideo
                    ? 'Video mẫu (Range) + Skeleton'
                    : refHasValidSkeleton
                      ? 'Chỉ Skeleton mẫu'
                      : 'Thiếu media mẫu'
                }
              />
            </div>

            {resolvedMedia.referenceVideoError && (
              <div className="dict-alert dict-alert--error" role="alert">
                <div className="dict-alert-head">
                  <ShieldAlert size={16} strokeWidth={2.5} aria-hidden="true" />
                  <strong>Đã chặn URL video mẫu ngoài hợp đồng API</strong>
                </div>
                <p className="dict-alert-desc">{resolvedMedia.referenceVideoError}</p>
              </div>
            )}

            {resolvedMedia.referenceLandmarksError && (
              <div className="dict-alert dict-alert--error" role="alert">
                <div className="dict-alert-head">
                  <ShieldAlert size={16} strokeWidth={2.5} aria-hidden="true" />
                  <strong>Đã chặn URL Landmarks mẫu ngoài hợp đồng API</strong>
                </div>
                <p className="dict-alert-desc">{resolvedMedia.referenceLandmarksError}</p>
              </div>
            )}

            {artifactsState.refError && !resolvedMedia.referenceLandmarksError && (
              <div className="dict-alert dict-alert--error" role="alert">
                <div className="dict-alert-head">
                  <AlertTriangle size={16} strokeWidth={2.5} aria-hidden="true" />
                  <strong>Không tải được Skeleton mẫu tham chiếu</strong>
                </div>
                <p className="dict-alert-desc">{artifactsState.refError}</p>
              </div>
            )}

            {refHasValidVideo || refHasValidSkeleton ? (
              <VideoSkeletonPlayer
                videoUrl={refHasValidVideo ? resolvedMedia.referenceVideoUrl : null}
                skeletonOnly={!refHasValidVideo && refHasValidSkeleton}
                artifact={refHasValidSkeleton ? refArtifact : null}
                showSkeleton={refShowSkeleton}
                onToggleShowSkeleton={() => {
                  userToggledRef.current.refShowSkeleton = true;
                  setRefShowSkeleton((prev) => !prev);
                }}
                mirrorPreview={refMirror}
                onToggleMirrorPreview={() => setRefMirror((prev) => !prev)}
                onMetadataLoaded={(meta) => {
                  setRefLoadedMeta(meta);
                  setRefVideoError(false);
                }}
                onVideoError={() => setRefVideoError(true)}
                externalTimeMs={activePair ? activePair.reference_timestamp_ms : null}
                seekSeq={seekSeq}
                stageBadgeText={
                  !refHasValidVideo && refHasValidSkeleton
                    ? 'Chỉ Skeleton mẫu (mẫu không có tệp video)'
                    : null
                }
                emptyOverlayText="Không có dữ liệu Skeleton mẫu tương thích."
                videoAriaLabel="Video mẫu tham chiếu đối chiếu DTW"
              />
            ) : (
              <div className="dict-alert dict-alert--info" role="status">
                <div className="dict-alert-head">
                  <Film size={16} strokeWidth={2.5} aria-hidden="true" />
                  <strong>Không có video hoặc Skeleton mẫu tham chiếu khả dụng</strong>
                </div>
                <p className="dict-alert-desc">
                  Mẫu tham chiếu hiện không có video phát được hoặc dữ liệu Skeleton hợp lệ để hiển
                  thị đối chiếu.
                </p>
              </div>
            )}
          </section>
        </div>

        {evaluation.visualization?.guidance && (
          <p className="result-notice-vi">{evaluation.visualization.guidance}</p>
        )}
      </div>
    </NeoCard>
  );
}
