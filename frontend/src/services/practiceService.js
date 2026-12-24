import { resolveApiBaseUrl } from './apiConfig';
import { resolveDictionaryAssetUrl } from './dictionaryService';
import { CLIP_LIMITS } from './recognitionService';

const CANONICAL_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const CLIP_LANDMARKS_PATH_PATTERN =
  /^\/api\/vision\/clips\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/landmarks$/i;

export const PRACTICE_LIMITS = {
  configTimeoutMs: 15000,
  evaluateTimeoutMs: 25000,
  assetTimeoutMs: 15000,
};

const PRACTICE_ERROR_MESSAGES_VI = {
  vocabulary_not_found: 'Không tìm thấy từ vựng mục tiêu trong cơ sở dữ liệu Từ điển cục bộ.',
  reference_not_found: 'Không tìm thấy mẫu tham chiếu đã chọn trên backend.',
  clip_not_found: 'Không tìm thấy clip người dùng trên backend. Vui lòng ghi hoặc tải lại video.',
  reference_landmarks_not_configured:
    'Mẫu tham chiếu này chưa cấu hình dữ liệu Landmarks nên không thể đối chiếu.',
  reference_landmarks_file_missing:
    'Tệp JSON Landmarks của mẫu tham chiếu không còn tồn tại trên bộ nhớ cục bộ.',
  analysis_timeout:
    'Quá trình căn chỉnh DTW và đối chiếu vượt quá thời gian cho phép. Vui lòng thử lại hoặc dùng clip ngắn hơn.',
  vocabulary_out_of_scope:
    'Từ vựng nằm ngoài phạm vi 15 lớp VieSign-SI447 đã chốt (hệ thống không bỏ dấu khi khớp lớp).',
  reference_vocabulary_mismatch:
    'Mẫu tham chiếu đã chọn không thuộc đúng từ vựng mục tiêu. Vui lòng chọn lại mẫu hợp lệ.',
  clip_insufficient_data:
    'Clip của bạn không đủ khung hình bàn tay hoặc thân trên hợp lệ để đối chiếu DTW. Hãy quay lại thấy rõ hai vai và hai bàn tay.',
  reference_insufficient_data:
    'Mẫu tham chiếu không đủ khung Landmarks hợp lệ để đối chiếu DTW.',
  insufficient_landmark_overlap:
    'Các khung hình giữa clip của bạn và mẫu tham chiếu có quá ít điểm khớp chung để căn chỉnh DTW. Hãy quay lại rõ hai vai và bàn tay.',
  incompatible_pipeline_version:
    'Phiên bản pipeline Landmarks giữa clip và mẫu tham chiếu không tương thích.',
  incompatible_point_order:
    'Thứ tự điểm Landmarks (point_order) không tương thích để đối chiếu.',
  incompatible_coordinate_dims:
    'Số chiều tọa độ Landmarks không tương thích với bộ đối chiếu hiện tại.',
  sequence_limit_exceeded:
    'Độ dài chuỗi khung hình vượt quá giới hạn an toàn của thuật toán DTW.',
  invalid_clip_artifact: 'Tệp Landmarks của clip bị hỏng hoặc không đúng cấu trúc.',
  invalid_reference_artifact: 'Tệp Landmarks của mẫu tham chiếu bị hỏng hoặc không đúng cấu trúc.',
  invalid_reference_path:
    'Đường dẫn tài nguyên của mẫu tham chiếu vi phạm ranh giới lưu trữ an toàn.',
  database_unavailable:
    'Cơ sở dữ liệu SQLite cục bộ hiện không khả dụng. Vui lòng kiểm tra backend và thử lại.',
  storage_unavailable:
    'Thư mục lưu trữ cục bộ của backend hiện không khả dụng. Vui lòng kiểm tra backend và thử lại.',
  upload_size_limit: 'Dung lượng video vượt quá giới hạn cho phép của backend.',
  unsupported_media_type: 'Định dạng video không được hỗ trợ. Chỉ chấp nhận MP4 hoặc WebM.',
  unsupported_video: 'Tệp tải lên không phải video MP4 hoặc WebM hợp lệ.',
  video_duration_limit: 'Thời lượng video vượt quá giới hạn cho phép của backend.',
  video_frames_limit: 'Số khung hình của video vượt quá giới hạn cho phép của backend.',
  processing_timeout: 'Quá thời gian trích xuất Landmarks trên backend. Vui lòng thử lại.',
  upload_timeout: 'Quá thời gian tải video lên backend. Vui lòng thử lại.',
  processor_busy: 'Backend đang bận xử lý một clip khác. Vui lòng đợi giây lát rồi thử lại.',
  invalid_asset_url:
    'Đường dẫn tài nguyên do API trả về không đúng hợp đồng nội bộ hoặc không khớp ID nên đã bị chặn.',
  invalid_response: 'Phản hồi từ API Luyện tập không đúng định dạng hợp đồng dự kiến.',
  network_error:
    'Không kết nối được tới backend local. Hãy đảm bảo máy chủ FastAPI đang chạy rồi thử lại.',
  request_timeout: 'Yêu cầu tới API Luyện tập đã quá thời gian chờ. Vui lòng thử lại.',
  validation_error: 'Dữ liệu yêu cầu gửi tới API Luyện tập không hợp lệ.',
  attempt_id_conflict:
    'Mã yêu cầu lưu (save_attempt_id) đã gắn với một lượt lưu khác trước đó. Không ghi đè dữ liệu cũ.',
  history_persistence_failed:
    'Không thể lưu lượt luyện tập vào SQLite cục bộ. Vui lòng kiểm tra backend và thử lại.',
  history_service_unavailable: 'Dịch vụ lưu lịch sử trên backend tạm thời không khả dụng.',
};

