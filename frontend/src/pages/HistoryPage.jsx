import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  FileSearch,
  History,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { EmptyStatePanel } from '../components/EmptyStatePanel';
import { HistoryDetailPanel } from '../components/HistoryDetailPanel';
import { NeoCard } from '../components/NeoCard';
import { StatusBadge } from '../components/StatusBadge';
import { resolveApiBaseUrl } from '../services/apiConfig';
import {
  HISTORY_LIMITS,
  fetchHistoryDetail,
  fetchHistoryList,
  formatUtcTimestampVi,
  isAbortError,
} from '../services/historyService';
import { formatNullableScore } from '../utils/practiceComparisonUtils';
import '../styles/dictionary.css';
import '../styles/practice.css';
import '../styles/history-settings.css';

const FILTER_OPTIONS = [
  { key: 'all', label: 'Tất cả', kind: null },
  { key: 'practice', label: 'Luyện tập', kind: 'practice' },
  { key: 'recognition', label: 'Nhận diện chữ cái', kind: 'recognition' },
];

function parseAttemptIdParam(raw) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw.trim())) {
    return null;
  }
  const num = Number.parseInt(raw.trim(), 10);
  return Number.isInteger(num) && num >= 1 ? num : null;
}

export function HistoryPage({
  apiBaseUrl = resolveApiBaseUrl(),
  fetchImpl = globalThis.fetch,
  pageSize = HISTORY_LIMITS.defaultPageSize,
} = {}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const attemptParam = parseAttemptIdParam(searchParams.get('attempt'));

  const [filterKind, setFilterKind] = useState(null); // null | 'practice' | 'recognition'
  const [offset, setOffset] = useState(0);
  const [selectedAttemptId, setSelectedAttemptId] = useState(attemptParam);

  const [listState, setListState] = useState({
    status: 'loading', // loading | ready | error
    data: null,
    error: null,
  });

  const [detailState, setDetailState] = useState({
    status: 'idle', // idle | loading | ready | error
    data: null,
    error: null,
  });

  const listAbortRef = useRef(null);
  const listSeqRef = useRef(0);
  const detailAbortRef = useRef(null);
  const detailSeqRef = useRef(0);

  useEffect(() => {
    if (attemptParam !== null && attemptParam !== selectedAttemptId) {
      setSelectedAttemptId(attemptParam);
    }
  }, [attemptParam, selectedAttemptId]);

  const loadHistoryList = useCallback(async () => {
    if (listAbortRef.current) {
      listAbortRef.current.abort();
      listAbortRef.current = null;
    }
    const seq = listSeqRef.current + 1;
    listSeqRef.current = seq;
    const controller = new AbortController();
    listAbortRef.current = controller;

    setListState((prev) => ({
      status: 'loading',
      data: prev.data,
      error: null,
    }));

    try {
      const data = await fetchHistoryList({
        kind: filterKind,
        limit: pageSize,
        offset,
        apiBaseUrl,
        fetchImpl,
        signal: controller.signal,
      });

      if (listSeqRef.current !== seq) {
        return;
      }

      setListState({ status: 'ready', data, error: null });

      // Nếu chưa chọn bản ghi nào và không có ?attempt trên URL, tự chọn mục đầu tiên để xem chi tiết
      setSelectedAttemptId((prevId) => {
        if (prevId !== null) {
          return prevId;
        }
        return data.items.length > 0 ? data.items[0].id : null;
      });
    } catch (error) {
      if (isAbortError(error) || listSeqRef.current !== seq) {
        return;
      }
      setListState({
        status: 'error',
        data: null,
        error: {
          code: error?.code || 'history_list_error',
          httpStatus: error?.httpStatus ?? null,
          message: error?.message || 'Không thể tải danh sách lịch sử từ backend.',
        },
      });
    } finally {
      if (listAbortRef.current === controller) {
        listAbortRef.current = null;
      }
    }
  }, [apiBaseUrl, fetchImpl, filterKind, offset, pageSize]);

  const loadHistoryDetail = useCallback(
    async (attemptId) => {
      if (detailAbortRef.current) {
        detailAbortRef.current.abort();
        detailAbortRef.current = null;
      }
      const seq = detailSeqRef.current + 1;
      detailSeqRef.current = seq;

      if (!attemptId) {
        setDetailState({ status: 'idle', data: null, error: null });
        return;
      }

      const controller = new AbortController();
      detailAbortRef.current = controller;

      setDetailState((prev) => ({
        status: 'loading',
        data: prev.data?.id === attemptId ? prev.data : null,
        error: null,
      }));

      try {
        const detail = await fetchHistoryDetail(attemptId, {
          apiBaseUrl,
          fetchImpl,
          signal: controller.signal,
        });

        if (detailSeqRef.current !== seq) {
          return;
        }

        setDetailState({ status: 'ready', data: detail, error: null });
      } catch (error) {
        if (isAbortError(error) || detailSeqRef.current !== seq) {
          return;
        }
        setDetailState({
          status: 'error',
          data: null,
          error: {
            code: error?.code || 'history_detail_error',
            httpStatus: error?.httpStatus ?? null,
            message: error?.message || 'Không thể tải chi tiết bản ghi lịch sử.',
          },
        });
      } finally {
        if (detailAbortRef.current === controller) {
          detailAbortRef.current = null;
        }
      }
    },
    [apiBaseUrl, fetchImpl]
  );

  useEffect(() => {
    loadHistoryList();
    return () => {
      listSeqRef.current += 1;
      if (listAbortRef.current) {
        listAbortRef.current.abort();
        listAbortRef.current = null;
      }
    };
  }, [loadHistoryList]);

  useEffect(() => {
    loadHistoryDetail(selectedAttemptId);
    return () => {
      detailSeqRef.current += 1;
      if (detailAbortRef.current) {
        detailAbortRef.current.abort();
        detailAbortRef.current = null;
      }
    };
  }, [loadHistoryDetail, selectedAttemptId]);

  const handleSelectFilter = (nextKind) => {
    if (nextKind === filterKind && offset === 0) {
      return;
    }
    setFilterKind(nextKind);
    setOffset(0);
  };

  const handleSelectAttempt = (attemptId) => {
    setSelectedAttemptId(attemptId);
    setSearchParams({ attempt: String(attemptId) }, { replace: true });
  };

  const items = listState.data?.items || [];
  const total = listState.data?.total ?? 0;
  const hasMore = listState.data?.has_more === true;
  const canPrev = offset > 0;
  const rangeStart = total > 0 ? offset + 1 : 0;
  const rangeEnd = total > 0 ? Math.min(offset + items.length, total) : 0;

  return (
    <div className="page-stack">
      <section className="page-hero" aria-labelledby="history-hero-title">
        <span className="page-hero-eyebrow">LỊCH SỬ CỤC BỘ · HỒ SƠ MẶC ĐỊNH</span>
        <h2 id="history-hero-title" className="page-hero-title">
          Lịch sử nhận diện và luyện tập
        </h2>
        <p className="page-hero-desc">
          Tra cứu các lượt nhận diện chữ cái và luyện tập từ vựng đã được bạn chủ động lưu trong
          SQLite cục bộ, sắp xếp mới nhất trước và hiển thị trung thực trạng thái mô hình, điểm
          tương đồng provisional cùng tình trạng tài nguyên.
        </p>
      </section>

      <div className="history-layout">
        {/* Cột trái: Bộ lọc + Danh sách phân trang */}
        <NeoCard
          title="Danh sách lượt đã lưu"
          icon={History}
          accent="cyan"
          action={
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <StatusBadge
                variant={
                  listState.status === 'loading'
                    ? 'loading'
                    : listState.status === 'error'
                      ? 'unreachable'
                      : total > 0
                        ? 'ok'
                        : 'neutral'
                }
                label={
                  listState.status === 'loading'
                    ? 'Đang tải...'
                    : listState.status === 'error'
                      ? 'Lỗi tải dữ liệu'
                      : `${total} bản ghi`
                }
              />
              <button
                type="button"
                className="neo-btn neo-btn--sm neo-btn--secondary"
                disabled={listState.status === 'loading'}
                onClick={loadHistoryList}
              >
                <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
                <span>Làm mới</span>
              </button>
            </div>
          }
        >
          <div className="history-toolbar">
            <div
              className="history-filter-tabs"
              role="group"
              aria-label="Lọc lịch sử theo loại lượt"
            >
              {FILTER_OPTIONS.map((opt) => {
                const isActive = filterKind === opt.kind;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    className={`neo-btn neo-btn--sm ${
                      isActive ? 'neo-btn--cyan' : 'neo-btn--secondary'
                    }`}
                    aria-pressed={isActive}
                    data-testid={`history-filter-${opt.key}`}
                    onClick={() => handleSelectFilter(opt.kind)}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {listState.status === 'loading' && !listState.data && (
            <div className="dict-alert dict-alert--loading" role="status" aria-live="polite">
              <div className="dict-alert-head">
                <Loader2 size={18} strokeWidth={2.5} className="spin-icon" aria-hidden="true" />
                <strong>Đang tải lịch sử từ GET /api/history...</strong>
              </div>
            </div>
          )}

          {listState.status === 'error' && listState.error && (
            <div className="dict-alert dict-alert--error" role="alert" data-testid="history-list-error">
              <div className="dict-alert-head">
                <AlertTriangle size={18} strokeWidth={2.5} aria-hidden="true" />
                <strong>Không tải được danh sách lịch sử</strong>
              </div>
              <p className="dict-alert-desc">{listState.error.message}</p>
              <button
                type="button"
                className="neo-btn neo-btn--sm neo-btn--secondary"
                style={{ marginTop: '10px' }}
                onClick={loadHistoryList}
              >
                <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
                <span>Thử lại</span>
              </button>
            </div>
          )}

          {listState.status === 'ready' && items.length === 0 && (
            <div data-testid="history-empty-state">
              <EmptyStatePanel
                icon={ClipboardList}
                title={
                  filterKind === 'practice'
                    ? 'Chưa có lượt luyện tập nào được lưu'
                    : filterKind === 'recognition'
                      ? 'Chưa có lượt nhận diện chữ cái nào được lưu'
                      : 'Chưa có bản ghi lịch sử nào trong SQLite cục bộ'
                }
                description={
                  filterKind === null
                    ? 'Ứng dụng không tự lưu từng khung hình webcam hoặc kết quả xem thử. Chỉ các lượt bạn chủ động lưu tại trang Luyện tập hoặc Nhận diện (khi có model thật) mới xuất hiện ở đây.'
                    : 'Không có bản ghi nào khớp với bộ lọc hiện tại. Hãy chọn "Tất cả" hoặc chủ động lưu lượt mới.'
                }
              />
            </div>
          )}

          {items.length > 0 && (
            <>
              <ul className="history-list" aria-label="Danh sách các lượt đã lưu" data-testid="history-list">
                {items.map((item) => {
                  const isPractice = item.kind === 'practice';
                  const isSelected = selectedAttemptId === item.id;
                  const scoreStr = formatNullableScore(item.overall_score);

                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        className={`history-list-item-btn ${isSelected ? 'is-selected' : ''}`.trim()}
                        aria-current={isSelected ? 'true' : undefined}
                        data-testid={`history-item-${item.id}`}
                        onClick={() => handleSelectAttempt(item.id)}
                      >
                        <div className="history-item-head">
                          <span className="history-item-id">#{item.id}</span>
                          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                            <StatusBadge
                              variant={isPractice ? 'ok' : 'loading'}
                              label={isPractice ? 'Luyện tập' : 'Nhận diện'}
                            />
                            {item.is_mock && (
                              <StatusBadge variant="degraded" label="Mock · Synthetic" />
                            )}
                          </div>
                        </div>

                        <p className="history-item-title">
                          {isPractice
                            ? `Từ mục tiêu: ${item.target_display_label || item.target_term || '—'}`
                            : `Chữ cái: ${item.predicted_display_label || 'Chưa xác định'}`}
                        </p>

                        <div className="history-item-metrics">
                          {isPractice ? (
                            <>
                              <span>
                                Phân loại:{' '}
                                <strong>{item.predicted_display_label || 'Chưa xác định'}</strong>
                              </span>
                              <span>·</span>
                              <span>
                                Tương đồng:{' '}
                                <strong>
                                  {scoreStr !== null ? `${scoreStr} / 100` : 'Không đủ dữ liệu'}
                                </strong>
                              </span>
                            </>
                          ) : (
                            <span>
                              Độ tin cậy:{' '}
                              <strong>
                                {typeof item.confidence === 'number' &&
                                Number.isFinite(item.confidence)
                                  ? `${(item.confidence * 100).toFixed(1)}%`
                                  : '—'}
                              </strong>
                            </span>
                          )}
                        </div>

                        <span className="history-item-time">
                          {formatUtcTimestampVi(item.created_at)}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>

              <div className="history-pagination" aria-label="Điều hướng phân trang lịch sử">
                <span className="history-pagination-info" data-testid="history-pagination-info">
                  Hiển thị {rangeStart}–{rangeEnd} / {total} lượt
                </span>
                <div className="control-row">
                  <button
                    type="button"
                    className="neo-btn neo-btn--sm neo-btn--secondary"
                    disabled={!canPrev || listState.status === 'loading'}
                    data-testid="history-prev-page"
                    onClick={() => setOffset((prev) => Math.max(0, prev - pageSize))}
                  >
                    <ChevronLeft size={15} strokeWidth={2.5} aria-hidden="true" />
                    <span>Trang trước</span>
                  </button>
                  <button
                    type="button"
                    className="neo-btn neo-btn--sm neo-btn--secondary"
                    disabled={!hasMore || listState.status === 'loading'}
                    data-testid="history-next-page"
                    onClick={() => setOffset((prev) => prev + pageSize)}
                  >
                    <span>Trang sau</span>
                    <ChevronRight size={15} strokeWidth={2.5} aria-hidden="true" />
                  </button>
                </div>
              </div>
            </>
          )}
        </NeoCard>

        {/* Cột phải: Chi tiết bản ghi đang chọn */}
        <NeoCard
          title="Chi tiết bản ghi"
          icon={FileSearch}
          accent="lavender"
          action={
            selectedAttemptId ? (
              <button
                type="button"
                className="neo-btn neo-btn--sm neo-btn--secondary"
                disabled={detailState.status === 'loading'}
                onClick={() => loadHistoryDetail(selectedAttemptId)}
              >
                <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
                <span>Tải lại chi tiết</span>
              </button>
            ) : (
              <StatusBadge variant="neutral" label="Chưa chọn bản ghi" />
            )
          }
        >
          {!selectedAttemptId && (
            <EmptyStatePanel
              icon={FileSearch}
              title="Chọn một bản ghi để xem chi tiết"
              description="Nhấn vào bất kỳ lượt nào trong danh sách bên trái để xem đầy đủ thời gian, kết quả phân loại, điểm tương đồng 4 tiêu chí (nếu là Luyện tập) và tình trạng tài nguyên thực tế."
            />
          )}

          {selectedAttemptId && detailState.status === 'loading' && !detailState.data && (
            <div className="dict-alert dict-alert--loading" role="status" aria-live="polite">
              <div className="dict-alert-head">
                <Loader2 size={18} strokeWidth={2.5} className="spin-icon" aria-hidden="true" />
                <strong>Đang tải chi tiết bản ghi #{selectedAttemptId}...</strong>
              </div>
            </div>
          )}

          {selectedAttemptId && detailState.status === 'error' && detailState.error && (
            <div className="dict-alert dict-alert--error" role="alert" data-testid="history-detail-error">
              <div className="dict-alert-head">
                <AlertTriangle size={18} strokeWidth={2.5} aria-hidden="true" />
                <strong>Không tải được chi tiết bản ghi #{selectedAttemptId}</strong>
              </div>
              <p className="dict-alert-desc">{detailState.error.message}</p>
              <button
                type="button"
                className="neo-btn neo-btn--sm neo-btn--secondary"
                style={{ marginTop: '10px' }}
                onClick={() => loadHistoryDetail(selectedAttemptId)}
              >
                <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
                <span>Thử lại</span>
              </button>
            </div>
          )}

          {detailState.data && (
            <HistoryDetailPanel
              detail={detailState.data}
              apiBaseUrl={apiBaseUrl}
              fetchImpl={fetchImpl}
            />
          )}
        </NeoCard>
      </div>
    </div>
  );
}
