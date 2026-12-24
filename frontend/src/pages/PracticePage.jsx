import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CameraOff,
  Cpu,
  Dumbbell,
  Eye,
  EyeOff,
  FileVideo,
  FlaskConical,
  FlipHorizontal2,
  Loader2,
  Play,
  RefreshCw,
  Save,
  Square,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import { NeoCard } from '../components/NeoCard';
import { PracticeCatalogPanel } from '../components/PracticeCatalogPanel';
import { PracticeComparisonViewer } from '../components/PracticeComparisonViewer';
import { PracticeResultsPanel } from '../components/PracticeResultsPanel';
import { StatusBadge } from '../components/StatusBadge';
import { VideoSkeletonPlayer } from '../components/VideoSkeletonPlayer';
import { useWebcamRecorder } from '../hooks/useWebcamRecorder';
import { resolveApiBaseUrl } from '../services/apiConfig';
import { generateCanonicalUuid } from '../services/historyService';
import {
  PracticeApiError,
  evaluatePracticeAttempt,
  fetchPracticeConfig,
  isAbortError,
  isEligibleReference,
  isEligibleVocabulary,
  validatePracticeVideoFile,
} from '../services/practiceService';
import {
  CLIP_LIMITS,
  fetchVisionArtifact,
  uploadVisionClip,
} from '../services/recognitionService';
import { fetchAppSettings } from '../services/settingsService';
import { findAlignmentPathIndexForPair } from '../utils/practiceComparisonUtils';
import '../styles/dictionary.css';
import '../styles/recognition.css';
import '../styles/practice.css';
import '../styles/history-settings.css';

function formatBytesMiB(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '32 MiB';
  }
  const mib = bytes / (1024 * 1024);
  return `${mib >= 10 ? mib.toFixed(0) : mib.toFixed(1).replace(/\.0$/, '')} MiB`;
}

function formatFileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return '0 B';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatElapsedSeconds(ms) {
  if (!Number.isFinite(ms) || ms < 0) {
    return '0.0s';
  }
  return `${(ms / 1000).toFixed(1)}s`;
}

function deriveSafeWebcamDuration(maxDurationSeconds) {
  if (!Number.isFinite(maxDurationSeconds) || maxDurationSeconds <= 0) {
    return CLIP_LIMITS.safeWebcamRecordSeconds;
  }
  if (maxDurationSeconds <= 1.5) {
    return maxDurationSeconds;
  }
  return Math.max(1, Math.min(maxDurationSeconds - 0.5, maxDurationSeconds * 0.96));
}

