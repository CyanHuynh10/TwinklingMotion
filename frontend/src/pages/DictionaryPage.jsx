import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Database,
  Film,
  Layers,
  Loader2,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { NeoCard } from '../components/NeoCard';
import { ReferenceSampleViewer } from '../components/ReferenceSampleViewer';
import { StatusBadge } from '../components/StatusBadge';
import { resolveApiBaseUrl } from '../services/apiConfig';
import {
  DICTIONARY_LIMITS,
  fetchVocabularyDetail,
  fetchVocabularyList,
  getResourceStatusInfo,
  isAbortError,
} from '../services/dictionaryService';
import '../styles/dictionary.css';

const PAGE_SIZE_OPTIONS = [10, 20, 50];

function summarizeSampleCapabilities(sample) {
  const hasVideo = Boolean(sample?.video?.available);
  const hasLandmarks = Boolean(sample?.landmarks?.available);
  if (hasVideo && hasLandmarks) {
    return 'Video + Landmarks';
  }
  if (hasVideo) {
    return 'Chỉ có video';
  }
  if (hasLandmarks) {
    return 'Chỉ có Landmarks';
  }
  const videoStatus = getResourceStatusInfo(sample?.video?.status, 'video').label;
  const landmarksStatus = getResourceStatusInfo(sample?.landmarks?.status, 'landmarks').label;
  return `Video: ${videoStatus} · Landmarks: ${landmarksStatus}`;
}

