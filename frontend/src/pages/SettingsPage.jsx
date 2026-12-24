import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Dumbbell,
  Info,
  Loader2,
  RefreshCw,
  RotateCcw,
  Save,
  Server,
  SlidersHorizontal,
} from 'lucide-react';
import { HealthStatusCard } from '../components/HealthStatusCard';
import { NeoCard } from '../components/NeoCard';
import { StatusBadge } from '../components/StatusBadge';
import { API_BASE_URL, resolveApiBaseUrl } from '../services/apiConfig';
import { formatUtcTimestampVi } from '../services/historyService';
import {
  DEFAULT_APP_SETTINGS,
  cloneDefaultAppSettings,
  fetchAppSettings,
  isAbortError,
  updateAppSettings,
} from '../services/settingsService';
import '../styles/history-settings.css';

function areSettingsEqual(a, b) {
  if (!a || !b) {
    return false;
  }
  return (
    a.recognition?.show_skeleton === b.recognition?.show_skeleton &&
    a.recognition?.mirror_preview === b.recognition?.mirror_preview &&
    a.practice?.show_skeleton === b.practice?.show_skeleton &&
    a.practice?.mirror_preview === b.practice?.mirror_preview
  );
}

function formatBoolVi(value) {
  return value ? 'Bật' : 'Tắt';
}

