import { Activity, RefreshCw } from 'lucide-react';
import { NeoCard } from './NeoCard';
import { StatusBadge } from './StatusBadge';

const HEALTH_BADGE_LABELS = {
  loading: 'Đang kiểm tra',
  ok: 'Backend & SQLite sẵn sàng',
  degraded: 'Suy giảm (HTTP 503)',
  unreachable: 'Không truy cập được backend',
};

export function HealthStatusCard({ health, onRefresh, title = 'Trạng thái hệ thống local' }) {
  const isLoading = health.state === 'loading';
  const badgeLabel = HEALTH_BADGE_LABELS[health.state] ?? 'Chưa xác định';

  return (
    <NeoCard
      title={title}
      icon={Activity}
      accent="cyan"
      action={
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <StatusBadge variant={health.state} label={badgeLabel} />
          <button
            type="button"
            className="neo-btn neo-btn--secondary neo-btn--sm"
            onClick={onRefresh}
            disabled={isLoading}
          >
            <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
            <span>{isLoading ? 'Đang kiểm tra...' : 'Kiểm tra lại'}</span>
          </button>
        </div>
      }
    >
      <p className={`health-message health-message--${health.state}`}>{health.message}</p>

      <dl className="meta-list">
        <div className="meta-item">
          <dt className="meta-label">Endpoint kiểm tra</dt>
          <dd className="meta-value">{health.endpoint}</dd>
        </div>
        <div className="meta-item">
          <dt className="meta-label">Mã HTTP</dt>
          <dd className="meta-value">
            {health.httpStatus !== null ? `HTTP ${health.httpStatus}` : 'Chưa có phản hồi'}
          </dd>
        </div>
        <div className="meta-item">
          <dt className="meta-label">Trạng thái backend (status)</dt>
          <dd className="meta-value">{health.status ?? 'Chưa khả dụng'}</dd>
        </div>
        <div className="meta-item">
          <dt className="meta-label">Cơ sở dữ liệu SQLite (database)</dt>
          <dd className="meta-value">{health.database ?? 'Chưa khả dụng'}</dd>
        </div>
      </dl>

      <p style={{ margin: '14px 0 0', fontSize: '0.84rem', fontWeight: 600, color: 'var(--tm-ink-muted)' }}>
        Lần kiểm tra gần nhất: {health.checkedAt ?? 'Đang thực hiện kiểm tra đầu tiên...'}
      </p>
    </NeoCard>
  );
}