export class PracticeApiError extends Error {
  constructor({ code, message, httpStatus = null, rawMessage = null, stage = 'practice' }) {
    super(message);
    this.name = 'PracticeApiError';
    this.code = code || 'unknown_error';
    this.httpStatus = httpStatus;
    this.rawMessage = rawMessage;
    this.stage = stage;
  }
}

export function isAbortError(error) {
  return Boolean(error && error.name === 'AbortError');
}

export function isCanonicalUuid(value) {
  return typeof value === 'string' && CANONICAL_UUID_PATTERN.test(value.toLowerCase());
}

export function isPositiveInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

export function getVietnamesePracticeErrorMessage(code, fallbackMessage = null, httpStatus = null) {
  if (code && PRACTICE_ERROR_MESSAGES_VI[code]) {
    return PRACTICE_ERROR_MESSAGES_VI[code];
  }
  if (fallbackMessage) {
    return httpStatus ? `Lỗi backend (HTTP ${httpStatus}): ${fallbackMessage}` : fallbackMessage;
  }
  if (httpStatus === 400) {
    return 'Yêu cầu gửi tới backend không hợp lệ (HTTP 400).';
  }
  if (httpStatus === 404) {
    return 'Không tìm thấy tài nguyên luyện tập yêu cầu trên backend (HTTP 404).';
  }
  if (httpStatus === 408) {
    return 'Yêu cầu luyện tập quá thời gian xử lý trên backend (HTTP 408). Vui lòng thử lại.';
  }
  if (httpStatus === 409) {
    return PRACTICE_ERROR_MESSAGES_VI.attempt_id_conflict;
  }
  if (httpStatus === 413) {
    return 'Dung lượng tệp video vượt quá giới hạn cho phép (HTTP 413).';
  }
  if (httpStatus === 415) {
    return 'Định dạng media không được hỗ trợ (HTTP 415). Chỉ chấp nhận MP4 hoặc WebM.';
  }
  if (httpStatus === 422) {
    return 'Dữ liệu đầu vào không hợp lệ hoặc không đủ điều kiện đối chiếu (HTTP 422).';
  }
  if (httpStatus === 503) {
    return 'Dịch vụ backend hoặc SQLite cục bộ tạm thời không khả dụng (HTTP 503).';
  }
  if (httpStatus) {
    return `Yêu cầu API Luyện tập thất bại với mã HTTP ${httpStatus}.`;
  }
  return 'Đã xảy ra lỗi không xác định khi giao tiếp với API Luyện tập.';
}

