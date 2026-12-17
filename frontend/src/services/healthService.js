import { resolveApiBaseUrl } from './apiConfig';

/**
 * Gọi GET /api/health theo hợp đồng Handoff Phase 02:
 * - HTTP 200: {"status":"ok","database":"available"}
 * - HTTP 503: {"status":"degraded","database":"unavailable"}
 * - Lỗi mạng/từ chối kết nối: trạng thái không truy cập được backend
 */
export async function fetchBackendHealth({
  apiBaseUrl = resolveApiBaseUrl(),
  fetchImpl = globalThis.fetch,
  signal,
} = {}) {
  const endpoint = `${apiBaseUrl}/api/health`;

  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
      },
      signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw error;
    }
    return {
      state: 'unreachable',
      httpStatus: null,
      status: null,
      database: null,
      endpoint,
      message: 'Không truy cập được backend local. Hãy đảm bảo máy chủ FastAPI đang chạy.',
    };
  }

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  const apiStatus = typeof payload?.status === 'string' ? payload.status : null;
  const databaseStatus = typeof payload?.database === 'string' ? payload.database : null;

  if (response.status === 200 && apiStatus === 'ok' && databaseStatus === 'available') {
    return {
      state: 'ok',
      httpStatus: 200,
      status: apiStatus,
      database: databaseStatus,
      endpoint,
      message: 'Backend local hoạt động bình thường và cơ sở dữ liệu SQLite khả dụng.',
    };
  }

  if (response.status === 503) {
    return {
      state: 'degraded',
      httpStatus: 503,
      status: apiStatus ?? 'degraded',
      database: databaseStatus ?? 'unavailable',
      endpoint,
      message:
        'Backend local đang phản hồi ở trạng thái suy giảm (HTTP 503): cơ sở dữ liệu SQLite hiện không khả dụng.',
    };
  }

  return {
    state: 'unreachable',
    httpStatus: response.status,
    status: apiStatus,
    database: databaseStatus,
    endpoint,
    message: `Phản hồi health không đúng hợp đồng mong đợi (HTTP ${response.status}).`,
  };
}
