import { resolveApiBaseUrl } from './apiConfig';
import { resolveDictionaryAssetUrl } from './dictionaryService';
import { isPositiveInteger, resolvePracticeClipLandmarksUrl } from './practiceService';

export const HISTORY_LIMITS = {
  defaultPageSize: 20,
  maxPageSize: 100,
  timeoutMs: 15000,
};

const HISTORY_ERROR_MESSAGES_VI = {
  attempt_not_found: 'Không tìm thấy bản ghi lịch sử yêu cầu trong cơ sở dữ liệu SQLite cục bộ.',
  attempt_id_conflict:
    'Mã yêu cầu lưu (save_attempt_id) đã được gắn với một lượt lưu khác trước đó. Không ghi đè dữ liệu cũ.',
  history_persistence_failed:
    'Không thể lưu lượt đánh giá vào SQLite cục bộ. Vui lòng kiểm tra backend và thử lại.',
  history_service_unavailable: 'Dịch vụ lịch sử trên backend tạm thời không khả dụng.',
  database_unavailable:
    'Cơ sở dữ liệu SQLite cục bộ hiện không khả dụng. Vui lòng kiểm tra backend và thử lại.',
  validation_error: 'Tham số truy vấn lịch sử không hợp lệ.',
  invalid_response: 'Phản hồi từ API Lịch sử/Tổng quan không đúng định dạng hợp đồng dự kiến.',
  network_error:
    'Không kết nối được tới backend local. Hãy đảm bảo máy chủ FastAPI đang chạy rồi thử lại.',
  request_timeout: 'Yêu cầu tới API Lịch sử/Tổng quan đã quá thời gian chờ. Vui lòng thử lại.',
};

export class HistoryApiError extends Error {
  constructor({ code, message, httpStatus = null, rawMessage = null, stage = 'history' }) {
    super(message);
    this.name = 'HistoryApiError';
    this.code = code || 'unknown_error';
    this.httpStatus = httpStatus;
    this.rawMessage = rawMessage;
    this.stage = stage;
  }
}

export function isAbortError(error) {
  return Boolean(error && error.name === 'AbortError');
}

/**
 * Sinh chuỗi UUID v4 chuẩn (chữ thường, có dấu gạch nối) cho thao tác lưu opt-in idempotent.
 */
export function generateCanonicalUuid() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID().toLowerCase();
  }

  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }

  // Đặt bit phiên bản v4 và biến thể RFC 4122
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function getVietnameseHistoryErrorMessage(code, fallbackMessage = null, httpStatus = null) {
  if (code && HISTORY_ERROR_MESSAGES_VI[code]) {
    return HISTORY_ERROR_MESSAGES_VI[code];
  }
  if (fallbackMessage) {
    return httpStatus ? `Lỗi backend (HTTP ${httpStatus}): ${fallbackMessage}` : fallbackMessage;
  }
  if (httpStatus === 404) {
    return HISTORY_ERROR_MESSAGES_VI.attempt_not_found;
  }
  if (httpStatus === 409) {
    return HISTORY_ERROR_MESSAGES_VI.attempt_id_conflict;
  }
  if (httpStatus === 422) {
    return HISTORY_ERROR_MESSAGES_VI.validation_error;
  }
  if (httpStatus === 503) {
    return HISTORY_ERROR_MESSAGES_VI.database_unavailable;
  }
  if (httpStatus) {
    return `Yêu cầu API Lịch sử thất bại với mã HTTP ${httpStatus}.`;
  }
  return 'Đã xảy ra lỗi không xác định khi giao tiếp với API Lịch sử.';
}

