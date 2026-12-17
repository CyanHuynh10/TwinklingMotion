import { useOutletContext } from 'react-router-dom';
import { Server, Settings, SlidersHorizontal } from 'lucide-react';
import { EmptyStatePanel } from '../components/EmptyStatePanel';
import { HealthStatusCard } from '../components/HealthStatusCard';
import { NeoCard } from '../components/NeoCard';
import { StatusBadge } from '../components/StatusBadge';
import { API_BASE_URL } from '../services/apiConfig';

export function SettingsPage() {
  const { health, onRefreshHealth } = useOutletContext();
  const frontendOrigin =
    typeof window !== 'undefined' && window.location ? window.location.origin : 'http://localhost:5173';

  return (
    <div className="page-stack">
      <section className="page-hero" aria-labelledby="settings-hero-title">
        <span className="page-hero-eyebrow">CÀI ĐẶT CỤC BỘ · MỘT HỒ SƠ MẶC ĐỊNH</span>
        <h2 id="settings-hero-title" className="page-hero-title">
          Cài đặt ứng dụng
        </h2>
        <p className="page-hero-desc">
          Hiển thị cấu hình kết nối cục bộ giữa frontend và backend FastAPI, đồng thời chuẩn bị
          khung cho các tùy chọn vận hành sẽ bổ sung ở Phase 09.
        </p>
      </section>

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
            <dd className="meta-value">{API_BASE_URL}</dd>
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

      <NeoCard
        title="Tùy chỉnh nghiệp vụ ứng dụng"
        icon={Settings}
        accent="default"
        action={<StatusBadge variant="neutral" label="Chưa triển khai" />}
      >
        <EmptyStatePanel
          icon={SlidersHorizontal}
          title="Chưa triển khai lưu cấu hình vào SQLite"
          description="Các tùy chỉnh thiết bị webcam, chế độ hiển thị Skeleton và cấu hình nhận diện/luyện tập sẽ được kết nối với bảng cấu hình SQLite ở Phase 09."
          phaseNote="Điểm tích hợp dự kiến: Phase 09 (History and Settings)."
        />
      </NeoCard>
    </div>
  );
}
