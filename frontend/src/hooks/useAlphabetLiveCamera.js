import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_FRAME_LIMITS,
  formatAlphabetSaveReasonVi,
  isAbortError,
  sendAlphabetFrame,
} from '../services/alphabetService';
import { generateCanonicalUuid } from '../services/historyService';
import { computeCaptureDimensions } from '../utils/handSkeletonUtils';

const INITIAL_SAVE_STATE = {
  status: 'idle', // idle | armed | saving | saved | already_saved | not_saved | error
  attemptId: null,
  label: null,
  confidence: null,
  savedAt: null,
  reason: null,
  code: null,
  message: null,
};

const BASE_LOOP_DELAY_MS = 80;
const BUSY_BASE_BACKOFF_MS = 400;
const TRANSIENT_BASE_BACKOFF_MS = 650;
const MAX_BACKOFF_MS = 4000;
const NO_VIDEO_FRAME_RETRY_MS = 180;

function mapCameraError(error) {
  const name = error?.name || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return {
      code: 'permission_denied',
      message:
        'Trình duyệt chưa được cấp quyền truy cập camera. Hãy cho phép quyền camera rồi bấm Bật camera lại.',
    };
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return {
      code: 'device_not_found',
      message: 'Không tìm thấy thiết bị camera nào trên máy.',
    };
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return {
      code: 'device_in_use',
      message: 'Camera đang được ứng dụng khác sử dụng hoặc không thể khởi chạy.',
    };
  }
  if (name === 'OverconstrainedError') {
    return {
      code: 'overconstrained',
      message: 'Thiết bị camera đang chọn hiện không khả dụng. Hãy chọn thiết bị khác và thử lại.',
    };
  }
  return {
    code: 'camera_error',
    message: error?.message || 'Không thể khởi động camera. Vui lòng kiểm tra thiết bị và thử lại.',
  };
}

function captureVideoFrameBlob(video, canvas, frameLimits) {
  return new Promise((resolve) => {
    if (!video || !canvas) {
      resolve({ error: 'no_video' });
      return;
    }

    const videoWidth = video.videoWidth || 0;
    const videoHeight = video.videoHeight || 0;
    if (videoWidth <= 0 || videoHeight <= 0 || video.readyState < 2) {
      resolve({ notReady: true });
      return;
    }

    const dims = computeCaptureDimensions(videoWidth, videoHeight, frameLimits);
    if (!dims) {
      resolve({ error: 'invalid_dimensions' });
      return;
    }

    if (canvas.width !== dims.width || canvas.height !== dims.height) {
      canvas.width = dims.width;
      canvas.height = dims.height;
    }

    const ctx = canvas.getContext ? canvas.getContext('2d') : null;
    if (!ctx) {
      resolve({ error: 'canvas_unavailable' });
      return;
    }

    // Luôn vẽ khung ảnh webcam gốc (không lật pixel, đặt lại ma trận đơn vị trước khi vẽ)
    if (typeof ctx.setTransform === 'function') {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    }
    if (typeof ctx.clearRect === 'function') {
      ctx.clearRect(0, 0, dims.width, dims.height);
    }
    ctx.drawImage(video, 0, 0, dims.width, dims.height);

    const supported = Array.isArray(frameLimits?.supported_media_types)
      ? frameLimits.supported_media_types
      : DEFAULT_FRAME_LIMITS.supported_media_types;
    const preferJpeg = supported.includes('image/jpeg');
    const mimeType = preferJpeg ? 'image/jpeg' : 'image/png';
    const maxBytes = Number.isFinite(frameLimits?.max_bytes)
      ? frameLimits.max_bytes
      : DEFAULT_FRAME_LIMITS.max_bytes;

    if (typeof canvas.toBlob !== 'function') {
      resolve({ error: 'to_blob_unavailable' });
      return;
    }

    canvas.toBlob(
      (blob) => {
        if (!blob || blob.size <= 0) {
          resolve({ error: 'empty_blob' });
          return;
        }
        if (blob.size > maxBytes && mimeType === 'image/jpeg') {
          // Giảm chất lượng nhẹ nếu ảnh JPEG vượt quá giới hạn max_bytes
          canvas.toBlob(
            (smallerBlob) => {
              if (!smallerBlob || smallerBlob.size <= 0 || smallerBlob.size > maxBytes) {
                resolve({ error: 'frame_too_large' });
                return;
              }
              resolve({ blob: smallerBlob, width: dims.width, height: dims.height });
            },
            'image/jpeg',
            0.55
          );
          return;
        }
        if (blob.size > maxBytes) {
          resolve({ error: 'frame_too_large' });
          return;
        }
        resolve({ blob, width: dims.width, height: dims.height });
      },
      mimeType,
      preferJpeg ? 0.8 : undefined
    );
  });
}

