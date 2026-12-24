import { resolveApiBaseUrl } from './apiConfig';

export const DEFAULT_APP_SETTINGS = {
  recognition: {
    show_skeleton: true,
    mirror_preview: false,
  },
  practice: {
    show_skeleton: true,
    mirror_preview: false,
  },
};

export const SETTINGS_LIMITS = {
  timeoutMs: 12000,
};

const SETTINGS_ERROR_MESSAGES_VI = {
  settings_persistence_failed:
    'Không thể lưu cấu hình hiển thị vào SQLite cục bộ. Giá trị đã lưu trước đó vẫn được bảo toàn.',
  settings_corrupted:
    'Dữ liệu cài đặt trong SQLite không hợp lệ. Vui lòng kiểm tra backend hoặc khôi phục mặc định.',
  database_unavailable:
    'Cơ sở dữ liệu SQLite cục bộ hiện không khả dụng. Hệ thống tạm dùng mặc định an toàn.',
  validation_error:
    'Dữ liệu cài đặt gửi lên không hợp lệ. Chỉ chấp nhận giá trị bật/tắt (boolean) cho 4 tùy chọn hiển thị.',
  invalid_response: 'Phản hồi từ API Cài đặt không đúng định dạng hợp đồng dự kiến.',
  network_error:
    'Không kết nối được tới backend local để tải/lưu cài đặt. Hãy đảm bảo máy chủ FastAPI đang chạy.',
  request_timeout: 'Yêu cầu tới API Cài đặt đã quá thời gian chờ. Vui lòng thử lại.',
};

export class SettingsApiError extends Error {
  constructor({ code, message, httpStatus = null, rawMessage = null, stage = 'settings' }) {
    super(message);
    this.name = 'SettingsApiError';
    this.code = code || 'unknown_error';
    this.httpStatus = httpStatus;
    this.rawMessage = rawMessage;
    this.stage = stage;
  }
}

export function isAbortError(error) {
  return Boolean(error && error.name === 'AbortError');
}

export function cloneDefaultAppSettings() {
  return {
    recognition: { ...DEFAULT_APP_SETTINGS.recognition },
    practice: { ...DEFAULT_APP_SETTINGS.practice },
  };
}

export function getVietnameseSettingsErrorMessage(code, fallbackMessage = null, httpStatus = null) {
  if (code && SETTINGS_ERROR_MESSAGES_VI[code]) {
    return SETTINGS_ERROR_MESSAGES_VI[code];
  }
  if (fallbackMessage) {
    return httpStatus ? `Lỗi backend (HTTP ${httpStatus}): ${fallbackMessage}` : fallbackMessage;
  }
  if (httpStatus === 422) {
    return SETTINGS_ERROR_MESSAGES_VI.validation_error;
  }
  if (httpStatus === 503) {
    return SETTINGS_ERROR_MESSAGES_VI.database_unavailable;
  }
  if (httpStatus) {
    return `Yêu cầu API Cài đặt thất bại với mã HTTP ${httpStatus}.`;
  }
  return 'Đã xảy ra lỗi không xác định khi giao tiếp với API Cài đặt.';
}

