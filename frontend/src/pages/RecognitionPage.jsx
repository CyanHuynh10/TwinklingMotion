import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useInRouterContext } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Camera,
  CameraOff,
  CheckCircle2,
  Eye,
  EyeOff,
  FlipHorizontal2,
  Hand,
  Info,
  Loader2,
  RefreshCw,
  Save,
} from 'lucide-react';
import { AlphabetGuidePanel } from '../components/AlphabetGuidePanel';
import { NeoCard } from '../components/NeoCard';
import { StatusBadge } from '../components/StatusBadge';
import { useAlphabetLiveCamera } from '../hooks/useAlphabetLiveCamera';
import {
  DEFAULT_FRAME_LIMITS,
  DEFAULT_UNKNOWN_DISPLAY_LABEL,
  fetchAlphabetConfig,
  fetchAlphabetGuide,
  fetchAlphabetGuidesOverview,
  isAbortError,
  resolveAlphabetOutput,
} from '../services/alphabetService';
import { formatUtcTimestampVi } from '../services/historyService';
import { fetchAppSettings } from '../services/settingsService';
import { drawLiveHandsSkeleton } from '../utils/handSkeletonUtils';
import '../styles/alphabet-recognition.css';
import '../styles/history-settings.css';

export function RecognitionPage() {
  const inRouter = useInRouterContext();
  const [config, setConfig] = useState(null);
  const [guidesOverview, setGuidesOverview] = useState(null);
  const [configLoading, setConfigLoading] = useState(true);
  const [configError, setConfigError] = useState(null);

  // Lật gương ảnh xem trước mặc định OFF; áp dụng 1 phép biến đổi đồng nhất cho cả video và canvas
  const [mirrorPreview, setMirrorPreview] = useState(false);
  const [showSkeleton, setShowSkeleton] = useState(true);
  const [settingsError, setSettingsError] = useState(null);

  // Trạng thái tra cứu mẫu hướng dẫn (độc lập với kết quả dự đoán)
  const [selectedLetter, setSelectedLetter] = useState(null);
  const [guideDetail, setGuideDetail] = useState(null);
  const [guideLoading, setGuideLoading] = useState(false);
  const [guideError, setGuideError] = useState(null);

  const stageRef = useRef(null);
  const overlayCanvasRef = useRef(null);
  const configAbortRef = useRef(null);
  const settingsAbortRef = useRef(null);
  const settingsSeqRef = useRef(0);
  const userToggledDisplayRef = useRef({ show_skeleton: false, mirror_preview: false });
  const guideAbortRef = useRef(null);
  const guideRequestSeqRef = useRef(0);

  const loadConfigAndGuides = useCallback(async () => {
    if (configAbortRef.current) {
      configAbortRef.current.abort();
    }
    const controller = new AbortController();
    configAbortRef.current = controller;

    setConfigLoading(true);
    setConfigError(null);

    try {
      const [configData, overviewData] = await Promise.all([
        fetchAlphabetConfig({ signal: controller.signal }),
        fetchAlphabetGuidesOverview({ signal: controller.signal }).catch((err) => {
          if (isAbortError(err)) {
            throw err;
          }
          return null;
        }),
      ]);

      if (controller.signal.aborted) {
        return;
      }

      setConfig(configData);
      setGuidesOverview(overviewData);
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) {
        return;
      }
      setConfigError(error);
    } finally {
      if (configAbortRef.current === controller) {
        configAbortRef.current = null;
        setConfigLoading(false);
      }
    }
  }, []);

  const loadSettings = useCallback(async ({ forceApply = false } = {}) => {
    if (settingsAbortRef.current) {
      settingsAbortRef.current.abort();
      settingsAbortRef.current = null;
    }
    const seq = settingsSeqRef.current + 1;
    settingsSeqRef.current = seq;
    const controller = new AbortController();
    settingsAbortRef.current = controller;

    try {
      const data = await fetchAppSettings({ signal: controller.signal });
      if (settingsSeqRef.current !== seq) {
        return;
      }
      setSettingsError(null);
      if (forceApply || !userToggledDisplayRef.current.show_skeleton) {
        setShowSkeleton(data.recognition.show_skeleton);
      }
      if (forceApply || !userToggledDisplayRef.current.mirror_preview) {
        setMirrorPreview(data.recognition.mirror_preview);
      }
    } catch (error) {
      if (isAbortError(error) || settingsSeqRef.current !== seq) {
        return;
      }
      // Fallback an toàn về defaults (Skeleton ON, mirror OFF), không tự bật webcam hay ghi DB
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
  }, []);

  useEffect(() => {
    loadConfigAndGuides();
    loadSettings();
    return () => {
      settingsSeqRef.current += 1;
      if (configAbortRef.current) {
        configAbortRef.current.abort();
        configAbortRef.current = null;
      }
      if (settingsAbortRef.current) {
        settingsAbortRef.current.abort();
        settingsAbortRef.current = null;
      }
      if (guideAbortRef.current) {
        guideAbortRef.current.abort();
        guideAbortRef.current = null;
      }
    };
  }, [loadConfigAndGuides, loadSettings]);

  const detectorReady = config ? config.detector?.status === 'ready' : true;
  const frameLimits = config?.frame_limits || DEFAULT_FRAME_LIMITS;

  const camera = useAlphabetLiveCamera({
    frameLimits,
    detectorReady,
  });

  // Chọn chữ cái để mở mẫu hướng dẫn (hủy request cũ & bỏ qua phản hồi stale khi bấm nhanh)
  const handleSelectLetter = useCallback(async (letter) => {
    guideRequestSeqRef.current += 1;
    const seq = guideRequestSeqRef.current;

    if (guideAbortRef.current) {
      guideAbortRef.current.abort();
    }
    const controller = new AbortController();
    guideAbortRef.current = controller;

    setSelectedLetter(letter);
    setGuideLoading(true);
    setGuideError(null);
    setGuideDetail(null);

    try {
      const detail = await fetchAlphabetGuide(letter, {
        signal: controller.signal,
      });

      if (seq !== guideRequestSeqRef.current || controller.signal.aborted) {
        return;
      }

      setGuideDetail(detail);
    } catch (error) {
      if (seq !== guideRequestSeqRef.current || controller.signal.aborted || isAbortError(error)) {
        return;
      }
      setGuideError(error);
    } finally {
      if (seq === guideRequestSeqRef.current) {
        if (guideAbortRef.current === controller) {
          guideAbortRef.current = null;
        }
        setGuideLoading(false);
      }
    }
  }, []);

  // Vẽ khung Skeleton bàn tay khớp chính xác vùng hiển thị thực tế của <video> (letterbox, resize, DPR)
  const renderLiveOverlay = useCallback(() => {
    const canvas = overlayCanvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) {
      return;
    }

    const rect = stage.getBoundingClientRect();
    const cssWidth = Math.max(0, stage.clientWidth || rect.width);
    const cssHeight = Math.max(0, stage.clientHeight || rect.height);
    if (cssWidth <= 0 || cssHeight <= 0) {
      return;
    }

    const dpr = Math.max(1, globalThis.devicePixelRatio || 1);

    const targetW = Math.round(cssWidth * dpr);
    const targetH = Math.round(cssHeight * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext ? canvas.getContext('2d') : null;
    if (!ctx) {
      return;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const hands =
      camera.cameraState === 'active' && Array.isArray(camera.latestFrame?.detector?.hands)
        ? camera.latestFrame.detector.hands
        : [];

    const sourceWidth =
      camera.latestFrame?.image?.width || camera.videoDimensions.width || 0;
    const sourceHeight =
      camera.latestFrame?.image?.height || camera.videoDimensions.height || 0;

    // Phép lật gương đã được áp dụng 1 lần duy nhất ở .alphabet-live-viewport (chứa cả video và canvas),
    // nên ở đây luôn giữ mirrorHorizontal: false để không bao giờ lật hai lần.
    drawLiveHandsSkeleton(ctx, hands, {
      containerWidth: cssWidth,
      containerHeight: cssHeight,
      sourceWidth,
      sourceHeight,
      mirrorHorizontal: false,
      visible: showSkeleton && camera.cameraState === 'active',
    });
  }, [camera.cameraState, camera.latestFrame, camera.videoDimensions, showSkeleton]);

  useEffect(() => {
    renderLiveOverlay();

    let resizeObserver = null;
    if (typeof ResizeObserver === 'function' && stageRef.current) {
      resizeObserver = new ResizeObserver(() => {
        renderLiveOverlay();
      });
      resizeObserver.observe(stageRef.current);
    }

    window.addEventListener('resize', renderLiveOverlay);
    return () => {
      if (resizeObserver) {
        resizeObserver.disconnect();
      }
      window.removeEventListener('resize', renderLiveOverlay);
    };
  }, [renderLiveOverlay]);

  const unknownLabel = config?.unknown_display_label || DEFAULT_UNKNOWN_DISPLAY_LABEL;
  const targetLetters = Array.isArray(config?.target_letters) ? config.target_letters : [];

  const liveOutput =
    camera.cameraState === 'active' && camera.latestFrame
      ? resolveAlphabetOutput(camera.latestFrame.classification, unknownLabel)
      : resolveAlphabetOutput(null, unknownLabel);

  const modelUnavailable =
    config?.model?.available === false ||
    config?.model?.status === 'unavailable' ||
    camera.latestFrame?.classification?.status === 'model_unavailable';

  const historySaveConfig = config?.history_save || null;
  const historySaveAvailable = historySaveConfig?.available === true && !modelUnavailable;
  const isSaveBusy =
    camera.saveState.status === 'armed' || camera.saveState.status === 'saving';
  const canTriggerSave =
    historySaveAvailable && camera.cameraState === 'active' && !isSaveBusy;
  const savedHistoryHref = camera.saveState.attemptId
    ? `/history?attempt=${camera.saveState.attemptId}`
    : '/history';

  const detectorStatus = config?.detector?.status || (configLoading ? 'loading' : 'unknown');
  const handCount =
    camera.cameraState === 'active' && Number.isFinite(camera.latestFrame?.detector?.hand_count)
      ? camera.latestFrame.detector.hand_count
      : 0;
  const totalLandmarks =
    camera.cameraState === 'active' && Array.isArray(camera.latestFrame?.detector?.hands)
      ? camera.latestFrame.detector.hands.reduce(
          (acc, hand) => acc + (Array.isArray(hand?.landmarks) ? hand.landmarks.length : 0),
          0
        )
      : 0;

  const cameraBadge =
    camera.cameraState === 'active'
      ? { variant: 'ok', label: 'Camera đang bật' }
      : camera.cameraState === 'requesting'
        ? { variant: 'loading', label: 'Đang mở camera…' }
        : camera.cameraState === 'error'
          ? { variant: 'unreachable', label: 'Lỗi camera' }
          : { variant: 'neutral', label: 'Camera đang tắt' };

  const detectorBadge =
    detectorStatus === 'ready'
      ? { variant: 'ok', label: 'MediaPipe sẵn sàng' }
      : detectorStatus === 'unavailable'
        ? { variant: 'unreachable', label: 'Thiếu detector' }
        : { variant: 'loading', label: 'Đang kiểm tra…' };

  return (
    <div className="page-stack">
      <section className="page-hero" aria-labelledby="recognition-hero-title">
        <span className="page-hero-eyebrow">NHẬN DIỆN BẢNG CHỮ CÁI VSL · CAMERA TRỰC TIẾP</span>
        <h2 id="recognition-hero-title" className="page-hero-title">
          Nhận diện bảng chữ cái
        </h2>
        <p className="page-hero-desc">
          Hiển thị khung Skeleton bàn tay trực tiếp qua webcam, cập nhật chữ cái nhận diện bên dưới
          camera và tra cứu mẫu hướng dẫn 23 chữ cái mục tiêu.
        </p>
      </section>

      {configError && (
        <div className="alphabet-alert alphabet-alert--error" role="alert">
          <div className="alphabet-alert-content">
            <AlertTriangle size={20} strokeWidth={2.5} aria-hidden="true" />
            <div>
              <p className="alphabet-alert-title">Không tải được cấu hình GET /api/alphabet/config</p>
              <p className="alphabet-alert-desc">{configError.message}</p>
            </div>
          </div>
          <button
            type="button"
            className="neo-btn neo-btn--secondary neo-btn--sm"
            onClick={loadConfigAndGuides}
          >
            <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
            <span>Thử lại</span>
          </button>
        </div>
      )}

      {settingsError && (
        <div className="settings-inline-warn" role="alert" data-testid="recognition-settings-error">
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

      <div className="alphabet-workspace">
        {/* Cột trái: Camera trực tiếp + Skeleton + Output chữ cái ngay bên dưới */}
        <div className="alphabet-primary-col">
          <NeoCard
            title="Camera trực tiếp & Skeleton bàn tay"
            icon={Camera}
            accent="yellow"
            action={
              <div className="alphabet-camera-actions">
                <StatusBadge variant={detectorBadge.variant} label={detectorBadge.label} />
                <StatusBadge variant={cameraBadge.variant} label={cameraBadge.label} />
              </div>
            }
          >
            <div className="alphabet-toolbar">
              <div className="alphabet-device-field">
                <label className="alphabet-field-label" htmlFor="alphabet-camera-device">
                  Thiết bị camera
                </label>
                <select
                  id="alphabet-camera-device"
                  className="alphabet-device-select"
                  value={camera.selectedDeviceId}
                  onChange={(event) => camera.selectDevice(event.target.value)}
                  disabled={camera.cameraState === 'requesting'}
                  aria-label="Chọn thiết bị camera"
                >
                  <option value="">Mặc định hệ thống</option>
                  {camera.devices.map((device, index) => (
                    <option key={device.deviceId || `cam-${index}`} value={device.deviceId}>
                      {device.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="alphabet-camera-actions">
                {camera.cameraState === 'active' || camera.cameraState === 'requesting' ? (
                  <button
                    type="button"
                    className="neo-btn neo-btn--secondary"
                    onClick={() => camera.stopCamera()}
                  >
                    <CameraOff size={16} strokeWidth={2.5} aria-hidden="true" />
                    <span>Tắt camera</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="neo-btn"
                    onClick={() => camera.startCamera()}
                  >
                    <Camera size={16} strokeWidth={2.5} aria-hidden="true" />
                    <span>Bật camera</span>
                  </button>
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
                >
                  {showSkeleton ? (
                    <Eye size={15} strokeWidth={2.5} aria-hidden="true" />
                  ) : (
                    <EyeOff size={15} strokeWidth={2.5} aria-hidden="true" />
                  )}
                  <span>{showSkeleton ? 'Skeleton: Hiện' : 'Skeleton: Ẩn'}</span>
                </button>
              </div>
            </div>

            <div className="alphabet-live-stage" ref={stageRef}>
              <div
                className={`alphabet-live-viewport ${mirrorPreview ? 'is-mirrored' : ''}`.trim()}
                data-testid="alphabet-live-viewport"
                data-mirrored={mirrorPreview ? 'true' : 'false'}
              >
                <video
                  ref={camera.videoRef}
                  className={`alphabet-live-video ${
                    camera.cameraState !== 'active' ? 'is-hidden' : ''
                  }`.trim()}
                  autoPlay
                  playsInline
                  muted
                  onLoadedMetadata={camera.handleVideoMetadata}
                  aria-label="Khung hình webcam trực tiếp"
                />
                <canvas
                  ref={overlayCanvasRef}
                  className="alphabet-skeleton-canvas"
                  data-testid="alphabet-skeleton-canvas"
                  data-overlay-visible={showSkeleton ? 'true' : 'false'}
                  data-mirrored={mirrorPreview ? 'true' : 'false'}
                  aria-hidden="true"
                />
              </div>

              {camera.cameraState !== 'active' && (
                <div className="alphabet-stage-placeholder">
                  <span className="alphabet-stage-placeholder-icon" aria-hidden="true">
                    <Camera size={24} strokeWidth={2.5} />
                  </span>
                  <p className="alphabet-stage-placeholder-title">
                    {camera.cameraState === 'requesting'
                      ? 'Đang yêu cầu quyền truy cập camera…'
                      : 'Camera đang tắt'}
                  </p>
                  <p className="alphabet-stage-placeholder-desc">
                    Bấm nút Bật camera để cấp quyền và bắt đầu trích xuất Skeleton bàn tay trực
                    tiếp.
                  </p>
                </div>
              )}

              {camera.cameraState === 'active' && (
                <div className="alphabet-stage-pill" role="status" aria-live="polite">
                  <span className="alphabet-live-dot" aria-hidden="true" />
                  <span>
                    {handCount > 0
                      ? `${handCount} bàn tay · ${totalLandmarks} mốc`
                      : 'Chưa phát hiện bàn tay'}
                  </span>
                </div>
              )}
            </div>

            <div className="alphabet-camera-footer">
              <div className="alphabet-legend" aria-label="Chú thích màu Skeleton bàn tay">
                <span className="alphabet-legend-chip">
                  <span className="alphabet-legend-dot alphabet-legend-dot--left" aria-hidden="true" />
                  Tay trái
                </span>
                <span className="alphabet-legend-chip">
                  <span className="alphabet-legend-dot alphabet-legend-dot--right" aria-hidden="true" />
                  Tay phải
                </span>
              </div>

              <span className="alphabet-mirror-note" data-testid="alphabet-mirror-note">
                {mirrorPreview
                  ? 'Lật gương chỉ áp dụng đồng bộ cho khung xem & Skeleton; pixel gửi backend giữ nguyên gốc.'
                  : 'Khung xem đang giữ nguyên chiều nguồn webcam (không lật gương).'}
              </span>
            </div>

            {camera.cameraError && (
              <div className="alphabet-alert alphabet-alert--error" role="alert">
                <div className="alphabet-alert-content">
                  <AlertTriangle size={18} strokeWidth={2.5} aria-hidden="true" />
                  <div>
                    <p className="alphabet-alert-title">Không thể sử dụng camera</p>
                    <p className="alphabet-alert-desc">{camera.cameraError.message}</p>
                  </div>
                </div>
                <button
                  type="button"
                  className="neo-btn neo-btn--secondary neo-btn--sm"
                  onClick={() => camera.startCamera()}
                >
                  <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
                  <span>Thử bật lại</span>
                </button>
              </div>
            )}

            {camera.frameError && (
              <div
                className={`alphabet-alert ${
                  camera.frameError.code === 'processor_busy'
                    ? 'alphabet-alert--warn'
                    : 'alphabet-alert--error'
                }`}
                role="alert"
              >
                <div className="alphabet-alert-content">
                  <AlertTriangle size={18} strokeWidth={2.5} aria-hidden="true" />
                  <div>
                    <p className="alphabet-alert-title">
                      {camera.isLoopPaused
                        ? 'Tạm dừng gửi khung hình tới backend'
                        : 'Cảnh báo luồng xử lý khung hình'}
                    </p>
                    <p className="alphabet-alert-desc">{camera.frameError.message}</p>
                  </div>
                </div>
                {camera.cameraState === 'active' && (
                  <button
                    type="button"
                    className="neo-btn neo-btn--secondary neo-btn--sm"
                    onClick={camera.retryFrameLoop}
                  >
                    <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
                    <span>Thử lại</span>
                  </button>
                )}
              </div>
            )}
          </NeoCard>

          {/* Khung Output chữ cái đặt trực tiếp bên dưới camera */}
          <NeoCard
            title="Kết quả chữ cái"
            icon={Hand}
            accent="lavender"
            action={
              <StatusBadge
                variant={
                  liveOutput.isRecognized
                    ? 'ok'
                    : modelUnavailable
                      ? 'degraded'
                      : 'neutral'
                }
                label={
                  liveOutput.isRecognized
                    ? 'Đã nhận diện'
                    : modelUnavailable
                      ? 'Chưa có model phân loại'
                      : 'Chờ tín hiệu tay'
                }
              />
            }
          >
            <div className="alphabet-output-box" aria-live="polite">
              <div
                className={`alphabet-output-main ${liveOutput.isRecognized ? 'is-recognized' : ''}`.trim()}
              >
                <div>
                  <span className="alphabet-output-label">Chữ cái nhận diện</span>
                  <p className="alphabet-output-value" data-testid="alphabet-output-value">
                    {liveOutput.displayLabel}
                  </p>
                </div>

                <div className="alphabet-output-badges">
                  {liveOutput.isRecognized && liveOutput.confidence !== null && (
                    <StatusBadge
                      variant="ok"
                      label={`Độ tin cậy: ${Math.round(liveOutput.confidence * 100)}%`}
                    />
                  )}
                  {camera.cameraState === 'active' && (
                    <StatusBadge
                      variant={handCount > 0 ? 'ok' : 'neutral'}
                      label={handCount > 0 ? `${handCount} bàn tay` : 'Không phát hiện tay'}
                    />
                  )}
                </div>
              </div>

              {modelUnavailable && (
                <p className="alphabet-model-notice" data-testid="alphabet-model-unavailable-note">
                  Chưa có model phân loại chữ cái được bàn giao; hệ thống chỉ trích xuất Skeleton
                  bàn tay thật và giữ kết quả {unknownLabel}.
                </p>
              )}

              {/* Lưu kết quả nhận diện một lần (one-shot next frame) theo config.history_save.available */}
              <div className="alphabet-save-bar" data-testid="recognition-save-section">
                <div className="alphabet-save-row">
                  <div style={{ fontSize: '0.84rem', fontWeight: 700, color: 'var(--tm-ink-muted)' }}>
                    {!historySaveAvailable ? (
                      <span data-testid="recognition-save-unavailable-note">
                        {historySaveConfig?.notice ||
                          'Chức năng lưu lịch sử nhận diện chữ cái hiện tạm khóa vì chưa có model phân loại Alphabet thật được bàn giao.'}
                      </span>
                    ) : camera.cameraState !== 'active' ? (
                      <span>
                        Bật camera trực tiếp để lưu chủ động kết quả nhận diện của đúng 1 khung
                        hình kế tiếp (không lưu ảnh/video/Landmarks thô).
                      </span>
                    ) : (
                      <span>
                        Bấm lưu để ghi nhận đúng 1 khung hình kế tiếp có dự đoán hợp lệ từ model
                        thật (không tự lưu liên tục, không lưu ảnh/Landmarks).
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    className="neo-btn neo-btn--sm"
                    disabled={!canTriggerSave}
                    onClick={() => camera.requestOneShotSave()}
                    data-testid="recognition-save-btn"
                  >
                    {isSaveBusy ? (
                      <>
                        <Loader2 size={14} strokeWidth={2.5} className="spin-icon" aria-hidden="true" />
                        <span>
                          {camera.saveState.status === 'saving'
                            ? 'Đang lưu khung hình...'
                            : 'Đang chờ khung kế tiếp...'}
                        </span>
                      </>
                    ) : (
                      <>
                        <Save size={14} strokeWidth={2.5} aria-hidden="true" />
                        <span>Lưu kết quả nhận diện</span>
                      </>
                    )}
                  </button>
                </div>

                {(camera.saveState.status === 'saved' ||
                  camera.saveState.status === 'already_saved') && (
                  <div
                    className="save-status-banner save-status-banner--saved"
                    style={{ marginTop: 0 }}
                    role="status"
                    aria-live="polite"
                    data-testid="recognition-save-success"
                  >
                    <div className="save-status-copy">
                      <div className="save-status-title">
                        <CheckCircle2 size={16} strokeWidth={2.5} aria-hidden="true" />
                        <span>
                          {camera.saveState.status === 'already_saved'
                            ? `Kết quả đã được lưu trước đó (#${camera.saveState.attemptId ?? '—'})`
                            : `Đã lưu kết quả chữ "${camera.saveState.label || '—'}" vào lịch sử (#${camera.saveState.attemptId ?? '—'})`}
                        </span>
                      </div>
                      <p className="save-status-desc">
                        {camera.saveState.savedAt
                          ? `Lưu lúc ${formatUtcTimestampVi(camera.saveState.savedAt)} · `
                          : ''}
                        Không lưu ảnh webcam hay Landmarks thô. Các khung hình tiếp theo không tự
                        lưu.
                      </p>
                    </div>
                    {camera.saveState.attemptId &&
                      (inRouter ? (
                        <Link
                          to={savedHistoryHref}
                          className="neo-btn neo-btn--sm"
                          data-testid="recognition-view-saved-history-link"
                        >
                          <span>Xem lịch sử</span>
                          <ArrowRight size={14} strokeWidth={2.5} aria-hidden="true" />
                        </Link>
                      ) : (
                        <a
                          href={savedHistoryHref}
                          className="neo-btn neo-btn--sm"
                          data-testid="recognition-view-saved-history-link"
                        >
                          <span>Xem lịch sử</span>
                          <ArrowRight size={14} strokeWidth={2.5} aria-hidden="true" />
                        </a>
                      ))}
                  </div>
                )}

                {camera.saveState.status === 'not_saved' && (
                  <div
                    className="save-status-banner save-status-banner--warn"
                    style={{ marginTop: 0 }}
                    role="status"
                    aria-live="polite"
                    data-testid="recognition-save-not-saved"
                  >
                    <div className="save-status-copy">
                      <div className="save-status-title">
                        <Info size={16} strokeWidth={2.5} aria-hidden="true" />
                        <span>Không lưu bản ghi ({camera.saveState.reason || 'not_saved'})</span>
                      </div>
                      <p className="save-status-desc">{camera.saveState.message}</p>
                    </div>
                  </div>
                )}

                {camera.saveState.status === 'error' && (
                  <div
                    className="save-status-banner save-status-banner--error"
                    style={{ marginTop: 0 }}
                    role="alert"
                    data-testid="recognition-save-error"
                  >
                    <div className="save-status-copy">
                      <div className="save-status-title">
                        <AlertTriangle size={16} strokeWidth={2.5} aria-hidden="true" />
                        <span>Lưu kết quả nhận diện thất bại</span>
                      </div>
                      <p className="save-status-desc">{camera.saveState.message}</p>
                    </div>
                    {canTriggerSave && (
                      <button
                        type="button"
                        className="neo-btn neo-btn--sm neo-btn--secondary"
                        onClick={() => camera.requestOneShotSave()}
                        data-testid="recognition-retry-save-btn"
                      >
                        <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
                        <span>Thử lưu khung kế tiếp</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          </NeoCard>
        </div>

        {/* Cột phải: Lưới 23 chữ cái mục tiêu và khung mẫu hướng dẫn Skeleton */}
        <NeoCard
          title="Mẫu hướng dẫn 23 chữ cái"
          icon={BookOpen}
          accent="cyan"
        >
          <AlphabetGuidePanel
            targetLetters={targetLetters}
            configLoading={configLoading}
            guidesOverview={guidesOverview}
            selectedLetter={selectedLetter}
            guideDetail={guideDetail}
            guideLoading={guideLoading}
            guideError={guideError}
            onSelectLetter={handleSelectLetter}
            onRetryGuide={handleSelectLetter}
          />
        </NeoCard>
      </div>
    </div>
  );
}
