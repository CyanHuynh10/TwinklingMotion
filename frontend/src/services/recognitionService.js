import { resolveApiBaseUrl } from './apiConfig';

// Giới hạn tham chiếu phía client theo Handoff Phase 04 & 05 (backend là nơi quyết định cuối cùng)
export const CLIP_LIMITS = {
  maxBytes: 32 * 1024 * 1024, // 32 MiB
  maxDurationSeconds: 12,
  safeWebcamRecordSeconds: 11.5, // Dừng sớm nhẹ để container MediaRecorder không vượt quá 12 giây
  maxDimension: 1920,
  maxFps: 60,
  maxFrames: 360,
  visionTimeoutMs: 95000, // Cao hơn ngưỡng 90 giây của backend để nhận mã 408 chính xác
  standardTimeoutMs: 15000,
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ERROR_MESSAGES_VI = {
  invalid_filename: 'Tên tệp không hợp lệ. Vui lòng đổi tên tệp không chứa ký tự đặc biệt hoặc đường dẫn.',
  invalid_content_length: 'Kích thước dữ liệu gửi lên không hợp lệ.',
  upload_interrupted: 'Quá trình tải video lên bị gián đoạn. Vui lòng thử lại.',
  clip_not_found: 'Không tìm thấy dữ liệu clip tương ứng trên backend. Hãy gửi lại video để tạo clip mới.',
  upload_timeout: 'Quá thời gian tải video lên backend (tối đa 90 giây). Vui lòng thử lại.',
  processing_timeout: 'Quá thời gian xử lý trích xuất Landmarks trên backend (tối đa 90 giây). Vui lòng dùng clip ngắn hơn.',
  upload_size_limit: 'Dung lượng video vượt quá giới hạn tối đa 32 MiB của backend.',
  video_dimensions_limit: 'Độ phân giải video vượt quá giới hạn tối đa 1920 × 1920 pixel.',
  video_fps_limit: 'Tốc độ khung hình video vượt quá giới hạn tối đa 60 FPS danh nghĩa.',
  video_frames_limit: 'Số khung hình video vượt quá giới hạn tối đa 360 khung hình.',
  video_duration_limit: 'Thời lượng video vượt quá giới hạn tối đa 12 giây.',
  unsupported_media_type: 'Định dạng Content-Type không được backend hỗ trợ. Chỉ chấp nhận MP4 hoặc WebM.',
  unsupported_video: 'Nội dung tệp không phải video MP4 hoặc WebM hợp lệ theo xác minh của backend.',
  empty_video: 'Tệp video rỗng hoặc không chứa khung hình hợp lệ.',
  invalid_video: 'Không thể giải mã video. Tệp có thể bị hỏng hoặc dùng codec chưa được hỗ trợ.',
  processor_busy: 'Backend đang xử lý một clip khác (chế độ tuần tự). Vui lòng đợi giây lát rồi thử lại.',
  storage_unavailable: 'Thư mục lưu trữ cục bộ của backend hiện không khả dụng.',
  decoder_unavailable: 'Bộ giải mã video (OpenCV) trên backend hiện không sẵn sàng.',
  detector_unavailable: 'Bộ trích xuất MediaPipe Landmarks cục bộ hiện chưa sẵn sàng trên backend.',
  detector_error: 'Đã xảy ra lỗi khi trích xuất Landmarks trên backend. Vui lòng thử lại.',
  insufficient_data:
    'Không đủ dữ liệu bàn tay hoặc phần thân trên sau chuẩn hóa để nhận diện. Vui lòng quay hoặc tải lại video thấy rõ hai vai và bàn tay.',
  incompatible_pipeline_version:
    'Phiên bản pipeline của dữ liệu Landmarks không tương thích với bộ nhận diện hiện tại.',
  invalid_artifact: 'Dữ liệu Landmarks đã lưu bị lỗi cấu trúc hoặc thiếu trường bắt buộc.',
  invalid_mode: 'Chế độ nhận diện gửi lên không hợp lệ (chỉ chấp nhận mock hoặc real).',
  real_model_unavailable:
    'Chế độ thật (Real Mode) hiện chưa khả dụng do chưa có model ML được bàn giao ở Phase 10. Giao diện không tự chuyển ngầm sang Mock Mode.',
  invalid_artifact_url: 'Đường dẫn artifact do backend trả về không hợp lệ hoặc nằm ngoài API cục bộ.',
  invalid_response: 'Phản hồi từ backend không đúng định dạng hợp đồng API dự kiến.',
  network_error: 'Không kết nối được tới backend local. Hãy đảm bảo máy chủ FastAPI đang chạy.',
  request_timeout: 'Yêu cầu tới backend đã quá thời gian chờ. Vui lòng kiểm tra backend và thử lại.',
  validation_error: 'Dữ liệu yêu cầu gửi tới backend không hợp lệ.',
};

// Lớp lỗi chuẩn hóa cho toàn bộ luồng gọi API Recognition / Vision
export class RecognitionApiError extends Error {
  constructor({ code, message, httpStatus = null, rawMessage = null, stage = 'api' }) {
    super(message);
    this.name = 'RecognitionApiError';
    this.code = code || 'unknown_error';
    this.httpStatus = httpStatus;
    this.rawMessage = rawMessage;
    this.stage = stage;
  }
}

export function isAbortError(error) {
  return Boolean(error && error.name === 'AbortError');
}

// Chỉ lấy tên tệp thuần (basename), tuyệt đối không gửi đường dẫn máy cục bộ
export function sanitizeFilename(rawName) {
  if (typeof rawName !== 'string') {
    return null;
  }
  const trimmed = rawName.trim();
  if (!trimmed) {
    return null;
  }
  const parts = trimmed.split(/[\\/]/);
  const base = parts[parts.length - 1]?.trim() ?? '';
  if (!base || base === '.' || base === '..') {
    return null;
  }
  // Loại bỏ ký tự điều khiển
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 120);
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return null;
  }
  return cleaned;
}

