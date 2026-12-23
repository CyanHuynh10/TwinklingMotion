import { useCallback, useEffect, useRef, useState } from 'react';
import { CLIP_LIMITS } from '../services/recognitionService';

const PREFERRED_RECORDING_MIMES = [
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
  'video/mp4;codecs=avc1',
  'video/mp4',
];

export function selectSupportedRecordingMime(mediaRecorderClass = globalThis.MediaRecorder) {
  if (!mediaRecorderClass) {
    return null;
  }
  if (typeof mediaRecorderClass.isTypeSupported !== 'function') {
    return 'video/webm';
  }
  for (const mime of PREFERRED_RECORDING_MIMES) {
    try {
      if (mediaRecorderClass.isTypeSupported(mime)) {
        return mime;
      }
    } catch {
      // Bỏ qua MIME gây lỗi kiểm tra trên trình duyệt cụ thể
    }
  }
  return null;
}

export function mapCameraErrorToVietnamese(error) {
  const name = error?.name || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return 'Quyền truy cập camera đã bị từ chối. Hãy cấp quyền camera trong trình duyệt hoặc chuyển sang chế độ tải tệp video.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'Không tìm thấy thiết bị webcam khả dụng trên máy. Bạn có thể chuyển sang tải tệp MP4/WebM.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Không thể mở camera vì thiết bị đang được ứng dụng khác sử dụng hoặc gặp lỗi phần cứng.';
  }
  if (name === 'OverconstrainedError') {
    return 'Camera không đáp ứng cấu hình video yêu cầu. Vui lòng thử lại hoặc dùng tệp video tải lên.';
  }
  return 'Không thể khởi động camera trên trình duyệt này. Vui lòng kiểm tra thiết bị hoặc chuyển sang tải tệp.';
}

/**
 * Hook quản lý webcam preview và ghi một clip chủ động bằng MediaRecorder.
 * - Chỉ xin quyền camera khi người dùng nhấn bật camera (audio: false).
 * - Tự dừng trước giới hạn 12 giây của backend.
 * - Giải phóng toàn bộ MediaStream tracks, MediaRecorder và timer khi dừng, đổi nguồn hoặc unmount.
 */