export function DictionaryPage({
  apiBaseUrl = resolveApiBaseUrl(),
  fetchImpl = globalThis.fetch,
} = {}) {
  const [searchInput, setSearchInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [limit, setLimit] = useState(DICTIONARY_LIMITS.defaultLimit);
  const [offset, setOffset] = useState(0);

  const [listState, setListState] = useState({
    status: 'loading', // loading | success | error
    data: null,
    error: null,
  });

  const [selectedVocabId, setSelectedVocabId] = useState(null);
  const [detailState, setDetailState] = useState({
    status: 'idle', // idle | loading | success | error
    data: null,
    error: null,
  });
  const [selectedSampleId, setSelectedSampleId] = useState(null);

  const listAbortRef = useRef(null);
  const listSeqRef = useRef(0);
  const detailAbortRef = useRef(null);
  const detailSeqRef = useRef(0);

  const clearDetailSelection = useCallback(() => {
    detailSeqRef.current += 1;
    if (detailAbortRef.current) {
      detailAbortRef.current.abort();
      detailAbortRef.current = null;
    }
    setSelectedVocabId(null);
    setSelectedSampleId(null);
    setDetailState({ status: 'idle', data: null, error: null });
  }, []);

  const loadVocabularyList = useCallback(
    async ({ q, nextLimit, nextOffset }) => {
      if (listAbortRef.current) {
        listAbortRef.current.abort();
        listAbortRef.current = null;
      }

      const requestSeq = listSeqRef.current + 1;
      listSeqRef.current = requestSeq;
      const controller = new AbortController();
      listAbortRef.current = controller;

      setListState((prev) => ({
        status: 'loading',
        data: prev.data,
        error: null,
      }));

      try {
        const result = await fetchVocabularyList({
          q,
          limit: nextLimit,
          offset: nextOffset,
          apiBaseUrl,
          fetchImpl,
          signal: controller.signal,
        });

        if (listSeqRef.current !== requestSeq) {
          return;
        }

        setListState({
          status: 'success',
          data: result,
          error: null,
        });

        // Nếu mục đang xem chi tiết không còn nằm trong trang kết quả hiện tại thì xóa chọn để tránh hiển thị sai
        setSelectedVocabId((currentSelectedId) => {
          if (currentSelectedId === null) {
            return null;
          }
          const stillPresent = result.items.some((item) => item.id === currentSelectedId);
          if (!stillPresent) {
            detailSeqRef.current += 1;
            if (detailAbortRef.current) {
              detailAbortRef.current.abort();
              detailAbortRef.current = null;
            }
            setSelectedSampleId(null);
            setDetailState({ status: 'idle', data: null, error: null });
            return null;
          }
          return currentSelectedId;
        });
      } catch (error) {
        if (isAbortError(error) || listSeqRef.current !== requestSeq) {
          return;
        }
        clearDetailSelection();
        setListState({
          status: 'error',
          data: null,
          error: {
            code: error?.code || 'list_error',
            httpStatus: error?.httpStatus ?? null,
            message: error?.message || 'Không thể tải danh sách từ vựng từ backend.',
          },
        });
      }
    },
    [apiBaseUrl, clearDetailSelection, fetchImpl]
  );

  const loadVocabularyDetail = useCallback(
    async (vocabularyId) => {
      if (detailAbortRef.current) {
        detailAbortRef.current.abort();
        detailAbortRef.current = null;
      }

      const requestSeq = detailSeqRef.current + 1;
      detailSeqRef.current = requestSeq;
      const controller = new AbortController();
      detailAbortRef.current = controller;

      setDetailState({
        status: 'loading',
        data: null,
        error: null,
      });
      setSelectedSampleId(null);

      try {
        const detail = await fetchVocabularyDetail({
          vocabularyId,
          apiBaseUrl,
          fetchImpl,
          signal: controller.signal,
        });

        if (detailSeqRef.current !== requestSeq) {
          return;
        }

        setDetailState({
          status: 'success',
          data: detail,
          error: null,
        });
        setSelectedSampleId(detail.references.length > 0 ? detail.references[0].id : null);
      } catch (error) {
        if (isAbortError(error) || detailSeqRef.current !== requestSeq) {
          return;
        }
        setDetailState({
          status: 'error',
          data: null,
          error: {
            code: error?.code || 'detail_error',
            httpStatus: error?.httpStatus ?? null,
            message: error?.message || 'Không thể tải chi tiết từ vựng.',
          },
        });
      }
    },
    [apiBaseUrl, fetchImpl]
  );

  // Tải danh sách mỗi khi activeQuery, limit hoặc offset thay đổi
  useEffect(() => {
    loadVocabularyList({
      q: activeQuery,
      nextLimit: limit,
      nextOffset: offset,
    });
  }, [activeQuery, limit, offset, loadVocabularyList]);

  // Dọn toàn bộ request đang chạy khi rời trang Từ điển
  useEffect(() => {
    return () => {
      listSeqRef.current += 1;
      detailSeqRef.current += 1;
      if (listAbortRef.current) {
        listAbortRef.current.abort();
        listAbortRef.current = null;
      }
      if (detailAbortRef.current) {
        detailAbortRef.current.abort();
        detailAbortRef.current = null;
      }
    };
  }, []);

  const handleSearchSubmit = (event) => {
    event.preventDefault();
    const normalized = searchInput.trim();
    clearDetailSelection();
    if (normalized === activeQuery && offset === 0) {
      loadVocabularyList({ q: normalized, nextLimit: limit, nextOffset: 0 });
      return;
    }
    setActiveQuery(normalized);
    setOffset(0);
  };

  const handleClearSearch = () => {
    setSearchInput('');
    clearDetailSelection();
    if (activeQuery !== '' || offset !== 0) {
      setActiveQuery('');
      setOffset(0);
    } else {
      loadVocabularyList({ q: '', nextLimit: limit, nextOffset: 0 });
    }
  };

  const handleLimitChange = (event) => {
    const nextLimit = Number(event.target.value);
    if (!Number.isInteger(nextLimit) || nextLimit < DICTIONARY_LIMITS.minLimit || nextLimit > DICTIONARY_LIMITS.maxLimit) {
      return;
    }
    clearDetailSelection();
    setLimit(nextLimit);
    setOffset(0);
  };

  const handleSelectVocabulary = (vocabId) => {
    setSelectedVocabId(vocabId);
    loadVocabularyDetail(vocabId);
  };

  const listData = listState.data;
  const items = listData?.items ?? [];
  const total = listData?.total ?? 0;
  const hasMore = Boolean(listData?.has_more);
  const serverQuery = listData?.query ?? null;
  const isFilterActive = Boolean(activeQuery || serverQuery);

  const isEmptyDatabase =
    listState.status === 'success' && total === 0 && serverQuery === null && !activeQuery;
  const isEmptySearchResult =
    listState.status === 'success' && total === 0 && isFilterActive;
  const isOutOfRangePage =
    listState.status === 'success' && total > 0 && items.length === 0 && offset > 0;

  const currentPage = Math.floor(offset / limit) + 1;
  const totalPages = total > 0 ? Math.ceil(total / limit) : 1;
  const canPrevPage = offset > 0 && listState.status !== 'loading';
  const canNextPage =
    hasMore && offset + limit <= DICTIONARY_LIMITS.maxOffset && listState.status !== 'loading';

  let listBadge = { variant: 'loading', label: 'Đang tải...' };
  if (listState.status === 'error') {
    listBadge = { variant: 'unreachable', label: 'Lỗi kết nối API' };
  } else if (listState.status === 'success') {
    listBadge = {
      variant: total > 0 ? 'ok' : 'neutral',
      label: `${total} từ vựng`,
    };
  }

  const activeDetail = detailState.status === 'success' ? detailState.data : null;
  const activeSample =
    activeDetail?.references?.find((ref) => ref.id === selectedSampleId) ??
    activeDetail?.references?.[0] ??
    null;

  return (
    <div className="page-stack">
      <section className="page-hero" aria-labelledby="dictionary-hero-title">
        <span className="page-hero-eyebrow">TỪ ĐIỂN KÝ HIỆU · CHỈ-ĐỌC LOCAL</span>
        <h2 id="dictionary-hero-title" className="page-hero-title">
          Từ điển ngôn ngữ ký hiệu
        </h2>
        <p className="page-hero-desc">
          Tra cứu danh sách từ vựng từ cơ sở dữ liệu local, xem video mẫu và dữ liệu Landmarks tham
          chiếu theo từng mẫu liên kết.
        </p>
      </section>

      <div className="dictionary-workspace">
        {/* Cột trái: Tìm kiếm, danh sách từ vựng và phân trang */}
        <NeoCard
          title="Danh sách từ vựng"
          icon={BookOpen}
          accent="lavender"
          action={<StatusBadge variant={listBadge.variant} label={listBadge.label} />}
        >
          <form
            className="dictionary-search-form"
            role="search"
            aria-label="Tìm kiếm từ vựng tiếng Việt"
            onSubmit={handleSearchSubmit}
          >
            <label htmlFor="dictionary-search-input" className="meta-label">
              Tìm kiếm tiếng Việt (có dấu hoặc không dấu, tối đa {DICTIONARY_LIMITS.maxQueryLength} ký tự)
            </label>
            <div className="dictionary-search-row">
              <div className="dictionary-search-field">
                <Search
                  size={17}
                  strokeWidth={2.5}
                  className="dictionary-search-icon"
                  aria-hidden="true"
                />
                <input
                  id="dictionary-search-input"
                  type="search"
                  className="dictionary-search-input"
                  value={searchInput}
                  maxLength={DICTIONARY_LIMITS.maxQueryLength}
                  onChange={(event) => setSearchInput(event.target.value)}
                  placeholder="Nhập từ khóa cần tra cứu..."
                  autoComplete="off"
                />
              </div>
              <button
                type="submit"
                className="neo-btn"
                disabled={listState.status === 'loading'}
              >
                <Search size={16} strokeWidth={2.5} aria-hidden="true" />
                <span>Tìm kiếm</span>
              </button>
              {(searchInput || activeQuery) && (
                <button
                  type="button"
                  className="neo-btn neo-btn--secondary"
                  onClick={handleClearSearch}
                  disabled={listState.status === 'loading'}
                >
                  <X size={16} strokeWidth={2.5} aria-hidden="true" />
                  <span>Xóa lọc</span>
                </button>
              )}
            </div>

            <div className="dictionary-search-controls">
              <label htmlFor="dictionary-limit-select" className="dictionary-limit-label">
                <span>Số mục mỗi trang:</span>
                <select
                  id="dictionary-limit-select"
                  className="dictionary-limit-select"
                  value={limit}
                  onChange={handleLimitChange}
                  disabled={listState.status === 'loading'}
                >
                  {PAGE_SIZE_OPTIONS.map((option) => (
                    <option key={option} value={option}>
                      {option} mục
                    </option>
                  ))}
                </select>
              </label>

              <button
                type="button"
                className="neo-btn neo-btn--sm neo-btn--secondary"
                onClick={() =>
                  loadVocabularyList({ q: activeQuery, nextLimit: limit, nextOffset: offset })
                }
                disabled={listState.status === 'loading'}
              >
                <RefreshCw
                  size={14}
                  strokeWidth={2.5}
                  className={listState.status === 'loading' ? 'spin-icon' : ''}
                  aria-hidden="true"
                />
                <span>Làm mới</span>
              </button>
            </div>

            {isFilterActive && (
              <div className="dictionary-active-filter" role="status">
                <span>
                  Đang lọc theo từ khóa: <strong>“{serverQuery ?? activeQuery}”</strong>
                </span>
                <button
                  type="button"
                  className="neo-btn neo-btn--sm neo-btn--secondary"
                  onClick={handleClearSearch}
                >
                  Xóa bộ lọc
                </button>
              </div>
            )}
          </form>

          {/* Trạng thái đang tải */}
          {listState.status === 'loading' && (
            <div className="dict-alert dict-alert--loading" role="status" aria-live="polite">
              <div className="dict-alert-head">
                <Loader2 size={18} strokeWidth={2.5} className="spin-icon" aria-hidden="true" />
                <strong>Đang tải danh sách từ vựng...</strong>
              </div>
            </div>
          )}

          {/* Trạng thái lỗi API/DB — không bao giờ biến lỗi thành danh sách trống */}
          {listState.status === 'error' && (
            <div className="dict-alert dict-alert--error" role="alert">
              <div className="dict-alert-head">
                <AlertTriangle size={18} strokeWidth={2.5} aria-hidden="true" />
                <strong>Không tải được danh sách từ điển</strong>
              </div>
              <p className="dict-alert-desc">{listState.error?.message}</p>
              {listState.error?.code && (
                <p className="dict-alert-code">
                  Mã lỗi: <code className="code-inline">{listState.error.code}</code>
                  {listState.error.httpStatus ? ` (HTTP ${listState.error.httpStatus})` : ''}
                </p>
              )}
              <button
                type="button"
                className="neo-btn neo-btn--sm"
                onClick={() =>
                  loadVocabularyList({ q: activeQuery, nextLimit: limit, nextOffset: offset })
                }
              >
                <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
                <span>Thử lại</span>
              </button>
            </div>
          )}

          {/* Trạng thái DB runtime trống (chưa có dữ liệu bàn giao) */}
          {isEmptyDatabase && (
            <div className="empty-state" data-testid="dictionary-empty-db">
              <div className="empty-state-head">
                <span className="empty-state-icon" aria-hidden="true">
                  <Database size={20} strokeWidth={2.5} />
                </span>
                <h3 className="empty-state-title">Chưa có dữ liệu từ điển</h3>
              </div>
              <p className="empty-state-desc">
                Cơ sở dữ liệu local hiện chưa có từ vựng hay mẫu tham chiếu nào. Dữ liệu từ điển ngôn
                ngữ ký hiệu sẽ được bổ sung sau khi luồng TwinklingMotionModel bàn giao bộ dữ liệu đã
                xác minh.
              </p>
            </div>
          )}

          {/* Trạng thái tìm kiếm không có kết quả */}
          {isEmptySearchResult && (
            <div className="empty-state" data-testid="dictionary-empty-search">
              <div className="empty-state-head">
                <span className="empty-state-icon" aria-hidden="true">
                  <Search size={20} strokeWidth={2.5} />
                </span>
                <h3 className="empty-state-title">Không tìm thấy kết quả</h3>
              </div>
              <p className="empty-state-desc">
                Không có từ vựng nào khớp với từ khóa “{serverQuery ?? activeQuery}”. Hãy thử lại với
                từ khóa khác hoặc xóa bộ lọc hiện tại.
              </p>
              <div className="empty-state-actions">
                <button
                  type="button"
                  className="neo-btn neo-btn--sm"
                  onClick={handleClearSearch}
                >
                  <X size={14} strokeWidth={2.5} aria-hidden="true" />
                  <span>Xóa bộ lọc</span>
                </button>
              </div>
            </div>
          )}

          {/* Trang vượt quá phạm vi offset */}
          {isOutOfRangePage && (
            <div className="empty-state">
              <div className="empty-state-head">
                <span className="empty-state-icon" aria-hidden="true">
                  <BookOpen size={20} strokeWidth={2.5} />
                </span>
                <h3 className="empty-state-title">Không có mục nào ở trang này</h3>
              </div>
              <p className="empty-state-desc">
                Vị trí phân trang hiện vượt quá tổng số {total} từ vựng khả dụng.
              </p>
              <div className="empty-state-actions">
                <button
                  type="button"
                  className="neo-btn neo-btn--sm"
                  onClick={() => setOffset(0)}
                >
                  Về trang đầu
                </button>
              </div>
            </div>
          )}

          {/* Danh sách từ vựng khi có kết quả */}
          {listState.status === 'success' && items.length > 0 && (
            <>
              <ul className="vocab-list" aria-label="Danh sách từ vựng từ điển">
                {items.map((item) => {
                  const isSelected = selectedVocabId === item.id;
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        className={`vocab-item-btn ${isSelected ? 'is-selected' : ''}`.trim()}
                        aria-pressed={isSelected}
                        onClick={() => handleSelectVocabulary(item.id)}
                      >
                        <div className="vocab-item-head">
                          <span className="vocab-item-term">{item.term}</span>
                          <span className="vocab-item-id">ID #{item.id}</span>
                        </div>
                        <div className="vocab-item-counts">
                          <span className="vocab-count-chip">
                            {item.reference_count} mẫu
                          </span>
                          <span className="vocab-count-chip">
                            <Film size={13} strokeWidth={2.5} aria-hidden="true" />
                            Video: {item.available_video_count}
                          </span>
                          <span className="vocab-count-chip">
                            <Layers size={13} strokeWidth={2.5} aria-hidden="true" />
                            Landmarks: {item.available_landmarks_count}
                          </span>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>

              <nav className="dictionary-pagination" aria-label="Phân trang danh sách từ vựng">
                <p className="dictionary-pagination-info">
                  Hiển thị {offset + 1}–{offset + items.length} / {total} · Trang {currentPage}/
                  {totalPages}
                </p>
                <div className="dictionary-pagination-actions">
                  <button
                    type="button"
                    className="neo-btn neo-btn--sm neo-btn--secondary"
                    disabled={!canPrevPage}
                    onClick={() => {
                      clearDetailSelection();
                      setOffset((prev) => Math.max(0, prev - limit));
                    }}
                  >
                    <ChevronLeft size={15} strokeWidth={2.5} aria-hidden="true" />
                    <span>Trang trước</span>
                  </button>
                  <button
                    type="button"
                    className="neo-btn neo-btn--sm neo-btn--secondary"
                    disabled={!canNextPage}
                    onClick={() => {
                      clearDetailSelection();
                      setOffset((prev) =>
                        Math.min(DICTIONARY_LIMITS.maxOffset, prev + limit)
                      );
                    }}
                  >
                    <span>Trang sau</span>
                    <ChevronRight size={15} strokeWidth={2.5} aria-hidden="true" />
                  </button>
                </div>
              </nav>
            </>
          )}
        </NeoCard>

        {/* Cột phải: Chi tiết từ vựng & xem mẫu tham chiếu */}
        <NeoCard
          title="Chi tiết từ vựng & mẫu tham chiếu"
          icon={Film}
          accent="cyan"
          action={
            activeDetail ? (
              <StatusBadge
                variant="ok"
                label={`${activeDetail.reference_count} mẫu tham chiếu`}
              />
            ) : (
              <StatusBadge variant="neutral" label="Chưa chọn từ" />
            )
          }
        >
          {detailState.status === 'idle' && (
            <div className="empty-state" data-testid="dictionary-detail-idle">
              <div className="empty-state-head">
                <span className="empty-state-icon" aria-hidden="true">
                  <BookOpen size={20} strokeWidth={2.5} />
                </span>
                <h3 className="empty-state-title">Chọn một từ vựng để xem chi tiết</h3>
              </div>
              <p className="empty-state-desc">
                {isEmptyDatabase
                  ? 'Khi cơ sở dữ liệu local có dữ liệu từ điển, chọn một mục ở cột bên trái để xem video mẫu, dữ liệu Landmarks và lớp phủ Skeleton tương ứng.'
                  : 'Chọn một từ vựng từ danh sách bên trái để kiểm tra danh sách mẫu tham chiếu, phát video mẫu và xem thông số Landmarks.'}
              </p>
            </div>
          )}

          {detailState.status === 'loading' && (
            <div className="dict-alert dict-alert--loading" role="status" aria-live="polite">
              <div className="dict-alert-head">
                <Loader2 size={18} strokeWidth={2.5} className="spin-icon" aria-hidden="true" />
                <strong>Đang tải chi tiết từ vựng...</strong>
              </div>
            </div>
          )}

          {detailState.status === 'error' && (
            <div className="dict-alert dict-alert--error" role="alert">
              <div className="dict-alert-head">
                <AlertTriangle size={18} strokeWidth={2.5} aria-hidden="true" />
                <strong>Không tải được chi tiết từ vựng</strong>
              </div>
              <p className="dict-alert-desc">{detailState.error?.message}</p>
              {detailState.error?.code && (
                <p className="dict-alert-code">
                  Mã lỗi: <code className="code-inline">{detailState.error.code}</code>
                  {detailState.error.httpStatus ? ` (HTTP ${detailState.error.httpStatus})` : ''}
                </p>
              )}
              {selectedVocabId !== null && (
                <button
                  type="button"
                  className="neo-btn neo-btn--sm"
                  onClick={() => loadVocabularyDetail(selectedVocabId)}
                >
                  <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
                  <span>Thử lại</span>
                </button>
              )}
            </div>
          )}

          {activeDetail && (
            <div className="detail-stack" data-testid="dictionary-detail-panel">
              <div className="detail-header-box">
                <div className="detail-term-row">
                  <h3 className="detail-term-title">{activeDetail.term}</h3>
                  <span className="vocab-item-id">ID #{activeDetail.id}</span>
                </div>
                <div className="vocab-item-counts">
                  <span className="vocab-count-chip">
                    Tổng mẫu: {activeDetail.reference_count}
                  </span>
                  <span className="vocab-count-chip">
                    Video khả dụng: {activeDetail.available_video_count}
                  </span>
                  <span className="vocab-count-chip">
                    Landmarks khả dụng: {activeDetail.available_landmarks_count}
                  </span>
                </div>
              </div>

              {activeDetail.references.length === 0 ? (
                <div className="empty-state">
                  <div className="empty-state-head">
                    <span className="empty-state-icon" aria-hidden="true">
                      <Film size={20} strokeWidth={2.5} />
                    </span>
                    <h3 className="empty-state-title">Chưa có mẫu tham chiếu liên kết</h3>
                  </div>
                  <p className="empty-state-desc">
                    Từ vựng này hiện chưa có bản ghi mẫu tham chiếu (video hoặc Landmarks) trong cơ
                    sở dữ liệu local.
                  </p>
                </div>
              ) : (
                <>
                  <div
                    className="sample-selector-section"
                    role="group"
                    aria-label="Chọn mẫu tham chiếu của từ vựng"
                  >
                    <h4 className="sample-subheading">
                      Danh sách mẫu tham chiếu ({activeDetail.references.length})
                    </h4>
                    <div className="sample-selector-list">
                      {activeDetail.references.map((ref, idx) => {
                        const isSampleActive = activeSample?.id === ref.id;
                        return (
                          <button
                            key={ref.id}
                            type="button"
                            className={`sample-tab-btn ${isSampleActive ? 'is-active' : ''}`.trim()}
                            aria-pressed={isSampleActive}
                            onClick={() => setSelectedSampleId(ref.id)}
                          >
                            <span className="sample-tab-title">
                              Mẫu {idx + 1} (ID #{ref.id})
                            </span>
                            <span className="sample-tab-meta">
                              {summarizeSampleCapabilities(ref)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {activeSample && (
                    <ReferenceSampleViewer
                      key={activeSample.id}
                      sample={activeSample}
                      vocabularyTerm={activeDetail.term}
                      apiBaseUrl={apiBaseUrl}
                      fetchImpl={fetchImpl}
                    />
                  )}
                </>
              )}
            </div>
          )}
        </NeoCard>
      </div>
    </div>
  );
}