// Chuẩn hóa MIME gửi lên POST /api/vision/clips (không dùng đuôi file để xác minh nội dung)
export function resolveUploadContentType(blobOrFile) {
  const rawType = typeof blobOrFile?.type === 'string' ? blobOrFile.type.toLowerCase() : '';
  const baseMime = rawType.split(';')[0].trim();
  if (baseMime === 'video/mp4' || baseMime === 'video/webm') {
    return baseMime;
  }
  return 'application/octet-stream';
}

// Chỉ chấp nhận artifact_url trỏ tới API cục bộ cùng origin
export function resolveArtifactUrl(artifactUrl, apiBaseUrl = resolveApiBaseUrl()) {
  if (typeof artifactUrl !== 'string') {
    throw new RecognitionApiError({
      code: 'invalid_artifact_url',
      message: ERROR_MESSAGES_VI.invalid_artifact_url,
      stage: 'artifact',
    });
  }
  const trimmed = artifactUrl.trim();
  if (!trimmed || trimmed.startsWith('//') || !trimmed.startsWith('/')) {
    throw new RecognitionApiError({
      code: 'invalid_artifact_url',
      message: ERROR_MESSAGES_VI.invalid_artifact_url,
      stage: 'artifact',
    });
  }

  let baseOrigin;
  let resolved;
  try {
    baseOrigin = new URL(apiBaseUrl).origin;
    resolved = new URL(trimmed, baseOrigin);
  } catch {
    throw new RecognitionApiError({
      code: 'invalid_artifact_url',
      message: ERROR_MESSAGES_VI.invalid_artifact_url,
      stage: 'artifact',
    });
  }

  if (resolved.origin !== baseOrigin || !resolved.pathname.startsWith('/api/vision/clips/')) {
    throw new RecognitionApiError({
      code: 'invalid_artifact_url',
      message: ERROR_MESSAGES_VI.invalid_artifact_url,
      stage: 'artifact',
    });
  }

  return resolved.toString();
}

export function getVietnameseErrorMessage(code, fallbackMessage = null, httpStatus = null) {
  if (code && ERROR_MESSAGES_VI[code]) {
    return ERROR_MESSAGES_VI[code];
  }
  if (fallbackMessage) {
    return httpStatus ? `Lỗi backend (HTTP ${httpStatus}): ${fallbackMessage}` : fallbackMessage;
  }
  if (httpStatus) {
    return `Yêu cầu thất bại với mã HTTP ${httpStatus}. Vui lòng thử lại.`;
  }
  return 'Đã xảy ra lỗi không xác định khi giao tiếp với backend.';
}

