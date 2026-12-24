import { Link, useInRouterContext } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Compass,
  Cpu,
  FlaskConical,
  Hand,
  Info,
  Loader2,
  Move,
  Save,
  ShieldAlert,
  Target,
} from 'lucide-react';
import { NeoCard } from './NeoCard';
import { StatusBadge } from './StatusBadge';
import { formatUtcTimestampVi } from '../services/historyService';
import {
  PRACTICE_CRITERIA_ORDER,
  formatCoveragePercent,
  formatGroupLabelVi,
  formatNullableScore,
  formatTimestampMs,
  getSeverityInfo,
} from '../utils/practiceComparisonUtils';

const CRITERION_ICONS = {
  position: Target,
  hand_shape: Hand,
  motion_direction: Compass,
  motion_amplitude: Move,
};

/**
 * Hiển thị kết quả đánh giá Practice tách biệt rõ ràng:
 * 1. Nhận diện từ vựng (recognition) độc lập hoàn toàn với điểm tương đồng.
 * 2. Điểm tương đồng tổng thể & 4 tiêu chí provisional, sai lệch theo nhóm và phản hồi chi tiết.
 */
export function PracticeResultsPanel({
  evaluation,
  onJumpToPeakPair,
  focusedGroupName = null,
  onSelectFocusGroup = null,
  onSaveCurrentEvaluation = null,
  isSavingCurrent = false,
}) {
  const inRouter = useInRouterContext();
  if (!evaluation) {
    return null;
  }

  const { target, recognition, analysis, interpretation } = evaluation;
  const overallDisplay = formatNullableScore(analysis?.overall_score);
  const isMock = recognition?.is_mock === true;
  const isPersisted = evaluation.persisted === true;
  const saveStatus = evaluation.save_status || (isPersisted ? 'saved' : 'not_requested');
  const savedAttemptId = evaluation.attempt_id ?? null;
  const historyHref = savedAttemptId ? `/history?attempt=${savedAttemptId}` : '/history';
  const criteriaMap = analysis?.criteria || {};
  const groupDeviations = Array.isArray(analysis?.group_deviations)
    ? analysis.group_deviations
    : [];
  const feedbackItems = Array.isArray(analysis?.feedback) ? analysis.feedback : [];

  return (
    <div className="practice-results-stack" data-testid="practice-results-panel">
      {/* Banner trạng thái lưu lịch sử opt-in */}
      <div
        className={`save-status-banner ${
          isPersisted ? 'save-status-banner--saved' : 'save-status-banner--neutral'
        }`}
        style={{ marginTop: 0 }}
        role="status"
        aria-live="polite"
        data-testid="practice-save-status-banner"
      >
        <div className="save-status-copy">
          <div className="save-status-title">
            {isPersisted ? (
              <CheckCircle2 size={18} strokeWidth={2.5} aria-hidden="true" />
            ) : (
              <Info size={18} strokeWidth={2.5} aria-hidden="true" />
            )}
            <span>
              {isPersisted
                ? saveStatus === 'already_saved'
                  ? `Lượt đánh giá đã được lưu trước đó (idempotent · #${savedAttemptId ?? '—'})`
                  : `Đã lưu lượt đánh giá vào lịch sử SQLite (#${savedAttemptId ?? '—'})`
                : 'Đánh giá chỉ đọc — chưa lưu vào lịch sử SQLite'}
            </span>
          </div>
          <p className="save-status-desc">
            {isPersisted
              ? `${
                  evaluation.saved_at ? `Lưu lúc ${formatUtcTimestampVi(evaluation.saved_at)} · ` : ''
                }Video gốc của bạn không được lưu trữ; chỉ kết quả do server tính và liên kết Landmarks được lưu.`
              : 'Mặc định đánh giá không tự ghi DB. Bạn có thể chủ động lưu đúng lượt kết quả này vào lịch sử cục bộ nếu muốn.'}
          </p>
        </div>

        <div className="control-row">
          {isPersisted && savedAttemptId ? (
            inRouter ? (
              <Link
                to={historyHref}
                className="neo-btn neo-btn--sm"
                data-testid="practice-view-saved-history-link"
              >
                <span>Xem chi tiết lịch sử #{savedAttemptId}</span>
                <ArrowRight size={14} strokeWidth={2.5} aria-hidden="true" />
              </Link>
            ) : (
              <a
                href={historyHref}
                className="neo-btn neo-btn--sm"
                data-testid="practice-view-saved-history-link"
              >
                <span>Xem chi tiết lịch sử #{savedAttemptId}</span>
                <ArrowRight size={14} strokeWidth={2.5} aria-hidden="true" />
              </a>
            )
          ) : (
            typeof onSaveCurrentEvaluation === 'function' && (
              <button
                type="button"
                className="neo-btn neo-btn--sm"
                disabled={isSavingCurrent}
                onClick={onSaveCurrentEvaluation}
                data-testid="practice-save-existing-btn"
              >
                {isSavingCurrent ? (
                  <>
                    <Loader2 size={14} strokeWidth={2.5} className="spin-icon" aria-hidden="true" />
                    <span>Đang lưu...</span>
                  </>
                ) : (
                  <>
                    <Save size={14} strokeWidth={2.5} aria-hidden="true" />
                    <span>Lưu lượt này vào lịch sử</span>
                  </>
                )}
              </button>
            )
          )}
        </div>
      </div>
      {/* Khối 1: Kết quả nhận diện từ vựng — ĐỘC LẬP với phân tích tương đồng */}
      <NeoCard
        title="Kết quả nhận diện từ vựng (độc lập)"
        icon={Cpu}
        accent={isMock ? 'yellow' : 'default'}
        action={
          isMock ? (
            <StatusBadge variant="degraded" label="Chế độ giả lập (Mock Mode)" />
          ) : recognition?.status === 'ok' ? (
            <StatusBadge variant="ok" label="Real Mode" />
          ) : recognition?.status === 'rejected' ? (
            <StatusBadge variant="degraded" label="Bị từ chối nhận diện" />
          ) : (
            <StatusBadge variant="neutral" label="Real Mode · Chưa có model" />
          )
        }
      >
        <div className="practice-recognition-body" data-testid="practice-recognition-section">
          {isMock && (
            <div className="mock-banner" role="note" aria-label="Cảnh báo chế độ giả lập">
              <div className="mock-banner-head">
                <FlaskConical size={18} strokeWidth={2.5} aria-hidden="true" />
                <strong>Chế độ giả lập (Mock Mode · Synthetic)</strong>
              </div>
              <p className="mock-banner-text">
                Nhãn <code className="code-inline">{recognition.label || 'mock'}</code> và{' '}
                <code className="code-inline">mock_score</code> chỉ là đầu ra tổng hợp giả lập để
                kiểm thử hợp đồng API — <strong>không phải</strong> độ tin cậy của model thật và{' '}
                <strong>không</strong> chấm đúng/sai ký hiệu.
              </p>
            </div>
          )}

          {recognition?.status === 'unavailable' && (
            <div className="result-state-box result-state-box--warn" role="status">
              <div className="result-state-head">
                <ShieldAlert size={18} strokeWidth={2.5} aria-hidden="true" />
                <strong>
                  Kết quả nhận diện: {recognition.display_label || 'Chưa xác định'}
                </strong>
              </div>
              <p className="result-state-desc">{recognition.notice}</p>
              {recognition.reason && (
                <p className="result-code-line">
                  Lý do: <code className="code-inline">{recognition.reason}</code> · Chế độ:{' '}
                  <code className="code-inline">{recognition.mode}</code> (không tự fallback sang
                  Mock Mode).
                </p>
              )}
            </div>
          )}

          {recognition?.status === 'rejected' && (
            <div className="result-state-box result-state-box--warn" role="status">
              <div className="result-state-head">
                <AlertTriangle size={18} strokeWidth={2.5} aria-hidden="true" />
                <strong>
                  Kết quả nhận diện: {recognition.display_label || 'Chưa xác định'}
                </strong>
              </div>
              <p className="result-state-desc">{recognition.notice}</p>
              {recognition.reason && (
                <p className="result-code-line">
                  Mã lý do: <code className="code-inline">{recognition.reason}</code>
                </p>
              )}
            </div>
          )}

          {recognition?.status === 'ok' && (
            <div className="prediction-highlight">
              <div className="prediction-col">
                <span className="prediction-caption">
                  {isMock ? 'Nhãn giả lập (Mock)' : 'Nhãn từ vựng dự đoán'}
                </span>
                <p className="prediction-label" data-testid="practice-recognition-label">
                  {recognition.label ?? recognition.display_label ?? 'Chưa xác định'}
                </p>
                {!isMock && typeof recognition.matches_target === 'boolean' && (
                  <div style={{ marginTop: '8px' }}>
                    <StatusBadge
                      variant={recognition.matches_target ? 'ok' : 'degraded'}
                      label={
                        recognition.matches_target
                          ? `Khớp từ mục tiêu (${target?.display_label || target?.term})`
                          : `Khác từ mục tiêu (${target?.display_label || target?.term})`
                      }
                    />
                  </div>
                )}
              </div>

              <div className="prediction-col prediction-col--score">
                {isMock ? (
                  <>
                    <span className="prediction-caption">
                      Điểm tổng hợp giả lập (mock_score · synthetic)
                    </span>
                    <p className="prediction-score" data-testid="practice-recognition-mock-score">
                      {typeof recognition.mock_score === 'number' &&
                      Number.isFinite(recognition.mock_score)
                        ? recognition.mock_score.toFixed(3)
                        : '—'}
                    </p>
                    <p className="result-notice-vi" style={{ marginTop: '6px' }}>
                      {recognition.score_note ||
                        'Giá trị giả lập để kiểm thử, không phải độ tin cậy mô hình thật.'}
                    </p>
                  </>
                ) : (
                  <>
                    <span className="prediction-caption">Độ tin cậy phân loại (confidence)</span>
                    <p className="prediction-score" data-testid="practice-recognition-confidence">
                      {typeof recognition.confidence === 'number' &&
                      Number.isFinite(recognition.confidence)
                        ? `${(recognition.confidence * 100).toFixed(1)}%`
                        : '—'}
                    </p>
                  </>
                )}
              </div>
            </div>
          )}

          <dl className="meta-list meta-list--compact">
            <div className="meta-item">
              <dt className="meta-label">Từ mục tiêu &amp; Mẫu</dt>
              <dd className="meta-value">
                {target?.term} (Mẫu #{target?.reference_id})
              </dd>
            </div>
            <div className="meta-item">
              <dt className="meta-label">Chế độ &amp; Adapter</dt>
              <dd className="meta-value">
                {recognition?.mode} · {recognition?.adapter}
              </dd>
            </div>
          </dl>
        </div>
      </NeoCard>

      {/* Khối 2: Phân tích tương đồng 4 tiêu chí DTW (Provisional) */}
      <NeoCard
        title="Phân tích mức tương đồng 4 tiêu chí (DTW)"
        icon={Target}
        accent="cyan"
        action={
          <StatusBadge
            variant={analysis?.status === 'ok' ? 'ok' : 'degraded'}
            label={
              analysis?.provisional
                ? `Provisional · ${analysis.config_version}`
                : analysis?.status === 'ok'
                  ? 'Đủ dữ liệu đối chiếu'
                  : 'Không đủ dữ liệu'
            }
          />
        }
      >
        <div className="practice-analysis-body" data-testid="practice-analysis-section">
          {/* Điểm tổng thể + giải thích provisional bắt buộc */}
          <div className="practice-overall-grid">
            <div className="practice-overall-card">
              <span className="prediction-caption">Điểm tương đồng tổng thể (0–100)</span>
              <p className="practice-overall-value" data-testid="practice-overall-score">
                {overallDisplay !== null ? `${overallDisplay} / 100` : 'Không đủ dữ liệu'}
              </p>
              {overallDisplay === null && (
                <p className="practice-overall-reason" data-testid="practice-overall-reason">
                  {analysis?.overall_reason ||
                    'Ít nhất một tiêu chí không đủ dữ liệu nên điểm tổng thể giữ trạng thái trống (—), không quy đổi sang 0 hoặc 100.'}
                </p>
              )}
              <div className="practice-overall-badges">
                <StatusBadge variant="neutral" label="Không đặt ngưỡng đạt/trượt" />
                <StatusBadge
                  variant={isPersisted ? 'ok' : 'neutral'}
                  label={
                    isPersisted
                      ? saveStatus === 'already_saved'
                        ? `Đã lưu (idempotent · #${savedAttemptId ?? '—'})`
                        : `Đã lưu lịch sử (#${savedAttemptId ?? '—'})`
                      : 'Chỉ đọc · Chưa lưu lịch sử'
                  }
                />
              </div>
            </div>

            <div className="practice-interpretation-box" role="note">
              <div className="practice-interpretation-head">
                <Info size={16} strokeWidth={2.5} aria-hidden="true" />
                <strong>Ý nghĩa điểm tương đồng (Provisional)</strong>
              </div>
              <p className="practice-interpretation-text">
                {interpretation?.notice ||
                  'Điểm phân tích 0–100 chỉ phản ánh mức tương đồng tương đối với mẫu tham chiếu đã chọn theo tham số provisional; không khẳng định đúng ký hiệu VSL và tách độc lập với kết quả phân loại.'}
              </p>
              <p className="practice-interpretation-meta">
                Cấu hình: <code className="code-inline">{analysis?.config_version}</code> · Hiệu
                chỉnh: <code className="code-inline">{analysis?.calibration_status}</code> · Đường
                đi DTW: <strong>{analysis?.alignment?.path_length ?? 0} cặp khung</strong>
              </p>
            </div>
          </div>

          {/* Lưới 4 tiêu chí bắt buộc — không thêm tốc độ/trình tự/biểu cảm */}
          <div className="grid-4 practice-criteria-grid" aria-label="Bốn tiêu chí phân tích tương đồng">
            {PRACTICE_CRITERIA_ORDER.map((meta) => {
              const Icon = CRITERION_ICONS[meta.key] || Target;
              const item = criteriaMap[meta.key] || null;
              const formattedScore = formatNullableScore(item?.score);
              const isUnavailable = !item || item.status !== 'ok' || formattedScore === null;

              return (
                <div
                  key={meta.key}
                  className={`practice-criterion-card ${isUnavailable ? 'is-unavailable' : ''}`.trim()}
                  data-testid={`criterion-card-${meta.key}`}
                >
                  <div className="practice-criterion-head">
                    <span className="practice-criterion-title">
                      <Icon size={15} strokeWidth={2.5} aria-hidden="true" />
                      <span>{meta.label}</span>
                    </span>
                    <StatusBadge
                      variant={isUnavailable ? 'neutral' : 'ok'}
                      label={isUnavailable ? 'Không đủ dữ liệu' : 'Đạt dữ liệu'}
                    />
                  </div>
                  <p className="practice-criterion-method">{meta.methodLabel}</p>
                  <p
                    className="practice-criterion-score"
                    data-testid={`criterion-score-${meta.key}`}
                  >
                    {formattedScore !== null ? `${formattedScore} / 100` : '—'}
                  </p>
                  <div className="practice-criterion-meta">
                    <span>Độ phủ: {formatCoveragePercent(item?.coverage)}</span>
                    {Number.isInteger(item?.valid_observations) &&
                      Number.isInteger(item?.total_observations) && (
                        <span>
                          Quan sát: {item.valid_observations}/{item.total_observations}
                        </span>
                      )}
                  </div>
                  {isUnavailable && item?.reason && (
                    <p className="practice-criterion-reason">Lý do: {item.reason}</p>
                  )}
                </div>
              );
            })}
          </div>

          {/* Sai lệch theo nhóm mốc (group_deviations) */}
          {groupDeviations.length > 0 && (
            <div className="practice-subsection">
              <div className="practice-section-head">
                <h4 className="sample-subheading">Phân tích sai lệch theo nhóm bộ phận</h4>
                {focusedGroupName && typeof onSelectFocusGroup === 'function' && (
                  <button
                    type="button"
                    className="neo-btn neo-btn--sm neo-btn--secondary"
                    onClick={() => onSelectFocusGroup(null)}
                  >
                    Hiện tất cả nhóm lệch trên Skeleton
                  </button>
                )}
              </div>

              <div className="practice-groups-grid">
                {groupDeviations.map((group) => {
                  const sev = getSeverityInfo(group.severity);
                  const isFocused = focusedGroupName === group.group_name;
                  const topLandmarks = Array.isArray(group.top_deviating_landmarks)
                    ? group.top_deviating_landmarks.slice(0, 3)
                    : [];

                  return (
                    <div
                      key={group.group_name}
                      className={`practice-group-card ${isFocused ? 'is-focused' : ''}`.trim()}
                      data-testid={`group-deviation-${group.group_name}`}
                    >
                      <div className="practice-group-head">
                        <strong>{formatGroupLabelVi(group.group_name)}</strong>
                        <StatusBadge variant={sev.variant} label={sev.label} />
                      </div>
                      <p className="practice-group-meta">
                        Độ phủ: {formatCoveragePercent(group.coverage)} · Vị trí:{' '}
                        {formatNullableScore(group.position_score) ?? '—'} · Hình dạng tay:{' '}
                        {formatNullableScore(group.hand_shape_score) ?? '—'}
                      </p>

                      {topLandmarks.length > 0 && (
                        <ul className="practice-landmark-list">
                          {topLandmarks.map((lm) => (
                            <li key={`${group.group_name}-${lm.point_index}`}>
                              <code className="code-inline">{lm.name}</code> (#{lm.point_index}) ·
                              lệch TB {Number(lm.mean_distance).toFixed(2)}
                            </li>
                          ))}
                        </ul>
                      )}

                      <div className="practice-group-actions">
                        {group.peak_frame_pair && typeof onJumpToPeakPair === 'function' && (
                          <button
                            type="button"
                            className="neo-btn neo-btn--sm"
                            onClick={() => onJumpToPeakPair(group.peak_frame_pair, group.group_name)}
                          >
                            Xem mốc lệch nhất (
                            {formatTimestampMs(group.peak_frame_pair.user_timestamp_ms)})
                          </button>
                        )}
                        {group.status === 'ok' && typeof onSelectFocusGroup === 'function' && (
                          <button
                            type="button"
                            className={`neo-btn neo-btn--sm ${
                              isFocused ? 'neo-btn--cyan' : 'neo-btn--secondary'
                            }`}
                            aria-pressed={isFocused}
                            onClick={() =>
                              onSelectFocusGroup(isFocused ? null : group.group_name)
                            }
                          >
                            {isFocused ? 'Đang lọc nhóm này' : 'Lọc vùng này'}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Phản hồi cụ thể từ backend */}
          {feedbackItems.length > 0 && (
            <div className="practice-subsection">
              <h4 className="sample-subheading">Phản hồi chi tiết từ bộ phân tích</h4>
              <ul className="practice-feedback-list" data-testid="practice-feedback-list">
                {feedbackItems.map((fb, idx) => {
                  const sev = getSeverityInfo(fb.severity);
                  return (
                    <li key={`${fb.code}-${fb.group || 'all'}-${idx}`} className="practice-feedback-item">
                      <div className="practice-feedback-head">
                        <StatusBadge variant={sev.variant} label={sev.label} />
                        {fb.group && (
                          <span className="practice-feedback-group">
                            {formatGroupLabelVi(fb.group)}
                          </span>
                        )}
                      </div>
                      <p className="practice-feedback-msg">{fb.message}</p>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      </NeoCard>
    </div>
  );
}
