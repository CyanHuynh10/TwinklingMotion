import { resolveApiBaseUrl } from './apiConfig';

const CANONICAL_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export const DEFAULT_UNKNOWN_DISPLAY_LABEL = 'Chưa xác định';

export const DEFAULT_FRAME_LIMITS = {
  supported_media_types: ['image/jpeg', 'image/png'],
  max_bytes: 2 * 1024 * 1024,
  min_width: 32,
  min_height: 32,
  max_width: 1920,
  max_height: 1920,
  timeout_seconds: 5.0,
  max_in_flight_requests: 1,
  persists_frames_or_landmarks: false,
};

const STANDARD_TIMEOUT_MS = 10000;

const ALPHABET_ERROR_MESSAGES_VI = {
  empty_frame: 'Khung hình gửi lên bị rỗng, không thể trích xuất Landmarks.',
  invalid_content_length: 'Kích thước dữ liệu khung hình không hợp lệ.',
  invalid_frame_id: 'Mã khung hình (frame_id) gửi lên không hợp lệ.',
  invalid_save_attempt_id: 'Mã save_attempt_id gửi lên không phải chuỗi UUID chuẩn hợp lệ.',
  attempt_id_conflict:
    'Mã yêu cầu lưu (save_attempt_id) đã gắn với một bản ghi khác. Vui lòng thử lưu khung hình mới.',
  history_persistence_failed:
    'Không thể lưu kết quả nhận diện vào SQLite cục bộ. Vui lòng thử lại.',
  history_service_unavailable: 'Dịch vụ lưu lịch sử trên backend tạm thời không khả dụng.',
  unexpected_query_parameter: 'Yêu cầu chứa tham số truy vấn không được backend hỗ trợ.',
  frame_upload_interrupted: 'Quá trình gửi khung hình tới backend bị gián đoạn.',
  unsupported_alphabet_letter: 'Chữ cái yêu cầu nằm ngoài danh sách 23 chữ cái mục tiêu.',
  frame_timeout: 'Xử lý khung hình trên backend vượt quá thời gian cho phép.',
  frame_size_limit: 'Dung lượng ảnh khung hình vượt quá giới hạn tối đa của backend.',
  unsupported_media_type: 'Định dạng ảnh không được hỗ trợ (chỉ chấp nhận JPEG hoặc PNG).',
  invalid_image_signature: 'Dữ liệu nhị phân khung hình không khớp chữ ký JPEG/PNG hợp lệ.',
  invalid_image_data: 'Backend không thể giải mã ảnh khung hình.',
  invalid_image_dimensions: 'Kích thước ảnh khung hình nằm ngoài giới hạn cho phép của backend.',
  processor_busy: 'Backend đang xử lý khung hình trước đó; sẽ tự giãn nhịp và thử lại.',
  detector_unavailable:
    'Bộ trích xuất MediaPipe Hand Landmarks cục bộ hiện chưa sẵn sàng trên backend (thiếu tệp detector).',
  detector_failed: 'Bộ trích xuất Landmarks bàn tay gặp lỗi khi xử lý khung hình.',
  image_decoder_unavailable: 'Bộ giải mã ảnh (OpenCV) trên backend hiện không khả dụng.',
  invalid_response: 'Phản hồi từ API Alphabet không đúng định dạng hợp đồng dự kiến.',
  network_error: 'Không kết nối được tới backend local. Hãy đảm bảo máy chủ FastAPI đang chạy.',
  request_timeout: 'Yêu cầu tới backend đã quá thời gian chờ.',
  validation_error: 'Tham số gửi tới backend không hợp lệ.',
};

// Lớp lỗi có cấu trúc cho toàn bộ luồng gọi API /api/alphabet/*
export class AlphabetApiError extends Error {
  constructor({ code, message, httpStatus = null, rawMessage = null, stage = 'alphabet' }) {
    super(message);
    this.name = 'AlphabetApiError';
    this.code = code || 'unknown_error';
    this.httpStatus = httpStatus;
    this.rawMessage = rawMessage;
    this.stage = stage;
  }
}

export function isAbortError(error) {
  return Boolean(error && error.name === 'AbortError');
}