export function parseApiErrorPayload(payload, httpStatus, stage = 'api') {
  const detail = payload?.detail;

  // Hợp đồng chuẩn: {"detail": {"code": "...", "message": "..."}}
  if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
    const code = typeof detail.code === 'string' ? detail.code : 'api_error';
    const rawMessage = typeof detail.message === 'string' ? detail.message : null;
    return new RecognitionApiError({
      code,
      httpStatus,
      rawMessage,
      stage,
      message: getVietnameseErrorMessage(code, rawMessage, httpStatus),
    });
  }

  // Lỗi xác thực schema của FastAPI: {"detail": [{"loc": [...], "msg": "...", "type": "..."}]}
  if (Array.isArray(detail) && detail.length > 0) {
    const summary = detail
      .map((item) => {
        const loc = Array.isArray(item?.loc) ? item.loc.join('.') : '';
        const msg = typeof item?.msg === 'string' ? item.msg : 'Dữ liệu không hợp lệ';
        return loc ? `${loc}: ${msg}` : msg;
      })
      .join('; ');
    return new RecognitionApiError({
      code: 'validation_error',
      httpStatus,
      rawMessage: summary,
      stage,
      message: `Dữ liệu yêu cầu không hợp lệ (HTTP ${httpStatus}): ${summary}`,
    });
  }

  if (typeof detail === 'string' && detail.trim()) {
    return new RecognitionApiError({
      code: 'api_error',
      httpStatus,
      rawMessage: detail.trim(),
      stage,
      message: getVietnameseErrorMessage(null, detail.trim(), httpStatus),
    });
  }

  return new RecognitionApiError({
    code: 'api_error',
    httpStatus,
    stage,
    message: getVietnameseErrorMessage(null, null, httpStatus),
  });
}

// Helper bọc fetch có timeout và vẫn phân biệt hủy chủ động (AbortError) với timeout
async function fetchWithTimeout(url, options, { fetchImpl, signal, timeoutMs, stage }) {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort();
  };

  if (signal) {
    if (signal.aborted) {
      const abortErr = new DOMException('Yêu cầu đã bị hủy.', 'AbortError');
      throw abortErr;
    }
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const timerId =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;

  try {
    return await fetchImpl(url, {
      ...options,
      signal: controller.signal,
    });
  } catch (error) {
    if (timedOut) {
      throw new RecognitionApiError({
        code: 'request_timeout',
        message: ERROR_MESSAGES_VI.request_timeout,
        stage,
      });
    }
    if (isAbortError(error) || signal?.aborted) {
      throw error;
    }
    throw new RecognitionApiError({
      code: 'network_error',
      message: ERROR_MESSAGES_VI.network_error,
      rawMessage: error?.message || null,
      stage,
    });
  } finally {
    if (timerId !== null) {
      clearTimeout(timerId);
    }
    if (signal) {
      signal.removeEventListener('abort', onExternalAbort);
    }
  }
}

async function safeReadJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function isValidModeStatus(modeObj) {
  return (
    Boolean(modeObj) &&
    typeof modeObj === 'object' &&
    typeof modeObj.available === 'boolean' &&
    typeof modeObj.is_mock === 'boolean' &&
    typeof modeObj.adapter === 'string'
  );
}

/**
 * GET /api/recognition/status
 */
export async function fetchRecognitionStatus({
  apiBaseUrl = resolveApiBaseUrl(),
  fetchImpl = globalThis.fetch,
  signal,
  timeoutMs = CLIP_LIMITS.standardTimeoutMs,
} = {}) {
  const endpoint = `${apiBaseUrl}/api/recognition/status`;
  const response = await fetchWithTimeout(
    endpoint,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json',
      },
    },
    { fetchImpl, signal, timeoutMs, stage: 'status' }
  );

  const payload = await safeReadJson(response);
  if (response.status !== 200) {
    throw parseApiErrorPayload(payload, response.status, 'status');
  }

  const validDefaultMode = payload?.default_mode === 'mock' || payload?.default_mode === 'real';
  const validMock = isValidModeStatus(payload?.modes?.mock);
  const validReal = isValidModeStatus(payload?.modes?.real);
  const validPipelines = Array.isArray(payload?.supported_pipeline_versions);

  if (!validDefaultMode || !validMock || !validReal || !validPipelines) {
    throw new RecognitionApiError({
      code: 'invalid_response',
      httpStatus: response.status,
      stage: 'status',
      message: 'Phản hồi GET /api/recognition/status không đúng hợp đồng API.',
    });
  }

  return {
    default_mode: payload.default_mode,
    supported_pipeline_versions: payload.supported_pipeline_versions,
    modes: {
      mock: {
        available: payload.modes.mock.available,
        is_mock: payload.modes.mock.is_mock,
        adapter: payload.modes.mock.adapter,
        reason: typeof payload.modes.mock.reason === 'string' ? payload.modes.mock.reason : null,
      },
      real: {
        available: payload.modes.real.available,
        is_mock: payload.modes.real.is_mock,
        adapter: payload.modes.real.adapter,
        reason: typeof payload.modes.real.reason === 'string' ? payload.modes.real.reason : null,
      },
    },
  };
}

/**
 * POST /api/vision/clips?mirrored=false&filename=<optional>
 * Gửi trực tiếp byte nhị phân (không multipart).
 */
