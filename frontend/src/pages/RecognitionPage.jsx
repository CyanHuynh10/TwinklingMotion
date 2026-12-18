import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  CircleDot,
  Cpu,
  FlipHorizontal2,
  FlaskConical,
  Lock,
  Play,
  RefreshCw,
  Square,
  Trash2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import { NeoCard } from '../components/NeoCard';
import { RecognitionResultPanel } from '../components/RecognitionResultPanel';
import { StatusBadge } from '../components/StatusBadge';
import { VideoSkeletonPlayer } from '../components/VideoSkeletonPlayer';
import { useRecognitionStatus } from '../hooks/useRecognitionStatus';
import { useWebcamRecorder } from '../hooks/useWebcamRecorder';
import {
  CLIP_LIMITS,
  fetchVisionArtifact,
  isAbortError,
  recognizeClip,
  sanitizeFilename,
  uploadVisionClip,
} from '../services/recognitionService';
import '../styles/recognition.css';

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return '0 B';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function formatSeconds(ms) {
  const sec = Math.max(0, ms) / 1000;
  return `${sec.toFixed(1)}s`;
}

export function RecognitionPage() {
  const {
    loading: statusLoading,
    data: statusData,
    error: statusError,
    refresh: refreshStatus,
  } = useRecognitionStatus();

  // Chế độ nhận diện được chọn: ưu tiên lựa chọn người dùng, nếu chưa chọn lấy default_mode thật từ API (không tự đổi ngầm sang Mock)
  const [userSelectedMode, setUserSelectedMode] = useState(null);
  const selectedMode = userSelectedMode ?? statusData?.default_mode ?? null;
  const setSelectedMode = setUserSelectedMode;
  const [inputSource, setInputSource] = useState('upload'); // 'upload' | 'webcam'

  // Clip hiện tại đang chờ hoặc đã gửi phân tích (Blob URL riêng biệt, luôn thu hồi khi thay/xóa/unmount)
  const [activeClip, setActiveClip] = useState(null);
  // activeClip: { id, blob, url, filename, size, source: 'upload'|'webcam', mirrored: false }
  const [clientMetadata, setClientMetadata] = useState(null); // { duration, width, height }
  const [clientValidationError, setClientValidationError] = useState(null);
  const [previewWarning, setPreviewWarning] = useState(null);
  const [mirrorPreview, setMirrorPreview] = useState(false);

  // Trạng thái pipeline 3 bước: idle | uploading | loading_artifact | recognizing | success | insufficient_data | real_unavailable | error
  const [analysisPhase, setAnalysisPhase] = useState('idle');
  const [clipSummary, setClipSummary] = useState(null);
  const [artifact, setArtifact] = useState(null);
  const [recognitionResult, setRecognitionResult] = useState(null);
  const [analysisError, setAnalysisError] = useState(null);

  const fileInputRef = useRef(null);
  const activeClipUrlRef = useRef(null);
  const analysisAbortRef = useRef(null);
  const requestSeqRef = useRef(0);
  const clipCounterRef = useRef(0);

  // Giữ đồng bộ lựa chọn người dùng khi reload trạng thái
  useEffect(() => {
    if (!statusData) {
      setUserSelectedMode(null);
    }
  }, [statusData]);

  const abortActiveAnalysis = useCallback(() => {
    requestSeqRef.current += 1;
    if (analysisAbortRef.current) {
      analysisAbortRef.current.abort();
      analysisAbortRef.current = null;
    }
  }, []);

  const resetAnalysisState = useCallback(() => {
    setAnalysisPhase('idle');
    setClipSummary(null);
    setArtifact(null);
    setRecognitionResult(null);
    setAnalysisError(null);
  }, []);

  const revokeCurrentClipUrl = useCallback(() => {
    if (activeClipUrlRef.current) {
      try {
        URL.revokeObjectURL(activeClipUrlRef.current);
      } catch {
        // Bỏ qua nếu môi trường không hỗ trợ
      }
      activeClipUrlRef.current = null;
    }
  }, []);

  const replaceActiveClip = useCallback(
    (nextClip) => {
      abortActiveAnalysis();
      resetAnalysisState();
      revokeCurrentClipUrl();
      setClientMetadata(null);
      setClientValidationError(null);
      setPreviewWarning(null);

      if (!nextClip) {
        setActiveClip(null);
        return;
      }

      const objectUrl = URL.createObjectURL(nextClip.blob);
      activeClipUrlRef.current = objectUrl;
      clipCounterRef.current += 1;

      setActiveClip({
        ...nextClip,
        localId: clipCounterRef.current,
        url: objectUrl,
      });
    },
    [abortActiveAnalysis, resetAnalysisState, revokeCurrentClipUrl]
  );

  const handleWebcamClipReady = useCallback(
    ({ blob, filename, mimeType, durationMs, mirrored }) => {
      replaceActiveClip({
        blob,
        filename,
        size: blob.size,
        mimeType,
        source: 'webcam',
        recordedDurationMs: durationMs,
        mirrored: Boolean(mirrored),
      });
    },
    [replaceActiveClip]
  );

  const webcam = useWebcamRecorder({
    maxDurationSeconds: CLIP_LIMITS.safeWebcamRecordSeconds,
    onClipReady: handleWebcamClipReady,
  });

  // Dọn dẹp toàn bộ request đang chạy và Blob URL khi rời trang
  useEffect(() => {
    return () => {
      abortActiveAnalysis();
      revokeCurrentClipUrl();
    };
  }, [abortActiveAnalysis, revokeCurrentClipUrl]);

  const isAnalyzing =
    analysisPhase === 'uploading' ||
    analysisPhase === 'loading_artifact' ||
    analysisPhase === 'recognizing';
  const isRecording = webcam.cameraState === 'recording';

  const handleToggleMirrorPreview = useCallback(() => {
    setMirrorPreview((prev) => !prev);
  }, []);

  const handleSwitchSource = (nextSource) => {
    if (nextSource === inputSource || isRecording) {
      return;
    }
    webcam.stopCamera();
    replaceActiveClip(null);
    // Đặt lại trạng thái lật gương về mặc định Tắt khi đổi nguồn để tránh mang trạng thái cũ sang nguồn mới
    setMirrorPreview(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    setInputSource(nextSource);
  };

  const handleFileChange = (event) => {
    const file = event.target.files?.[0];
    // Đặt lại value để người dùng có thể chọn lại cùng một tệp nếu cần
    event.target.value = '';
    if (!file) {
      return;
    }

    const safeName = sanitizeFilename(file.name) || 'video-upload';

    if (file.size <= 0) {
      replaceActiveClip(null);
      setClientValidationError('Tệp vừa chọn rỗng (0 byte), không thể phân tích.');
      return;
    }

    replaceActiveClip({
      blob: file,
      filename: safeName,
      size: file.size,
      mimeType: file.type || 'application/octet-stream',
      source: 'upload',
      // Tệp tải lên mặc định giữ nguyên pixel gốc, không tự đánh dấu mirrored=true
      mirrored: false,
    });

    if (file.size > CLIP_LIMITS.maxBytes) {
      setClientValidationError(
        `Dung lượng tệp (${formatBytes(file.size)}) vượt quá giới hạn tối đa 32 MiB của backend.`
      );
    }
  };

  const handleMetadataLoaded = useCallback((meta) => {
    setClientMetadata(meta);
    setPreviewWarning(null);

    const issues = [];
    if (Number.isFinite(meta?.duration) && meta.duration > CLIP_LIMITS.maxDurationSeconds) {
      issues.push(
        `Thời lượng video (${meta.duration.toFixed(1)} giây) vượt giới hạn tối đa ${CLIP_LIMITS.maxDurationSeconds} giây.`
      );
    }
    if (
      (Number.isFinite(meta?.width) && meta.width > CLIP_LIMITS.maxDimension) ||
      (Number.isFinite(meta?.height) && meta.height > CLIP_LIMITS.maxDimension)
    ) {
      issues.push(
        `Độ phân giải (${meta.width} × ${meta.height}) vượt giới hạn tối đa ${CLIP_LIMITS.maxDimension} × ${CLIP_LIMITS.maxDimension}.`
      );
    }

    if (issues.length > 0) {
      setClientValidationError(issues.join(' '));
    }
  }, []);

  const handleVideoPreviewError = useCallback(() => {
    setPreviewWarning(
      'Trình duyệt không giải mã được bản xem trước của tệp này. Bạn vẫn có thể gửi để backend xác minh nội dung thực từ dữ liệu nhị phân, hoặc chọn tệp MP4/WebM khác.'
    );
  }, []);

  const handleRemoveClip = () => {
    replaceActiveClip(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleCancelAnalysis = () => {
    abortActiveAnalysis();
    setAnalysisPhase('idle');
    setAnalysisError(null);
  };

  // Bước 3 độc lập: gọi POST /api/recognition cho một clip_id đã có
  const runRecognitionStep = useCallback(
    async ({ summary, artifactPayload, modeToUse, seq, signal }) => {
      if (summary.status === 'insufficient_data' || artifactPayload?.status === 'insufficient_data') {
        if (seq !== requestSeqRef.current || signal.aborted) {
          return;
        }
        setAnalysisPhase('insufficient_data');
        return;
      }

      const modeInfo = statusData?.modes?.[modeToUse];
      if (!modeInfo || !modeInfo.available) {
        if (seq !== requestSeqRef.current || signal.aborted) {
          return;
        }
        if (modeToUse === 'real') {
          setAnalysisPhase('real_unavailable');
          setAnalysisError({
            code: 'real_model_unavailable',
            httpStatus: 503,
            stage: 'recognition',
            message:
              'Chế độ thật (Real Mode) chưa khả dụng do chưa có model ML được bàn giao ở Phase 10. Giao diện không tự chuyển ngầm sang Mock Mode.',
          });
        } else {
          setAnalysisPhase('error');
          setAnalysisError({
            code: 'mode_unavailable',
            stage: 'recognition',
            message: 'Chế độ nhận diện đang chọn hiện không khả dụng trên backend.',
          });
        }
        return;
      }

      setAnalysisPhase('recognizing');
      const result = await recognizeClip({
        clipId: summary.id,
        mode: modeToUse,
        signal,
      });

      if (seq !== requestSeqRef.current || signal.aborted) {
        return;
      }

      setRecognitionResult(result);
      setAnalysisPhase('success');
    },
    [statusData]
  );

  // Chạy đầy đủ luồng 3 bước: POST /api/vision/clips -> GET artifact -> POST /api/recognition
  const handleAnalyzeClip = async () => {
    if (!activeClip || clientValidationError || isAnalyzing || isRecording) {
      return;
    }
    if (!statusData || !selectedMode) {
      return;
    }
    const modeInfo = statusData.modes?.[selectedMode];
    if (!modeInfo?.available) {
      if (selectedMode === 'real') {
        setAnalysisPhase('real_unavailable');
        setAnalysisError({
          code: 'real_model_unavailable',
          httpStatus: 503,
          stage: 'recognition',
          message:
            'Chế độ thật (Real Mode) chưa khả dụng do chưa có model ML bàn giao ở Phase 10. Giao diện không tự chuyển ngầm sang Mock Mode.',
        });
      }
      return;
    }

    abortActiveAnalysis();
    const seq = requestSeqRef.current;
    const controller = new AbortController();
    analysisAbortRef.current = controller;

    setClipSummary(null);
    setArtifact(null);
    setRecognitionResult(null);
    setAnalysisError(null);
    setAnalysisPhase('uploading');

    try {
      const summary = await uploadVisionClip({
        blob: activeClip.blob,
        filename: activeClip.filename,
        mirrored: Boolean(activeClip.mirrored),
        signal: controller.signal,
      });

      if (seq !== requestSeqRef.current || controller.signal.aborted) {
        return;
      }

      setClipSummary(summary);
      setAnalysisPhase('loading_artifact');

      const artifactPayload = await fetchVisionArtifact({
        artifactUrl: summary.artifact_url,
        signal: controller.signal,
      });

      if (seq !== requestSeqRef.current || controller.signal.aborted) {
        return;
      }

      setArtifact(artifactPayload);

      await runRecognitionStep({
        summary,
        artifactPayload,
        modeToUse: selectedMode,
        seq,
        signal: controller.signal,
      });
    } catch (error) {
      if (seq !== requestSeqRef.current || controller.signal.aborted || isAbortError(error)) {
        return;
      }
      if (error?.code === 'insufficient_data') {
        setAnalysisPhase('insufficient_data');
        setAnalysisError(error);
      } else if (error?.code === 'real_model_unavailable') {
        setAnalysisPhase('real_unavailable');
        setAnalysisError(error);
      } else {
        setAnalysisPhase('error');
        setAnalysisError(error);
      }
    } finally {
      if (analysisAbortRef.current === controller) {
        analysisAbortRef.current = null;
      }
    }
  };

  // Thử tải lại artifact khi bước 1 đã thành công nhưng bước 2 lỗi mạng/tạm thời
  const handleRetryArtifact = async () => {
    if (!clipSummary?.artifact_url || isAnalyzing || !selectedMode) {
      return;
    }
    abortActiveAnalysis();
    const seq = requestSeqRef.current;
    const controller = new AbortController();
    analysisAbortRef.current = controller;

    setAnalysisError(null);
    setAnalysisPhase('loading_artifact');

    try {
      const artifactPayload = await fetchVisionArtifact({
        artifactUrl: clipSummary.artifact_url,
        signal: controller.signal,
      });
      if (seq !== requestSeqRef.current || controller.signal.aborted) {
        return;
      }
      setArtifact(artifactPayload);
      await runRecognitionStep({
        summary: clipSummary,
        artifactPayload,
        modeToUse: selectedMode,
        seq,
        signal: controller.signal,
      });
    } catch (error) {
      if (seq !== requestSeqRef.current || controller.signal.aborted || isAbortError(error)) {
        return;
      }
      if (error?.code === 'insufficient_data') {
        setAnalysisPhase('insufficient_data');
        setAnalysisError(error);
      } else if (error?.code === 'real_model_unavailable') {
        setAnalysisPhase('real_unavailable');
        setAnalysisError(error);
      } else {
        setAnalysisPhase('error');
        setAnalysisError(error);
      }
    } finally {
      if (analysisAbortRef.current === controller) {
        analysisAbortRef.current = null;
      }
    }
  };

  // Thử nhận diện lại trên clip_id hiện có khi artifact đã tải xong
  const handleRetryRecognition = async () => {
    if (!clipSummary || isAnalyzing || !selectedMode) {
      return;
    }
    abortActiveAnalysis();
    const seq = requestSeqRef.current;
    const controller = new AbortController();
    analysisAbortRef.current = controller;

    setAnalysisError(null);

    try {
      await runRecognitionStep({
        summary: clipSummary,
        artifactPayload: artifact,
        modeToUse: selectedMode,
        seq,
        signal: controller.signal,
      });
    } catch (error) {
      if (seq !== requestSeqRef.current || controller.signal.aborted || isAbortError(error)) {
        return;
      }
      if (error?.code === 'insufficient_data') {
        setAnalysisPhase('insufficient_data');
        setAnalysisError(error);
      } else if (error?.code === 'real_model_unavailable') {
        setAnalysisPhase('real_unavailable');
        setAnalysisError(error);
      } else {
        setAnalysisPhase('error');
        setAnalysisError(error);
      }
    } finally {
      if (analysisAbortRef.current === controller) {
        analysisAbortRef.current = null;
      }
    }
  };

  const mockModeInfo = statusData?.modes?.mock ?? null;
  const realModeInfo = statusData?.modes?.real ?? null;
  const selectedModeInfo = selectedMode && statusData?.modes ? statusData.modes[selectedMode] : null;
  const canSubmit =
    Boolean(activeClip) &&
    !clientValidationError &&
    !isAnalyzing &&
    !isRecording &&
    !statusLoading &&
    Boolean(statusData) &&
    Boolean(selectedModeInfo?.available);

  const statusBadge = statusLoading
    ? { variant: 'loading', label: 'Đang kiểm tra chế độ…' }
    : statusError
      ? { variant: 'unreachable', label: 'Lỗi trạng thái API' }
      : selectedMode === 'mock' && mockModeInfo?.available
        ? { variant: 'degraded', label: 'Chế độ giả lập (Mock Mode)' }
        : selectedMode === 'real' && realModeInfo?.available
          ? { variant: 'ok', label: 'Real Mode sẵn sàng' }
          : { variant: 'unreachable', label: 'Chế độ chưa khả dụng' };

  const resultBadge =
    analysisPhase === 'uploading' ||
    analysisPhase === 'loading_artifact' ||
    analysisPhase === 'recognizing'
      ? { variant: 'loading', label: 'Đang xử lý…' }
      : analysisPhase === 'success'
        ? recognitionResult?.is_mock
          ? { variant: 'degraded', label: 'Kết quả giả lập (Mock)' }
          : { variant: 'ok', label: 'Hoàn tất' }
        : analysisPhase === 'insufficient_data'
          ? { variant: 'degraded', label: 'Thiếu dữ liệu' }
          : analysisPhase === 'real_unavailable' || analysisPhase === 'error'
            ? { variant: 'unreachable', label: 'Thất bại' }
            : { variant: 'neutral', label: 'Chờ phân tích' };

  const recordingProgressPct = Math.min(
    100,
    Math.round((webcam.elapsedMs / (webcam.maxDurationSeconds * 1000)) * 100)
  );

  return (
    <div className="page-stack">
      <section className="page-hero" aria-labelledby="recognition-hero-title">
        <span className="page-hero-eyebrow">NHẬN DIỆN TỰ DO · MỖI LƯỢT MỘT KÝ HIỆU</span>
        <h2 id="recognition-hero-title" className="page-hero-title">
          Nhận diện ngôn ngữ ký hiệu
        </h2>
        <p className="page-hero-desc">
          Quay chủ động một ký hiệu từ webcam hoặc tải tệp MP4/WebM để trích xuất MediaPipe
          Landmarks hai bàn tay cùng phần thân trên, đối chiếu lớp phủ Skeleton theo thời gian thực
          và nhận phản hồi từ Model Adapter cục bộ.
        </p>
      </section>

      {/* Thẻ trạng thái chế độ thật từ GET /api/recognition/status */}
      <NeoCard
        title="Trạng thái chế độ nhận diện (Model Adapter)"
        icon={Cpu}
        accent="lavender"
        action={
          <div className="control-row">
            <StatusBadge variant={statusBadge.variant} label={statusBadge.label} />
            <button
              type="button"
              className="neo-btn neo-btn--secondary neo-btn--sm"
              onClick={refreshStatus}
              disabled={statusLoading || isAnalyzing}
            >
              <RefreshCw
                size={14}
                strokeWidth={2.5}
                className={statusLoading ? 'spin-icon' : ''}
                aria-hidden="true"
              />
              <span>Kiểm tra lại</span>
            </button>
          </div>
        }
      >
        <div className="recognition-status-bar">
          {statusError ? (
            <div className="result-state-box result-state-box--error" role="alert">
              <div className="result-state-head">
                <strong>Không lấy được trạng thái từ GET /api/recognition/status</strong>
              </div>
              <p className="result-state-desc">{statusError.message}</p>
              <div className="result-actions">
                <button
                  type="button"
                  className="neo-btn neo-btn--sm"
                  onClick={refreshStatus}
                >
                  <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
                  <span>Thử kết nối lại</span>
                </button>
              </div>
            </div>
          ) : statusLoading && !statusData ? (
            <p className="inline-hint inline-hint--info" role="status">
              Đang truy vấn trạng thái chế độ nhận diện từ backend local…
            </p>
          ) : (
            statusData && (
              <>
                <div className="mode-selector-grid" role="radiogroup" aria-label="Chọn chế độ nhận diện">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={selectedMode === 'mock'}
                    className={`mode-option ${selectedMode === 'mock' ? 'is-selected' : ''} ${
                      !mockModeInfo?.available ? 'is-unavailable' : ''
                    }`.trim()}
                    disabled={!mockModeInfo?.available || isAnalyzing}
                    onClick={() => setSelectedMode('mock')}
                  >
                    <div className="mode-option-head">
                      <span className="mode-option-title">
                        <FlaskConical size={16} strokeWidth={2.5} aria-hidden="true" />
                        <span>Chế độ giả lập (Mock Mode)</span>
                      </span>
                      <StatusBadge
                        variant={mockModeInfo?.available ? 'degraded' : 'unreachable'}
                        label={mockModeInfo?.available ? 'Giả lập · Khả dụng' : 'Không khả dụng'}
                      />
                    </div>
                    <p className="mode-option-desc">
                      Trả nhãn thử nghiệm (<code className="code-inline">mock_01</code>–
                      <code className="code-inline">mock_10</code>) và điểm tổng hợp giả lập để
                      kiểm thử luồng xử lý cục bộ; không phải nhận diện VSL thật.
                    </p>
                    <span className="mode-option-meta">
                      Adapter: {mockModeInfo?.adapter ?? '—'}
                      {statusData.default_mode === 'mock' ? ' · Mặc định của backend' : ''}
                    </span>
                  </button>

                  <button
                    type="button"
                    role="radio"
                    aria-checked={selectedMode === 'real'}
                    className={`mode-option ${selectedMode === 'real' ? 'is-selected' : ''} ${
                      !realModeInfo?.available ? 'is-unavailable' : ''
                    }`.trim()}
                    disabled={!realModeInfo?.available || isAnalyzing}
                    onClick={() => setSelectedMode('real')}
                  >
                    <div className="mode-option-head">
                      <span className="mode-option-title">
                        <Lock size={16} strokeWidth={2.5} aria-hidden="true" />
                        <span>Chế độ thật (Real Mode)</span>
                      </span>
                      <StatusBadge
                        variant={realModeInfo?.available ? 'ok' : 'unreachable'}
                        label={realModeInfo?.available ? 'Khả dụng' : 'Chưa khả dụng (Phase 10)'}
                      />
                    </div>
                    <p className="mode-option-desc">
                      {realModeInfo?.available
                        ? 'Sử dụng model phân loại ngôn ngữ ký hiệu thật đã bàn giao.'
                        : 'Chưa có model ML thật được bàn giao (dự kiến tích hợp ở Phase 10). Tùy chọn này bị khóa và không tự chuyển ngầm sang Mock Mode.'}
                    </p>
                    <span className="mode-option-meta">
                      Adapter: {realModeInfo?.adapter ?? '—'}
                      {statusData.default_mode === 'real' ? ' · Mặc định của backend' : ''}
                    </span>
                  </button>
                </div>

                <div className="status-summary-row">
                  <span>
                    Chế độ mặc định từ API:{' '}
                    <code className="code-inline">{statusData.default_mode}</code>
                  </span>
                  <span>
                    Pipeline hỗ trợ:{' '}
                    <code className="code-inline">
                      {statusData.supported_pipeline_versions.join(', ') || '—'}
                    </code>
                  </span>
                </div>
              </>
            )
          )}
        </div>
      </NeoCard>

      {/* Khu vực làm việc 2 cột: Đầu vào + Skeleton bên trái, Kết quả nhận diện bên phải */}
      <div className="recognition-workspace">
        <NeoCard
          title="Đầu vào video & lớp phủ Skeleton"
          icon={inputSource === 'webcam' ? Camera : Video}
          accent="yellow"
          action={
            <StatusBadge
              variant={
                isRecording
                  ? 'unreachable'
                  : activeClip
                    ? 'ok'
                    : 'neutral'
              }
              label={
                isRecording
                  ? 'Đang ghi webcam'
                  : activeClip
                    ? activeClip.source === 'webcam'
                      ? 'Đã ghi 1 clip'
                      : 'Đã chọn tệp'
                    : 'Chưa có clip'
              }
            />
          }
        >
          {/* Bộ chuyển nguồn đầu vào */}
          <div className="source-tabs" role="tablist" aria-label="Chọn nguồn video đầu vào">
            <button
              type="button"
              role="tab"
              aria-selected={inputSource === 'upload'}
              className={`source-tab ${inputSource === 'upload' ? 'is-active' : ''}`.trim()}
              onClick={() => handleSwitchSource('upload')}
              disabled={isRecording}
            >
              <Upload size={16} strokeWidth={2.5} aria-hidden="true" />
              <span>Tải tệp MP4 / WebM</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={inputSource === 'webcam'}
              className={`source-tab ${inputSource === 'webcam' ? 'is-active' : ''}`.trim()}
              onClick={() => handleSwitchSource('webcam')}
              disabled={isRecording}
            >
              <Camera size={16} strokeWidth={2.5} aria-hidden="true" />
              <span>Webcam trực tiếp</span>
            </button>
          </div>

          {inputSource === 'upload' ? (
            <div className="upload-panel">
              <div className="upload-dropzone">
                <div className="upload-dropzone-head">
                  <div>
                    <p className="upload-dropzone-title">Chọn video 1 ký hiệu (MP4 hoặc WebM)</p>
                    <p className="upload-dropzone-hint">
                      Giới hạn backend: tối đa 32 MiB · 12 giây · 60 FPS danh nghĩa · 1920 × 1920 ·
                      360 khung. Backend xác minh định dạng trực tiếp từ dữ liệu byte và quyết định
                      giới hạn cuối cùng.
                    </p>
                  </div>
                  <input
                    ref={fileInputRef}
                    id="recognition-video-input"
                    type="file"
                    accept="video/mp4,video/webm,.mp4,.webm"
                    className="sr-only-input"
                    onChange={handleFileChange}
                    disabled={isAnalyzing}
                  />
                  <button
                    type="button"
                    className="neo-btn"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={isAnalyzing}
                  >
                    <Upload size={16} strokeWidth={2.5} aria-hidden="true" />
                    <span>{activeClip ? 'Thay tệp khác' : 'Chọn tệp video'}</span>
                  </button>
                </div>
              </div>

              {activeClip && (
                <div className="file-summary-bar">
                  <div className="file-summary-info">
                    <span className="file-summary-name">{activeClip.filename}</span>
                    <span className="file-summary-meta">
                      {formatBytes(activeClip.size)}
                      {clientMetadata?.width && clientMetadata?.height
                        ? ` · ${clientMetadata.width}×${clientMetadata.height}`
                        : ''}
                      {Number.isFinite(clientMetadata?.duration)
                        ? ` · ${clientMetadata.duration.toFixed(2)}s`
                        : ''}
                    </span>
                  </div>
                  <div className="file-summary-actions">
                    <button
                      type="button"
                      className="neo-btn neo-btn--secondary neo-btn--sm"
                      onClick={handleRemoveClip}
                      disabled={isAnalyzing}
                    >
                      <Trash2 size={14} strokeWidth={2.5} aria-hidden="true" />
                      <span>Xóa tệp</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="webcam-panel">
              {webcam.errorMessage && (
                <p className="inline-hint inline-hint--error" role="alert">
                  {webcam.errorMessage}
                </p>
              )}

              {webcam.autoStoppedNotice && (
                <p className="inline-hint inline-hint--warn" role="status">
                  Đã tự động dừng ghi tại {webcam.maxDurationSeconds} giây để bảo đảm không vượt
                  quá giới hạn 12 giây của backend.
                </p>
              )}

              {webcam.cameraState === 'idle' || webcam.cameraState === 'error' ? (
                <div className="upload-dropzone">
                  <p className="upload-dropzone-title">Ghi chủ động 1 ký hiệu qua webcam</p>
                  <p className="upload-dropzone-hint">
                    Chỉ yêu cầu quyền camera (không thu âm) khi bạn nhấn Bật camera. Không ghi liên
                    tục và không nhận diện theo thời gian thực; nhấn Bắt đầu ghi và Kết thúc ghi
                    cho từng từ đơn lẻ (tự dừng ở {webcam.maxDurationSeconds} giây).
                  </p>
                  <div className="control-row">
                    <button
                      type="button"
                      className="neo-btn"
                      onClick={webcam.startCamera}
                      disabled={isAnalyzing}
                    >
                      <Camera size={16} strokeWidth={2.5} aria-hidden="true" />
                      <span>Bật camera</span>
                    </button>
                  </div>
                </div>
              ) : webcam.cameraState === 'requesting' ? (
                <p className="inline-hint inline-hint--info" role="status">
                  Đang yêu cầu quyền truy cập camera từ trình duyệt…
                </p>
              ) : (
                <>
                  <div className="webcam-live-box">
                    <video
                      ref={webcam.bindPreviewVideo}
                      className={`webcam-live-video ${mirrorPreview ? 'is-mirrored' : ''}`.trim()}
                      data-mirrored={mirrorPreview ? 'true' : 'false'}
                      autoPlay
                      playsInline
                      muted
                      aria-label="Khung xem trước webcam trực tiếp"
                    />
                    {isRecording && (
                      <span className="webcam-rec-pill" role="status" aria-live="polite">
                        <span className="rec-dot" aria-hidden="true" />
                        <span>
                          ĐANG GHI · {formatSeconds(webcam.elapsedMs)} / {webcam.maxDurationSeconds}
                          s
                        </span>
                      </span>
                    )}
                  </div>

                  {isRecording && (
                    <div
                      className="webcam-progress-track"
                      role="progressbar"
                      aria-label="Thời lượng ghi clip"
                      aria-valuenow={recordingProgressPct}
                      aria-valuemin={0}
                      aria-valuemax={100}
                    >
                      <div
                        className="webcam-progress-fill"
                        style={{ width: `${recordingProgressPct}%` }}
                      />
                    </div>
                  )}

                  <div className="control-row">
                    {!isRecording ? (
                      <>
                        <button
                          type="button"
                          className="neo-btn"
                          onClick={() => {
                            replaceActiveClip(null);
                            webcam.startRecording();
                          }}
                          disabled={isAnalyzing}
                        >
                          <CircleDot size={16} strokeWidth={2.5} aria-hidden="true" />
                          <span>Bắt đầu ghi ký hiệu</span>
                        </button>
                        <button
                          type="button"
                          className={`neo-btn neo-btn--sm ${
                            mirrorPreview ? 'neo-btn--cyan' : 'neo-btn--secondary'
                          }`}
                          aria-pressed={mirrorPreview}
                          onClick={handleToggleMirrorPreview}
                        >
                          <FlipHorizontal2 size={15} strokeWidth={2.5} aria-hidden="true" />
                          <span>
                            {mirrorPreview
                              ? 'Lật gương xem trước: Bật'
                              : 'Lật gương xem trước: Tắt'}
                          </span>
                        </button>
                        <button
                          type="button"
                          className="neo-btn neo-btn--secondary neo-btn--sm"
                          onClick={webcam.stopCamera}
                          disabled={isAnalyzing}
                        >
                          <CameraOff size={15} strokeWidth={2.5} aria-hidden="true" />
                          <span>Tắt camera</span>
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="neo-btn neo-btn--danger"
                          onClick={webcam.stopRecording}
                        >
                          <Square size={15} strokeWidth={2.5} aria-hidden="true" />
                          <span>Kết thúc ghi</span>
                        </button>
                        <button
                          type="button"
                          className="neo-btn neo-btn--secondary neo-btn--sm"
                          onClick={webcam.cancelRecording}
                        >
                          <X size={15} strokeWidth={2.5} aria-hidden="true" />
                          <span>Hủy ghi</span>
                        </button>
                        <button
                          type="button"
                          className={`neo-btn neo-btn--sm ${
                            mirrorPreview ? 'neo-btn--cyan' : 'neo-btn--secondary'
                          }`}
                          aria-pressed={mirrorPreview}
                          onClick={handleToggleMirrorPreview}
                        >
                          <FlipHorizontal2 size={15} strokeWidth={2.5} aria-hidden="true" />
                          <span>
                            {mirrorPreview
                              ? 'Lật gương xem trước: Bật'
                              : 'Lật gương xem trước: Tắt'}
                          </span>
                        </button>
                      </>
                    )}
                  </div>

                  <p className="upload-dropzone-hint">
                    Định dạng ghi trình duyệt:{' '}
                    <code className="code-inline">{webcam.selectedMimeType || '—'}</code> · Lật
                    gương chỉ đổi hiển thị xem trước, dữ liệu Blob gửi lên backend giữ nguyên pixel
                    gốc (<code className="code-inline">mirrored=false</code>).
                  </p>
                </>
              )}

              {activeClip && (
                <div className="file-summary-bar">
                  <div className="file-summary-info">
                    <span className="file-summary-name">
                      Clip vừa ghi: {activeClip.filename}
                    </span>
                    <span className="file-summary-meta">
                      {formatBytes(activeClip.size)}
                      {activeClip.mimeType ? ` · ${activeClip.mimeType}` : ''}
                      {Number.isFinite(activeClip.recordedDurationMs)
                        ? ` · ~${formatSeconds(activeClip.recordedDurationMs)}`
                        : ''}
                    </span>
                  </div>
                  <div className="file-summary-actions">
                    <button
                      type="button"
                      className="neo-btn neo-btn--secondary neo-btn--sm"
                      onClick={handleRemoveClip}
                      disabled={isAnalyzing || isRecording}
                    >
                      <Trash2 size={14} strokeWidth={2.5} aria-hidden="true" />
                      <span>Xóa clip</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {clientValidationError && (
            <p className="inline-hint inline-hint--error" role="alert" style={{ marginTop: 12 }}>
              {clientValidationError}
            </p>
          )}

          {previewWarning && !clientValidationError && (
            <p className="inline-hint inline-hint--warn" role="status" style={{ marginTop: 12 }}>
              {previewWarning}
            </p>
          )}

          {/* Khung xem trước video thật kèm lớp phủ Skeleton đồng bộ timestamp */}
          {activeClip && (
            <div style={{ marginTop: 14 }}>
              <VideoSkeletonPlayer
                key={activeClip.localId}
                videoUrl={activeClip.url}
                artifact={artifact}
                clipSummary={clipSummary}
                mirrorPreview={mirrorPreview}
                onToggleMirrorPreview={handleToggleMirrorPreview}
                onMetadataLoaded={handleMetadataLoaded}
                onVideoError={handleVideoPreviewError}
              />
            </div>
          )}

          {/* Thanh nút gửi phân tích */}
          <div className="analyze-footer">
            <span className="upload-dropzone-hint">
              {!activeClip
                ? 'Chọn tệp video hoặc ghi 1 clip từ webcam để bắt đầu.'
                : selectedMode === 'real' && !realModeInfo?.available
                  ? 'Real Mode chưa khả dụng ở Phase 05 (không tự chuyển sang Mock).'
                  : 'Gửi dữ liệu nhị phân trực tiếp lên POST /api/vision/clips rồi nhận diện.'}
            </span>

            <button
              type="button"
              className="neo-btn neo-btn--cyan"
              onClick={handleAnalyzeClip}
              disabled={!canSubmit}
            >
              <Play size={16} strokeWidth={2.5} aria-hidden="true" />
              <span>{isAnalyzing ? 'Đang phân tích…' : 'Phân tích ký hiệu'}</span>
            </button>
          </div>

          {/* Metadata video thật từ phản hồi Vision 201 */}
          {clipSummary?.video && (
            <div className="clip-meta-panel">
              <h3 className="clip-meta-heading">Thông số video xác minh từ backend (Vision 201)</h3>
              <dl className="meta-list meta-list--compact">
                <div className="meta-item">
                  <dt className="meta-label">Định dạng &amp; Kích thước</dt>
                  <dd className="meta-value">
                    {clipSummary.video.container?.toUpperCase()} · {clipSummary.video.width} ×{' '}
                    {clipSummary.video.height}
                  </dd>
                </div>
                <div className="meta-item">
                  <dt className="meta-label">Thời lượng &amp; Khung hình</dt>
                  <dd className="meta-value">
                    {formatSeconds(clipSummary.video.duration_ms)} · {clipSummary.video.frame_count}{' '}
                    khung ({Number(clipSummary.video.fps).toFixed(1)} FPS)
                  </dd>
                </div>
              </dl>
            </div>
          )}
        </NeoCard>

        <NeoCard
          title="Kết quả nhận diện"
          icon={Cpu}
          accent="cyan"
          action={<StatusBadge variant={resultBadge.variant} label={resultBadge.label} />}
        >
          <RecognitionResultPanel
            phase={analysisPhase}
            selectedMode={selectedMode}
            clipSummary={clipSummary}
            artifact={artifact}
            result={recognitionResult}
            error={analysisError}
            onCancel={handleCancelAnalysis}
            onRetryUpload={handleAnalyzeClip}
            onRetryArtifact={handleRetryArtifact}
            onRetryRecognition={handleRetryRecognition}
          />
        </NeoCard>
      </div>
    </div>
  );
}