export function formatAlphabetSaveReasonVi(reason) {
  switch (reason) {
    case 'model_unavailable':
      return 'Chưa có model phân loại chữ cái Alphabet thật được bàn giao nên không lưu bản ghi.';
    case 'no_hand':
      return 'Khung hình vừa gửi không phát hiện bàn tay nên không lưu vào lịch sử.';
    case 'below_threshold':
      return 'Độ tin cậy nhận diện thấp hơn ngưỡng hợp lệ nên không lưu vào lịch sử.';
    case 'invalid_prediction':
      return 'Nhãn dự đoán không thuộc danh mục chữ cái hợp lệ nên không lưu vào lịch sử.';
    case 'mock_adapter_not_allowed':
      return 'Hệ thống không lưu đầu ra từ adapter giả lập thành kết quả nhận diện thật.';
    default:
      return 'Khung hình vừa gửi chưa đủ điều kiện hợp lệ để lưu vào lịch sử.';
  }
}

export function getAlphabetErrorMessage(code, fallbackMessage = null, httpStatus = null) {
  if (code && ALPHABET_ERROR_MESSAGES_VI[code]) {
    return ALPHABET_ERROR_MESSAGES_VI[code];
  }
  if (fallbackMessage) {
    return httpStatus ? `Lỗi backend (HTTP ${httpStatus}): ${fallbackMessage}` : fallbackMessage;
  }
  if (httpStatus) {
    return `Yêu cầu thất bại với mã HTTP ${httpStatus}.`;
  }
  return 'Đã xảy ra lỗi không xác định khi gọi API Alphabet.';
}

