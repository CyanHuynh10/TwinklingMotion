import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  BookOpen,
  Camera,
  ClipboardList,
  Cpu,
  Database,
  Dumbbell,
  History,
  Info,
  Loader2,
  RefreshCw,
  Settings,
  Target,
} from 'lucide-react';
import { EmptyStatePanel } from '../components/EmptyStatePanel';
import { HealthStatusCard } from '../components/HealthStatusCard';
import { NeoCard } from '../components/NeoCard';
import { StatusBadge } from '../components/StatusBadge';
import { resolveApiBaseUrl } from '../services/apiConfig';
import {
  fetchDashboardSummary,
  formatUtcTimestampVi,
  isAbortError,
} from '../services/historyService';
import { formatNullableScore } from '../utils/practiceComparisonUtils';
import '../styles/history-settings.css';

const MODULE_LINKS = [
  {
    path: '/recognition',
    title: 'Nhận diện',
    icon: Camera,
    accent: 'yellow',
    description:
      'Nhận diện bảng chữ cái VSL tĩnh trực tiếp qua webcam với khung Skeleton bàn tay và mẫu hướng dẫn 23 chữ cái.',
    phaseLabel: 'Camera trực tiếp · Phase 08',
  },
  {
    path: '/practice',
    title: 'Luyện tập',
    icon: Dumbbell,
    accent: 'cyan',
    description:
      'Chọn từ vựng và mẫu tham chiếu, quay clip webcam hoặc tải video để nhận diện độc lập và đối chiếu 4 tiêu chí DTW cùng Skeleton.',
    phaseLabel: 'Luyện tập & DTW · Phase 09',
  },
  {
    path: '/dictionary',
    title: 'Từ điển',
    icon: BookOpen,
    accent: 'lavender',
    description:
      'Danh mục từ vựng ngôn ngữ ký hiệu tiếng Việt kèm video mẫu và dữ liệu Landmarks tham chiếu.',
    phaseLabel: 'Từ điển local · Phase 06',
  },
  {
    path: '/history',
    title: 'Lịch sử',
    icon: History,
    accent: 'default',
    description:
      'Tra cứu các lượt nhận diện và luyện tập đã chủ động lưu cục bộ trong SQLite của hồ sơ mặc định.',
    phaseLabel: 'Lịch sử SQLite · Phase 10',
  },
  {
    path: '/settings',
    title: 'Cài đặt',
    icon: Settings,
    accent: 'default',
    description:
      'Cấu hình hiển thị Skeleton và lật gương xem trước cục bộ (SQLite) cùng thông tin kết nối backend.',
    phaseLabel: 'Cài đặt local · Phase 10',
  },
];

function formatMeanScore(value) {
  const formatted = formatNullableScore(value);
  return formatted !== null ? `${formatted} / 100` : 'Không có dữ liệu';
}