/**
 * Hook quản lý camera trực tiếp, danh sách thiết bị và vòng lặp gửi từng khung hình
 * tới POST /api/alphabet/frame theo đúng hợp đồng 1 request in-flight, không tạo queue,
 * tự dọn dẹp toàn bộ stream/timer/AbortController/canvas ẩn khi tắt/đổi thiết bị/rời trang.
 */
export function useAlphabetLiveCamera({
  frameLimits = DEFAULT_FRAME_LIMITS,
  detectorReady = true,
  sendFrameImpl = sendAlphabetFrame,
  baseLoopDelayMs = BASE_LOOP_DELAY_MS,
} = {}) {
  const [cameraState, setCameraState] = useState('idle'); // idle | requesting | active | error
  const [devices, setDevices] = useState([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [cameraError, setCameraError] = useState(null);
  const [frameError, setFrameError] = useState(null);
  const [isLoopPaused, setIsLoopPaused] = useState(false);
  const [isFrameInFlight, setIsFrameInFlight] = useState(false);
  const [latestFrame, setLatestFrame] = useState(null);
  const [videoDimensions, setVideoDimensions] = useState({ width: 0, height: 0 });
  const [saveState, setSaveState] = useState(INITIAL_SAVE_STATE);

  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const captureCanvasRef = useRef(null);
  const abortControllerRef = useRef(null);
  const loopTimerRef = useRef(null);
  // Cờ one-shot lưu đúng 1 khung hình kế tiếp (chứa { saveAttemptId }, bị xóa ngay trước khi gửi request)
  const pendingSaveRef = useRef(null);

  const sessionIdRef = useRef(0);
  const frameSeqRef = useRef(0);
  const inFlightRef = useRef(false);
  const activeRef = useRef(false);
  const consecutiveErrorCountRef = useRef(0);
  const frameLimitsRef = useRef(frameLimits || DEFAULT_FRAME_LIMITS);
  const sendFrameImplRef = useRef(sendFrameImpl);
  const detectorReadyRef = useRef(detectorReady);

  useEffect(() => {
    frameLimitsRef.current = frameLimits || DEFAULT_FRAME_LIMITS;
  }, [frameLimits]);

  useEffect(() => {
    sendFrameImplRef.current = sendFrameImpl;
  }, [sendFrameImpl]);

  useEffect(() => {
    detectorReadyRef.current = detectorReady;
  }, [detectorReady]);

  const clearScheduledTimer = useCallback(() => {
    if (loopTimerRef.current !== null) {
      clearTimeout(loopTimerRef.current);
      loopTimerRef.current = null;
    }
  }, []);

  const abortInFlightRequest = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    inFlightRef.current = false;
    setIsFrameInFlight(false);
  }, []);

  const clearCaptureCanvas = useCallback(() => {
    const canvas = captureCanvasRef.current;
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
      captureCanvasRef.current = null;
    }
  }, []);

  const releaseStreamTracks = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.onended = null;
        try {
          track.stop();
        } catch {
          // Bỏ qua nếu track đã dừng
        }
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== 'function') {
      setDevices([]);
      return [];
    }
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = list
        .filter((d) => d && d.kind === 'videoinput')
        .map((d, index) => ({
          deviceId: d.deviceId || '',
          label: d.label?.trim() || `Camera ${index + 1}`,
        }));
      setDevices(videoInputs);
      return videoInputs;
    } catch {
      return [];
    }
  }, []);

  const stopCamera = useCallback(
    ({ preserveCameraError = false } = {}) => {
      sessionIdRef.current += 1;
      activeRef.current = false;
      consecutiveErrorCountRef.current = 0;
      pendingSaveRef.current = null;
      clearScheduledTimer();
      abortInFlightRequest();
      releaseStreamTracks();
      clearCaptureCanvas();
      setLatestFrame(null);
      setFrameError(null);
      setIsLoopPaused(false);
      setSaveState(INITIAL_SAVE_STATE);
      setVideoDimensions({ width: 0, height: 0 });
      if (!preserveCameraError) {
        setCameraError(null);
        setCameraState('idle');
      }
    },
    [abortInFlightRequest, clearCaptureCanvas, clearScheduledTimer, releaseStreamTracks]
  );

  // Vòng lặp lập lịch tuần tự: chỉ chụp & gửi khung tiếp theo SAU KHI request hiện tại kết thúc
  const scheduleNextCapture = useCallback(
    (delayMs, sessionId) => {
      clearScheduledTimer();
      if (!activeRef.current || sessionId !== sessionIdRef.current) {
        return;
      }

      loopTimerRef.current = setTimeout(async () => {
        loopTimerRef.current = null;
        if (!activeRef.current || sessionId !== sessionIdRef.current) {
          return;
        }
        if (inFlightRef.current) {
          return;
        }

        const video = videoRef.current;
        if (!video) {
          scheduleNextCapture(NO_VIDEO_FRAME_RETRY_MS, sessionId);
          return;
        }

        if (!captureCanvasRef.current && typeof document !== 'undefined') {
          captureCanvasRef.current = document.createElement('canvas');
        }

        const limits = frameLimitsRef.current || DEFAULT_FRAME_LIMITS;
        const captured = await captureVideoFrameBlob(video, captureCanvasRef.current, limits);

        if (!activeRef.current || sessionId !== sessionIdRef.current) {
          return;
        }

        if (captured.notReady) {
          scheduleNextCapture(NO_VIDEO_FRAME_RETRY_MS, sessionId);
          return;
        }

        if (captured.error || !captured.blob) {
          if (pendingSaveRef.current) {
            pendingSaveRef.current = null;
            setSaveState({
              ...INITIAL_SAVE_STATE,
              status: 'error',
              code: captured.error || 'capture_failed',
              message:
                'Không thể chụp khung hình hợp lệ để lưu kết quả nhận diện. Cờ lưu đã được đặt lại.',
            });
          }
          setLatestFrame(null);
          setFrameError({
            code: captured.error || 'capture_failed',
            message:
              captured.error === 'frame_too_large'
                ? 'Khung hình camera vượt quá giới hạn dung lượng cho phép của backend.'
                : captured.error === 'invalid_dimensions'
                  ? 'Độ phân giải khung hình camera nằm ngoài phạm vi hỗ trợ của backend.'
                  : 'Không thể chụp khung hình hợp lệ từ luồng camera.',
          });
          consecutiveErrorCountRef.current += 1;
          const retryDelay = Math.min(
            MAX_BACKOFF_MS,
            TRANSIENT_BASE_BACKOFF_MS * Math.pow(2, Math.min(3, consecutiveErrorCountRef.current - 1))
          );
          scheduleNextCapture(retryDelay, sessionId);
          return;
        }

        frameSeqRef.current += 1;
        const frameId = `s${sessionId}:${frameSeqRef.current}`;
        const controller = new AbortController();
        abortControllerRef.current = controller;
        inFlightRef.current = true;
        setIsFrameInFlight(true);

        // Lấy và xóa cờ one-shot NGAY LẬP TỨC trước khi gửi request để mọi khung hình sau không bao giờ tự lưu
        const armedSave = pendingSaveRef.current;
        pendingSaveRef.current = null;
        if (armedSave) {
          setSaveState((prev) => ({
            ...INITIAL_SAVE_STATE,
            status: 'saving',
            message: 'Đang gửi và lưu kết quả của khung hình kế tiếp...',
            attemptId: prev.attemptId,
          }));
        }

        const timeoutMs = Number.isFinite(limits.timeout_seconds)
          ? Math.max(6000, Math.round((limits.timeout_seconds + 1.5) * 1000))
          : 7000;

        let nextDelay = baseLoopDelayMs;
        let shouldPause = false;

        try {
          const frameCallParams = {
            blob: captured.blob,
            frameId,
            inputMirrored: false,
            signal: controller.signal,
            timeoutMs,
          };
          if (armedSave?.saveAttemptId) {
            frameCallParams.saveAttemptId = armedSave.saveAttemptId;
          }
          const result = await sendFrameImplRef.current(frameCallParams);

          // Bỏ qua mọi kết quả cũ (stale) nếu session đổi, camera dừng hoặc lệch frame_id
          if (
            !activeRef.current ||
            sessionId !== sessionIdRef.current ||
            controller.signal.aborted ||
            (result?.frame_id && result.frame_id !== frameId)
          ) {
            return;
          }

          consecutiveErrorCountRef.current = 0;
          setFrameError(null);
          setIsLoopPaused(false);
          setLatestFrame(result);

          if (armedSave) {
            if (
              result.persisted === true &&
              (result.save_status === 'saved' || result.save_status === 'already_saved')
            ) {
              setSaveState({
                status: result.save_status,
                attemptId: result.attempt_id ?? null,
                label:
                  result.classification?.display_label || result.classification?.label || null,
                confidence:
                  typeof result.classification?.confidence === 'number' &&
                  Number.isFinite(result.classification.confidence)
                    ? result.classification.confidence
                    : null,
                savedAt: result.saved_at || null,
                reason: null,
                code: null,
                message:
                  result.save_status === 'already_saved'
                    ? 'Kết quả khung hình này đã được lưu trước đó (idempotent).'
                    : 'Đã lưu kết quả nhận diện chữ cái vào lịch sử SQLite.',
              });
            } else {
              const reason = result.save_reason || 'not_saved';
              setSaveState({
                ...INITIAL_SAVE_STATE,
                status: 'not_saved',
                reason,
                message: formatAlphabetSaveReasonVi(reason),
              });
            }
          }
        } catch (error) {
          if (
            !activeRef.current ||
            sessionId !== sessionIdRef.current ||
            controller.signal.aborted ||
            isAbortError(error)
          ) {
            return;
          }

          // Khi có lỗi pipeline, xóa overlay/output cũ để tránh giữ dự đoán stale
          setLatestFrame(null);
          const code = error?.code || 'frame_error';
          setFrameError({
            code,
            httpStatus: error?.httpStatus ?? null,
            message: error?.message || 'Lỗi khi gửi khung hình tới backend.',
          });

          if (armedSave) {
            // UUID đã bị xóa ở trên — không tái sử dụng cho bất kỳ khung hình nào khác
            setSaveState({
              ...INITIAL_SAVE_STATE,
              status: 'error',
              code,
              message:
                error?.message ||
                'Không thể lưu kết quả nhận diện do lỗi kết nối/backend. Bạn có thể bấm lưu lại cho khung hình mới.',
            });
          }

          if (code === 'detector_unavailable' || code === 'image_decoder_unavailable') {
            // Dừng vòng lặp tự động khi backend thiếu detector/decoder để không gửi 503 liên tục
            shouldPause = true;
            setIsLoopPaused(true);
          } else {
            consecutiveErrorCountRef.current += 1;
            const base = code === 'processor_busy' ? BUSY_BASE_BACKOFF_MS : TRANSIENT_BASE_BACKOFF_MS;
            nextDelay = Math.min(
              MAX_BACKOFF_MS,
              base * Math.pow(2, Math.min(3, consecutiveErrorCountRef.current - 1))
            );
          }
        } finally {
          if (abortControllerRef.current === controller) {
            abortControllerRef.current = null;
          }
          if (sessionId === sessionIdRef.current) {
            inFlightRef.current = false;
            setIsFrameInFlight(false);
            if (activeRef.current && !shouldPause) {
              scheduleNextCapture(nextDelay, sessionId);
            }
          }
        }
      }, delayMs);
    },
    [baseLoopDelayMs, clearScheduledTimer]
  );

  const startCamera = useCallback(
    async (overrideDeviceId = null) => {
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        stopCamera({ preserveCameraError: true });
        setCameraError({
          code: 'unsupported',
          message: 'Trình duyệt hoặc môi trường hiện tại không hỗ trợ truy cập webcam (getUserMedia).',
        });
        setCameraState('error');
        return;
      }

      const targetDeviceId =
        typeof overrideDeviceId === 'string' ? overrideDeviceId : selectedDeviceId;

      // Dọn session trước và tạo sessionId mới để hủy toàn bộ response cũ & reset cờ lưu one-shot
      sessionIdRef.current += 1;
      const mySession = sessionIdRef.current;
      activeRef.current = false;
      consecutiveErrorCountRef.current = 0;
      pendingSaveRef.current = null;
      clearScheduledTimer();
      abortInFlightRequest();
      releaseStreamTracks();
      setLatestFrame(null);
      setFrameError(null);
      setIsLoopPaused(false);
      setSaveState(INITIAL_SAVE_STATE);
      setCameraError(null);
      setCameraState('requesting');

      const videoConstraints = targetDeviceId
        ? {
            deviceId: { exact: targetDeviceId },
            width: { ideal: 640 },
            height: { ideal: 480 },
          }
        : {
            width: { ideal: 640 },
            height: { ideal: 480 },
          };

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false,
        });

        // Nếu người dùng tắt camera hoặc rời trang trong lúc đang chờ cấp quyền
        if (mySession !== sessionIdRef.current) {
          for (const track of stream.getTracks()) {
            try {
              track.stop();
            } catch {
              // Bỏ qua
            }
          }
          return;
        }

        streamRef.current = stream;
        activeRef.current = true;
        setCameraState('active');

        const activeTrack = stream.getVideoTracks()[0];
        if (activeTrack) {
          const settings = typeof activeTrack.getSettings === 'function' ? activeTrack.getSettings() : null;
          if (settings?.deviceId) {
            setSelectedDeviceId(settings.deviceId);
          }
          if (Number.isFinite(settings?.width) && Number.isFinite(settings?.height)) {
            setVideoDimensions({ width: settings.width, height: settings.height });
          }

          activeTrack.onended = () => {
            if (mySession !== sessionIdRef.current) {
              return;
            }
            stopCamera({ preserveCameraError: true });
            setCameraError({
              code: 'track_ended',
              message: 'Kết nối camera đã bị ngắt. Hãy kiểm tra thiết bị và bật lại camera.',
            });
            setCameraState('error');
          };
        }

        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          if (typeof video.play === 'function') {
            try {
              await video.play();
            } catch {
              // Một số môi trường jsdom/autoplay có thể từ chối promise play
            }
          }
        }

        await refreshDevices();

        if (mySession !== sessionIdRef.current || !activeRef.current) {
          return;
        }

        if (!detectorReadyRef.current) {
          setFrameError({
            code: 'detector_unavailable',
            message:
              'Bộ trích xuất MediaPipe Hand Landmarks trên backend hiện chưa sẵn sàng. Bạn vẫn xem được camera nhưng chưa thể vẽ Skeleton.',
          });
          setIsLoopPaused(true);
          return;
        }

        scheduleNextCapture(baseLoopDelayMs, mySession);
      } catch (error) {
        if (mySession !== sessionIdRef.current) {
          return;
        }
        releaseStreamTracks();
        const mapped = mapCameraError(error);
        setCameraError(mapped);
        setCameraState('error');
      }
    },
    [
      abortInFlightRequest,
      baseLoopDelayMs,
      clearScheduledTimer,
      refreshDevices,
      releaseStreamTracks,
      scheduleNextCapture,
      selectedDeviceId,
      stopCamera,
    ]
  );

  const selectDevice = useCallback(
    (nextDeviceId) => {
      setSelectedDeviceId(nextDeviceId);
      if (activeRef.current) {
        startCamera(nextDeviceId);
      }
    },
    [startCamera]
  );

  const retryFrameLoop = useCallback(() => {
    if (!activeRef.current) {
      return;
    }
    consecutiveErrorCountRef.current = 0;
    setFrameError(null);
    setIsLoopPaused(false);
    if (!inFlightRef.current) {
      scheduleNextCapture(0, sessionIdRef.current);
    }
  }, [scheduleNextCapture]);

  const requestOneShotSave = useCallback(() => {
    if (!activeRef.current || pendingSaveRef.current) {
      return null;
    }
    const saveAttemptId = generateCanonicalUuid();
    pendingSaveRef.current = { saveAttemptId };
    setSaveState({
      ...INITIAL_SAVE_STATE,
      status: 'armed',
      message: 'Đã đặt lệnh lưu cho đúng 1 khung hình kế tiếp...',
    });
    return saveAttemptId;
  }, []);

  const clearSaveState = useCallback(() => {
    pendingSaveRef.current = null;
    setSaveState(INITIAL_SAVE_STATE);
  }, []);

  const handleVideoMetadata = useCallback((event) => {
    const el = event?.currentTarget;
    if (el && el.videoWidth > 0 && el.videoHeight > 0) {
      setVideoDimensions({ width: el.videoWidth, height: el.videoHeight });
    }
  }, []);

  // Bảo đảm video element luôn gắn đúng MediaStream khi chuyển sang trạng thái active
  useEffect(() => {
    const video = videoRef.current;
    const stream = streamRef.current;
    if (cameraState === 'active' && video && stream && video.srcObject !== stream) {
      video.srcObject = stream;
      if (typeof video.play === 'function') {
        video.play().catch(() => {
          // Bỏ qua lỗi autoplay trong môi trường kiểm thử
        });
      }
    }
  }, [cameraState]);

  // Liệt kê thiết bị (không bật camera) và lắng nghe sự kiện cắm/rút thiết bị
  useEffect(() => {
    refreshDevices();

    const mediaDevices = navigator.mediaDevices;
    const handleDeviceChange = () => {
      refreshDevices();
    };
    if (mediaDevices && typeof mediaDevices.addEventListener === 'function') {
      mediaDevices.addEventListener('devicechange', handleDeviceChange);
    }

    return () => {
      if (mediaDevices && typeof mediaDevices.removeEventListener === 'function') {
        mediaDevices.removeEventListener('devicechange', handleDeviceChange);
      }
      stopCamera();
    };
  }, [refreshDevices, stopCamera]);

  return {
    videoRef,
    cameraState,
    devices,
    selectedDeviceId,
    cameraError,
    frameError,
    isLoopPaused,
    isFrameInFlight,
    latestFrame,
    videoDimensions,
    saveState,
    startCamera,
    stopCamera,
    selectDevice,
    retryFrameLoop,
    refreshDevices,
    requestOneShotSave,
    clearSaveState,
    handleVideoMetadata,
  };
}