export function parseSettingsApiError(payload, httpStatus, stage = 'settings') {
  const detail = payload?.detail;

  if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
    const code = typeof detail.code === 'string' ? detail.code : 'api_error';
    const rawMessage = typeof detail.message === 'string' ? detail.message : null;
    return new SettingsApiError({
      code,
      httpStatus,
      rawMessage,
      stage,
      message: getVietnameseSettingsErrorMessage(code, rawMessage, httpStatus),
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
    return new SettingsApiError({
      code: 'validation_error',
      httpStatus,
      rawMessage: summary,
      stage,
      message: `Dữ liệu cài đặt không hợp lệ (HTTP ${httpStatus}): ${summary}`,
    });
  }

  if (typeof detail === 'string' && detail.trim()) {
    return new SettingsApiError({
      code: 'api_error',
      httpStatus,
      rawMessage: detail.trim(),
      stage,
      message: getVietnameseSettingsErrorMessage(null, detail.trim(), httpStatus),
    });
  }

  return new SettingsApiError({
    code: 'api_error',
    httpStatus,
    stage,
    message: getVietnameseSettingsErrorMessage(null, null, httpStatus),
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
      throw new SettingsApiError({
        code: 'request_timeout',
        message: SETTINGS_ERROR_MESSAGES_VI.request_timeout,
        stage,
      });
    }
    if (isAbortError(error) || signal?.aborted) {
      throw error;
    }
    throw new SettingsApiError({
      code: 'network_error',
      message: SETTINGS_ERROR_MESSAGES_VI.network_error,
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

function isValidSectionBooleans(section) {
  return (
    Boolean(section) &&
    typeof section === 'object' &&
    typeof section.show_skeleton === 'boolean' &&
    typeof section.mirror_preview === 'boolean'
  );
}

function validateSettingsResponse(payload, httpStatus, stage) {
  const valid =
    Boolean(payload) &&
    typeof payload === 'object' &&
    isValidSectionBooleans(payload.recognition) &&
    isValidSectionBooleans(payload.practice) &&
    typeof payload.persisted === 'boolean';

  if (!valid) {
    throw new SettingsApiError({
      code: 'invalid_response',
      httpStatus,
      stage,
      message: SETTINGS_ERROR_MESSAGES_VI.invalid_response,
    });
  }

  return {
    recognition: {
      show_skeleton: payload.recognition.show_skeleton,
      mirror_preview: payload.recognition.mirror_preview,
    },
    practice: {
      show_skeleton: payload.practice.show_skeleton,
      mirror_preview: payload.practice.mirror_preview,
    },
    defaults:
      payload.defaults &&
      isValidSectionBooleans(payload.defaults.recognition) &&
      isValidSectionBooleans(payload.defaults.practice)
        ? {
            recognition: { ...payload.defaults.recognition },
            practice: { ...payload.defaults.practice },
          }
        : cloneDefaultAppSettings(),
    persisted: payload.persisted,
    updated_at: typeof payload.updated_at === 'string' ? payload.updated_at : null,
    policies: payload.policies && typeof payload.policies === 'object' ? payload.policies : null,
  };
}

/**
 * Xây dựng payload cập nhật chỉ chứa đúng 4 trường boolean whitelist (tuyệt đối không gửi trường lạ).
 */
export function buildStrictSettingsUpdatePayload(draft) {
  if (!draft || typeof draft !== 'object') {
    throw new SettingsApiError({
      code: 'validation_error',
      stage: 'save',
      message: SETTINGS_ERROR_MESSAGES_VI.validation_error,
    });
  }

  const body = {};
  for (const sectionKey of ['recognition', 'practice']) {
    if (draft[sectionKey] === undefined) {
      continue;
    }
    const section = draft[sectionKey];
    if (!section || typeof section !== 'object' || Array.isArray(section)) {
      throw new SettingsApiError({
        code: 'validation_error',
        stage: 'save',
        message: SETTINGS_ERROR_MESSAGES_VI.validation_error,
      });
    }
    const nextSection = {};
    for (const fieldKey of ['show_skeleton', 'mirror_preview']) {
      if (section[fieldKey] === undefined) {
        continue;
      }
      if (typeof section[fieldKey] !== 'boolean') {
        throw new SettingsApiError({
          code: 'validation_error',
          stage: 'save',
          message: SETTINGS_ERROR_MESSAGES_VI.validation_error,
        });
      }
      nextSection[fieldKey] = section[fieldKey];
    }
    if (Object.keys(nextSection).length > 0) {
      body[sectionKey] = nextSection;
    }
  }

  if (Object.keys(body).length === 0) {
    throw new SettingsApiError({
      code: 'validation_error',
      stage: 'save',
      message: SETTINGS_ERROR_MESSAGES_VI.validation_error,
    });
  }

  return body;
}

/**
 * GET /api/settings — Đọc cấu hình hiển thị cục bộ (không ghi DB).
 */
export async function fetchAppSettings({
  apiBaseUrl = resolveApiBaseUrl(),
  fetchImpl = globalThis.fetch,
  signal,
  timeoutMs = SETTINGS_LIMITS.timeoutMs,
} = {}) {
  const endpoint = `${apiBaseUrl}/api/settings`;
  const response = await fetchWithTimeout(
    endpoint,
    {
      method: 'GET',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
      },
    },
    { fetchImpl, signal, timeoutMs, stage: 'load' }
  );

  const payload = await safeReadJson(response);
  if (response.status !== 200) {
    throw parseSettingsApiError(payload, response.status, 'load');
  }

  return validateSettingsResponse(payload, response.status, 'load');
}

/**
 * POST /api/settings — Lưu nguyên tử 4 boolean hiển thị vào SQLite.
 */
export async function updateAppSettings(
  draft,
  {
    apiBaseUrl = resolveApiBaseUrl(),
    fetchImpl = globalThis.fetch,
    signal,
    timeoutMs = SETTINGS_LIMITS.timeoutMs,
  } = {}
) {
  const body = buildStrictSettingsUpdatePayload(draft);
  const endpoint = `${apiBaseUrl}/api/settings`;
  const response = await fetchWithTimeout(
    endpoint,
    {
      method: 'POST',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
    },
    { fetchImpl, signal, timeoutMs, stage: 'save' }
  );

  const payload = await safeReadJson(response);
  if (response.status !== 200) {
    throw parseSettingsApiError(payload, response.status, 'save');
  }

  return validateSettingsResponse(payload, response.status, 'save');
}