export function parsePracticeApiError(payload, httpStatus, stage = 'practice') {
  const detail = payload?.detail;

  if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
    const code = typeof detail.code === 'string' ? detail.code : 'api_error';
    const rawMessage = typeof detail.message === 'string' ? detail.message : null;
    return new PracticeApiError({
      code,
      httpStatus,
      rawMessage,
      stage,
      message: getVietnamesePracticeErrorMessage(code, rawMessage, httpStatus),
    });
  }

  if (Array.isArray(detail) && detail.length > 0) {
    const summary = detail
      .map((item) => {
        const loc = Array.isArray(item?.loc) ? item.loc.join('.') : '';
        const msg = typeof item?.msg === 'string' ? item.msg : 'Dữ liệu không hợp lệ';
        return loc ? `${loc}: ${msg}` : msg;
      })
      .join('; ');
    return new PracticeApiError({
      code: 'validation_error',
      httpStatus,
      rawMessage: summary,
      stage,
      message: `Dữ liệu yêu cầu không hợp lệ (HTTP ${httpStatus}): ${summary}`,
    });
  }

  if (typeof detail === 'string' && detail.trim()) {
    return new PracticeApiError({
      code: 'api_error',
      httpStatus,
      rawMessage: detail.trim(),
      stage,
      message: getVietnamesePracticeErrorMessage(null, detail.trim(), httpStatus),
    });
  }

  return new PracticeApiError({
    code: 'api_error',
    httpStatus,
    stage,
    message: getVietnamesePracticeErrorMessage(null, null, httpStatus),
  });
}

