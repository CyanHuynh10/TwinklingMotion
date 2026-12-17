// Cấu hình URL backend local theo Handoff Phase 02 (mặc định http://127.0.0.1:8000)
const DEFAULT_API_BASE_URL = 'http://127.0.0.1:8000';

export function resolveApiBaseUrl(rawValue = import.meta.env.VITE_API_BASE_URL) {
  const candidate = typeof rawValue === 'string' ? rawValue.trim() : '';
  if (!candidate) {
    return DEFAULT_API_BASE_URL;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return DEFAULT_API_BASE_URL;
    }
    return parsed.origin;
  } catch {
    return DEFAULT_API_BASE_URL;
  }
}

export const API_BASE_URL = resolveApiBaseUrl();
export const HEALTH_ENDPOINT = `${API_BASE_URL}/api/health`;