export function useWebcamRecorder({
  maxDurationSeconds = CLIP_LIMITS.safeWebcamRecordSeconds,
  maxBytes = CLIP_LIMITS.maxBytes,
  onClipReady,
} = {}) {
  const [cameraState, setCameraState] = useState('idle'); // idle | requesting | ready | recording | error
  const [errorMessage, setErrorMessage] = useState(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [selectedMimeType, setSelectedMimeType] = useState(null);
  const [autoStoppedNotice, setAutoStoppedNotice] = useState(false);

  const streamRef = useRef(null);
  const recorderRef = useRef(null);
  const chunksRef = useRef([]);
  const cancelNextStopRef = useRef(false);
  const timerIntervalRef = useRef(null);
  const autoStopTimeoutRef = useRef(null);
  const recordStartTimeRef = useRef(0);
  const previewVideoElRef = useRef(null);
  const onClipReadyRef = useRef(onClipReady);
  const isMountedRef = useRef(true);

  useEffect(() => {
    onClipReadyRef.current = onClipReady;
  }, [onClipReady]);

  const clearTimers = useCallback(() => {
    if (timerIntervalRef.current !== null) {
      clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }
    if (autoStopTimeoutRef.current !== null) {
      clearTimeout(autoStopTimeoutRef.current);
      autoStopTimeoutRef.current = null;
    }
  }, []);

  const stopStreamTracks = useCallback(() => {
    const stream = streamRef.current;
    streamRef.current = null;
    if (stream && typeof stream.getTracks === 'function') {
      stream.getTracks().forEach((track) => {
        try {
          track.onended = null;
          track.stop();
        } catch {
          // Bỏ qua lỗi khi track đã dừng sẵn
        }
      });
    }
    if (previewVideoElRef.current) {
      try {
        previewVideoElRef.current.srcObject = null;
      } catch {
        // Bỏ qua trên môi trường kiểm thử
      }
    }
  }, []);

  const stopCamera = useCallback(() => {
    clearTimers();
    cancelNextStopRef.current = true;

    const recorder = recorderRef.current;
    recorderRef.current = null;
    if (recorder && recorder.state && recorder.state !== 'inactive') {
      try {
        recorder.ondataavailable = null;
        recorder.onerror = null;
        recorder.onstop = null;
        recorder.stop();
      } catch {
        // Bỏ qua nếu recorder đã dừng
      }
    }

    chunksRef.current = [];
    stopStreamTracks();

    if (isMountedRef.current) {
      setCameraState('idle');
      setElapsedMs(0);
      setErrorMessage(null);
      setAutoStoppedNotice(false);
    }
  }, [clearTimers, stopStreamTracks]);

  const bindPreviewVideo = useCallback((videoElement) => {
    previewVideoElRef.current = videoElement;
    if (videoElement && streamRef.current && videoElement.srcObject !== streamRef.current) {
      videoElement.srcObject = streamRef.current;
    }
  }, []);

  const startCamera = useCallback(async () => {
    setErrorMessage(null);
    setAutoStoppedNotice(false);

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      setCameraState('error');
      setErrorMessage(
        'Trình duyệt hiện tại không hỗ trợ truy cập webcam (MediaDevices.getUserMedia). Hãy chuyển sang tải tệp video.'
      );
      return false;
    }

    const mime = selectSupportedRecordingMime(globalThis.MediaRecorder);
    if (!globalThis.MediaRecorder || !mime) {
      setCameraState('error');
      setErrorMessage(
        'Trình duyệt không hỗ trợ ghi video định dạng WebM hoặc MP4 qua MediaRecorder. Vui lòng chuyển sang tải tệp video.'
      );
      return false;
    }

    stopCamera();
    setCameraState('requesting');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 1280, max: CLIP_LIMITS.maxDimension },
          height: { ideal: 720, max: CLIP_LIMITS.maxDimension },
          frameRate: { ideal: 30, max: CLIP_LIMITS.maxFps },
        },
        audio: false,
      });

      if (!isMountedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return false;
      }

      streamRef.current = stream;
      setSelectedMimeType(mime);

      const tracks = typeof stream.getVideoTracks === 'function' ? stream.getVideoTracks() : [];
      tracks.forEach((track) => {
        track.onended = () => {
          if (!isMountedRef.current) {
            return;
          }
          clearTimers();
          recorderRef.current = null;
          streamRef.current = null;
          setCameraState('error');
          setErrorMessage('Kết nối camera đã bị ngắt đột ngột. Vui lòng bật lại camera.');
        };
      });

      if (previewVideoElRef.current) {
        previewVideoElRef.current.srcObject = stream;
        if (typeof previewVideoElRef.current.play === 'function') {
          const playResult = previewVideoElRef.current.play();
          if (playResult && typeof playResult.catch === 'function') {
            playResult.catch(() => {});
          }
        }
      }

      setCameraState('ready');
      return true;
    } catch (error) {
      if (!isMountedRef.current) {
        return false;
      }
      setCameraState('error');
      setErrorMessage(mapCameraErrorToVietnamese(error));
      return false;
    }
  }, [clearTimers, stopCamera]);

  const stopRecording = useCallback(() => {
    clearTimers();
    const recorder = recorderRef.current;
    if (!recorder || recorder.state === 'inactive') {
      return;
    }
    try {
      recorder.stop();
    } catch {
      setCameraState('error');
      setErrorMessage('Không thể kết thúc ghi hình một cách an toàn. Vui lòng thử lại.');
    }
  }, [clearTimers]);

  const cancelRecording = useCallback(() => {
    clearTimers();
    cancelNextStopRef.current = true;
    chunksRef.current = [];
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // Bỏ qua nếu đã dừng
      }
    }
    if (isMountedRef.current) {
      setElapsedMs(0);
      setAutoStoppedNotice(false);
      setCameraState(streamRef.current ? 'ready' : 'idle');
    }
  }, [clearTimers]);

  const startRecording = useCallback(() => {
    setErrorMessage(null);
    setAutoStoppedNotice(false);

    const stream = streamRef.current;
    if (!stream) {
      setErrorMessage('Vui lòng bật camera trước khi bắt đầu ghi một ký hiệu.');
      return false;
    }

    const mime = selectedMimeType || selectSupportedRecordingMime(globalThis.MediaRecorder);
    if (!globalThis.MediaRecorder || !mime) {
      setCameraState('error');
      setErrorMessage('Trình duyệt không hỗ trợ ghi video WebM/MP4 qua MediaRecorder.');
      return false;
    }

    chunksRef.current = [];
    cancelNextStopRef.current = false;

    let recorder;
    try {
      recorder = new globalThis.MediaRecorder(stream, { mimeType: mime });
    } catch {
      try {
        recorder = new globalThis.MediaRecorder(stream);
      } catch {
        setCameraState('error');
        setErrorMessage('Không thể khởi tạo bộ ghi hình MediaRecorder trên trình duyệt này.');
        return false;
      }
    }

    recorderRef.current = recorder;

    recorder.ondataavailable = (event) => {
      if (event?.data && event.data.size > 0) {
        chunksRef.current.push(event.data);
      }
    };

    recorder.onerror = () => {
      clearTimers();
      recorderRef.current = null;
      chunksRef.current = [];
      if (!isMountedRef.current) {
        return;
      }
      setElapsedMs(0);
      setCameraState(streamRef.current ? 'ready' : 'error');
      setErrorMessage('Bộ ghi hình MediaRecorder gặp lỗi trong lúc quay. Vui lòng thử ghi lại.');
    };

    recorder.onstop = () => {
      clearTimers();
      recorderRef.current = null;
      const wasCancelled = cancelNextStopRef.current;
      cancelNextStopRef.current = false;

      const recordedChunks = chunksRef.current;
      chunksRef.current = [];

      if (!isMountedRef.current) {
        return;
      }

      const recordedDurationMs = Math.max(0, Date.now() - recordStartTimeRef.current);
      setCameraState(streamRef.current ? 'ready' : 'idle');

      if (wasCancelled) {
        setElapsedMs(0);
        return;
      }

      const finalMime = (recorder.mimeType || mime || 'video/webm').split(';')[0].trim();
      const normalizedMime =
        finalMime === 'video/mp4' || finalMime === 'video/webm' ? finalMime : 'video/webm';
      const blob = new Blob(recordedChunks, { type: normalizedMime });

      if (!blob || blob.size <= 0) {
        setErrorMessage(
          'Clip vừa ghi không có dữ liệu (rỗng). Hãy quay rõ động tác tối thiểu 1 giây rồi kết thúc.'
        );
        return;
      }

      const effectiveMaxBytes =
        Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : CLIP_LIMITS.maxBytes;
      if (blob.size > effectiveMaxBytes) {
        const limitMiB = (effectiveMaxBytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '');
        setErrorMessage(
          `Clip vừa ghi vượt quá giới hạn dung lượng ${limitMiB} MiB của backend. Vui lòng ghi clip ngắn hơn.`
        );
        return;
      }

      const ext = normalizedMime === 'video/mp4' ? 'mp4' : 'webm';
      const filename = `webcam-sign.${ext}`;

      if (typeof onClipReadyRef.current === 'function') {
        onClipReadyRef.current({
          blob,
          filename,
          mimeType: normalizedMime,
          durationMs: recordedDurationMs,
          // MediaRecorder luôn xuất pixel gốc chưa lật ngang, kể cả khi preview có bật CSS lật gương
          mirrored: false,
        });
      }
    };

    try {
      recordStartTimeRef.current = Date.now();
      setElapsedMs(0);
      recorder.start();
      setCameraState('recording');

      const maxMs = Math.round(maxDurationSeconds * 1000);
      timerIntervalRef.current = setInterval(() => {
        if (!isMountedRef.current) {
          return;
        }
        const elapsed = Date.now() - recordStartTimeRef.current;
        setElapsedMs(Math.min(elapsed, maxMs));
      }, 100);

      autoStopTimeoutRef.current = setTimeout(() => {
        if (!isMountedRef.current) {
          return;
        }
        setAutoStoppedNotice(true);
        stopRecording();
      }, maxMs);

      return true;
    } catch {
      clearTimers();
      recorderRef.current = null;
      setCameraState(streamRef.current ? 'ready' : 'error');
      setErrorMessage('Không thể bắt đầu ghi clip từ camera. Vui lòng thử lại.');
      return false;
    }
  }, [clearTimers, maxBytes, maxDurationSeconds, selectedMimeType, stopRecording]);

  // Đảm bảo luôn dọn sạch camera/recorder/timer khi rời trang
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      clearTimers();
      cancelNextStopRef.current = true;
      const recorder = recorderRef.current;
      recorderRef.current = null;
      if (recorder && recorder.state && recorder.state !== 'inactive') {
        try {
          recorder.ondataavailable = null;
          recorder.onerror = null;
          recorder.onstop = null;
          recorder.stop();
        } catch {
          // Bỏ qua khi unmount
        }
      }
      stopStreamTracks();
    };
  }, [clearTimers, stopStreamTracks]);

  return {
    cameraState,
    errorMessage,
    elapsedMs,
    maxDurationSeconds,
    selectedMimeType,
    autoStoppedNotice,
    bindPreviewVideo,
    startCamera,
    stopCamera,
    startRecording,
    stopRecording,
    cancelRecording,
    clearError: () => setErrorMessage(null),
  };
}