async function fetchWithTimeout(url, options, { fetchImpl, signal, timeoutMs, stage }) {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort();
  };

  if (signal) {
    if (signal.aborted) {
      throw new DOMException('Yêu cầu đã bị hủy.', 'AbortError');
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
      throw new PracticeApiError({
        code: 'request_timeout',
        message: PRACTICE_ERROR_MESSAGES_VI.request_timeout,
        stage,
      });
    }
    if (isAbortError(error) || signal?.aborted) {
      throw error;
    }
    throw new PracticeApiError({
      code: 'network_error',
      message: PRACTICE_ERROR_MESSAGES_VI.network_error,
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

/**
 * Xác thực đường dẫn tương đối /api/vision/clips/{uuid}/landmarks đúng origin API và khớp clipId.
 */
export function resolvePracticeClipLandmarksUrl(
  rawUrl,
  expectedClipId = null,
  apiBaseUrl = resolveApiBaseUrl()
) {
  if (typeof rawUrl !== 'string') {
    throw new PracticeApiError({
      code: 'invalid_asset_url',
      stage: 'media',
      message: PRACTICE_ERROR_MESSAGES_VI.invalid_asset_url,
    });
  }

  const trimmed = rawUrl.trim();
  if (
    !trimmed ||
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    trimmed.includes('?') ||
    trimmed.includes('#') ||
    /[\u0000-\u001f\u007f]/.test(trimmed)
  ) {
    throw new PracticeApiError({
      code: 'invalid_asset_url',
      stage: 'media',
      message: PRACTICE_ERROR_MESSAGES_VI.invalid_asset_url,
    });
  }

  const match = CLIP_LANDMARKS_PATH_PATTERN.exec(trimmed);
  if (!match) {
    throw new PracticeApiError({
      code: 'invalid_asset_url',
      stage: 'media',
      message: PRACTICE_ERROR_MESSAGES_VI.invalid_asset_url,
    });
  }

  if (
    typeof expectedClipId === 'string' &&
    expectedClipId.trim() &&
    match[1].toLowerCase() !== expectedClipId.trim().toLowerCase()
  ) {
    throw new PracticeApiError({
      code: 'invalid_asset_url',
      stage: 'media',
      message: PRACTICE_ERROR_MESSAGES_VI.invalid_asset_url,
    });
  }

  let baseOrigin;
  let resolved;
  try {
    baseOrigin = new URL(apiBaseUrl).origin;
    resolved = new URL(trimmed, baseOrigin);
  } catch {
    throw new PracticeApiError({
      code: 'invalid_asset_url',
      stage: 'media',
      message: PRACTICE_ERROR_MESSAGES_VI.invalid_asset_url,
    });
  }

  if (resolved.origin !== baseOrigin || resolved.pathname !== trimmed || resolved.search || resolved.hash) {
    throw new PracticeApiError({
      code: 'invalid_asset_url',
      stage: 'media',
      message: PRACTICE_ERROR_MESSAGES_VI.invalid_asset_url,
    });
  }

  return resolved.toString();
}

/**
 * Xác thực toàn bộ URL media trong visualization.media đối chiếu đúng API origin và đúng clipId/referenceId.
 */
export function resolvePracticeMediaUrls(
  media,
  { clipId = null, referenceId = null, apiBaseUrl = resolveApiBaseUrl() } = {}
) {
  const result = {
    userLandmarksUrl: null,
    userLandmarksError: null,
    referenceLandmarksUrl: null,
    referenceLandmarksError: null,
    referenceVideoUrl: null,
    referenceVideoError: null,
  };

  if (!media || typeof media !== 'object') {
    return result;
  }

  if (media.user_landmarks_url) {
    try {
      result.userLandmarksUrl = resolvePracticeClipLandmarksUrl(
        media.user_landmarks_url,
        clipId,
        apiBaseUrl
      );
    } catch (error) {
      result.userLandmarksError = error?.message || PRACTICE_ERROR_MESSAGES_VI.invalid_asset_url;
    }
  }

  if (media.reference_landmarks_url) {
    try {
      result.referenceLandmarksUrl = resolveDictionaryAssetUrl(
        media.reference_landmarks_url,
        'landmarks',
        referenceId,
        apiBaseUrl
      );
    } catch (error) {
      result.referenceLandmarksError = error?.message || PRACTICE_ERROR_MESSAGES_VI.invalid_asset_url;
    }
  }

  if (media.reference_video_url) {
    try {
      result.referenceVideoUrl = resolveDictionaryAssetUrl(
        media.reference_video_url,
        'video',
        referenceId,
        apiBaseUrl
      );
    } catch (error) {
      result.referenceVideoError = error?.message || PRACTICE_ERROR_MESSAGES_VI.invalid_asset_url;
    }
  }

  return result;
}

export function isEligibleReference(ref, expectedVocabularyId = null) {
  if (!ref || typeof ref !== 'object') {
    return false;
  }
  if (!isPositiveInteger(ref.id) || !isPositiveInteger(ref.vocabulary_id)) {
    return false;
  }
  if (expectedVocabularyId !== null && ref.vocabulary_id !== expectedVocabularyId) {
    return false;
  }
  return ref.practice_ready === true;
}

export function isEligibleVocabulary(vocab) {
  if (!vocab || typeof vocab !== 'object') {
    return false;
  }
  if (!isPositiveInteger(vocab.id) || vocab.in_scope !== true || vocab.practice_ready !== true) {
    return false;
  }
  return Array.isArray(vocab.references) && vocab.references.some((ref) => isEligibleReference(ref, vocab.id));
}

/**
 * Kiểm tra tệp video tải lên phía client theo đúng giới hạn vision config từ backend.
 */
export function validatePracticeVideoFile(file, visionConfig = null) {
  if (!file || typeof file.size !== 'number') {
    return { valid: false, message: 'Chưa chọn tệp video hợp lệ.' };
  }

  if (file.size <= 0) {
    return { valid: false, message: 'Tệp video đang rỗng (0 byte). Vui lòng chọn tệp MP4 hoặc WebM hợp lệ.' };
  }

  const maxBytes =
    Number.isFinite(visionConfig?.max_bytes) && visionConfig.max_bytes > 0
      ? visionConfig.max_bytes
      : CLIP_LIMITS.maxBytes;

  if (file.size > maxBytes) {
    const limitMiB = (maxBytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '');
    return {
      valid: false,
      message: `Dung lượng tệp vượt quá giới hạn ${limitMiB} MiB của backend. Vui lòng chọn clip ngắn hoặc nhẹ hơn.`,
    };
  }

  const supportedTypes =
    Array.isArray(visionConfig?.supported_media_types) && visionConfig.supported_media_types.length > 0
      ? visionConfig.supported_media_types.map((item) => String(item).toLowerCase())
      : ['video/mp4', 'video/webm'];

  const rawType = typeof file.type === 'string' ? file.type.split(';')[0].trim().toLowerCase() : '';
  if (rawType) {
    if (!supportedTypes.includes(rawType)) {
      return {
        valid: false,
        message: `Định dạng tệp (${rawType}) không nằm trong danh sách hỗ trợ (${supportedTypes.join(', ')}). Chỉ chấp nhận MP4 hoặc WebM.`,
      };
    }
  } else {
    const lowerName = typeof file.name === 'string' ? file.name.trim().toLowerCase() : '';
    const hasAllowedExt = lowerName.endsWith('.mp4') || lowerName.endsWith('.webm');
    if (lowerName && !hasAllowedExt) {
      return {
        valid: false,
        message: 'Chỉ chấp nhận tệp video định dạng MP4 hoặc WebM.',
      };
    }
  }

  return { valid: true, message: null };
}

/**
 * GET /api/practice/config
 */
export async function fetchPracticeConfig({
  apiBaseUrl = resolveApiBaseUrl(),
  fetchImpl = globalThis.fetch,
  signal,
  timeoutMs = PRACTICE_LIMITS.configTimeoutMs,
} = {}) {
  const endpoint = `${apiBaseUrl}/api/practice/config`;
  const response = await fetchWithTimeout(
    endpoint,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json',
      },
    },
    { fetchImpl, signal, timeoutMs, stage: 'config' }
  );

  const payload = await safeReadJson(response);
  if (response.status !== 200) {
    throw parsePracticeApiError(payload, response.status, 'config');
  }

  const validPayload =
    Boolean(payload) &&
    typeof payload === 'object' &&
    payload.scope &&
    typeof payload.scope === 'object' &&
    Array.isArray(payload.scope.target_classes) &&
    payload.vision &&
    typeof payload.vision === 'object' &&
    payload.recognition &&
    typeof payload.recognition === 'object' &&
    payload.analysis &&
    typeof payload.analysis === 'object' &&
    payload.runtime &&
    typeof payload.runtime === 'object' &&
    Array.isArray(payload.runtime.vocabulary);

  if (!validPayload) {
    throw new PracticeApiError({
      code: 'invalid_response',
      httpStatus: response.status,
      stage: 'config',
      message: 'Phản hồi GET /api/practice/config không đúng hợp đồng API.',
    });
  }

  return payload;
}

/**
 * POST /api/practice/evaluate
 * Chỉ gửi đúng { clip_id, vocabulary_id, reference_id, mode } và save_attempt_id (UUID chuẩn) khi opt-in lưu.
 */
export async function evaluatePracticeAttempt({
  clipId,
  vocabularyId,
  referenceId,
  mode,
  saveAttemptId = null,
  apiBaseUrl = resolveApiBaseUrl(),
  fetchImpl = globalThis.fetch,
  signal,
  timeoutMs = PRACTICE_LIMITS.evaluateTimeoutMs,
}) {
  if (!isCanonicalUuid(clipId)) {
    throw new PracticeApiError({
      code: 'validation_error',
      stage: 'evaluate',
      message: 'Mã clip_id không phải chuỗi UUID chuẩn hợp lệ.',
    });
  }
  if (!isPositiveInteger(vocabularyId)) {
    throw new PracticeApiError({
      code: 'validation_error',
      stage: 'evaluate',
      message: 'Mã từ vựng (vocabulary_id) phải là số nguyên dương.',
    });
  }
  if (!isPositiveInteger(referenceId)) {
    throw new PracticeApiError({
      code: 'validation_error',
      stage: 'evaluate',
      message: 'Mã mẫu tham chiếu (reference_id) phải là số nguyên dương.',
    });
  }
  if (mode !== 'real' && mode !== 'mock') {
    throw new PracticeApiError({
      code: 'validation_error',
      stage: 'evaluate',
      message: 'Chế độ nhận diện (mode) phải là real hoặc mock tường minh.',
    });
  }
  if (saveAttemptId !== null && saveAttemptId !== undefined && !isCanonicalUuid(saveAttemptId)) {
    throw new PracticeApiError({
      code: 'validation_error',
      stage: 'evaluate',
      message: 'Mã save_attempt_id không phải chuỗi UUID chuẩn hợp lệ.',
    });
  }

  const requestBody = {
    clip_id: clipId,
    vocabulary_id: vocabularyId,
    reference_id: referenceId,
    mode,
  };
  if (typeof saveAttemptId === 'string' && saveAttemptId.trim()) {
    requestBody.save_attempt_id = saveAttemptId.trim().toLowerCase();
  }

  const endpoint = `${apiBaseUrl}/api/practice/evaluate`;
  const response = await fetchWithTimeout(
    endpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(requestBody),
    },
    { fetchImpl, signal, timeoutMs, stage: 'evaluate' }
  );

  const payload = await safeReadJson(response);
  if (response.status !== 200) {
    throw parsePracticeApiError(payload, response.status, 'evaluate');
  }

  const validPayload =
    Boolean(payload) &&
    typeof payload === 'object' &&
    typeof payload.clip_id === 'string' &&
    payload.clip_id.toLowerCase() === clipId.toLowerCase() &&
    payload.target?.vocabulary_id === vocabularyId &&
    payload.target?.reference_id === referenceId &&
    payload.recognition &&
    typeof payload.recognition === 'object' &&
    payload.analysis &&
    typeof payload.analysis === 'object' &&
    payload.visualization &&
    typeof payload.visualization === 'object' &&
    payload.interpretation &&
    typeof payload.interpretation === 'object';

  if (!validPayload) {
    throw new PracticeApiError({
      code: 'invalid_response',
      httpStatus: response.status,
      stage: 'evaluate',
      message: 'Phản hồi POST /api/practice/evaluate không đúng hợp đồng hoặc lệch ID đã chọn.',
    });
  }

  return payload;
}