export function DashboardPage({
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

  const [summaryState, setSummaryState] = useState({
    status: 'loading', // loading | ready | error
    data: null,
    error: null,
  });

  const abortRef = useRef(null);
  const seqRef = useRef(0);

  const loadSummary = useCallback(async () => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    const seq = seqRef.current + 1;
    seqRef.current = seq;
    const controller = new AbortController();
    abortRef.current = controller;

    setSummaryState((prev) => ({
      status: 'loading',
      data: prev.data,
      error: null,
    }));

    try {
      const data = await fetchDashboardSummary({
        apiBaseUrl,
        fetchImpl,
        signal: controller.signal,
      });
      if (seqRef.current !== seq) {
        return;
      }
      setSummaryState({ status: 'ready', data, error: null });
    } catch (error) {
      if (isAbortError(error) || seqRef.current !== seq) {
        return;
      }
      setSummaryState({
        status: 'error',
        data: null,
        error: {
          code: error?.code || 'dashboard_error',
          message: error?.message || 'Không thể tải thống kê tổng quan từ backend.',
        },
      });
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    }
  }, [apiBaseUrl, fetchImpl]);

  useEffect(() => {
    loadSummary();
    return () => {
      seqRef.current += 1;
      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
      }
    };
  }, [loadSummary]);

  const summary = summaryState.status === 'ready' ? summaryState.data : null;
  const counts = summary?.counts || null;
  const sim = summary?.practice_similarity || null;
  const inv = summary?.runtime_inventory || null;
  const models = summary?.models || null;
  const recentAttempts = Array.isArray(summary?.recent_attempts) ? summary.recent_attempts : [];
  const notices = Array.isArray(summary?.notices) ? summary.notices : [];

  return (
    <div className="page-stack">
      <section className="page-hero" aria-labelledby="dashboard-hero-title">
        <span className="page-hero-eyebrow">TỔNG QUAN · ỨNG DỤNG WEB LOCAL</span>
        <h2 id="dashboard-hero-title" className="page-hero-title">
          TwinklingMotion
        </h2>
        <p className="page-hero-desc">
          Ứng dụng web local hỗ trợ nhận diện bảng chữ cái trực tiếp qua webcam, từ điển từ vựng,
          luyện tập theo mẫu và phân tích mức tương đồng động tác ngôn ngữ ký hiệu tiếng Việt.
        </p>
      </section>

      <HealthStatusCard
        health={health}
        onRefresh={onRefreshHealth}
        title="Trạng thái Backend & SQLite"
      />

      {/* Thống kê thực tế từ GET /api/dashboard/summary */}
      <NeoCard
        title="Thống kê thực tế từ SQLite & Runtime"
        icon={BarChart3}
        accent="cyan"
        action={
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <StatusBadge
              variant={
                summaryState.status === 'loading'
                  ? 'loading'
                  : summaryState.status === 'error'
                    ? 'unreachable'
                    : summary?.has_history
                      ? 'ok'
                      : 'neutral'
              }
              label={
                summaryState.status === 'loading'
                  ? 'Đang tải thống kê...'
                  : summaryState.status === 'error'
                    ? 'Lỗi tải thống kê'
                    : summary?.has_history
                      ? `${counts?.total_attempts ?? 0} lượt đã lưu`
                      : 'Chưa có lượt đã lưu'
              }
            />
            <button
              type="button"
              className="neo-btn neo-btn--sm neo-btn--secondary"
              disabled={summaryState.status === 'loading'}
              onClick={loadSummary}
            >
              <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
              <span>Làm mới thống kê</span>
            </button>
          </div>
        }
      >
        {summaryState.status === 'loading' && !summary && (
          <div className="dict-alert dict-alert--loading" role="status" aria-live="polite">
            <div className="dict-alert-head">
              <Loader2 size={18} strokeWidth={2.5} className="spin-icon" aria-hidden="true" />
              <strong>Đang tải số liệu thực từ GET /api/dashboard/summary...</strong>
            </div>
          </div>
        )}

        {summaryState.status === 'error' && summaryState.error && (
          <div className="dict-alert dict-alert--error" role="alert" data-testid="dashboard-summary-error">
            <div className="dict-alert-head">
              <AlertTriangle size={18} strokeWidth={2.5} aria-hidden="true" />
              <strong>Không tải được thống kê tổng quan từ backend</strong>
            </div>
            <p className="dict-alert-desc">{summaryState.error.message}</p>
            <button
              type="button"
              className="neo-btn neo-btn--sm neo-btn--secondary"
              style={{ marginTop: '10px' }}
              onClick={loadSummary}
            >
              <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
              <span>Thử lại</span>
            </button>
          </div>
        )}

        {summary && counts && sim && inv && models && (
          <div className="page-stack" style={{ gap: '18px' }} data-testid="dashboard-summary-content">
            {/* 4 thẻ chỉ số chính thực tế */}
            <div className="dashboard-kpi-grid">
              <div className="dashboard-kpi-card dashboard-kpi-card--yellow">
                <span className="dashboard-kpi-label">Tổng lượt đã lưu</span>
                <p className="dashboard-kpi-value" data-testid="dashboard-total-attempts">
                  {counts.total_attempts}
                </p>
                <p className="dashboard-kpi-sub">
                  Nhận diện: {counts.recognition_attempts} · Luyện tập: {counts.practice_attempts}
                </p>
              </div>

              <div className="dashboard-kpi-card dashboard-kpi-card--cyan">
                <span className="dashboard-kpi-label">Luyện tập · Real vs Mock</span>
                <p className="dashboard-kpi-value" data-testid="dashboard-practice-breakdown">
                  {counts.practice_real_mode_attempts} / {counts.practice_mock_mode_attempts}
                </p>
                <p className="dashboard-kpi-sub">
                  Real Mode: {counts.practice_real_mode_attempts} (Model sẵn sàng:{' '}
                  {counts.practice_classifier_ok_real_attempts}, Chưa có model:{' '}
                  {counts.practice_classifier_unavailable_attempts}) · Mock (Synthetic):{' '}
                  {counts.practice_mock_mode_attempts}
                </p>
              </div>

              <div className="dashboard-kpi-card dashboard-kpi-card--lavender">
                <span className="dashboard-kpi-label">Tương đồng TB · Real (Provisional)</span>
                <p className="dashboard-kpi-value" data-testid="dashboard-real-mean-score">
                  {formatMeanScore(sim.real_mode_mean_overall_score)}
                </p>
                <p className="dashboard-kpi-sub">
                  Tính trên {sim.real_mode_scored_attempt_count} lượt Real có điểm (không phải độ
                  chính xác)
                </p>
              </div>

              <div className="dashboard-kpi-card">
                <span className="dashboard-kpi-label">Tương đồng TB · Mock (Synthetic)</span>
                <p className="dashboard-kpi-value" data-testid="dashboard-mock-mean-score">
                  {formatMeanScore(sim.mock_mode_mean_overall_score)}
                </p>
                <p className="dashboard-kpi-sub">
                  Tính riêng trên {sim.mock_mode_scored_attempt_count} lượt Mock · Chưa chấm (null):{' '}
                  {sim.unscored_attempt_count}
                </p>
              </div>
            </div>

            {/* Khối chi tiết: Tương đồng Practice vs Dữ liệu runtime & Model */}
            <div className="dashboard-split-grid">
              {/* Khối trái: Điểm tương đồng provisional tách rõ scored/unscored & real/mock */}
              <div className="settings-group-box" data-testid="dashboard-similarity-card">
                <h3 className="settings-group-title">
                  <Target size={18} strokeWidth={2.5} aria-hidden="true" />
                  <span>Phân tích tương đồng Practice (Provisional)</span>
                </h3>
                <ul className="dashboard-stat-list">
                  <li className="dashboard-stat-row">
                    <span className="dashboard-stat-key">Lượt có điểm tương đồng (scored)</span>
                    <span className="dashboard-stat-val">{sim.scored_attempt_count}</span>
                  </li>
                  <li className="dashboard-stat-row">
                    <span className="dashboard-stat-key">
                      Lượt không đủ dữ liệu (unscored · null)
                    </span>
                    <span className="dashboard-stat-val">{sim.unscored_attempt_count}</span>
                  </li>
                  <li className="dashboard-stat-row">
                    <span className="dashboard-stat-key">Điểm tương đồng lượt gần nhất</span>
                    <span className="dashboard-stat-val">
                      {formatMeanScore(sim.latest_overall_score)}
                    </span>
                  </li>
                  <li className="dashboard-stat-row">
                    <span className="dashboard-stat-key">Trung bình chung các lượt có điểm</span>
                    <span className="dashboard-stat-val">
                      {formatMeanScore(sim.mean_overall_score)}
                    </span>
                  </li>
                  <li className="dashboard-stat-row">
                    <span className="dashboard-stat-key">Nhận diện chữ cái thật hợp lệ</span>
                    <span className="dashboard-stat-val">
                      {counts.recognition_real_valid_attempts} / {counts.recognition_attempts}
                    </span>
                  </li>
                </ul>
                <p className="result-notice-vi" style={{ margin: 0 }}>
                  {sim.notice}
                </p>
              </div>

              {/* Khối phải: Dữ liệu runtime thực vs Phạm vi mục tiêu 15/23 & Trạng thái model */}
              <div className="settings-group-box" data-testid="dashboard-inventory-card">
                <h3 className="settings-group-title">
                  <Database size={18} strokeWidth={2.5} aria-hidden="true" />
                  <span>Dữ liệu Runtime thực tế &amp; Trạng thái Model</span>
                </h3>
                <ul className="dashboard-stat-list">
                  <li className="dashboard-stat-row">
                    <span className="dashboard-stat-key">
                      Từ điển runtime đã nạp (SQLite thực)
                    </span>
                    <span className="dashboard-stat-val" data-testid="dashboard-runtime-dict">
                      {inv.dictionary_vocabulary_count} từ · {inv.dictionary_reference_count} mẫu
                    </span>
                  </li>
                  <li className="dashboard-stat-row">
                    <span className="dashboard-stat-key">Sẵn sàng luyện tập thực tế</span>
                    <span className="dashboard-stat-val">
                      {inv.practice_ready_vocabulary_count} từ · {inv.practice_ready_reference_count}{' '}
                      mẫu
                    </span>
                  </li>
                  <li className="dashboard-stat-row">
                    <span className="dashboard-stat-key">Mẫu hướng dẫn chữ cái đã nạp</span>
                    <span className="dashboard-stat-val">
                      {inv.alphabet_guides_available_count} chữ cái
                    </span>
                  </li>
                  <li className="dashboard-stat-row dashboard-stat-row--highlight">
                    <span className="dashboard-stat-key">
                      Phạm vi mục tiêu (siêu dữ liệu · không phải dữ liệu đã nạp)
                    </span>
                    <span className="dashboard-stat-val" data-testid="dashboard-scope-targets">
                      {inv.vocabulary_scope_target_count} từ vựng · {inv.alphabet_scope_target_count}{' '}
                      chữ cái
                    </span>
                  </li>
                </ul>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '4px' }}>
                  <StatusBadge
                    variant={models.hand_detector_available ? 'ok' : 'unreachable'}
                    label={
                      models.hand_detector_available
                        ? 'MediaPipe Hand Detector: Sẵn sàng'
                        : 'MediaPipe Hand Detector: Chưa có'
                    }
                  />
                  <StatusBadge
                    variant={models.alphabet_model_available ? 'ok' : 'neutral'}
                    label={
                      models.alphabet_model_available
                        ? `Model Alphabet thật: Sẵn sàng (${models.alphabet_adapter})`
                        : 'Model Alphabet thật: Chưa bàn giao'
                    }
                  />
                  <StatusBadge
                    variant={models.vocabulary_real_model_available ? 'ok' : 'neutral'}
                    label={
                      models.vocabulary_real_model_available
                        ? 'Model Vocabulary thật: Sẵn sàng'
                        : 'Model Vocabulary thật: Chưa bàn giao'
                    }
                  />
                  <StatusBadge
                    variant={models.vocabulary_mock_mode_available ? 'degraded' : 'neutral'}
                    label={
                      models.vocabulary_mock_mode_available
                        ? 'Vocabulary Mock Mode: Chỉ giả lập opt-in'
                        : 'Vocabulary Mock Mode: Tắt'
                    }
                  />
                </div>
              </div>
            </div>

            {/* Thông báo trung thực từ backend */}
            {notices.length > 0 && (
              <ul className="dashboard-notices-list" aria-label="Lưu ý trạng thái hệ thống">
                {notices.map((note, idx) => (
                  <li key={idx} className="dashboard-notice-item">
                    <Info size={16} strokeWidth={2.5} style={{ flexShrink: 0, marginTop: '2px' }} aria-hidden="true" />
                    <span>{note}</span>
                  </li>
                ))}
              </ul>
            )}

            {/* Các lượt gần đây liên kết sang History */}
            <div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '10px',
                  flexWrap: 'wrap',
                  marginBottom: '10px',
                }}
              >
                <h3 className="settings-group-title">
                  <Cpu size={18} strokeWidth={2.5} aria-hidden="true" />
                  <span>Các lượt lưu gần đây</span>
                </h3>
                <Link to="/history" className="neo-btn neo-btn--sm neo-btn--secondary">
                  <span>Mở trang Lịch sử</span>
                  <ArrowRight size={14} strokeWidth={2.5} aria-hidden="true" />
                </Link>
              </div>

              {recentAttempts.length === 0 ? (
                <div data-testid="dashboard-recent-empty">
                  <EmptyStatePanel
                    icon={ClipboardList}
                    title="Chưa có lượt nhận diện hoặc luyện tập nào được lưu"
                    description="Thống kê luôn phản ánh trực tiếp dữ liệu thật trong SQLite cục bộ và không tạo số liệu hay biểu đồ giả. Khi bạn chủ động lưu lượt luyện tập hoặc nhận diện hợp lệ, danh sách gần đây sẽ hiển thị tại đây."
                  />
                </div>
              ) : (
                <div className="dashboard-recent-list" data-testid="dashboard-recent-list">
                  {recentAttempts.map((item) => {
                    const isPractice = item.kind === 'practice';
                    const scoreStr = formatNullableScore(item.overall_score);
                    return (
                      <div key={item.id} className="dashboard-recent-item">
                        <div className="dashboard-recent-main">
                          <div className="dashboard-recent-title">
                            <span className="history-item-id">#{item.id}</span>
                            <StatusBadge
                              variant={isPractice ? 'ok' : 'loading'}
                              label={isPractice ? 'Luyện tập' : 'Nhận diện'}
                            />
                            {item.is_mock && (
                              <StatusBadge variant="degraded" label="Mock · Synthetic" />
                            )}
                            <span>
                              {isPractice
                                ? item.target_display_label || item.target_term || '—'
                                : `Chữ cái: ${item.predicted_display_label || 'Chưa xác định'}`}
                            </span>
                          </div>
                          <span className="dashboard-recent-meta">
                            {formatUtcTimestampVi(item.created_at)}
                            {isPractice
                              ? ` · Phân loại: ${item.predicted_display_label || 'Chưa xác định'} · Tương đồng: ${
                                  scoreStr !== null ? `${scoreStr}/100` : 'Không đủ dữ liệu'
                                }`
                              : ` · Độ tin cậy: ${
                                  typeof item.confidence === 'number' &&
                                  Number.isFinite(item.confidence)
                                    ? `${(item.confidence * 100).toFixed(1)}%`
                                    : '—'
                                }`}
                          </span>
                        </div>

                        <Link
                          to={`/history?attempt=${item.id}`}
                          className="neo-btn neo-btn--sm"
                        >
                          <span>Xem chi tiết</span>
                          <ArrowRight size={14} strokeWidth={2.5} aria-hidden="true" />
                        </Link>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </NeoCard>

      <section aria-labelledby="dashboard-modules-heading">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            flexWrap: 'wrap',
            marginBottom: '14px',
          }}
        >
          <h2
            id="dashboard-modules-heading"
            style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800 }}
          >
            Các khu vực chức năng
          </h2>
          <StatusBadge variant="neutral" label="Hồ sơ cục bộ · Không đăng nhập" />
        </div>

        <div className="grid-3">
          {MODULE_LINKS.map((item) => (
            <NeoCard key={item.path} title={item.title} icon={item.icon} accent={item.accent}>
              <div className="module-card">
                <p className="module-card-desc">{item.description}</p>
                <div className="module-card-footer">
                  <StatusBadge variant="neutral" label={item.phaseLabel} />
                  <Link to={item.path} className="neo-btn neo-btn--sm">
                    <span>Mở trang</span>
                    <ArrowRight size={15} strokeWidth={2.5} aria-hidden="true" />
                  </Link>
                </div>
              </div>
            </NeoCard>
          ))}
        </div>
      </section>
    </div>
  );
}
