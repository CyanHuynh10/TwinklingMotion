import { useCallback, useEffect, useState } from 'react';
import { fetchRecognitionStatus, isAbortError } from '../services/recognitionService';

const INITIAL_STATE = {
  loading: true,
  data: null,
  error: null,
  lastCheckedAt: null,
};

/**
 * Hook tải trạng thái chế độ nhận diện thật từ GET /api/recognition/status.
 * Không tự bịa trạng thái Mock/Real khi backend mất kết nối hoặc trả lỗi.
 */
export function useRecognitionStatus() {
  const [state, setState] = useState(INITIAL_STATE);
  const [reloadTick, setReloadTick] = useState(0);

  const refresh = useCallback(() => {
    setReloadTick((tick) => tick + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setState((prev) => ({
      ...prev,
      loading: true,
      error: null,
    }));

    fetchRecognitionStatus({ signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) {
          return;
        }
        setState({
          loading: false,
          data,
          error: null,
          lastCheckedAt: new Date(),
        });
      })
      .catch((error) => {
        if (controller.signal.aborted || isAbortError(error)) {
          return;
        }
        setState({
          loading: false,
          data: null,
          error,
          lastCheckedAt: new Date(),
        });
      });

    return () => {
      controller.abort();
    };
  }, [reloadTick]);

  return {
    ...state,
    refresh,
  };
}
