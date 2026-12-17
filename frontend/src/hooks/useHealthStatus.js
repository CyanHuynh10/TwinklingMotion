import { useCallback, useEffect, useRef, useState } from 'react';
import { API_BASE_URL, HEALTH_ENDPOINT } from '../services/apiConfig';
import { fetchBackendHealth } from '../services/healthService';

const INITIAL_HEALTH_STATE = {
  state: 'loading',
  httpStatus: null,
  status: null,
  database: null,
  endpoint: HEALTH_ENDPOINT,
  message: 'Đang kiểm tra kết nối backend local...',
  checkedAt: null,
};

// Hook dùng chung theo dõi trạng thái GET /api/health của backend local
export function useHealthStatus(apiBaseUrl = API_BASE_URL) {
  const [health, setHealth] = useState({
    ...INITIAL_HEALTH_STATE,
    endpoint: `${apiBaseUrl}/api/health`,
  });
  const abortControllerRef = useRef(null);

  const checkHealth = useCallback(async () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;

    setHealth((prev) => ({
      ...prev,
      state: 'loading',
      endpoint: `${apiBaseUrl}/api/health`,
      message: 'Đang kiểm tra kết nối backend local...',
    }));

    try {
      const result = await fetchBackendHealth({
        apiBaseUrl,
        signal: controller.signal,
      });

      if (!controller.signal.aborted) {
        setHealth({
          ...result,
          checkedAt: new Date().toLocaleTimeString('vi-VN'),
        });
      }
    } catch (error) {
      if (error?.name !== 'AbortError') {
        setHealth({
          state: 'unreachable',
          httpStatus: null,
          status: null,
          database: null,
          endpoint: `${apiBaseUrl}/api/health`,
          message: 'Không truy cập được backend local.',
          checkedAt: new Date().toLocaleTimeString('vi-VN'),
        });
      }
    }
  }, [apiBaseUrl]);

  useEffect(() => {
    checkHealth();
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, [checkHealth]);

  return {
    health,
    refreshHealth: checkHealth,
  };
}
