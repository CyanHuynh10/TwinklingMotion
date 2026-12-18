import { resolveApiBaseUrl } from './apiConfig';

// Giới hạn tham số truy vấn theo Handoff backend Phase 06 (Sign Dictionary)
export const DICTIONARY_LIMITS = {
  maxQueryLength: 120,
  defaultLimit: 20,
  minLimit: 1,
  maxLimit: 100,
  maxOffset: 100000,
  timeoutMs: 15000,
};

const VIDEO_ASSET_PATH_PATTERN = /^\/api\/dictionary\/references\/([1-9]\d*)\/video$/;
const LANDMARKS_ASSET_PATH_PATTERN = /^\/api\/dictionary\/references\/([1-9]\d*)\/landmarks$/;

const DICTIONARY_ERROR_MESSAGES_VI = {
  vocabulary_not_found: 'Không tìm thấy từ vựng tương ứng trong cơ sở dữ liệu local.',
  reference_not_found: 'Không tìm thấy mẫu tham chiếu tương ứng trên backend.',
  video_not_configured: 'Mẫu tham chiếu này không cấu hình tệp video.',
  video_file_missing: 'Tệp video mẫu không tồn tại trên bộ nhớ cục bộ.',
  invalid_range: 'Dải byte yêu cầu phát video (HTTP Range) không hợp lệ.',
  invalid_reference_path: 'Liên kết tệp tham chiếu trong cơ sở dữ liệu vi phạm ranh giới lưu trữ an toàn.',
  incompatible_video: 'Tệp video mẫu không phải định dạng MP4 hoặc WebM hợp lệ.',
  landmarks_not_configured: 'Mẫu tham chiếu này không cấu hình dữ liệu Landmarks.',
  landmarks_file_missing: 'Tệp JSON Landmarks tham chiếu không tồn tại trên bộ nhớ cục bộ.',
  incompatible_landmarks_artifact: 'Tệp JSON Landmarks tham chiếu bị hỏng hoặc không đúng định dạng.',
  database_unavailable: 'Cơ sở dữ liệu SQLite cục bộ hiện không khả dụng. Vui lòng kiểm tra backend và thử lại.',
  storage_unavailable: 'Thư mục lưu trữ cục bộ của backend hiện không khả dụng.',
  invalid_asset_url:
    'Đường dẫn tài nguyên do API trả về không đúng hợp đồng nội bộ (/api/dictionary/references/{id}/video|landmarks) nên đã bị chặn.',
  invalid_response: 'Phản hồi từ API Từ điển không đúng định dạng hợp đồng dự kiến.',
  network_error: 'Không kết nối được tới backend local. Hãy đảm bảo máy chủ FastAPI đang chạy.',
  request_timeout: 'Yêu cầu tới API Từ điển đã quá thời gian chờ. Vui lòng thử lại.',
  validation_error: 'Tham số truy vấn Từ điển không hợp lệ.',
};

const RESOURCE_STATUS_INFO = {
  available: {
    label: 'Khả dụng',
    variant: 'ok',
    getDescription: (type) =>
      type === 'video'
        ? 'Video mẫu sẵn sàng phát trực tiếp từ backend cục bộ.'
        : 'Tệp JSON Landmarks tham chiếu sẵn sàng đọc từ backend cục bộ.',
  },
  missing: {
    label: 'Chưa cấu hình',
    variant: 'neutral',
    getDescription: (type) =>
      type === 'video'
        ? 'Mẫu tham chiếu này không cấu hình tệp video (hợp lệ với mẫu chỉ có Landmarks).'
        : 'Mẫu tham chiếu này không cấu hình tệp Landmarks (hợp lệ với mẫu chỉ có video).',
  },
  missing_file: {
    label: 'Thiếu tệp cục bộ',
    variant: 'degraded',
    getDescription: (type) =>
      type === 'video'
        ? 'Cơ sở dữ liệu có liên kết video nhưng tệp không còn tồn tại trong thư mục lưu trữ.'
        : 'Cơ sở dữ liệu có liên kết Landmarks nhưng tệp JSON không còn tồn tại trong thư mục lưu trữ.',
  },
  invalid_reference: {
    label: 'Liên kết không hợp lệ',
    variant: 'unreachable',
    getDescription: () =>
      'Bản ghi liên kết tệp vi phạm ranh giới thư mục lưu trữ an toàn của backend nên bị từ chối phục vụ.',
  },
  incompatible: {
    label: 'Không tương thích',
    variant: 'unreachable',
    getDescription: (type) =>
      type === 'video'
        ? 'Tệp video tồn tại nhưng không phải container MP4/WebM hợp lệ hoặc đã bị hỏng.'
        : 'Tệp Landmarks tồn tại nhưng JSON bị lỗi cấu trúc hoặc không tương thích.',
  },
  unavailable: {
    label: 'Không khả dụng',
    variant: 'degraded',
    getDescription: () =>
      'Không thể truy cập tài nguyên trên bộ nhớ cục bộ tại thời điểm này.',
  },
};

