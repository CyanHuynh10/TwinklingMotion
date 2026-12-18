import {
  AlertTriangle,
  Cpu,
  FlaskConical,
  Loader2,
  RefreshCw,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import { EmptyStatePanel } from './EmptyStatePanel';
import { StatusBadge } from './StatusBadge';

function formatShape(shape) {
  if (!Array.isArray(shape) || shape.length === 0) {
    return '—';
  }
  return `[${shape.join(', ')}]`;
}

function formatScore(score) {
  if (typeof score !== 'number' || !Number.isFinite(score)) {
    return null;
  }
  return score.toFixed(3);
}

/**
 * Khung hiển thị kết quả nhận diện theo hợp đồng backend Phase 05.
 * - Đánh dấu nổi bật Chế độ giả lập (Mock Mode), nhãn thử nghiệm và giải thích điểm tổng hợp giả lập.
 * - Phân biệt rõ insufficient_data, Real Mode chưa khả dụng (không fallback) và các mã lỗi API.
 */
export function RecognitionResultPanel({
  phase, // idle | uploading | loading_artifact | recognizing | success | insufficient_data | real_unavailable | error
  selectedMode,
  clipSummary,
  artifact,
  result,
  error,
  onCancel,
  onRetryUpload,
  onRetryArtifact,
  onRetryRecognition,
}) {
  if (phase === 'uploading' || phase === 'loading_artifact' || phase === 'recognizing') {
    const stepInfo =
      phase === 'uploading'
        ? {
            step: 'Bước 1/3 · Trích xuất Landmarks',
            title: 'Đang gửi video và trích xuất Landmarks trên backend…',
            desc: 'Backend xử lý tuần tự bằng OpenCV/MediaPipe và có thể mất tới 90 giây với clip dài. Vui lòng không gửi trùng yêu cầu.',
          }
        : phase === 'loading_artifact'
          ? {
              step: 'Bước 2/3 · Tải dữ liệu Skeleton',
              title: 'Đang tải tệp Landmarks & Skeleton từ backend…',
              desc: 'Lớp phủ Skeleton sẽ tự động đồng bộ theo thời gian thực của video ngay khi tải xong.',
            }
          : {
              step: 'Bước 3/3 · Nhận diện ký hiệu',
              title: `Đang gọi API nhận diện (${selectedMode === 'real' ? 'Real Mode' : 'Mock Mode'})…`,
              desc: 'Đang đối chiếu dữ liệu chuẩn hóa theo hợp đồng Model Adapter của backend.',
            };

    return (
      <div className="result-state-box result-state-box--loading" role="status" aria-live="polite">
        <div className="result-state-head">
          <Loader2 size={20} strokeWidth={2.5} className="spin-icon" aria-hidden="true" />
          <strong>{stepInfo.step}</strong>
        </div>
        <p className="result-state-title">{stepInfo.title}</p>
        <p className="result-state-desc">{stepInfo.desc}</p>
        <div className="result-actions">
          <button
            type="button"
            className="neo-btn neo-btn--secondary neo-btn--sm"
            onClick={onCancel}
          >
            <XCircle size={15} strokeWidth={2.5} aria-hidden="true" />
            <span>Hủy yêu cầu</span>
          </button>
        </div>
      </div>
    );
  }

  if (phase === 'insufficient_data') {
    const validFrames = artifact?.normalized?.spatial_frames;
    const rawFrames = clipSummary?.video?.frame_count;
    return (
      <div className="result-state-box result-state-box--warn" role="alert">
        <div className="result-state-head">
          <AlertTriangle size={20} strokeWidth={2.5} aria-hidden="true" />
          <strong>Không đủ dữ liệu để nhận diện (insufficient_data)</strong>
        </div>
        <p className="result-state-desc">
          Hệ thống không phát hiện đủ điểm bàn tay và phần thân trên sau bước chuẩn hóa nên từ chối
          nhận diện và <strong>không sinh nhãn giả lập</strong>.
        </p>
        <ul className="guidance-list">
          <li>Đặt khung hình thấy rõ cả hai vai và hai bàn tay trong suốt động tác.</li>
          <li>Bảo đảm ánh sáng đều, hạn chế ngược sáng hoặc chuyển động mờ quá nhanh.</li>
          <li>
            Kiểm tra khung phủ Skeleton trên video ở cột bên trái để xác định đoạn bị mất khớp, sau
            đó quay hoặc tải lại clip rõ hơn.
          </li>
        </ul>
        {clipSummary && (
          <dl className="meta-list meta-list--compact">
            <div className="meta-item">
              <dt className="meta-label">Mã clip</dt>
              <dd className="meta-value">{clipSummary.id}</dd>
            </div>
            <div className="meta-item">
              <dt className="meta-label">Trạng thái Vision</dt>
              <dd className="meta-value">
                {clipSummary.status}
                {Number.isFinite(rawFrames) ? ` (${rawFrames} khung)` : ''}
                {Number.isFinite(validFrames) ? ` · ${validFrames} khung chuẩn hóa` : ''}
              </dd>
            </div>
          </dl>
        )}
      </div>
    );
  }

  if (phase === 'real_unavailable') {
    return (
      <div className="result-state-box result-state-box--error" role="alert">
        <div className="result-state-head">
          <ShieldAlert size={20} strokeWidth={2.5} aria-hidden="true" />
          <strong>Real Mode chưa khả dụng (Phase 10)</strong>
        </div>
        <p className="result-state-desc">
          {error?.message ||
            'Chế độ thật (Real Mode) hiện chưa có model ML bàn giao nên không thể thực hiện nhận diện. Giao diện không tự chuyển ngầm sang Mock Mode.'}
        </p>
        {error?.code && (
          <p className="result-code-line">
            Mã phản hồi: <code className="code-inline">{error.code}</code>
            {error.httpStatus ? ` (HTTP ${error.httpStatus})` : ''}
          </p>
        )}
      </div>
    );
  }

  if (phase === 'error' && error) {
    const canRetryArtifact = Boolean(clipSummary?.artifact_url) && error.stage === 'artifact';
    const canRetryRecognition =
      Boolean(clipSummary?.id) &&
      clipSummary.status === 'ok' &&
      error.stage === 'recognition' &&
      error.code !== 'clip_not_found' &&
      error.code !== 'real_model_unavailable';

    return (
      <div className="result-state-box result-state-box--error" role="alert">
        <div className="result-state-head">
          <XCircle size={20} strokeWidth={2.5} aria-hidden="true" />
          <strong>Không thể hoàn tất phân tích</strong>
        </div>
        <p className="result-state-desc">{error.message}</p>
        <p className="result-code-line">
          Mã lỗi: <code className="code-inline">{error.code || 'unknown_error'}</code>
          {error.httpStatus ? ` · HTTP ${error.httpStatus}` : ''}
        </p>
        <div className="result-actions">
          {canRetryArtifact && (
            <button
              type="button"
              className="neo-btn neo-btn--sm"
              onClick={onRetryArtifact}
            >
              <RefreshCw size={15} strokeWidth={2.5} aria-hidden="true" />
              <span>Thử tải lại Skeleton</span>
            </button>
          )}
          {canRetryRecognition && (
            <button
              type="button"
              className="neo-btn neo-btn--sm"
              onClick={onRetryRecognition}
            >
              <RefreshCw size={15} strokeWidth={2.5} aria-hidden="true" />
              <span>Thử nhận diện lại</span>
            </button>
          )}
          {!canRetryArtifact && !canRetryRecognition && onRetryUpload && (
            <button
              type="button"
              className="neo-btn neo-btn--sm"
              onClick={onRetryUpload}
            >
              <RefreshCw size={15} strokeWidth={2.5} aria-hidden="true" />
              <span>Thử phân tích lại</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  if (phase === 'success' && result) {
    const formattedScore = formatScore(result.mock_score);
    const isMock = result.is_mock === true;

    return (
      <div className="result-content" aria-live="polite">
        {isMock && (
          <div className="mock-banner" role="note" aria-label="Cảnh báo Chế độ giả lập">
            <div className="mock-banner-head">
              <FlaskConical size={18} strokeWidth={2.5} aria-hidden="true" />
              <strong>Chế độ giả lập (Mock Mode)</strong>
            </div>
            <p className="mock-banner-text">
              Kết quả dưới đây là <strong>nhãn thử nghiệm và điểm tổng hợp giả lập</strong> do
              adapter xác định cục bộ tạo ra để kiểm thử luồng xử lý, <strong>không phải</strong>{' '}
              nhận diện ngôn ngữ ký hiệu tiếng Việt thật (model ML thật sẽ được tích hợp ở Phase
              10).
            </p>
          </div>
        )}

        {result.status === 'rejected' ? (
          <div className="result-state-box result-state-box--warn" role="status">
            <p className="result-state-title">Model từ chối gán nhãn</p>
            <p className="result-state-desc">
              {result.rejection_reason || 'Không đủ điều kiện để đưa ra nhãn ký hiệu.'}
            </p>
          </div>
        ) : (
          <div className="prediction-highlight">
            <div className="prediction-col">
              <span className="prediction-caption">
                {isMock ? 'Nhãn thử nghiệm (Mock)' : 'Nhãn ký hiệu nhận diện'}
              </span>
              <p className="prediction-label" data-testid="recognition-label">
                {result.label ?? '—'}
              </p>
            </div>

            {formattedScore !== null && (
              <div className="prediction-col prediction-col--score">
                <span className="prediction-caption">
                  {result.score_is_synthetic ? 'Điểm tổng hợp giả lập (mock_score)' : 'Điểm tin cậy'}
                </span>
                <p className="prediction-score" data-testid="recognition-score">
                  {formattedScore}
                </p>
              </div>
            )}
          </div>
        )}

        {formattedScore !== null && (isMock || result.score_is_synthetic) && (
          <div className="score-note-box">
            <strong>Giải thích điểm giả lập:</strong> Đây là điểm tổng hợp xác định dùng riêng cho
            kiểm thử hợp đồng Mock Mode — <strong>không phải</strong> độ chính xác, xác suất mô hình
            học máy hay chất lượng động tác ngôn ngữ ký hiệu.
          </div>
        )}

        <dl className="meta-list meta-list--compact">
          <div className="meta-item">
            <dt className="meta-label">Chế độ &amp; Adapter</dt>
            <dd className="meta-value">
              {result.mode} · {result.adapter}
            </dd>
          </div>
          <div className="meta-item">
            <dt className="meta-label">Pipeline</dt>
            <dd className="meta-value">{result.pipeline_version}</dd>
          </div>
          <div className="meta-item">
            <dt className="meta-label">Hình dạng chuẩn hóa</dt>
            <dd className="meta-value">{formatShape(result.input_summary?.normalized_shape)}</dd>
          </div>
          <div className="meta-item">
            <dt className="meta-label">Khung tay hợp lệ</dt>
            <dd className="meta-value">
              {result.input_summary?.valid_hand_frames ?? '—'} /{' '}
              {result.input_summary?.raw_frame_count ?? '—'} khung gốc
            </dd>
          </div>
          <div className="meta-item meta-item--wide">
            <dt className="meta-label">Mã clip (UUID)</dt>
            <dd className="meta-value">{result.clip_id}</dd>
          </div>
        </dl>

        <div className="result-footer-note">
          <StatusBadge
            variant={isMock ? 'degraded' : 'ok'}
            label={isMock ? 'Giả lập · Chưa lưu Lịch sử/Từ điển' : 'Hoàn tất lượt nhận diện'}
          />
          <p className="result-notice-vi">
            Phase 05 chỉ thực hiện nhận diện đơn lẻ cục bộ; chưa lưu lịch sử phiên, không tạo thống
            kê và chưa đối chiếu chấm điểm động tác.
          </p>
        </div>
      </div>
    );
  }

  return (
    <EmptyStatePanel
      icon={Cpu}
      title="Chưa có kết quả nhận diện"
      description="Hãy bật webcam để ghi một ký hiệu hoặc tải tệp video MP4/WebM ở cột bên trái, sau đó nhấn Phân tích ký hiệu để trích xuất Skeleton và gọi API nhận diện cục bộ."
      phaseNote="Mỗi lượt phân tích 1 ký hiệu · Không lưu lịch sử ở Phase 05."
    />
  );
}