export function parseHistoryApiError(payload, httpStatus, stage = 'history') {
  const detail = payload?.detail;

  if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
    const code = typeof detail.code === 'string' ? detail.code : 'api_error';
    const rawMessage = typeof detail.message === 'string' ? detail.message : null;
    return new HistoryApiError({
      code,
      httpStatus,
      rawMessage,
      stage,
      message: getVietnameseHistoryErrorMessage(code, rawMessage, httpStatus),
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
    return new HistoryApiError({
      code: 'validation_error',
      httpStatus,
      rawMessage: summary,
      stage,
      message: `Tham số yêu cầu không hợp lệ (HTTP ${httpStatus}): ${summary}`,
    });
  }

  if (typeof detail === 'string' && detail.trim()) {
    return new HistoryApiError({
      code: 'api_error',
      httpStatus,
      rawMessage: detail.trim(),
      stage,
      message: getVietnameseHistoryErrorMessage(null, detail.trim(), httpStatus),
    });
  }

  return new HistoryApiError({
    code: 'api_error',
    httpStatus,
    stage,
    message: getVietnameseHistoryErrorMessage(null, null, httpStatus),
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
      throw new HistoryApiError({
        code: 'request_timeout',
        message: HISTORY_ERROR_MESSAGES_VI.request_timeout,
        stage,
      });
    }
    if (isAbortError(error) || signal?.aborted) {
      throw error;
    }
    throw new HistoryApiError({
      code: 'network_error',
      message: HISTORY_ERROR_MESSAGES_VI.network_error,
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
 * Định dạng mốc thời gian UTC ISO-8601 sang chuỗi dễ đọc tiếng Việt (an toàn khi chuỗi lỗi).
 */
export function formatUtcTimestampVi(isoString) {
  if (typeof isoString !== 'string' || !isoString.trim()) {
    return '—';
  }
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return isoString;
  }
  try {
    return new Intl.DateTimeFormat('vi-VN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

/**
 * Xác thực các URL tài nguyên trong detail.media theo đúng hợp đồng API và ID của bản ghi.
 * Tuyệt đối không tự đoán đường dẫn filesystem hoặc dựng URL khi availability !== true.
 */
export function resolveHistoryDetailMedia(detail, { apiBaseUrl = resolveApiBaseUrl() } = {}) {
  const result = {
    userLandmarksUrl: null,
    userLandmarksRawPath: null,
    userLandmarksUrlError: null,
    referenceLandmarksUrl: null,
    referenceLandmarksRawPath: null,
    referenceLandmarksUrlError: null,
    referenceVideoUrl: null,
    referenceVideoUrlError: null,
  };

  const media = detail?.media;
  if (!media || typeof media !== 'object') {
    return result;
  }

  const clipId = typeof detail.clip_id === 'string' ? detail.clip_id : null;
  const referenceId = isPositiveInteger(detail.reference_id) ? detail.reference_id : null;

  if (media.user_landmarks?.available === true && typeof media.user_landmarks.url === 'string') {
    try {
      result.userLandmarksUrl = resolvePracticeClipLandmarksUrl(
        media.user_landmarks.url,
        clipId,
        apiBaseUrl
      );
      result.userLandmarksRawPath = media.user_landmarks.url.trim();
    } catch (error) {
      result.userLandmarksUrlError =
        error?.message || 'URL Landmarks clip người dùng không hợp lệ nên đã bị chặn.';
    }
  }

  if (
    media.reference_landmarks?.available === true &&
    typeof media.reference_landmarks.url === 'string'
  ) {
    try {
      result.referenceLandmarksUrl = resolveDictionaryAssetUrl(
        media.reference_landmarks.url,
        'landmarks',
        referenceId,
        apiBaseUrl
      );
      result.referenceLandmarksRawPath = media.reference_landmarks.url.trim();
    } catch (error) {
      result.referenceLandmarksUrlError =
        error?.message || 'URL Landmarks mẫu tham chiếu không hợp lệ nên đã bị chặn.';
    }
  }

  if (media.reference_video?.available === true && typeof media.reference_video.url === 'string') {
    try {
      result.referenceVideoUrl = resolveDictionaryAssetUrl(
        media.reference_video.url,
        'video',
        referenceId,
        apiBaseUrl
      );
    } catch (error) {
      result.referenceVideoUrlError =
        error?.message || 'URL video mẫu tham chiếu không hợp lệ nên đã bị chặn.';
    }
  }

  return result;
}

/**
 * GET /api/history — Danh sách lịch sử có lọc kind & phân trang limit/offset.
 */
export async function fetchHistoryList({
  kind = null,
  limit = HISTORY_LIMITS.defaultPageSize,
  offset = 0,
  apiBaseUrl = resolveApiBaseUrl(),
  fetchImpl = globalThis.fetch,
  signal,
  timeoutMs = HISTORY_LIMITS.timeoutMs,
} = {}) {
  const safeLimit =
    Number.isInteger(limit) && limit >= 1 && limit <= HISTORY_LIMITS.maxPageSize
      ? limit
      : HISTORY_LIMITS.defaultPageSize;
  const safeOffset = Number.isInteger(offset) && offset >= 0 ? offset : 0;

  const params = new URLSearchParams();
  params.set('limit', String(safeLimit));
  params.set('offset', String(safeOffset));
  if (kind === 'recognition' || kind === 'practice') {
    params.set('kind', kind);
  }

  const endpoint = `${apiBaseUrl}/api/history?${params.toString()}`;
  const response = await fetchWithTimeout(
    endpoint,
    {
      method: 'GET',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
      },
    },
    { fetchImpl, signal, timeoutMs, stage: 'list' }
  );

  const payload = await safeReadJson(response);
  if (response.status !== 200) {
    throw parseHistoryApiError(payload, response.status, 'list');
  }

  const valid =
    Boolean(payload) &&
    typeof payload === 'object' &&
    Array.isArray(payload.items) &&
    typeof payload.total === 'number' &&
    typeof payload.limit === 'number' &&
    typeof payload.offset === 'number' &&
    typeof payload.has_more === 'boolean' &&
    typeof payload.empty === 'boolean';

  if (!valid) {
    throw new HistoryApiError({
      code: 'invalid_response',
      httpStatus: response.status,
      stage: 'list',
      message: 'Phản hồi GET /api/history không đúng hợp đồng API.',
    });
  }

  return payload;
}

/**
 * GET /api/history/{attempt_id} — Chi tiết một bản ghi lịch sử kèm kiểm tra tính sẵn sàng asset.
 */
export async function fetchHistoryDetail(
  attemptId,
  {
    apiBaseUrl = resolveApiBaseUrl(),
    fetchImpl = globalThis.fetch,
    signal,
    timeoutMs = HISTORY_LIMITS.timeoutMs,
  } = {}
) {
  const numericId = typeof attemptId === 'string' ? Number.parseInt(attemptId, 10) : attemptId;
  if (!isPositiveInteger(numericId)) {
    throw new HistoryApiError({
      code: 'validation_error',
      stage: 'detail',
      message: 'Mã bản ghi lịch sử (attempt_id) phải là số nguyên dương.',
    });
  }

  const endpoint = `${apiBaseUrl}/api/history/${numericId}`;
  const response = await fetchWithTimeout(
    endpoint,
    {
      method: 'GET',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
      },
    },
    { fetchImpl, signal, timeoutMs, stage: 'detail' }
  );

  const payload = await safeReadJson(response);
  if (response.status !== 200) {
    throw parseHistoryApiError(payload, response.status, 'detail');
  }

  const valid =
    Boolean(payload) &&
    typeof payload === 'object' &&
    payload.id === numericId &&
    (payload.kind === 'practice' || payload.kind === 'recognition') &&
    payload.media &&
    typeof payload.media === 'object';

  if (!valid) {
    throw new HistoryApiError({
      code: 'invalid_response',
      httpStatus: response.status,
      stage: 'detail',
      message: 'Phản hồi GET /api/history/{attempt_id} không đúng hợp đồng API.',
    });
  }

  return payload;
}

/**
 * GET /api/dashboard/summary — Thống kê tổng quan thực tế từ SQLite và cấu hình runtime.
 */
export async function fetchDashboardSummary({
  apiBaseUrl = resolveApiBaseUrl(),
  fetchImpl = globalThis.fetch,
  signal,
  timeoutMs = HISTORY_LIMITS.timeoutMs,
} = {}) {
  const endpoint = `${apiBaseUrl}/api/dashboard/summary`;
  const response = await fetchWithTimeout(
    endpoint,
    {
      method: 'GET',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
      },
    },
    { fetchImpl, signal, timeoutMs, stage: 'dashboard' }
  );

  const payload = await safeReadJson(response);
  if (response.status !== 200) {
    throw parseHistoryApiError(payload, response.status, 'dashboard');
  }

  const valid =
    Boolean(payload) &&
    typeof payload === 'object' &&
    typeof payload.has_history === 'boolean' &&
    payload.counts &&
    typeof payload.counts === 'object' &&
    payload.practice_similarity &&
    typeof payload.practice_similarity === 'object' &&
    payload.runtime_inventory &&
    typeof payload.runtime_inventory === 'object' &&
    payload.models &&
    typeof payload.models === 'object' &&
    Array.isArray(payload.recent_attempts);

  if (!valid) {
    throw new HistoryApiError({
      code: 'invalid_response',
      httpStatus: response.status,
      stage: 'dashboard',
      message: 'Phản hồi GET /api/dashboard/summary không đúng hợp đồng API.',
    });
  }

  return payload;
}