export async function uploadVisionClip({
  blob,
  filename = null,
  mirrored = false,
  apiBaseUrl = resolveApiBaseUrl(),
  fetchImpl = globalThis.fetch,
  signal,
  timeoutMs = CLIP_LIMITS.visionTimeoutMs,
}) {
  if (!blob || typeof blob.size !== 'number' || blob.size <= 0) {
    throw new RecognitionApiError({
      code: 'empty_video',
      message: ERROR_MESSAGES_VI.empty_video,
      stage: 'upload',
    });
  }

  const params = new URLSearchParams();
  params.set('mirrored', mirrored ? 'true' : 'false');
  const safeName = sanitizeFilename(filename);
  if (safeName) {
    params.set('filename', safeName);
  }

  const endpoint = `${apiBaseUrl}/api/vision/clips?${params.toString()}`;
  const contentType = resolveUploadContentType(blob);

  const response = await fetchWithTimeout(
    endpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': contentType,
        Accept: 'application/json',
      },
      body: blob,
    },
    { fetchImpl, signal, timeoutMs, stage: 'upload' }
  );

  const payload = await safeReadJson(response);
  if (response.status !== 201) {
    throw parseApiErrorPayload(payload, response.status, 'upload');
  }

  const validId = typeof payload?.id === 'string' && UUID_PATTERN.test(payload.id);
  const validStatus = payload?.status === 'ok' || payload?.status === 'insufficient_data';
  const validVideo =
    payload?.video &&
    typeof payload.video === 'object' &&
    Number.isFinite(payload.video.width) &&
    Number.isFinite(payload.video.height);
  const validArtifactUrl = typeof payload?.artifact_url === 'string';

  if (!validId || !validStatus || !validVideo || !validArtifactUrl) {
    throw new RecognitionApiError({
      code: 'invalid_response',
      httpStatus: response.status,
      stage: 'upload',
      message: 'Phản hồi POST /api/vision/clips thiếu thông tin clip hoặc metadata hợp lệ.',
    });
  }

  // Xác thực đường dẫn artifact ngay tại đây để chặn origin ngoại lai
  resolveArtifactUrl(payload.artifact_url, apiBaseUrl);

  return payload;
}

/**
 * GET /api/vision/clips/{id}/landmarks (theo artifact_url trả về từ bước upload)
 */
export async function fetchVisionArtifact({
  artifactUrl,
  apiBaseUrl = resolveApiBaseUrl(),
  fetchImpl = globalThis.fetch,
  signal,
  timeoutMs = CLIP_LIMITS.standardTimeoutMs,
}) {
  const endpoint = resolveArtifactUrl(artifactUrl, apiBaseUrl);

  const response = await fetchWithTimeout(
    endpoint,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json',
      },
    },
    { fetchImpl, signal, timeoutMs, stage: 'artifact' }
  );

  const payload = await safeReadJson(response);
  if (response.status !== 200) {
    throw parseApiErrorPayload(payload, response.status, 'artifact');
  }

  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.skeleton)) {
    throw new RecognitionApiError({
      code: 'invalid_artifact',
      httpStatus: response.status,
      stage: 'artifact',
      message: ERROR_MESSAGES_VI.invalid_artifact,
    });
  }

  return payload;
}

/**
 * POST /api/recognition với JSON { clip_id, mode }
 */
export async function recognizeClip({
  clipId,
  mode,
  apiBaseUrl = resolveApiBaseUrl(),
  fetchImpl = globalThis.fetch,
  signal,
  timeoutMs = CLIP_LIMITS.standardTimeoutMs,
}) {
  if (typeof clipId !== 'string' || !UUID_PATTERN.test(clipId)) {
    throw new RecognitionApiError({
      code: 'validation_error',
      stage: 'recognition',
      message: 'Mã clip_id không phải UUID hợp lệ.',
    });
  }
  if (mode !== 'mock' && mode !== 'real') {
    throw new RecognitionApiError({
      code: 'invalid_mode',
      stage: 'recognition',
      message: ERROR_MESSAGES_VI.invalid_mode,
    });
  }

  const endpoint = `${apiBaseUrl}/api/recognition`;
  const response = await fetchWithTimeout(
    endpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        clip_id: clipId,
        mode,
      }),
    },
    { fetchImpl, signal, timeoutMs, stage: 'recognition' }
  );

  const payload = await safeReadJson(response);
  if (response.status !== 200) {
    throw parseApiErrorPayload(payload, response.status, 'recognition');
  }

  if (
    !payload ||
    typeof payload !== 'object' ||
    payload.clip_id !== clipId ||
    typeof payload.is_mock !== 'boolean' ||
    (payload.status !== 'ok' && payload.status !== 'rejected')
  ) {
    throw new RecognitionApiError({
      code: 'invalid_response',
      httpStatus: response.status,
      stage: 'recognition',
      message: 'Phản hồi POST /api/recognition không khớp hợp đồng hoặc lệch clip_id.',
    });
  }

  return payload;
}