export function PracticePage({
  apiBaseUrl = resolveApiBaseUrl(),
  fetchImpl = globalThis.fetch,
} = {}) {
  const [configState, setConfigState] = useState({
    status: 'loading', // loading | success | error
    data: null,
    error: null,
  });

  const [selectedVocabularyId, setSelectedVocabularyId] = useState(null);
  const [selectedReferenceId, setSelectedReferenceId] = useState(null);
  const [inputSource, setInputSource] = useState('webcam'); // webcam | upload
  const [showSkeleton, setShowSkeleton] = useState(true);
  const [mirrorPreview, setMirrorPreview] = useState(false);
  const [settingsError, setSettingsError] = useState(null);
  const [selectedMode, setSelectedMode] = useState('real');
  const [fileValidationError, setFileValidationError] = useState(null);

  // Clip cục bộ đang chuẩn bị hoặc vừa đánh giá (giữ Object URL cục bộ để phát preview, tự revoke đúng vòng đời)
  const [localClip, setLocalClip] = useState(null); // { instanceId, blob, url, filename, mimeType, sizeBytes, source, mirrored: false }

  // Trạng thái chạy luồng Vision -> Practice Evaluate
  const [evalPhase, setEvalPhase] = useState('idle'); // idle | uploading | evaluating | insufficient_data | success | error
  const [activeIntentSave, setActiveIntentSave] = useState(false);
  const [clipSummary, setClipSummary] = useState(null);
  const [userClipArtifact, setUserClipArtifact] = useState(null);
  const [evaluation, setEvaluation] = useState(null);
  const [evalError, setEvalError] = useState(null);

  // Trạng thái đồng bộ đối chiếu DTW
  const [selectedPathIndex, setSelectedPathIndex] = useState(0);
  const [seekSeq, setSeekSeq] = useState(0);
  const [focusedGroupName, setFocusedGroupName] = useState(null);

  const configAbortRef = useRef(null);
  const configSeqRef = useRef(0);
  const settingsAbortRef = useRef(null);
  const settingsSeqRef = useRef(0);
  const userToggledDisplayRef = useRef({ show_skeleton: false, mirror_preview: false });
  const evalAbortRef = useRef(null);
  const evalSeqRef = useRef(0);
  const clipInstanceSeqRef = useRef(0);
  // Lưu { contextKey, uuid } cho thao tác opt-in save để retry cùng context gửi đúng cùng UUID idempotent
  const pendingSaveRef = useRef(null);
  const objectUrlRef = useRef(null);
  const fileInputRef = useRef(null);

  const config = configState.status === 'success' ? configState.data : null;
  const visionConfig = config?.vision || null;
  const recognitionConfig = config?.recognition || null;
  const runtimeCatalog = config?.runtime || null;

  const safeRecordSeconds = useMemo(
    () => deriveSafeWebcamDuration(visionConfig?.max_duration_seconds),
    [visionConfig?.max_duration_seconds]
  );
  const effectiveMaxBytes =
    Number.isFinite(visionConfig?.max_bytes) && visionConfig.max_bytes > 0
      ? visionConfig.max_bytes
      : CLIP_LIMITS.maxBytes;

  const revokeCurrentObjectUrl = useCallback(() => {
    if (objectUrlRef.current) {
      try {
        URL.revokeObjectURL(objectUrlRef.current);
      } catch {
        // Bỏ qua trong môi trường kiểm thử
      }
      objectUrlRef.current = null;
    }
  }, []);

  const abortActiveEvaluation = useCallback(() => {
    evalSeqRef.current += 1;
    if (evalAbortRef.current) {
      evalAbortRef.current.abort();
      evalAbortRef.current = null;
    }
  }, []);

  const resetEvaluationOnly = useCallback(() => {
    abortActiveEvaluation();
    pendingSaveRef.current = null;
    setActiveIntentSave(false);
    setEvalPhase('idle');
    setClipSummary(null);
    setUserClipArtifact(null);
    setEvaluation(null);
    setEvalError(null);
    setSelectedPathIndex(0);
    setSeekSeq(0);
    setFocusedGroupName(null);
  }, [abortActiveEvaluation]);

  const clearLocalClipAndResults = useCallback(() => {
    resetEvaluationOnly();
    revokeCurrentObjectUrl();
    setLocalClip(null);
    setFileValidationError(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }, [resetEvaluationOnly, revokeCurrentObjectUrl]);

  const setNewLocalClip = useCallback(
    ({ blob, filename, mimeType, source }) => {
      resetEvaluationOnly();
      setFileValidationError(null);
      revokeCurrentObjectUrl();

      const previewUrl =
        typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
          ? URL.createObjectURL(blob)
          : null;
      objectUrlRef.current = previewUrl;
      clipInstanceSeqRef.current += 1;

      setLocalClip({
        instanceId: clipInstanceSeqRef.current,
        blob,
        url: previewUrl,
        filename,
        mimeType,
        sizeBytes: blob.size,
        source,
        // Luôn là pixel gốc chưa lật ngang; mirror preview chỉ là CSS/canvas
        mirrored: false,
      });
    },
    [resetEvaluationOnly, revokeCurrentObjectUrl]
  );

  const webcam = useWebcamRecorder({
    maxDurationSeconds: safeRecordSeconds,
    maxBytes: effectiveMaxBytes,
    onClipReady: ({ blob, filename, mimeType }) => {
      setNewLocalClip({
        blob,
        filename,
        mimeType,
        source: 'webcam',
      });
    },
  });

  const loadConfig = useCallback(async () => {
    if (configAbortRef.current) {
      configAbortRef.current.abort();
      configAbortRef.current = null;
    }
    const requestSeq = configSeqRef.current + 1;
    configSeqRef.current = requestSeq;

    const controller = new AbortController();
    configAbortRef.current = controller;
    setConfigState((prev) => ({
      status: 'loading',
      data: prev.data,
      error: null,
    }));

    try {
      const data = await fetchPracticeConfig({
        apiBaseUrl,
        fetchImpl,
        signal: controller.signal,
      });

      if (configSeqRef.current !== requestSeq) {
        return;
      }

      setConfigState({ status: 'success', data, error: null });

      // Đảm bảo mode mặc định luôn là recommended_practice_mode ("real") hoặc giữ lựa chọn hợp lệ
      setSelectedMode((prev) => {
        if (prev === 'mock' && data.recognition?.mock_mode_available) {
          return 'mock';
        }
        return data.recognition?.recommended_practice_mode === 'real' ? 'real' : 'real';
      });

      // Đồng bộ lựa chọn từ vựng / mẫu chỉ với mục đủ điều kiện thật sự trong runtime
      const vocabList = Array.isArray(data.runtime?.vocabulary) ? data.runtime.vocabulary : [];
      const eligibleVocabs = vocabList.filter(isEligibleVocabulary);

      setSelectedVocabularyId((prevVocabId) => {
        const keptVocab = eligibleVocabs.find((v) => v.id === prevVocabId) || null;
        const nextVocab = keptVocab || eligibleVocabs[0] || null;
        const nextVocabId = nextVocab ? nextVocab.id : null;

        setSelectedReferenceId((prevRefId) => {
          if (!nextVocab) {
            return null;
          }
          const eligibleRefs = nextVocab.references.filter((r) =>
            isEligibleReference(r, nextVocab.id)
          );
          const keptRef =
            prevVocabId === nextVocabId
              ? eligibleRefs.find((r) => r.id === prevRefId) || null
              : null;
          return keptRef ? keptRef.id : eligibleRefs[0]?.id ?? null;
        });

        return nextVocabId;
      });
    } catch (error) {
      if (isAbortError(error) || configSeqRef.current !== requestSeq) {
        return;
      }
      setConfigState({
        status: 'error',
        data: null,
        error: {
          code: error?.code || 'config_error',
          httpStatus: error?.httpStatus ?? null,
          message: error?.message || 'Không thể tải cấu hình Luyện tập từ backend.',
        },
      });
      setSelectedVocabularyId(null);
      setSelectedReferenceId(null);
    }
  }, [apiBaseUrl, fetchImpl]);

  const loadSettings = useCallback(
    async ({ forceApply = false } = {}) => {
      if (settingsAbortRef.current) {
        settingsAbortRef.current.abort();
        settingsAbortRef.current = null;
      }
      const seq = settingsSeqRef.current + 1;
      settingsSeqRef.current = seq;
      const controller = new AbortController();
      settingsAbortRef.current = controller;

      try {
        const data = await fetchAppSettings({
          apiBaseUrl,
          fetchImpl,
          signal: controller.signal,
        });
        if (settingsSeqRef.current !== seq) {
          return;
        }
        setSettingsError(null);
        if (forceApply || !userToggledDisplayRef.current.show_skeleton) {
          setShowSkeleton(data.practice.show_skeleton);
        }
        if (forceApply || !userToggledDisplayRef.current.mirror_preview) {
          setMirrorPreview(data.practice.mirror_preview);
        }
      } catch (error) {
        if (isAbortError(error) || settingsSeqRef.current !== seq) {
          return;
        }
        // Fallback an toàn về defaults (Skeleton ON, mirror OFF) và báo thử lại, không tự ghi DB
        if (forceApply || !userToggledDisplayRef.current.show_skeleton) {
          setShowSkeleton(true);
        }
        if (forceApply || !userToggledDisplayRef.current.mirror_preview) {
          setMirrorPreview(false);
        }
        setSettingsError(
          error?.message ||
            'Không thể tải cài đặt hiển thị từ backend; đang dùng mặc định (Skeleton: Hiện, Lật gương: Tắt).'
        );
      } finally {
        if (settingsAbortRef.current === controller) {
          settingsAbortRef.current = null;
        }
      }
    },
    [apiBaseUrl, fetchImpl]
  );

  useEffect(() => {
    loadConfig();
    loadSettings();
    return () => {
      configSeqRef.current += 1;
      settingsSeqRef.current += 1;
      evalSeqRef.current += 1;
      pendingSaveRef.current = null;
      if (configAbortRef.current) {
        configAbortRef.current.abort();
        configAbortRef.current = null;
      }
      if (settingsAbortRef.current) {
        settingsAbortRef.current.abort();
        settingsAbortRef.current = null;
      }
      if (evalAbortRef.current) {
        evalAbortRef.current.abort();
        evalAbortRef.current = null;
      }
      revokeCurrentObjectUrl();
    };
  }, [loadConfig, loadSettings, revokeCurrentObjectUrl]);

  const selectedVocabulary = useMemo(() => {
    const list = Array.isArray(runtimeCatalog?.vocabulary) ? runtimeCatalog.vocabulary : [];
    const found = list.find((v) => v.id === selectedVocabularyId) || null;
    return isEligibleVocabulary(found) ? found : null;
  }, [runtimeCatalog?.vocabulary, selectedVocabularyId]);

  const selectedReference = useMemo(() => {
    if (!selectedVocabulary) {
      return null;
    }
    const found =
      selectedVocabulary.references.find((r) => r.id === selectedReferenceId) || null;
    return isEligibleReference(found, selectedVocabulary.id) ? found : null;
  }, [selectedReferenceId, selectedVocabulary]);

  const hasEligibleSelection = Boolean(selectedVocabulary && selectedReference);
  const isBusy = evalPhase === 'uploading' || evalPhase === 'evaluating';

  const { cameraState: webcamState, stopCamera: stopWebcamCamera } = webcam;

  // Dừng webcam nếu lựa chọn mẫu không còn hợp lệ (ví dụ sau khi làm mới runtime trống)
  useEffect(() => {
    if (!hasEligibleSelection && webcamState !== 'idle') {
      stopWebcamCamera();
    }
  }, [hasEligibleSelection, webcamState, stopWebcamCamera]);

  const handleSelectVocabulary = (vocabId) => {
    const list = Array.isArray(runtimeCatalog?.vocabulary) ? runtimeCatalog.vocabulary : [];
    const nextVocab = list.find((v) => v.id === vocabId);
    if (!isEligibleVocabulary(nextVocab)) {
      return;
    }
    if (vocabId === selectedVocabularyId) {
      return;
    }
    if (webcamState !== 'idle') {
      stopWebcamCamera();
    }
    const firstEligibleRef = nextVocab.references.find((r) =>
      isEligibleReference(r, nextVocab.id)
    );
    setSelectedVocabularyId(nextVocab.id);
    setSelectedReferenceId(firstEligibleRef ? firstEligibleRef.id : null);
    clearLocalClipAndResults();
  };

  const handleSelectReference = (refId) => {
    if (!selectedVocabulary) {
      return;
    }
    const nextRef = selectedVocabulary.references.find((r) => r.id === refId);
    if (!isEligibleReference(nextRef, selectedVocabulary.id)) {
      return;
    }
    if (refId === selectedReferenceId) {
      return;
    }
    if (webcamState !== 'idle') {
      stopWebcamCamera();
    }
    setSelectedReferenceId(nextRef.id);
    clearLocalClipAndResults();
  };

  const handleSourceSwitch = (nextSource) => {
    if (isBusy || nextSource === inputSource) {
      return;
    }
    if (nextSource !== 'webcam' && webcam.cameraState !== 'idle') {
      webcam.stopCamera();
    }
    setFileValidationError(null);
    setInputSource(nextSource);
  };

  const handleFileChange = (event) => {
    const file = event.target.files?.[0] || null;
    if (!file) {
      return;
    }
    const check = validatePracticeVideoFile(file, visionConfig);
    if (!check.valid) {
      setFileValidationError(check.message);
      event.target.value = '';
      return;
    }

    const mimeBase = (file.type || '').split(';')[0].trim().toLowerCase();
    const resolvedMime =
      mimeBase === 'video/mp4' || mimeBase === 'video/webm'
        ? mimeBase
        : file.name.toLowerCase().endsWith('.webm')
          ? 'video/webm'
          : 'video/mp4';

    setNewLocalClip({
      blob: file,
      filename: file.name,
      mimeType: resolvedMime,
      source: 'upload',
    });
  };

  const handleSelectMode = (nextMode) => {
    if (nextMode === selectedMode || isBusy) {
      return;
    }
    // Đổi mode => đổi context đánh giá/lưu, hủy pending UUID cũ và xóa kết quả cũ để tránh stale
    pendingSaveRef.current = null;
    setActiveIntentSave(false);
    setEvaluation(null);
    setEvalError(null);
    setEvalPhase((prev) => (prev === 'success' || prev === 'error' ? 'idle' : prev));
    setSelectedMode(nextMode);
  };

  const runPracticePipeline = useCallback(
    async ({ reuseExistingClip = false, saveOptIn = false } = {}) => {
      if (!selectedVocabulary || !selectedReference || !localClip || isBusy) {
        return;
      }

      abortActiveEvaluation();
      const requestSeq = evalSeqRef.current;
      const controller = new AbortController();
      evalAbortRef.current = controller;

      // Xác định UUID idempotent theo đúng context (clip + từ + mẫu + mode)
      const saveContextKey = `${localClip.instanceId}|${selectedVocabulary.id}|${selectedReference.id}|${selectedMode}`;
      let saveAttemptId = null;
      if (saveOptIn) {
        if (pendingSaveRef.current && pendingSaveRef.current.contextKey === saveContextKey) {
          saveAttemptId = pendingSaveRef.current.uuid;
        } else {
          saveAttemptId = generateCanonicalUuid();
          pendingSaveRef.current = { contextKey: saveContextKey, uuid: saveAttemptId };
        }
      }

      setActiveIntentSave(Boolean(saveOptIn));
      setEvalError(null);
      if (!reuseExistingClip || !saveOptIn) {
        setEvaluation(null);
      }
      setSelectedPathIndex(0);
      setSeekSeq(0);
      setFocusedGroupName(null);

      try {
        let activeClipSummary = reuseExistingClip ? clipSummary : null;

        // Bước 1: Gửi clip raw binary lên POST /api/vision/clips (mirrored=false)
        if (!activeClipSummary || activeClipSummary.status !== 'ok') {
          setEvalPhase('uploading');
          setClipSummary(null);
          setUserClipArtifact(null);

          activeClipSummary = await uploadVisionClip({
            blob: localClip.blob,
            filename: localClip.filename,
            mirrored: false,
            apiBaseUrl,
            fetchImpl,
            signal: controller.signal,
          });

          if (evalSeqRef.current !== requestSeq) {
            return;
          }

          setClipSummary(activeClipSummary);

          // Nếu clip insufficient_data -> dừng, thông báo quay lại rõ vai/tay và KHÔNG gọi evaluate
          if (activeClipSummary.status === 'insufficient_data') {
            pendingSaveRef.current = null;
            setActiveIntentSave(false);
            setEvalPhase('insufficient_data');
            try {
              const partialArtifact = await fetchVisionArtifact({
                artifactUrl: activeClipSummary.artifact_url,
                apiBaseUrl,
                fetchImpl,
                signal: controller.signal,
              });
              if (evalSeqRef.current === requestSeq) {
                setUserClipArtifact(partialArtifact);
              }
            } catch {
              // Không cản trở thông báo insufficient_data nếu tải artifact xem trước lỗi
            }
            return;
          }
        }

        // Bước 2: Gọi POST /api/practice/evaluate với mode tường minh (chỉ truyền save_attempt_id khi opt-in)
        setEvalPhase('evaluating');
        const evalResponse = await evaluatePracticeAttempt({
          clipId: activeClipSummary.id,
          vocabularyId: selectedVocabulary.id,
          referenceId: selectedReference.id,
          mode: selectedMode,
          saveAttemptId,
          apiBaseUrl,
          fetchImpl,
          signal: controller.signal,
        });

        if (evalSeqRef.current !== requestSeq) {
          return;
        }

        if (saveOptIn && evalResponse.persisted) {
          // Giữ lại pendingSaveRef theo contextKey để nếu người dùng bấm lưu lại cùng lượt vẫn idempotent
          pendingSaveRef.current = { contextKey: saveContextKey, uuid: saveAttemptId };
        }

        setEvaluation(evalResponse);
        setSelectedPathIndex(0);
        setSeekSeq((prev) => prev + 1);
        setEvalPhase('success');
      } catch (error) {
        if (isAbortError(error) || evalSeqRef.current !== requestSeq) {
          return;
        }
        const normalized =
          error instanceof PracticeApiError
            ? error
            : {
                code: error?.code || 'unknown_error',
                httpStatus: error?.httpStatus ?? null,
                stage: error?.stage || 'practice',
                message: error?.message || 'Không thể hoàn tất đánh giá luyện tập.',
              };
        // Nếu xung đột UUID 409 thì xóa UUID cũ để lượt mới không lặp xung đột; lỗi mạng/503 giữ UUID để retry idempotent
        if (normalized.code === 'attempt_id_conflict' || normalized.httpStatus === 409) {
          pendingSaveRef.current = null;
        }
        setEvalError(normalized);
        setEvalPhase('error');
      } finally {
        if (evalAbortRef.current === controller) {
          evalAbortRef.current = null;
        }
      }
    },
    [
      abortActiveEvaluation,
      apiBaseUrl,
      clipSummary,
      fetchImpl,
      isBusy,
      localClip,
      selectedMode,
      selectedReference,
      selectedVocabulary,
    ]
  );

  const handleCancelPipeline = () => {
    abortActiveEvaluation();
    setEvalPhase('idle');
    setEvalError(null);
  };

  const handleJumpToPeakPair = (peakPair, groupName = null) => {
    const path = evaluation?.analysis?.alignment?.path || [];
    const targetIdx = findAlignmentPathIndexForPair(path, peakPair);
    setSelectedPathIndex(targetIdx);
    setSeekSeq((prev) => prev + 1);
    if (groupName) {
      setFocusedGroupName(groupName);
    }
  };

  const handleSelectPathIndex = (nextIdx) => {
    setSelectedPathIndex(nextIdx);
    setSeekSeq((prev) => prev + 1);
  };

  const recordProgressPct = Math.min(
    100,
    Math.round((webcam.elapsedMs / (safeRecordSeconds * 1000)) * 100)
  );
  const canEvaluate =
    hasEligibleSelection &&
    Boolean(localClip) &&
    !isBusy &&
    webcam.cameraState !== 'recording';

  return (
    <div className="page-stack">
      <section className="page-hero" aria-labelledby="practice-hero-title">
        <span className="page-hero-eyebrow">LUYỆN TẬP TỪ VỰNG · PHÂN TÍCH TƯƠNG ĐỒNG DTW</span>
        <h2 id="practice-hero-title" className="page-hero-title">
          Luyện tập theo video mẫu
        </h2>
        <p className="page-hero-desc">
          Chọn từ vựng và mẫu tham chiếu hợp lệ, xem mẫu, quay clip webcam chủ động hoặc tải video
          MP4/WebM để nhận diện từ vựng độc lập và đối chiếu bốn tiêu chí chuyển động (vị trí, hình
          dạng bàn tay, hướng và biên độ) cùng Skeleton theo mốc thời gian DTW.
        </p>
      </section>

      {settingsError && (
        <div className="settings-inline-warn" role="alert" data-testid="practice-settings-error">
          <span>
            <AlertTriangle
              size={15}
              strokeWidth={2.5}
              style={{ verticalAlign: 'text-bottom', marginRight: '6px' }}
              aria-hidden="true"
            />
            {settingsError}
          </span>
          <button
            type="button"
            className="neo-btn neo-btn--sm neo-btn--secondary"
            onClick={() => loadSettings({ forceApply: true })}
          >
            <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
            <span>Thử lại cài đặt</span>
          </button>
        </div>
      )}

      {/* Bước 1 & 2: Danh mục từ vựng/mẫu runtime & xem mẫu tham chiếu */}
      <PracticeCatalogPanel
        configState={configState}
        selectedVocabularyId={selectedVocabularyId}
        selectedReferenceId={selectedReferenceId}
        onSelectVocabulary={handleSelectVocabulary}
        onSelectReference={handleSelectReference}
        onRetryConfig={loadConfig}
        disabled={isBusy}
        apiBaseUrl={apiBaseUrl}
        fetchImpl={fetchImpl}
      />

      {/* Bước 3: Ghi clip webcam chủ động hoặc tải video & chạy đánh giá */}
      <NeoCard
        title="3. Thực hiện ký hiệu & Đánh giá luyện tập"
        icon={Dumbbell}
        accent="cyan"
        action={
          !hasEligibleSelection ? (
            <StatusBadge variant="neutral" label="Tạm khóa · Chưa chọn mẫu" />
          ) : isBusy ? (
            <StatusBadge variant="loading" label="Đang xử lý" />
          ) : localClip ? (
            <StatusBadge variant="ok" label="Đã có clip sẵn sàng" />
          ) : (
            <StatusBadge variant="neutral" label="Chờ clip thực hành" />
          )
        }
      >
        {!hasEligibleSelection ? (
          <div className="dict-alert dict-alert--info" role="status" data-testid="practice-input-locked">
            <div className="dict-alert-head">
              <AlertTriangle size={18} strokeWidth={2.5} aria-hidden="true" />
              <strong>Chưa thể ghi clip, tải video hoặc đánh giá</strong>
            </div>
            <p className="dict-alert-desc">
              Cần chọn một từ vựng trong phạm vi 15 lớp VieSign-SI447 và một mẫu tham chiếu đủ điều
              kiện (<code className="code-inline">practice_ready = true</code>) ở Bước 1 trước khi
              thực hành. Hệ thống không tạo mẫu giả hoặc chạy đánh giá khi chưa có mẫu thật.
            </p>
          </div>
        ) : (
          <div className="practice-capture-stack">
            {/* Giới hạn đầu vào thực từ backend config.vision */}
            {visionConfig && (
              <div className="practice-limits-strip" aria-label="Giới hạn clip từ backend">
                <span>
                  Định dạng:{' '}
                  <strong>{(visionConfig.supported_media_types || ['video/mp4', 'video/webm']).join(', ')}</strong>
                </span>
                <span>
                  Tối đa: <strong>{formatBytesMiB(visionConfig.max_bytes)}</strong> ·{' '}
                  <strong>{visionConfig.max_duration_seconds}s</strong> ·{' '}
                  <strong>{visionConfig.max_frames} khung</strong>
                </span>
                <span>
                  Pixel gửi lên: <strong>mirrored=false</strong> (lật gương chỉ áp dụng khung xem)
                </span>
              </div>
            )}

            {/* Chọn nguồn clip: Webcam chủ động hoặc Tải tệp */}
            <div className="source-tabs" role="tablist" aria-label="Nguồn video luyện tập">
              <button
                type="button"
                role="tab"
                aria-selected={inputSource === 'webcam'}
                className={`source-tab ${inputSource === 'webcam' ? 'is-active' : ''}`.trim()}
                disabled={isBusy}
                onClick={() => handleSourceSwitch('webcam')}
              >
                <Camera size={17} strokeWidth={2.5} aria-hidden="true" />
                <span>Ghi clip webcam chủ động</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={inputSource === 'upload'}
                className={`source-tab ${inputSource === 'upload' ? 'is-active' : ''}`.trim()}
                disabled={isBusy}
                onClick={() => handleSourceSwitch('upload')}
              >
                <Upload size={17} strokeWidth={2.5} aria-hidden="true" />
                <span>Tải tệp video MP4 / WebM</span>
              </button>
            </div>

            {/* Nguồn Webcam (không tự bật camera) */}
            {inputSource === 'webcam' && (
              <div className="webcam-panel" data-testid="practice-webcam-panel">
                <div className="webcam-live-box">
                  <video
                    ref={webcam.bindPreviewVideo}
                    className={`webcam-live-video ${mirrorPreview ? 'is-mirrored' : ''}`.trim()}
                    data-mirrored={mirrorPreview ? 'true' : 'false'}
                    autoPlay
                    muted
                    playsInline
                    aria-label="Khung xem trước webcam luyện tập"
                  />
                  {webcam.cameraState === 'recording' && (
                    <div className="webcam-rec-pill" role="status" aria-live="polite">
                      <span className="rec-dot" aria-hidden="true" />
                      <span>
                        REC {formatElapsedSeconds(webcam.elapsedMs)} / {safeRecordSeconds.toFixed(1)}s
                      </span>
                    </div>
                  )}
                  {webcam.cameraState === 'idle' && (
                    <div className="practice-camera-overlay-note">
                      Camera đang tắt — chỉ bật khi bạn chủ động nhấn nút Bật camera.
                    </div>
                  )}
                </div>

                {webcam.cameraState === 'recording' && (
                  <div
                    className="webcam-progress-track"
                    role="progressbar"
                    aria-valuenow={recordProgressPct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label="Thời lượng ghi clip webcam"
                  >
                    <div
                      className="webcam-progress-fill"
                      style={{ width: `${recordProgressPct}%` }}
                    />
                  </div>
                )}

                <div className="control-row">
                  {webcam.cameraState === 'idle' || webcam.cameraState === 'error' ? (
                    <button
                      type="button"
                      className="neo-btn"
                      disabled={isBusy}
                      onClick={webcam.startCamera}
                    >
                      <Camera size={16} strokeWidth={2.5} aria-hidden="true" />
                      <span>Bật camera</span>
                    </button>
                  ) : (
                    <>
                      {webcam.cameraState === 'ready' && (
                        <button
                          type="button"
                          className="neo-btn neo-btn--cyan"
                          disabled={isBusy}
                          onClick={webcam.startRecording}
                        >
                          <Play size={16} strokeWidth={2.5} aria-hidden="true" />
                          <span>Bắt đầu ghi clip</span>
                        </button>
                      )}
                      {webcam.cameraState === 'recording' && (
                        <>
                          <button
                            type="button"
                            className="neo-btn neo-btn--danger"
                            onClick={webcam.stopRecording}
                          >
                            <Square size={15} strokeWidth={2.5} aria-hidden="true" />
                            <span>Dừng &amp; giữ clip</span>
                          </button>
                          <button
                            type="button"
                            className="neo-btn neo-btn--secondary"
                            onClick={webcam.cancelRecording}
                          >
                            <XCircle size={15} strokeWidth={2.5} aria-hidden="true" />
                            <span>Hủy lượt ghi</span>
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="neo-btn neo-btn--secondary"
                        disabled={isBusy}
                        onClick={webcam.stopCamera}
                      >
                        <CameraOff size={16} strokeWidth={2.5} aria-hidden="true" />
                        <span>Tắt camera</span>
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    className={`neo-btn neo-btn--sm ${
                      mirrorPreview ? 'neo-btn--cyan' : 'neo-btn--secondary'
                    }`}
                    aria-pressed={mirrorPreview}
                    onClick={() => {
                      userToggledDisplayRef.current.mirror_preview = true;
                      setMirrorPreview((prev) => !prev);
                    }}
                  >
                    <FlipHorizontal2 size={15} strokeWidth={2.5} aria-hidden="true" />
                    <span>
                      {mirrorPreview ? 'Lật gương xem trước: Bật' : 'Lật gương xem trước: Tắt'}
                    </span>
                  </button>

                  <button
                    type="button"
                    className={`neo-btn neo-btn--sm ${
                      showSkeleton ? 'neo-btn--cyan' : 'neo-btn--secondary'
                    }`}
                    aria-pressed={showSkeleton}
                    onClick={() => {
                      userToggledDisplayRef.current.show_skeleton = true;
                      setShowSkeleton((prev) => !prev);
                    }}
                    data-testid="practice-toggle-skeleton-btn"
                  >
                    {showSkeleton ? (
                      <Eye size={15} strokeWidth={2.5} aria-hidden="true" />
                    ) : (
                      <EyeOff size={15} strokeWidth={2.5} aria-hidden="true" />
                    )}
                    <span>{showSkeleton ? 'Skeleton: Hiện' : 'Skeleton: Ẩn'}</span>
                  </button>
                </div>

                <p className="result-notice-vi">
                  {mirrorPreview
                    ? 'Lật gương chỉ áp dụng cho khung xem trước; pixel clip ghi gửi backend luôn giữ nguyên gốc (mirrored=false).'
                    : 'Khung xem trước đang giữ đúng chiều nguồn webcam (mặc định Tắt); clip gửi backend có mirrored=false.'}
                </p>

                {webcam.autoStoppedNotice && (
                  <p className="inline-hint inline-hint--info" role="status">
                    Đã tự động dừng ghi tại ngưỡng an toàn {safeRecordSeconds.toFixed(1)}s để không
                    vượt giới hạn thời lượng của backend.
                  </p>
                )}

                {webcam.errorMessage && (
                  <p className="inline-hint inline-hint--error" role="alert">
                    {webcam.errorMessage}
                  </p>
                )}
              </div>
            )}

            {/* Nguồn Tải tệp MP4 / WebM */}
            {inputSource === 'upload' && (
              <div className="upload-panel" data-testid="practice-upload-panel">
                <div className="upload-dropzone">
                  <div className="upload-dropzone-head">
                    <div>
                      <p className="upload-dropzone-title">Chọn tệp video ký hiệu MP4 hoặc WebM</p>
                      <p className="upload-dropzone-hint">
                        Tệp gửi trực tiếp dạng nhị phân lên{' '}
                        <code className="code-inline">POST /api/vision/clips</code> với{' '}
                        <code className="code-inline">mirrored=false</code> (tối đa{' '}
                        {formatBytesMiB(effectiveMaxBytes)} và{' '}
                        {visionConfig?.max_duration_seconds ?? CLIP_LIMITS.maxDurationSeconds} giây).
                      </p>
                    </div>
                    <label className="neo-btn" htmlFor="practice-video-file-input">
                      <FileVideo size={16} strokeWidth={2.5} aria-hidden="true" />
                      <span>Chọn tệp video</span>
                    </label>
                    <input
                      ref={fileInputRef}
                      id="practice-video-file-input"
                      type="file"
                      className="sr-only-input"
                      accept="video/mp4,video/webm,.mp4,.webm"
                      disabled={isBusy}
                      onChange={handleFileChange}
                    />
                  </div>
                </div>

                {fileValidationError && (
                  <p className="inline-hint inline-hint--error" role="alert">
                    {fileValidationError}
                  </p>
                )}
              </div>
            )}

            {/* Tóm tắt và xem trước clip cục bộ vừa ghi / tải */}
            {localClip && (
              <div className="practice-local-clip-box" data-testid="practice-local-clip-preview">
                <div className="file-summary-bar">
                  <div className="file-summary-info">
                    <span className="file-summary-name">{localClip.filename}</span>
                    <span className="file-summary-meta">
                      {localClip.source === 'webcam' ? 'Ghi từ webcam' : 'Tệp cục bộ'} ·{' '}
                      {localClip.mimeType} · {formatFileSize(localClip.sizeBytes)} · mirrored=false
                    </span>
                  </div>
                  <div className="file-summary-actions">
                    <button
                      type="button"
                      className="neo-btn neo-btn--sm neo-btn--secondary"
                      disabled={isBusy}
                      onClick={clearLocalClipAndResults}
                    >
                      <Trash2 size={14} strokeWidth={2.5} aria-hidden="true" />
                      <span>Xóa clip</span>
                    </button>
                  </div>
                </div>

                {localClip.url && evalPhase !== 'success' && (
                  <VideoSkeletonPlayer
                    videoUrl={localClip.url}
                    artifact={userClipArtifact}
                    clipSummary={clipSummary}
                    showSkeleton={showSkeleton}
                    onToggleShowSkeleton={() => {
                      userToggledDisplayRef.current.show_skeleton = true;
                      setShowSkeleton((prev) => !prev);
                    }}
                    mirrorPreview={mirrorPreview}
                    onToggleMirrorPreview={() => {
                      userToggledDisplayRef.current.mirror_preview = true;
                      setMirrorPreview((prev) => !prev);
                    }}
                    emptyOverlayText="Lớp phủ Skeleton sẽ hiển thị sau khi backend trích xuất Landmarks."
                    videoAriaLabel="Xem trước clip thực hành trước khi đánh giá"
                  />
                )}
              </div>
            )}

            {/* Chọn chế độ nhận diện tường minh (Real mặc định vs Mock chỉ khi chủ động chọn) */}
            <div className="practice-mode-section">
              <h4 className="sample-subheading">Chế độ nhận diện từ vựng tường minh (mode)</h4>
              <div className="mode-selector-grid" role="radiogroup" aria-label="Chế độ nhận diện luyện tập">
                <button
                  type="button"
                  role="radio"
                  aria-checked={selectedMode === 'real'}
                  className={`mode-option ${selectedMode === 'real' ? 'is-selected' : ''}`.trim()}
                  disabled={isBusy}
                  onClick={() => handleSelectMode('real')}
                >
                  <div className="mode-option-head">
                    <span className="mode-option-title">
                      <Cpu size={16} strokeWidth={2.5} aria-hidden="true" />
                      <span>Real Mode (Mặc định khuyến nghị)</span>
                    </span>
                    <StatusBadge
                      variant={recognitionConfig?.real_model_available ? 'ok' : 'neutral'}
                      label={
                        recognitionConfig?.real_model_available
                          ? 'Model sẵn sàng'
                          : 'Chưa có model thật'
                      }
                    />
                  </div>
                  <p className="mode-option-desc">
                    {recognitionConfig?.real_model_available
                      ? 'Sử dụng Vocabulary Model thật và đối chiếu 4 tiêu chí DTW độc lập.'
                      : 'Khi chưa có model thật, phần nhận diện trả Chưa xác định (không fallback Mock) nhưng vẫn chạy đầy đủ đối chiếu tương đồng 4 tiêu chí với mẫu đã chọn.'}
                  </p>
                </button>

                <button
                  type="button"
                  role="radio"
                  aria-checked={selectedMode === 'mock'}
                  className={`mode-option ${selectedMode === 'mock' ? 'is-selected' : ''} ${
                    !recognitionConfig?.mock_mode_available ? 'is-unavailable' : ''
                  }`.trim()}
                  disabled={isBusy || !recognitionConfig?.mock_mode_available}
                  onClick={() => {
                    if (recognitionConfig?.mock_mode_available) {
                      handleSelectMode('mock');
                    }
                  }}
                >
                  <div className="mode-option-head">
                    <span className="mode-option-title">
                      <FlaskConical size={16} strokeWidth={2.5} aria-hidden="true" />
                      <span>Mock Mode (Giả lập tường minh)</span>
                    </span>
                    <StatusBadge
                      variant={recognitionConfig?.mock_mode_available ? 'degraded' : 'neutral'}
                      label={
                        recognitionConfig?.mock_mode_available
                          ? 'Synthetic · Tùy chọn'
                          : 'Không khả dụng'
                      }
                    />
                  </div>
                  <p className="mode-option-desc">
                    Chỉ bật khi bạn chủ động muốn kiểm thử luồng nhãn giả lập{' '}
                    <code className="code-inline">mock_XX</code>; điểm giả lập không phải độ tin
                    cậy thật và không thay đổi kết quả đối chiếu DTW.
                  </p>
                </button>
              </div>
            </div>

            {/* Thanh hành động đánh giá */}
            <div className="analyze-footer">
              <div className="practice-selected-target-summary">
                Đang luyện tập: <strong>{selectedVocabulary.term}</strong> · Mẫu{' '}
                <strong>#{selectedReference.id}</strong> · Chế độ:{' '}
                <code className="code-inline">{selectedMode}</code>
              </div>

              <div className="control-row">
                {isBusy && (
                  <button
                    type="button"
                    className="neo-btn neo-btn--secondary"
                    onClick={handleCancelPipeline}
                  >
                    <XCircle size={16} strokeWidth={2.5} aria-hidden="true" />
                    <span>Hủy đang xử lý</span>
                  </button>
                )}

                <button
                  type="button"
                  className="neo-btn neo-btn--cyan"
                  disabled={!canEvaluate}
                  onClick={() => runPracticePipeline({ reuseExistingClip: false, saveOptIn: false })}
                >
                  {isBusy && !activeIntentSave ? (
                    <>
                      <Loader2 size={16} strokeWidth={2.5} className="spin-icon" aria-hidden="true" />
                      <span>
                        {evalPhase === 'uploading'
                          ? 'Đang trích xuất Landmarks...'
                          : 'Đang đối chiếu & đánh giá...'}
                      </span>
                    </>
                  ) : (
                    <>
                      <Dumbbell size={16} strokeWidth={2.5} aria-hidden="true" />
                      <span>Xử lý &amp; Đánh giá luyện tập</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  className="neo-btn"
                  disabled={!canEvaluate}
                  data-testid="practice-evaluate-and-save-btn"
                  onClick={() =>
                    runPracticePipeline({
                      reuseExistingClip: Boolean(clipSummary?.status === 'ok'),
                      saveOptIn: true,
                    })
                  }
                >
                  {isBusy && activeIntentSave ? (
                    <>
                      <Loader2 size={16} strokeWidth={2.5} className="spin-icon" aria-hidden="true" />
                      <span>
                        {evalPhase === 'uploading'
                          ? 'Đang trích xuất & chuẩn bị lưu...'
                          : 'Đang đánh giá & lưu lịch sử...'}
                      </span>
                    </>
                  ) : (
                    <>
                      <Save size={16} strokeWidth={2.5} aria-hidden="true" />
                      <span>Đánh giá và lưu vào lịch sử</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Trạng thái đang xử lý / insufficient_data / lỗi */}
            {isBusy && (
              <div className="result-state-box result-state-box--loading" role="status" aria-live="polite">
                <div className="result-state-head">
                  <Loader2 size={18} strokeWidth={2.5} className="spin-icon" aria-hidden="true" />
                  <strong>
                    {evalPhase === 'uploading'
                      ? 'Bước 1/2 · Đang gửi video & trích xuất Landmarks...'
                      : 'Bước 2/2 · Đang đánh giá nhận diện & đối chiếu DTW...'}
                  </strong>
                </div>
                <p className="result-state-desc">
                  {evalPhase === 'uploading'
                    ? 'Backend đang chạy OpenCV/MediaPipe tuần tự trên clip của bạn. Không gửi trùng yêu cầu trong khi đang xử lý.'
                    : `Đang gọi POST /api/practice/evaluate cho từ "${selectedVocabulary.term}" (Mẫu #${selectedReference.id}, mode=${selectedMode}).`}
                </p>
              </div>
            )}

            {evalPhase === 'insufficient_data' && (
              <div
                className="result-state-box result-state-box--warn"
                role="alert"
                data-testid="practice-clip-insufficient"
              >
                <div className="result-state-head">
                  <AlertTriangle size={18} strokeWidth={2.5} aria-hidden="true" />
                  <strong>Clip không đủ dữ liệu Landmarks (insufficient_data)</strong>
                </div>
                <p className="result-state-desc">
                  Bộ trích xuất Vision không phát hiện đủ khung hình bàn tay và phần thân trên hợp
                  lệ nên hệ thống <strong>không gọi đánh giá</strong> và không sinh điểm giả.
                </p>
                <ul className="guidance-list">
                  <li>Đặt khung hình thấy rõ cả hai vai và hai bàn tay trong suốt ký hiệu.</li>
                  <li>Giữ ánh sáng đều, tránh ngược sáng hoặc vung tay ra ngoài khung hình.</li>
                  <li>Ghi lại clip mới hoặc tải tệp video rõ nét hơn rồi nhấn đánh giá lại.</li>
                </ul>
              </div>
            )}

            {evalPhase === 'error' && evalError && (
              <div
                className="result-state-box result-state-box--error"
                role="alert"
                data-testid="practice-eval-error"
              >
                <div className="result-state-head">
                  <XCircle size={18} strokeWidth={2.5} aria-hidden="true" />
                  <strong>Không thể hoàn tất đánh giá luyện tập</strong>
                </div>
                <p className="result-state-desc">{evalError.message}</p>
                <p className="result-code-line">
                  Mã lỗi: <code className="code-inline">{evalError.code}</code>
                  {evalError.httpStatus ? ` · HTTP ${evalError.httpStatus}` : ''}
                </p>
                <div className="result-actions">
                  {clipSummary?.status === 'ok' && evalError.stage === 'evaluate' && (
                    <button
                      type="button"
                      className="neo-btn neo-btn--sm"
                      onClick={() =>
                        runPracticePipeline({
                          reuseExistingClip: true,
                          saveOptIn: activeIntentSave,
                        })
                      }
                      data-testid="practice-retry-evaluate-btn"
                    >
                      <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
                      <span>
                        {activeIntentSave
                          ? 'Thử lưu lại (cùng mã UUID)'
                          : 'Thử gọi lại đánh giá'}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="neo-btn neo-btn--sm neo-btn--secondary"
                    onClick={() =>
                      runPracticePipeline({
                        reuseExistingClip: false,
                        saveOptIn: activeIntentSave,
                      })
                    }
                  >
                    <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
                    <span>Gửi lại từ đầu</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </NeoCard>

      {/* Bước 4 & 5: Kết quả nhận diện độc lập, phân tích 4 tiêu chí & đối chiếu Skeleton DTW */}
      {evalPhase === 'success' && evaluation && (
        <>
          <PracticeResultsPanel
            evaluation={evaluation}
            onJumpToPeakPair={handleJumpToPeakPair}
            focusedGroupName={focusedGroupName}
            onSelectFocusGroup={setFocusedGroupName}
            onSaveCurrentEvaluation={
              !evaluation.persisted && clipSummary?.status === 'ok'
                ? () => runPracticePipeline({ reuseExistingClip: true, saveOptIn: true })
                : null
            }
            isSavingCurrent={isBusy && activeIntentSave}
          />

          <PracticeComparisonViewer
            evaluation={evaluation}
            userLocalVideoUrl={localClip?.url || null}
            initialUserArtifact={userClipArtifact}
            selectedPathIndex={selectedPathIndex}
            seekSeq={seekSeq}
            focusedGroupName={focusedGroupName}
            onSelectPathIndex={handleSelectPathIndex}
            onSelectFocusGroup={setFocusedGroupName}
            defaultShowSkeleton={showSkeleton}
            defaultMirrorPreview={mirrorPreview}
            apiBaseUrl={apiBaseUrl}
            fetchImpl={fetchImpl}
          />
        </>
      )}
    </div>
  );
}