export class DictionaryApiError extends Error {
  constructor({ code, message, httpStatus = null, rawMessage = null, stage = 'dictionary' }) {
    super(message);
    this.name = 'DictionaryApiError';
    this.code = code || 'unknown_error';
    this.httpStatus = httpStatus;
    this.rawMessage = rawMessage;
    this.stage = stage;
  }
}

export function isAbortError(error) {
  return Boolean(error && error.name === 'AbortError');
}

export function getResourceStatusInfo(status, resourceType = 'video') {
  const entry = RESOURCE_STATUS_INFO[status];
  if (entry) {
    return {
      status,
      label: entry.label,
      variant: entry.variant,
      description: entry.getDescription(resourceType),
    };
  }
  return {
    status: typeof status === 'string' && status ? status : 'unavailable',
    label: 'Trạng thái không xác định',
    variant: 'degraded',
    description: 'Backend trả về trạng thái tài nguyên chưa được nhận diện.',
  };
}

export function getVietnameseDictionaryErrorMessage(code, fallbackMessage = null, httpStatus = null) {
  if (code && DICTIONARY_ERROR_MESSAGES_VI[code]) {
    return DICTIONARY_ERROR_MESSAGES_VI[code];
  }
  if (fallbackMessage) {
    return httpStatus ? `Lỗi backend (HTTP ${httpStatus}): ${fallbackMessage}` : fallbackMessage;
  }
  if (httpStatus) {
    return `Yêu cầu API Từ điển thất bại với mã HTTP ${httpStatus}.`;
  }
  return 'Đã xảy ra lỗi không xác định khi truy vấn API Từ điển.';
}

export function parseDictionaryApiError(payload, httpStatus, stage = 'dictionary') {
  const detail = payload?.detail;

  // Chuẩn hợp đồng: {"detail": {"code": "...", "message": "..."}}
  if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
    const code = typeof detail.code === 'string' ? detail.code : 'api_error';
    const rawMessage = typeof detail.message === 'string' ? detail.message : null;
    return new DictionaryApiError({
      code,
      httpStatus,
      rawMessage,
      stage,
      message: getVietnameseDictionaryErrorMessage(code, rawMessage, httpStatus),
    });
  }

  // Lỗi validation của FastAPI: {"detail": [{"loc": [...], "msg": "...", "type": "..."}]}
  if (Array.isArray(detail) && detail.length > 0) {
    const summary = detail
      .map((item) => {
        const loc = Array.isArray(item?.loc) ? item.loc.join('.') : '';
        const msg = typeof item?.msg === 'string' ? item.msg : 'Dữ liệu không hợp lệ';
        return loc ? `${loc}: ${msg}` : msg;
      })
      .join('; ');
    return new DictionaryApiError({
      code: 'validation_error',
      httpStatus,
      rawMessage: summary,
      stage,
      message: `Tham số yêu cầu không hợp lệ (HTTP ${httpStatus}): ${summary}`,
    });
  }

  if (typeof detail === 'string' && detail.trim()) {
    return new DictionaryApiError({
      code: 'api_error',
      httpStatus,
      rawMessage: detail.trim(),
      stage,
      message: getVietnameseDictionaryErrorMessage(null, detail.trim(), httpStatus),
    });
  }

  return new DictionaryApiError({
    code: 'api_error',
    httpStatus,
    stage,
    message: getVietnameseDictionaryErrorMessage(null, null, httpStatus),
  });
}

/**
 * Xác thực và ghép URL tương đối của tài nguyên Từ điển trên đúng API origin đã cấu hình.
 * Chặn tuyệt đối URL ngoại lai, protocol-relative (//), path traversal, backslash, query/hash lạ
 * hoặc endpoint nằm ngoài /api/dictionary/references/{id}/(video|landmarks).
 */
