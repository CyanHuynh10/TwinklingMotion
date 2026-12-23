import { useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Info,
  Layers,
  Loader2,
  RefreshCw,
  Video,
} from 'lucide-react';
import { EmptyStatePanel } from './EmptyStatePanel';
import { NeoCard } from './NeoCard';
import { ReferenceSampleViewer } from './ReferenceSampleViewer';
import { StatusBadge } from './StatusBadge';
import {
  getAvailabilityStatusInfo,
  getRuntimeStatusInfo,
} from '../utils/practiceComparisonUtils';
import { isEligibleReference, isEligibleVocabulary } from '../services/practiceService';

/**
 * Bước 1 & 2 của luồng Luyện tập:
 * - Tách bạch siêu dữ liệu phạm vi 15 lớp VieSign-SI447 (is_runtime_data=false) khỏi dữ liệu Từ điển runtime.
 * - Chỉ cho phép chọn từ vựng in_scope & practice_ready và mẫu tham chiếu practice_ready thuộc đúng từ đó.
 * - Tái sử dụng ReferenceSampleViewer để xem trước mẫu đang chọn.
 */
export function PracticeCatalogPanel({
  configState,
  selectedVocabularyId,
  selectedReferenceId,
  onSelectVocabulary,
  onSelectReference,
  onRetryConfig,
  disabled = false,
  apiBaseUrl,
  fetchImpl,
}) {
  const [showScopeClasses, setShowScopeClasses] = useState(false);

  const config = configState.status === 'success' ? configState.data : null;
  const runtime = config?.runtime || null;
  const scope = config?.scope || null;
  const runtimeStatusInfo = getRuntimeStatusInfo(runtime?.status);

  const vocabularyList = Array.isArray(runtime?.vocabulary) ? runtime.vocabulary : [];
  const selectedVocabulary =
    vocabularyList.find((item) => item.id === selectedVocabularyId) || null;
  const selectedReference =
    selectedVocabulary && Array.isArray(selectedVocabulary.references)
      ? selectedVocabulary.references.find(
          (ref) => ref.id === selectedReferenceId && ref.vocabulary_id === selectedVocabulary.id
        ) || null
      : null;

  return (
    <div className="practice-catalog-stack">
      <NeoCard
        title="1. Chọn từ vựng & mẫu tham chiếu"
        icon={BookOpen}
        accent="yellow"
        action={
          configState.status === 'loading' ? (
            <StatusBadge variant="loading" label="Đang tải cấu hình" />
          ) : configState.status === 'error' ? (
            <StatusBadge variant="unreachable" label="Lỗi tải cấu hình" />
          ) : (
            <StatusBadge variant={runtimeStatusInfo.variant} label={runtimeStatusInfo.label} />
          )
        }
      >
        {configState.status === 'loading' && (
          <div className="dict-alert dict-alert--loading" role="status" aria-live="polite">
            <div className="dict-alert-head">
              <Loader2 size={18} strokeWidth={2.5} className="spin-icon" aria-hidden="true" />
              <strong>Đang tải cấu hình luyện tập từ backend...</strong>
            </div>
            <p className="dict-alert-desc">
              Đang đồng bộ danh mục Từ điển runtime, khả năng nhận diện và giới hạn clip từ{' '}
              <code className="code-inline">GET /api/practice/config</code>.
            </p>
          </div>
        )}

        {configState.status === 'error' && (
          <div className="dict-alert dict-alert--error" role="alert">
            <div className="dict-alert-head">
              <AlertTriangle size={18} strokeWidth={2.5} aria-hidden="true" />
              <strong>Không thể tải cấu hình Luyện tập</strong>
            </div>
            <p className="dict-alert-desc">{configState.error?.message}</p>
            {configState.error?.code && (
              <p className="dict-alert-code">
                Mã lỗi: <code className="code-inline">{configState.error.code}</code>
                {configState.error.httpStatus ? ` · HTTP ${configState.error.httpStatus}` : ''}
              </p>
            )}
            <button
              type="button"
              className="neo-btn neo-btn--sm"
              onClick={onRetryConfig}
            >
              <RefreshCw size={15} strokeWidth={2.5} aria-hidden="true" />
              <span>Thử tải lại cấu hình</span>
            </button>
          </div>
        )}

        {config && runtime && scope && (
          <div className="practice-config-body">
            {/* Hộp tách biệt rõ ràng giữa phạm vi mục tiêu (metadata) và dữ liệu runtime thật */}
            <div className="practice-scope-box" data-testid="practice-scope-box">
              <div className="practice-scope-head">
                <div className="practice-scope-title-wrap">
                  <Info size={16} strokeWidth={2.5} aria-hidden="true" />
                  <strong>
                    Phạm vi mục tiêu: {scope.target_class_count} lớp ({scope.dataset_partition})
                  </strong>
                  <StatusBadge variant="neutral" label="Chỉ siêu dữ liệu · Không phải mẫu runtime" />
                </div>
                <button
                  type="button"
                  className="neo-btn neo-btn--sm neo-btn--secondary"
                  aria-expanded={showScopeClasses}
                  onClick={() => setShowScopeClasses((prev) => !prev)}
                >
                  <span>{showScopeClasses ? 'Ẩn danh sách 15 lớp' : 'Xem 15 lớp mục tiêu'}</span>
                  {showScopeClasses ? (
                    <ChevronUp size={15} strokeWidth={2.5} aria-hidden="true" />
                  ) : (
                    <ChevronDown size={15} strokeWidth={2.5} aria-hidden="true" />
                  )}
                </button>
              </div>

              <dl className="practice-runtime-counters">
                <div className="practice-counter-pill">
                  <dt>Từ vựng runtime</dt>
                  <dd data-testid="runtime-total-vocab">{runtime.total_dictionary_vocabulary}</dd>
                </div>
                <div className="practice-counter-pill">
                  <dt>Trong phạm vi</dt>
                  <dd>{runtime.in_scope_vocabulary_count}</dd>
                </div>
                <div className="practice-counter-pill">
                  <dt>Từ sẵn sàng luyện tập</dt>
                  <dd data-testid="runtime-ready-vocab">{runtime.practice_ready_vocabulary_count}</dd>
                </div>
                <div className="practice-counter-pill">
                  <dt>Mẫu đủ điều kiện</dt>
                  <dd data-testid="runtime-ready-refs">{runtime.practice_ready_reference_count}</dd>
                </div>
                {runtime.out_of_scope_vocabulary_count > 0 && (
                  <div className="practice-counter-pill practice-counter-pill--warn">
                    <dt>Ngoài phạm vi</dt>
                    <dd>{runtime.out_of_scope_vocabulary_count}</dd>
                  </div>
                )}
              </dl>

              {showScopeClasses && (
                <div className="practice-scope-chips" aria-label="15 lớp mục tiêu VieSign-SI447">
                  <p className="practice-scope-note">
                    Đây chỉ là danh mục lớp được phê duyệt cho đồ án (is_runtime_data = false); hệ
                    thống không tạo mẫu giả từ danh sách này.
                  </p>
                  <div className="practice-chip-grid">
                    {scope.target_classes.map((cls) => (
                      <span key={cls.canonical_class} className="practice-scope-chip">
                        {cls.display_label}
                        <code className="practice-scope-chip-code">{cls.canonical_class}</code>
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Thông báo trạng thái runtime trung thực */}
            {runtime.status === 'empty' ? (
              <EmptyStatePanel
                icon={BookOpen}
                title="Chưa có từ vựng hoặc mẫu tham chiếu trong Từ điển runtime"
                description={
                  runtime.notice ||
                  'Cơ sở dữ liệu Từ điển cục bộ hiện có 0 từ vựng và 0 mẫu tham chiếu. Chức năng ghi clip, tải video và đánh giá luyện tập tạm khóa cho đến khi có mẫu tham chiếu hợp lệ thuộc phạm vi 15 lớp VieSign-SI447.'
                }
                phaseNote="Không tự sinh mẫu giả · Phạm vi 15 lớp ở trên chỉ là siêu dữ liệu tham khảo."
              >
                <div className="empty-state-actions">
                  <button
                    type="button"
                    className="neo-btn neo-btn--sm neo-btn--secondary"
                    onClick={onRetryConfig}
                  >
                    <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
                    <span>Kiểm tra lại Từ điển runtime</span>
                  </button>
                </div>
              </EmptyStatePanel>
            ) : (
              <>
                {(runtime.status === 'partial' || runtime.status === 'no_eligible_references') && (
                  <div className="dict-alert dict-alert--info" role="status">
                    <div className="dict-alert-head">
                      <AlertTriangle size={18} strokeWidth={2.5} aria-hidden="true" />
                      <strong>{runtimeStatusInfo.label}</strong>
                    </div>
                    <p className="dict-alert-desc">{runtime.notice}</p>
                  </div>
                )}

                {/* Danh sách từ vựng runtime */}
                <div className="practice-selector-section">
                  <div className="practice-section-head">
                    <h4 className="sample-subheading">Danh sách từ vựng trong Từ điển runtime</h4>
                    <button
                      type="button"
                      className="neo-btn neo-btn--sm neo-btn--secondary"
                      onClick={onRetryConfig}
                      disabled={disabled}
                    >
                      <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
                      <span>Làm mới</span>
                    </button>
                  </div>

                  <ul className="practice-vocab-grid" aria-label="Danh sách từ vựng luyện tập">
                    {vocabularyList.map((vocab) => {
                      const eligible = isEligibleVocabulary(vocab);
                      const isSelected = eligible && vocab.id === selectedVocabularyId;
                      return (
                        <li key={vocab.id}>
                          <button
                            type="button"
                            className={`vocab-item-btn practice-vocab-btn ${
                              isSelected ? 'is-selected' : ''
                            } ${!eligible ? 'is-disabled' : ''}`.trim()}
                            aria-pressed={isSelected}
                            disabled={!eligible || disabled}
                            onClick={() => eligible && onSelectVocabulary(vocab.id)}
                          >
                            <div className="vocab-item-head">
                              <span className="vocab-item-term">{vocab.term}</span>
                              <span className="vocab-item-id">ID #{vocab.id}</span>
                            </div>
                            <div className="vocab-item-counts">
                              {vocab.in_scope ? (
                                <StatusBadge
                                  variant={vocab.practice_ready ? 'ok' : 'degraded'}
                                  label={
                                    vocab.practice_ready
                                      ? `${vocab.practice_ready_reference_count}/${vocab.reference_count} mẫu sẵn sàng`
                                      : 'Chưa có mẫu đủ điều kiện'
                                  }
                                />
                              ) : (
                                <StatusBadge variant="neutral" label="Ngoài phạm vi 15 lớp" />
                              )}
                            </div>
                            {!vocab.in_scope && vocab.scope_reason && (
                              <span className="practice-item-reason">{vocab.scope_reason}</span>
                            )}
                            {vocab.in_scope && !vocab.practice_ready && (
                              <span className="practice-item-reason">
                                Cần ít nhất một mẫu có Landmarks hợp lệ để luyện tập.
                              </span>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>

                {/* Bộ chọn mẫu tham chiếu thuộc đúng từ vựng đã chọn */}
                {selectedVocabulary && (
                  <div className="practice-selector-section">
                    <h4 className="sample-subheading">
                      Chọn mẫu tham chiếu cho từ “{selectedVocabulary.term}”
                    </h4>
                    <div
                      className="sample-selector-list"
                      role="group"
                      aria-label={`Danh sách mẫu tham chiếu của từ ${selectedVocabulary.term}`}
                    >
                      {selectedVocabulary.references.map((ref, idx) => {
                        const eligibleRef = isEligibleReference(ref, selectedVocabulary.id);
                        const isActive = eligibleRef && ref.id === selectedReferenceId;
                        const availInfo = getAvailabilityStatusInfo(ref.availability_status);
                        return (
                          <button
                            key={ref.id}
                            type="button"
                            className={`sample-tab-btn practice-ref-btn ${
                              isActive ? 'is-active' : ''
                            } ${!eligibleRef ? 'is-disabled' : ''}`.trim()}
                            aria-pressed={isActive}
                            disabled={!eligibleRef || disabled}
                            onClick={() => eligibleRef && onSelectReference(ref.id)}
                          >
                            <span className="sample-tab-title">
                              Mẫu #{idx + 1} (ID {ref.id})
                            </span>
                            <span className="sample-tab-meta">
                              <Video size={12} strokeWidth={2.5} aria-hidden="true" />{' '}
                              {ref.video?.available ? 'Có video' : 'Không video'} ·{' '}
                              <Layers size={12} strokeWidth={2.5} aria-hidden="true" />{' '}
                              {availInfo.label}
                            </span>
                            {!eligibleRef && ref.reason && (
                              <span className="practice-ref-reason">{ref.reason}</span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </NeoCard>

      {/* Bước 2: Xem mẫu tham chiếu đã chọn (tái sử dụng ReferenceSampleViewer) */}
      {selectedVocabulary && selectedReference && (
        <NeoCard
          title={`2. Xem mẫu tham chiếu · ${selectedVocabulary.term} (Mẫu #${selectedReference.id})`}
          icon={Video}
          accent="lavender"
          action={<StatusBadge variant="ok" label="Mẫu hợp lệ" />}
        >
          <ReferenceSampleViewer
            sample={selectedReference}
            vocabularyTerm={selectedVocabulary.term}
            apiBaseUrl={apiBaseUrl}
            fetchImpl={fetchImpl}
          />
        </NeoCard>
      )}
    </div>
  );
}