export function parseAlphabetApiError(payload, httpStatus, stage = 'alphabet') {
  const detail = payload?.detail;

  if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
    const code = typeof detail.code === 'string' ? detail.code : 'api_error';
    const rawMessage = typeof detail.message === 'string' ? detail.message : null;
    return new AlphabetApiError({
      code,
      httpStatus,
      rawMessage,
      stage,
      message: getAlphabetErrorMessage(code, rawMessage, httpStatus),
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
    return new AlphabetApiError({
      code: 'validation_error',
      httpStatus,
      rawMessage: summary,
      stage,
      message: `Dữ liệu yêu cầu không hợp lệ (HTTP ${httpStatus}): ${summary}`,
    });
  }

  if (typeof detail === 'string' && detail.trim()) {
    return new AlphabetApiError({
      code: 'api_error',
      httpStatus,
      rawMessage: detail.trim(),
      stage,
      message: getAlphabetErrorMessage(null, detail.trim(), httpStatus),
    });
  }

  return new AlphabetApiError({
    code: 'api_error',
    httpStatus,
    stage,
    message: getAlphabetErrorMessage(null, null, httpStatus),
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
      throw new AlphabetApiError({
        code: 'request_timeout',
        message: ALPHABET_ERROR_MESSAGES_VI.request_timeout,
        stage,
      });
    }
    if (isAbortError(error) || signal?.aborted) {
      throw error;
    }
    throw new AlphabetApiError({
      code: 'network_error',
      message: ALPHABET_ERROR_MESSAGES_VI.network_error,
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
 * Chuẩn hóa kết quả phân loại chữ cái từ response backend.
 * Tuyệt đối không dùng handedness_score làm confidence chữ cái và không tự suy diễn chữ khi model chưa sẵn sàng.
 */
export function resolveAlphabetOutput(classification, unknownLabel = DEFAULT_UNKNOWN_DISPLAY_LABEL) {
  const fallback =
    typeof unknownLabel === 'string' && unknownLabel.trim()
      ? unknownLabel.trim()
      : DEFAULT_UNKNOWN_DISPLAY_LABEL;

  if (!classification || typeof classification !== 'object') {
    return {
      displayLabel: fallback,
      isRecognized: false,
      label: null,
      confidence: null,
      status: 'unknown',
      modelStatus: 'unavailable',
      notice: null,
    };
  }

  const status = typeof classification.status === 'string' ? classification.status : 'unknown';
  const modelStatus =
    typeof classification.model_status === 'string' ? classification.model_status : 'unavailable';
  const isValid =
    classification.is_valid === true &&
    status === 'ok' &&
    typeof classification.label === 'string' &&
    classification.label.trim().length > 0;

  const rawDisplay =
    typeof classification.display_label === 'string' && classification.display_label.trim()
      ? classification.display_label.trim()
      : null;

  const displayLabel = isValid ? rawDisplay || classification.label.trim() : fallback;
  const confidence =
    isValid &&
    typeof classification.confidence === 'number' &&
    Number.isFinite(classification.confidence) &&
    classification.confidence >= 0 &&
    classification.confidence <= 1
      ? classification.confidence
      : null;

  return {
    displayLabel,
    isRecognized: isValid,
    label: isValid ? classification.label.trim() : null,
    confidence,
    status,
    modelStatus,
    notice: typeof classification.notice === 'string' ? classification.notice : null,
  };
}

/**
 * GET /api/alphabet/config
 */
export async function fetchAlphabetConfig({
  apiBaseUrl = resolveApiBaseUrl(),
  fetchImpl = globalThis.fetch,
  signal,
  timeoutMs = STANDARD_TIMEOUT_MS,
} = {}) {
  const endpoint = `${apiBaseUrl}/api/alphabet/config`;
  const response = await fetchWithTimeout(
    endpoint,
    {
      method: 'GET',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
      },
    },
    { fetchImpl, signal, timeoutMs, stage: 'config' }
  );

  const payload = await safeReadJson(response);
  if (response.status !== 200) {
    throw parseAlphabetApiError(payload, response.status, 'config');
  }

  const hasLetters =
    Array.isArray(payload?.target_letters) &&
    payload.target_letters.length > 0 &&
    payload.target_letters.every((item) => typeof item === 'string' && item.trim().length > 0);
  const hasDetector = Boolean(payload?.detector && typeof payload.detector === 'object');
  const hasModel = Boolean(payload?.model && typeof payload.model === 'object');
  const hasGuides = Boolean(payload?.guides && typeof payload.guides === 'object');
  const hasLimits = Boolean(payload?.frame_limits && typeof payload.frame_limits === 'object');

  if (!hasLetters || !hasDetector || !hasModel || !hasGuides || !hasLimits) {
    throw new AlphabetApiError({
      code: 'invalid_response',
      httpStatus: response.status,
      stage: 'config',
      message: 'Phản hồi GET /api/alphabet/config thiếu thông tin cấu hình bắt buộc.',
    });
  }

  return payload;
}

/**
 * POST /api/alphabet/frame?input_mirrored=false&frame_id=<sessionId>:<seq>[&save_attempt_id=<uuid>]
 * Gửi raw binary JPEG/PNG trực tiếp; không lật pixel và không gửi tham số lạ như selected_letter.
 */
export async function sendAlphabetFrame({
  blob,
  frameId,
  inputMirrored = false,
  saveAttemptId = null,
  apiBaseUrl = resolveApiBaseUrl(),
  fetchImpl = globalThis.fetch,
  signal,
  timeoutMs = 7000,
}) {
  if (!blob || typeof blob.size !== 'number' || blob.size <= 0) {
    throw new AlphabetApiError({
      code: 'empty_frame',
      message: ALPHABET_ERROR_MESSAGES_VI.empty_frame,
      stage: 'frame',
    });
  }

  const rawType = typeof blob.type === 'string' ? blob.type.toLowerCase().split(';')[0].trim() : '';
  const contentType = rawType === 'image/png' ? 'image/png' : rawType === 'image/jpeg' ? 'image/jpeg' : null;
  if (!contentType) {
    throw new AlphabetApiError({
      code: 'unsupported_media_type',
      message: ALPHABET_ERROR_MESSAGES_VI.unsupported_media_type,
      stage: 'frame',
    });
  }

  const params = new URLSearchParams();
  params.set('input_mirrored', inputMirrored ? 'true' : 'false');
  if (typeof frameId === 'string' && frameId.trim()) {
    params.set('frame_id', frameId.trim());
  }
  if (saveAttemptId !== null && saveAttemptId !== undefined) {
    const normalizedUuid = typeof saveAttemptId === 'string' ? saveAttemptId.trim().toLowerCase() : '';
    if (!CANONICAL_UUID_PATTERN.test(normalizedUuid)) {
      throw new AlphabetApiError({
        code: 'invalid_save_attempt_id',
        message: ALPHABET_ERROR_MESSAGES_VI.invalid_save_attempt_id,
        stage: 'frame',
      });
    }
    params.set('save_attempt_id', normalizedUuid);
  }

  const endpoint = `${apiBaseUrl}/api/alphabet/frame?${params.toString()}`;

  const response = await fetchWithTimeout(
    endpoint,
    {
      method: 'POST',
      cache: 'no-store',
      headers: {
        'Content-Type': contentType,
        Accept: 'application/json',
      },
      body: blob,
    },
    { fetchImpl, signal, timeoutMs, stage: 'frame' }
  );

  const payload = await safeReadJson(response);
  if (response.status !== 200) {
    throw parseAlphabetApiError(payload, response.status, 'frame');
  }

  const validDetector =
    payload?.detector &&
    typeof payload.detector === 'object' &&
    Array.isArray(payload.detector.hands);
  const validClassification =
    payload?.classification && typeof payload.classification === 'object';
  const validImage =
    payload?.image &&
    typeof payload.image === 'object' &&
    Number.isFinite(payload.image.width) &&
    Number.isFinite(payload.image.height);

  if (!validDetector || !validClassification || !validImage) {
    throw new AlphabetApiError({
      code: 'invalid_response',
      httpStatus: response.status,
      stage: 'frame',
      message: 'Phản hồi POST /api/alphabet/frame thiếu dữ liệu detector hoặc classification hợp lệ.',
    });
  }

  return payload;
}

/**
 * GET /api/alphabet/guides
 */
export async function fetchAlphabetGuidesOverview({
  apiBaseUrl = resolveApiBaseUrl(),
  fetchImpl = globalThis.fetch,
  signal,
  timeoutMs = STANDARD_TIMEOUT_MS,
} = {}) {
  const endpoint = `${apiBaseUrl}/api/alphabet/guides`;
  const response = await fetchWithTimeout(
    endpoint,
    {
      method: 'GET',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
      },
    },
    { fetchImpl, signal, timeoutMs, stage: 'guides' }
  );

  const payload = await safeReadJson(response);
  if (response.status !== 200) {
    throw parseAlphabetApiError(payload, response.status, 'guides');
  }

  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.items)) {
    throw new AlphabetApiError({
      code: 'invalid_response',
      httpStatus: response.status,
      stage: 'guides',
      message: 'Phản hồi GET /api/alphabet/guides không đúng định dạng.',
    });
  }

  return payload;
}

/**
 * GET /api/alphabet/guides/{letter} (encode Unicode đầy đủ cho Đ)
 */
export async function fetchAlphabetGuide(
  letter,
  {
    apiBaseUrl = resolveApiBaseUrl(),
    fetchImpl = globalThis.fetch,
    signal,
    timeoutMs = STANDARD_TIMEOUT_MS,
  } = {}
) {
  if (typeof letter !== 'string' || !letter.trim()) {
    throw new AlphabetApiError({
      code: 'unsupported_alphabet_letter',
      message: ALPHABET_ERROR_MESSAGES_VI.unsupported_alphabet_letter,
      stage: 'guide_detail',
    });
  }

  const encodedLetter = encodeURIComponent(letter.trim());
  const endpoint = `${apiBaseUrl}/api/alphabet/guides/${encodedLetter}`;

  const response = await fetchWithTimeout(
    endpoint,
    {
      method: 'GET',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
      },
    },
    { fetchImpl, signal, timeoutMs, stage: 'guide_detail' }
  );

  const payload = await safeReadJson(response);
  if (response.status !== 200) {
    throw parseAlphabetApiError(payload, response.status, 'guide_detail');
  }

  if (
    !payload ||
    typeof payload !== 'object' ||
    typeof payload.letter !== 'string' ||
    typeof payload.available !== 'boolean'
  ) {
    throw new AlphabetApiError({
      code: 'invalid_response',
      httpStatus: response.status,
      stage: 'guide_detail',
      message: 'Phản hồi GET /api/alphabet/guides/{letter} không đúng hợp đồng API.',
    });
  }

  return payload;
}
