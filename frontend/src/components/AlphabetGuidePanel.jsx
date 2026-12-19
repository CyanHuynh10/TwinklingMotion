import { useCallback, useEffect, useRef } from 'react';
import { AlertCircle, BookOpen, Hand, Loader2, RefreshCw } from 'lucide-react';
import { StatusBadge } from './StatusBadge';
import { drawGuideHandSkeleton } from '../utils/handSkeletonUtils';

/**
 * Thành phần hiển thị lưới 23 nút chữ cái mục tiêu và khung xem Skeleton hướng dẫn.
 * - Chọn chữ cái chỉ mở mẫu hướng dẫn từ GET /api/alphabet/guides/{letter}, không lọc kết quả dự đoán.
 * - Khi guide unavailable hoặc skeleton null, hiển thị rõ "Chưa có mẫu hướng dẫn" và tuyệt đối không vẽ mẫu giả.
 */
export function AlphabetGuidePanel({
  targetLetters = [],
  configLoading = false,
  guidesOverview = null,
  selectedLetter = null,
  guideDetail = null,
  guideLoading = false,
  guideError = null,
  onSelectLetter,
  onRetryGuide,
}) {
  const canvasWrapRef = useRef(null);
  const canvasRef = useRef(null);

  const availableMap = new Map();
  if (Array.isArray(guidesOverview?.items)) {
    for (const item of guidesOverview.items) {
      if (item && typeof item.letter === 'string') {
        availableMap.set(item.letter, Boolean(item.available));
      }
    }
  }

  const hasValidGuideSkeleton =
    Boolean(guideDetail?.available) &&
    Boolean(guideDetail?.skeleton) &&
    Array.isArray(guideDetail.skeleton.landmarks) &&
    guideDetail.skeleton.landmarks.length > 0;

  const renderGuideCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    const wrap = canvasWrapRef.current;
    if (!canvas || !wrap) {
      return;
    }

    const rect = wrap.getBoundingClientRect();
    const cssWidth = Math.max(0, wrap.clientWidth || rect.width || 280);
    const cssHeight = Math.max(0, wrap.clientHeight || rect.height || 220);
    const dpr = Math.max(1, globalThis.devicePixelRatio || 1);

    const targetW = Math.round(cssWidth * dpr);
    const targetH = Math.round(cssHeight * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext ? canvas.getContext('2d') : null;
    if (!ctx) {
      return;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (hasValidGuideSkeleton) {
      drawGuideHandSkeleton(ctx, guideDetail.skeleton, {
        width: cssWidth,
        height: cssHeight,
      });
    } else {
      ctx.clearRect(0, 0, cssWidth, cssHeight);
    }
  }, [guideDetail, hasValidGuideSkeleton]);

  useEffect(() => {
    renderGuideCanvas();
    if (!hasValidGuideSkeleton) {
      return undefined;
    }

    let resizeObserver = null;
    if (typeof ResizeObserver === 'function' && canvasWrapRef.current) {
      resizeObserver = new ResizeObserver(() => {
        renderGuideCanvas();
      });
      resizeObserver.observe(canvasWrapRef.current);
    }

    window.addEventListener('resize', renderGuideCanvas);
    return () => {
      if (resizeObserver) {
        resizeObserver.disconnect();
      }
      window.removeEventListener('resize', renderGuideCanvas);
    };
  }, [hasValidGuideSkeleton, renderGuideCanvas]);

  const availableCount = Number.isFinite(guidesOverview?.available_count)
    ? guidesOverview.available_count
    : 0;
  const totalCount = targetLetters.length;

  return (
    <div className="guide-panel">
      <div className="guide-summary-row">
        <span className="guide-summary-text">
          Chọn chữ để xem mẫu hướng dẫn; lựa chọn không lọc kết quả nhận diện.
        </span>
        <StatusBadge
          variant={availableCount > 0 ? 'ok' : 'neutral'}
          label={`${availableCount}/${totalCount} mẫu sẵn sàng`}
        />
      </div>

      {configLoading && targetLetters.length === 0 ? (
        <div className="guide-status-state guide-status-state--loading" role="status">
          <Loader2 size={18} strokeWidth={2.5} className="spin-icon" aria-hidden="true" />
          <p className="guide-state-desc">Đang tải danh sách 23 chữ cái từ backend…</p>
        </div>
      ) : (
        <div
          className="alphabet-letter-grid"
          role="group"
          aria-label="Danh sách 23 chữ cái mục tiêu"
        >
          {targetLetters.map((letter) => {
            const isSelected = selectedLetter === letter;
            const isGuideAvailable = availableMap.get(letter) === true;
            return (
              <button
                key={letter}
                type="button"
                className={`alphabet-letter-btn ${isSelected ? 'is-selected' : ''} ${
                  isGuideAvailable ? 'has-guide' : ''
                }`.trim()}
                aria-pressed={isSelected}
                aria-label={`Xem mẫu hướng dẫn chữ ${letter}`}
                onClick={() => onSelectLetter?.(letter)}
              >
                <span>{letter}</span>
              </button>
            );
          })}
        </div>
      )}

      <div className="guide-viewer-box" aria-live="polite">
        {!selectedLetter ? (
          <div className="guide-empty-state">
            <Hand size={22} strokeWidth={2.4} aria-hidden="true" />
            <p className="guide-state-title">Chưa chọn chữ cái</p>
            <p className="guide-state-desc">
              Chọn một trong {totalCount || 23} chữ cái ở lưới trên để tra cứu mẫu hướng dẫn
              Skeleton từ backend.
            </p>
          </div>
        ) : guideLoading ? (
          <div className="guide-status-state guide-status-state--loading" role="status">
            <Loader2 size={20} strokeWidth={2.5} className="spin-icon" aria-hidden="true" />
            <div>
              <p className="guide-state-title">Đang tải mẫu hướng dẫn chữ {selectedLetter}…</p>
              <p className="guide-state-desc">
                Đang truy vấn dữ liệu hướng dẫn từ API cục bộ.
              </p>
            </div>
          </div>
        ) : guideError ? (
          <div className="guide-status-state guide-status-state--error" role="alert">
            <AlertCircle size={20} strokeWidth={2.5} aria-hidden="true" />
            <div className="guide-state-body">
              <p className="guide-state-title">
                Không tải được mẫu hướng dẫn chữ {selectedLetter}
              </p>
              <p className="guide-state-desc">{guideError.message}</p>
              <button
                type="button"
                className="neo-btn neo-btn--secondary neo-btn--sm"
                onClick={() => onRetryGuide?.(selectedLetter)}
              >
                <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
                <span>Thử lại</span>
              </button>
            </div>
          </div>
        ) : hasValidGuideSkeleton ? (
          <div className="guide-skeleton-view">
            <div className="guide-viewer-head">
              <div className="guide-letter-title">
                <BookOpen size={17} strokeWidth={2.5} aria-hidden="true" />
                <strong>Mẫu hướng dẫn chữ {guideDetail.letter}</strong>
              </div>
              <StatusBadge variant="ok" label="Có mẫu Skeleton" />
            </div>

            <div className="guide-canvas-stage" ref={canvasWrapRef}>
              <canvas
                ref={canvasRef}
                className="guide-skeleton-canvas"
                data-testid="guide-skeleton-canvas"
                aria-label={`Khung Skeleton mẫu hướng dẫn chữ ${guideDetail.letter}`}
              />
            </div>

            <dl className="guide-meta-grid">
              {guideDetail.skeleton.handedness && (
                <div className="guide-meta-item">
                  <dt>Bàn tay mẫu</dt>
                  <dd>{guideDetail.skeleton.handedness}</dd>
                </div>
              )}
              {guideDetail.source && (
                <div className="guide-meta-item">
                  <dt>Nguồn dữ liệu</dt>
                  <dd>{guideDetail.source}</dd>
                </div>
              )}
              {guideDetail.specification_version && (
                <div className="guide-meta-item">
                  <dt>Phiên bản đặc tả</dt>
                  <dd>{guideDetail.specification_version}</dd>
                </div>
              )}
            </dl>

            {guideDetail.skeleton.note && (
              <p className="guide-note-box">{guideDetail.skeleton.note}</p>
            )}
          </div>
        ) : (
          <div
            className="guide-status-state guide-status-state--unavailable"
            data-testid="guide-unavailable-state"
          >
            <Hand size={20} strokeWidth={2.5} aria-hidden="true" />
            <div className="guide-state-body">
              <div className="guide-viewer-head">
                <p className="guide-state-title">Chưa có mẫu hướng dẫn</p>
                <StatusBadge variant="neutral" label={`Chữ ${guideDetail?.letter || selectedLetter}`} />
              </div>
              <p className="guide-state-desc">
                {guideDetail?.message ||
                  `Chưa có dữ liệu Skeleton hướng dẫn chính thức cho chữ ${selectedLetter}.`}
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