export function SettingsPage({
  apiBaseUrl = resolveApiBaseUrl(),
  fetchImpl = globalThis.fetch,
} = {}) {
  const outletContext = useOutletContext() || {};
  const health = outletContext.health || {
    state: 'loading',
    httpStatus: null,
    statusText: null,
    databaseText: null,
    message: 'Đang kiểm tra kết nối backend...',
    checkedAt: null,
  };
  const onRefreshHealth = outletContext.onRefreshHealth || (() => {});

  const frontendOrigin =
    typeof window !== 'undefined' && window.location ? window.location.origin : 'http://localhost:5173';

  const [loadState, setLoadState] = useState({
    status: 'loading', // loading | ready | error
    error: null,
    persisted: false,
    updatedAt: null,
    policies: null,
    defaults: cloneDefaultAppSettings(),
  });

  const [savedValues, setSavedValues] = useState(() => cloneDefaultAppSettings());
  const [draftValues, setDraftValues] = useState(() => cloneDefaultAppSettings());
  const [saveState, setSaveState] = useState({
    status: 'idle', // idle | saving | success | error
    message: null,
    code: null,
  });

  const loadAbortRef = useRef(null);
  const loadSeqRef = useRef(0);
  const saveAbortRef = useRef(null);

  const loadSettings = useCallback(async () => {
    if (loadAbortRef.current) {
      loadAbortRef.current.abort();
      loadAbortRef.current = null;
    }
    const seq = loadSeqRef.current + 1;
    loadSeqRef.current = seq;

    const controller = new AbortController();
    loadAbortRef.current = controller;

    setLoadState((prev) => ({
      ...prev,
      status: 'loading',
      error: null,
    }));

    try {
      const data = await fetchAppSettings({
        apiBaseUrl,
        fetchImpl,
        signal: controller.signal,
      });

      if (loadSeqRef.current !== seq) {
        return;
      }

      const nextSaved = {
        recognition: { ...data.recognition },
        practice: { ...data.practice },
      };

      setSavedValues(nextSaved);
      setDraftValues({
        recognition: { ...nextSaved.recognition },
        practice: { ...nextSaved.practice },
      });
      setLoadState({
        status: 'ready',
        error: null,
        persisted: data.persisted,
        updatedAt: data.updated_at,
        policies: data.policies,
        defaults: data.defaults || cloneDefaultAppSettings(),
      });
      setSaveState((prev) => (prev.status === 'error' ? { status: 'idle', message: null, code: null } : prev));
    } catch (error) {
      if (isAbortError(error) || loadSeqRef.current !== seq) {
        return;
      }
      const fallback = cloneDefaultAppSettings();
      setSavedValues(fallback);
      setDraftValues({
        recognition: { ...fallback.recognition },
        practice: { ...fallback.practice },
      });
      setLoadState({
        status: 'error',
        error: {
          code: error?.code || 'settings_load_error',
          message:
            error?.message ||
            'Không thể tải cài đặt từ backend. Đang hiển thị giá trị mặc định an toàn.',
        },
        persisted: false,
        updatedAt: null,
        policies: null,
        defaults: cloneDefaultAppSettings(),
      });
    } finally {
      if (loadAbortRef.current === controller) {
        loadAbortRef.current = null;
      }
    }
  }, [apiBaseUrl, fetchImpl]);

  useEffect(() => {
    loadSettings();
    return () => {
      loadSeqRef.current += 1;
      if (loadAbortRef.current) {
        loadAbortRef.current.abort();
        loadAbortRef.current = null;
      }
      if (saveAbortRef.current) {
        saveAbortRef.current.abort();
        saveAbortRef.current = null;
      }
    };
  }, [loadSettings]);

  const hasUnsavedChanges = useMemo(
    () => !areSettingsEqual(draftValues, savedValues),
    [draftValues, savedValues]
  );

  const isMatchesDefaults = useMemo(
    () => areSettingsEqual(draftValues, loadState.defaults || DEFAULT_APP_SETTINGS),
    [draftValues, loadState.defaults]
  );

  const isSaving = saveState.status === 'saving';
  const isLoading = loadState.status === 'loading';

  const handleToggleField = (sectionKey, fieldKey) => {
    if (isSaving) {
      return;
    }
    setSaveState({ status: 'idle', message: null, code: null });
    setDraftValues((prev) => ({
      ...prev,
      [sectionKey]: {
        ...prev[sectionKey],
        [fieldKey]: !prev[sectionKey][fieldKey],
      },
    }));
  };

  const handleResetToDefaults = () => {
    if (isSaving) {
      return;
    }
    const defaults = loadState.defaults || DEFAULT_APP_SETTINGS;
    setSaveState({ status: 'idle', message: null, code: null });
    setDraftValues({
      recognition: { ...defaults.recognition },
      practice: { ...defaults.practice },
    });
  };

  const handleDiscardDraft = () => {
    if (isSaving) {
      return;
    }
    setSaveState({ status: 'idle', message: null, code: null });
    setDraftValues({
      recognition: { ...savedValues.recognition },
      practice: { ...savedValues.practice },
    });
  };

  const handleSaveSettings = async (event) => {
    event.preventDefault();
    if (isSaving || isLoading || !hasUnsavedChanges) {
      return;
    }

    if (saveAbortRef.current) {
      saveAbortRef.current.abort();
    }
    const controller = new AbortController();
    saveAbortRef.current = controller;

    // Lưu lại snapshot cuối cùng để rollback chính xác nếu POST /api/settings thất bại
    const rollbackSnapshot = {
      recognition: { ...savedValues.recognition },
      practice: { ...savedValues.practice },
    };

    setSaveState({
      status: 'saving',
      message: 'Đang lưu cài đặt hiển thị vào SQLite...',
      code: null,
    });

    try {
      const updated = await updateAppSettings(
        {
          recognition: {
            show_skeleton: draftValues.recognition.show_skeleton,
            mirror_preview: draftValues.recognition.mirror_preview,
          },
          practice: {
            show_skeleton: draftValues.practice.show_skeleton,
            mirror_preview: draftValues.practice.mirror_preview,
          },
        },
        {
          apiBaseUrl,
          fetchImpl,
          signal: controller.signal,
        }
      );

      if (controller.signal.aborted) {
        return;
      }

      const nextSaved = {
        recognition: { ...updated.recognition },
        practice: { ...updated.practice },
      };
      setSavedValues(nextSaved);
      setDraftValues({
        recognition: { ...nextSaved.recognition },
        practice: { ...nextSaved.practice },
      });
      setLoadState((prev) => ({
        ...prev,
        status: 'ready',
        error: null,
        persisted: updated.persisted,
        updatedAt: updated.updated_at,
        policies: updated.policies || prev.policies,
      }));
      setSaveState({
        status: 'success',
        message: 'Đã lưu cấu hình hiển thị cục bộ vào SQLite thành công.',
        code: null,
      });
    } catch (error) {
      if (isAbortError(error)) {
        return;
      }
      // Rollback form về giá trị đã lưu gần nhất khi lưu thất bại
      setDraftValues(rollbackSnapshot);
      setSaveState({
        status: 'error',
        code: error?.code || 'settings_save_error',
        message:
          error?.message ||
          'Lưu cài đặt thất bại. Biểu mẫu đã khôi phục về giá trị đã lưu gần nhất.',
      });
    } finally {
      if (saveAbortRef.current === controller) {
        saveAbortRef.current = null;
      }
    }
  };

  return (
    <div className="page-stack">
      <section className="page-hero" aria-labelledby="settings-hero-title">
        <span className="page-hero-eyebrow">CÀI ĐẶT CỤC BỘ · MỘT HỒ SƠ MẶC ĐỊNH</span>
        <h2 id="settings-hero-title" className="page-hero-title">
          Cài đặt ứng dụng
        </h2>
        <p className="page-hero-desc">
          Quản lý cấu hình hiển thị cục bộ (bật/tắt Skeleton và lật gương khung xem trước) riêng cho
          Nhận diện chữ cái và Luyện tập trên một hồ sơ SQLite duy nhất, không đăng nhập.
        </p>
      </section>

      <NeoCard
        title="Cấu hình hiển thị cục bộ (SQLite)"
        icon={SlidersHorizontal}
        accent="cyan"
        action={
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            {isLoading ? (
              <StatusBadge variant="loading" label="Đang tải cài đặt..." />
            ) : loadState.status === 'error' ? (
              <StatusBadge variant="unreachable" label="Lỗi tải · Dùng mặc định" />
            ) : hasUnsavedChanges ? (
              <StatusBadge variant="degraded" label="Có thay đổi chưa lưu" />
            ) : loadState.persisted ? (
              <StatusBadge variant="ok" label="Đã đồng bộ SQLite" />
            ) : (
              <StatusBadge variant="neutral" label="Đang dùng mặc định" />
            )}
            <button
              type="button"
              className="neo-btn neo-btn--sm neo-btn--secondary"
              disabled={isLoading || isSaving}
              onClick={loadSettings}
            >
              <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
              <span>Tải lại</span>
            </button>
          </div>
        }
      >
        {loadState.status === 'error' && loadState.error && (
          <div
            className="save-status-banner save-status-banner--error"
            role="alert"
            style={{ marginTop: 0, marginBottom: '16px' }}
            data-testid="settings-load-error"
          >
            <div className="save-status-copy">
              <div className="save-status-title">
                <AlertTriangle size={18} strokeWidth={2.5} aria-hidden="true" />
                <span>Không tải được cài đặt từ GET /api/settings</span>
              </div>
              <p className="save-status-desc">{loadState.error.message}</p>
            </div>
            <button
              type="button"
              className="neo-btn neo-btn--sm neo-btn--secondary"
              onClick={loadSettings}
            >
              <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
              <span>Thử tải lại</span>
            </button>
          </div>
        )}

        <form onSubmit={handleSaveSettings} aria-label="Biểu mẫu cài đặt hiển thị cục bộ">
          <div className="settings-sections-grid">
            {/* Nhóm 1: Nhận diện chữ cái */}
            <section className="settings-group-box" aria-labelledby="settings-recognition-heading">
              <h3 id="settings-recognition-heading" className="settings-group-title">
                <Camera size={18} strokeWidth={2.5} aria-hidden="true" />
                <span>Trang Nhận diện chữ cái (/recognition)</span>
              </h3>

              <div className="settings-toggle-row">
                <div className="settings-toggle-copy">
                  <span id="label-rec-skeleton" className="settings-toggle-label">
                    Hiển thị khung Skeleton bàn tay
                  </span>
                  <p className="settings-toggle-desc">
                    Mặc định: Bật. Tắt tùy chọn này chỉ ẩn lớp vẽ Skeleton trên canvas, không dừng
                    trích xuất Landmarks hay suy luận.
                  </p>
                  <span className="settings-saved-tag" data-testid="saved-recognition-show-skeleton">
                    Đang lưu: {formatBoolVi(savedValues.recognition.show_skeleton)}
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={draftValues.recognition.show_skeleton}
                  aria-labelledby="label-rec-skeleton"
                  data-testid="toggle-recognition-show-skeleton"
                  className={`neo-btn neo-btn--sm settings-switch-btn ${
                    draftValues.recognition.show_skeleton ? 'neo-btn--cyan' : 'neo-btn--secondary'
                  }`}
                  disabled={isSaving}
                  onClick={() => handleToggleField('recognition', 'show_skeleton')}
                >
                  {formatBoolVi(draftValues.recognition.show_skeleton)}
                </button>
              </div>

              <div className="settings-toggle-row">
                <div className="settings-toggle-copy">
                  <span id="label-rec-mirror" className="settings-toggle-label">
                    Lật gương khung xem trước
                  </span>
                  <p className="settings-toggle-desc">
                    Mặc định: Tắt. Khi bật, chỉ lật ngang khung xem trước &amp; Skeleton đúng một
                    lần; pixel ảnh gửi API luôn giữ nguyên gốc (input_mirrored=false).
                  </p>
                  <span className="settings-saved-tag" data-testid="saved-recognition-mirror-preview">
                    Đang lưu: {formatBoolVi(savedValues.recognition.mirror_preview)}
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={draftValues.recognition.mirror_preview}
                  aria-labelledby="label-rec-mirror"
                  data-testid="toggle-recognition-mirror-preview"
                  className={`neo-btn neo-btn--sm settings-switch-btn ${
                    draftValues.recognition.mirror_preview ? 'neo-btn--cyan' : 'neo-btn--secondary'
                  }`}
                  disabled={isSaving}
                  onClick={() => handleToggleField('recognition', 'mirror_preview')}
                >
                  {formatBoolVi(draftValues.recognition.mirror_preview)}
                </button>
              </div>
            </section>

            {/* Nhóm 2: Luyện tập */}
            <section className="settings-group-box" aria-labelledby="settings-practice-heading">
              <h3 id="settings-practice-heading" className="settings-group-title">
                <Dumbbell size={18} strokeWidth={2.5} aria-hidden="true" />
                <span>Trang Luyện tập (/practice)</span>
              </h3>

              <div className="settings-toggle-row">
                <div className="settings-toggle-copy">
                  <span id="label-prac-skeleton" className="settings-toggle-label">
                    Hiển thị khung Skeleton đối chiếu
                  </span>
                  <p className="settings-toggle-desc">
                    Mặc định: Bật. Khi tắt, chỉ ẩn lớp vẽ Skeleton trên khung xem trước và đối chiếu
                    DTW mà không ảnh hưởng thuật toán phân tích 4 tiêu chí.
                  </p>
                  <span className="settings-saved-tag" data-testid="saved-practice-show-skeleton">
                    Đang lưu: {formatBoolVi(savedValues.practice.show_skeleton)}
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={draftValues.practice.show_skeleton}
                  aria-labelledby="label-prac-skeleton"
                  data-testid="toggle-practice-show-skeleton"
                  className={`neo-btn neo-btn--sm settings-switch-btn ${
                    draftValues.practice.show_skeleton ? 'neo-btn--cyan' : 'neo-btn--secondary'
                  }`}
                  disabled={isSaving}
                  onClick={() => handleToggleField('practice', 'show_skeleton')}
                >
                  {formatBoolVi(draftValues.practice.show_skeleton)}
                </button>
              </div>

              <div className="settings-toggle-row">
                <div className="settings-toggle-copy">
                  <span id="label-prac-mirror" className="settings-toggle-label">
                    Lật gương khung xem trước
                  </span>
                  <p className="settings-toggle-desc">
                    Mặc định: Tắt. Chỉ lật hiển thị khung webcam/đối chiếu trên UI; clip ghi hoặc
                    tải lên gửi backend luôn giữ nguyên gốc (mirrored=false).
                  </p>
                  <span className="settings-saved-tag" data-testid="saved-practice-mirror-preview">
                    Đang lưu: {formatBoolVi(savedValues.practice.mirror_preview)}
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={draftValues.practice.mirror_preview}
                  aria-labelledby="label-prac-mirror"
                  data-testid="toggle-practice-mirror-preview"
                  className={`neo-btn neo-btn--sm settings-switch-btn ${
                    draftValues.practice.mirror_preview ? 'neo-btn--cyan' : 'neo-btn--secondary'
                  }`}
                  disabled={isSaving}
                  onClick={() => handleToggleField('practice', 'mirror_preview')}
                >
                  {formatBoolVi(draftValues.practice.mirror_preview)}
                </button>
              </div>
            </section>
          </div>

          <div className="settings-actions-bar">
            <div style={{ fontSize: '0.84rem', fontWeight: 700, color: 'var(--tm-ink-muted)' }}>
              {loadState.persisted && loadState.updatedAt ? (
                <span data-testid="settings-updated-at">
                  Cập nhật gần nhất: {formatUtcTimestampVi(loadState.updatedAt)}
                </span>
              ) : (
                <span>Chưa có bản ghi tùy chỉnh trong SQLite (đang dùng mặc định hệ thống).</span>
              )}
            </div>

            <div className="control-row">
              {hasUnsavedChanges && (
                <button
                  type="button"
                  className="neo-btn neo-btn--sm neo-btn--secondary"
                  disabled={isSaving}
                  onClick={handleDiscardDraft}
                >
                  <span>Hủy thay đổi</span>
                </button>
              )}
              <button
                type="button"
                className="neo-btn neo-btn--sm neo-btn--secondary"
                disabled={isSaving || isMatchesDefaults}
                onClick={handleResetToDefaults}
              >
                <RotateCcw size={14} strokeWidth={2.5} aria-hidden="true" />
                <span>Đặt về mặc định</span>
              </button>
              <button
                type="submit"
                className="neo-btn"
                disabled={isSaving || isLoading || !hasUnsavedChanges}
                data-testid="settings-save-btn"
              >
                {isSaving ? (
                  <>
                    <Loader2 size={16} strokeWidth={2.5} className="spin-icon" aria-hidden="true" />
                    <span>Đang lưu...</span>
                  </>
                ) : (
                  <>
                    <Save size={16} strokeWidth={2.5} aria-hidden="true" />
                    <span>Lưu cài đặt</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </form>

        {saveState.status === 'success' && (
          <div
            className="save-status-banner save-status-banner--saved"
            role="status"
            aria-live="polite"
            data-testid="settings-save-success"
          >
            <div className="save-status-copy">
              <div className="save-status-title">
                <CheckCircle2 size={18} strokeWidth={2.5} aria-hidden="true" />
                <span>Đã lưu cài đặt</span>
              </div>
              <p className="save-status-desc">{saveState.message}</p>
            </div>
          </div>
        )}

        {saveState.status === 'error' && (
          <div
            className="save-status-banner save-status-banner--error"
            role="alert"
            data-testid="settings-save-error"
          >
            <div className="save-status-copy">
              <div className="save-status-title">
                <AlertTriangle size={18} strokeWidth={2.5} aria-hidden="true" />
                <span>Lưu cài đặt thất bại — Đã hoàn tác về giá trị đã lưu gần nhất</span>
              </div>
              <p className="save-status-desc">
                {saveState.message}
                {saveState.code ? ` (Mã lỗi: ${saveState.code})` : ''}
              </p>
            </div>
            <button
              type="button"
              className="neo-btn neo-btn--sm neo-btn--secondary"
              onClick={loadSettings}
            >
              <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
              <span>Tải lại cài đặt</span>
            </button>
          </div>
        )}

        <div className="settings-policy-box" role="note" aria-label="Chính sách cài đặt cục bộ">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 800 }}>
            <Info size={16} strokeWidth={2.5} aria-hidden="true" />
            <span>Ràng buộc an toàn &amp; phạm vi cấu hình</span>
          </div>
          <p style={{ margin: 0 }}>
            {loadState.policies?.notice ||
              'Cài đặt chỉ áp dụng cho hiển thị cục bộ (4 tùy chọn boolean bật/tắt Skeleton và lật gương xem trước riêng cho Recognition/Practice).'}
          </p>
          <ul className="settings-policy-list">
            <li>Không tự động bật webcam khi mở trang hoặc thay đổi cài đặt.</li>
            <li>
              Trang Luyện tập luôn khởi tạo ở <strong>Real Mode</strong> mặc định; Mock Mode chỉ là
              tùy chọn theo phiên và không được lưu xuống SQLite.
            </li>
            <li>
              Thao tác đổi nút Skeleton/Lật gương cục bộ trên từng trang chỉ đổi hiển thị trong phiên;
              chỉ khi bấm <strong>Lưu cài đặt</strong> tại đây mới ghi xuống SQLite.
            </li>
            <li>
              Không lưu mã thiết bị camera (<code className="code-inline">deviceId</code>), địa chỉ
              backend, ngưỡng mô hình ML hay thông tin bí mật.
            </li>
          </ul>
        </div>
      </NeoCard>

      <HealthStatusCard
        health={health}
        onRefresh={onRefreshHealth}
        title="Kiểm tra kết nối Backend"
      />

      <NeoCard
        title="Cấu hình kết nối hiện tại (chỉ đọc)"
        icon={Server}
        accent="yellow"
        action={<StatusBadge variant="neutral" label="Biến môi trường local" />}
      >
        <dl className="meta-list">
          <div className="meta-item">
            <dt className="meta-label">Backend API Base URL</dt>
            <dd className="meta-value">{apiBaseUrl || API_BASE_URL}</dd>
          </div>
          <div className="meta-item">
            <dt className="meta-label">Frontend Origin hiện tại</dt>
            <dd className="meta-value">{frontendOrigin}</dd>
          </div>
          <div className="meta-item">
            <dt className="meta-label">Biến cấu hình URL</dt>
            <dd className="meta-value">VITE_API_BASE_URL</dd>
          </div>
          <div className="meta-item">
            <dt className="meta-label">Chế độ triển khai</dt>
            <dd className="meta-value">Localhost / Loopback</dd>
          </div>
        </dl>
        <p style={{ margin: '14px 0 0', fontSize: '0.88rem', color: 'var(--tm-ink-muted)' }}>
          Để thay đổi địa chỉ backend local, cấu hình biến{' '}
          <span className="code-inline">VITE_API_BASE_URL</span> trong file{' '}
          <span className="code-inline">frontend/.env.local</span> (tham khảo{' '}
          <span className="code-inline">frontend/.env.example</span>) và khởi động lại Vite. Không
          lưu bí mật trong biến frontend.
        </p>
      </NeoCard>
    </div>
  );
}