export function resolveDictionaryAssetUrl(
  rawUrl,
  assetType,
  expectedReferenceId = null,
  apiBaseUrl = resolveApiBaseUrl()
) {
  if (assetType !== 'video' && assetType !== 'landmarks') {
    throw new DictionaryApiError({
      code: 'invalid_asset_url',
      stage: assetType || 'asset',
      message: DICTIONARY_ERROR_MESSAGES_VI.invalid_asset_url,
    });
  }

  if (typeof rawUrl !== 'string') {
    throw new DictionaryApiError({
      code: 'invalid_asset_url',
      stage: assetType,
      message: DICTIONARY_ERROR_MESSAGES_VI.invalid_asset_url,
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
    throw new DictionaryApiError({
      code: 'invalid_asset_url',
      stage: assetType,
      message: DICTIONARY_ERROR_MESSAGES_VI.invalid_asset_url,
    });
  }

  const pattern = assetType === 'video' ? VIDEO_ASSET_PATH_PATTERN : LANDMARKS_ASSET_PATH_PATTERN;
  const rawMatch = pattern.exec(trimmed);
  if (!rawMatch) {
    throw new DictionaryApiError({
      code: 'invalid_asset_url',
      stage: assetType,
      message: DICTIONARY_ERROR_MESSAGES_VI.invalid_asset_url,
    });
  }

  let baseOrigin;
  let resolved;
  try {
    baseOrigin = new URL(apiBaseUrl).origin;
    resolved = new URL(trimmed, baseOrigin);
  } catch {
    throw new DictionaryApiError({
      code: 'invalid_asset_url',
      stage: assetType,
      message: DICTIONARY_ERROR_MESSAGES_VI.invalid_asset_url,
    });
  }

  if (resolved.origin !== baseOrigin || resolved.pathname !== trimmed || resolved.search || resolved.hash) {
    throw new DictionaryApiError({
      code: 'invalid_asset_url',
      stage: assetType,
      message: DICTIONARY_ERROR_MESSAGES_VI.invalid_asset_url,
    });
  }

  const parsedId = Number(rawMatch[1]);
  if (
    expectedReferenceId !== null &&
    expectedReferenceId !== undefined &&
    Number.isInteger(expectedReferenceId) &&
    parsedId !== expectedReferenceId
  ) {
    throw new DictionaryApiError({
      code: 'invalid_asset_url',
      stage: assetType,
      message: DICTIONARY_ERROR_MESSAGES_VI.invalid_asset_url,
    });
  }

  return resolved.toString();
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
      throw new DictionaryApiError({
        code: 'request_timeout',
        message: DICTIONARY_ERROR_MESSAGES_VI.request_timeout,
        stage,
      });
    }
    if (isAbortError(error) || signal?.aborted) {
      throw error;
    }
    throw new DictionaryApiError({
      code: 'network_error',
      message: DICTIONARY_ERROR_MESSAGES_VI.network_error,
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

function isNonNegativeInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isPositiveInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function isValidVocabularySummary(item) {
  return (
    Boolean(item) &&
    typeof item === 'object' &&
    isPositiveInteger(item.id) &&
    typeof item.term === 'string' &&
    isNonNegativeInteger(item.reference_count) &&
    isNonNegativeInteger(item.available_video_count) &&
    isNonNegativeInteger(item.available_landmarks_count) &&
    typeof item.has_video === 'boolean' &&
    typeof item.has_landmarks === 'boolean'
  );
}

function isValidReferenceItem(ref) {
  return (
    Boolean(ref) &&
    typeof ref === 'object' &&
    isPositiveInteger(ref.id) &&
    isPositiveInteger(ref.vocabulary_id) &&
    Boolean(ref.video) &&
    typeof ref.video === 'object' &&
    typeof ref.video.available === 'boolean' &&
    typeof ref.video.status === 'string' &&
    Boolean(ref.landmarks) &&
    typeof ref.landmarks === 'object' &&
    typeof ref.landmarks.available === 'boolean' &&
    typeof ref.landmarks.status === 'string'
  );
}

/**
 * GET /api/dictionary/vocabulary?q=...&limit=...&offset=...
 * Không tự bỏ dấu tiếng Việt ở client — gửi nguyên văn (đã trim) qua URLSearchParams để backend xử lý.
 */
export async function fetchVocabularyList({
  q = '',
  limit = DICTIONARY_LIMITS.defaultLimit,
  offset = 0,
  apiBaseUrl = resolveApiBaseUrl(),
  fetchImpl = globalThis.fetch,
  signal,
  timeoutMs = DICTIONARY_LIMITS.timeoutMs,
} = {}) {
  const safeLimit = Number.isInteger(limit)
    ? Math.min(DICTIONARY_LIMITS.maxLimit, Math.max(DICTIONARY_LIMITS.minLimit, limit))
    : DICTIONARY_LIMITS.defaultLimit;
  const safeOffset = Number.isInteger(offset)
    ? Math.min(DICTIONARY_LIMITS.maxOffset, Math.max(0, offset))
    : 0;

  const trimmedQuery = typeof q === 'string' ? q.trim() : '';
  if (trimmedQuery.length > DICTIONARY_LIMITS.maxQueryLength) {
    throw new DictionaryApiError({
      code: 'validation_error',
      stage: 'list',
      message: `Từ khóa tìm kiếm vượt quá giới hạn tối đa ${DICTIONARY_LIMITS.maxQueryLength} ký tự.`,
    });
  }

  const params = new URLSearchParams();
  if (trimmedQuery) {
    params.set('q', trimmedQuery);
  }
  params.set('limit', String(safeLimit));
  params.set('offset', String(safeOffset));

  const endpoint = `${apiBaseUrl}/api/dictionary/vocabulary?${params.toString()}`;
  const response = await fetchWithTimeout(
    endpoint,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json',
      },
    },
    { fetchImpl, signal, timeoutMs, stage: 'list' }
  );

  const payload = await safeReadJson(response);
  if (response.status !== 200) {
    throw parseDictionaryApiError(payload, response.status, 'list');
  }

  const validPayload =
    Boolean(payload) &&
    typeof payload === 'object' &&
    Array.isArray(payload.items) &&
    payload.items.every(isValidVocabularySummary) &&
    isNonNegativeInteger(payload.total) &&
    isPositiveInteger(payload.limit) &&
    isNonNegativeInteger(payload.offset) &&
    (payload.query === null || typeof payload.query === 'string') &&
    typeof payload.has_more === 'boolean';

  if (!validPayload) {
    throw new DictionaryApiError({
      code: 'invalid_response',
      httpStatus: response.status,
      stage: 'list',
      message: 'Phản hồi GET /api/dictionary/vocabulary không đúng hợp đồng API.',
    });
  }

  return payload;
}

/**
 * GET /api/dictionary/vocabulary/{vocabulary_id}
 */
export async function fetchVocabularyDetail({
  vocabularyId,
  apiBaseUrl = resolveApiBaseUrl(),
  fetchImpl = globalThis.fetch,
  signal,
  timeoutMs = DICTIONARY_LIMITS.timeoutMs,
}) {
  if (!isPositiveInteger(vocabularyId)) {
    throw new DictionaryApiError({
      code: 'validation_error',
      stage: 'detail',
      message: 'Mã từ vựng (vocabulary_id) phải là số nguyên dương.',
    });
  }

  const endpoint = `${apiBaseUrl}/api/dictionary/vocabulary/${vocabularyId}`;
  const response = await fetchWithTimeout(
    endpoint,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json',
      },
    },
    { fetchImpl, signal, timeoutMs, stage: 'detail' }
  );

  const payload = await safeReadJson(response);
  if (response.status !== 200) {
    throw parseDictionaryApiError(payload, response.status, 'detail');
  }

  const validDetail =
    isValidVocabularySummary(payload) &&
    payload.id === vocabularyId &&
    Array.isArray(payload.references) &&
    payload.references.every(isValidReferenceItem);

  if (!validDetail) {
    throw new DictionaryApiError({
      code: 'invalid_response',
      httpStatus: response.status,
      stage: 'detail',
      message: 'Phản hồi GET /api/dictionary/vocabulary/{id} không đúng hợp đồng hoặc lệch mã từ vựng.',
    });
  }

  return payload;
}

/**
 * GET /api/dictionary/references/{reference_id}/landmarks
 * Chỉ chấp nhận URL đã xác thực hợp đồng và giữ nguyên toàn bộ metadata gốc từ JSON.
 */
export async function fetchReferenceLandmarks({
  landmarksUrl,
  referenceId = null,
  apiBaseUrl = resolveApiBaseUrl(),
  fetchImpl = globalThis.fetch,
  signal,
  timeoutMs = DICTIONARY_LIMITS.timeoutMs,
}) {
  const endpoint = resolveDictionaryAssetUrl(landmarksUrl, 'landmarks', referenceId, apiBaseUrl);

  const response = await fetchWithTimeout(
    endpoint,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json',
      },
    },
    { fetchImpl, signal, timeoutMs, stage: 'landmarks' }
  );

  const payload = await safeReadJson(response);
  if (response.status !== 200) {
    throw parseDictionaryApiError(payload, response.status, 'landmarks');
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new DictionaryApiError({
      code: 'incompatible_landmarks_artifact',
      httpStatus: response.status,
      stage: 'landmarks',
      message: DICTIONARY_ERROR_MESSAGES_VI.incompatible_landmarks_artifact,
    });
  }

  return payload;
}
