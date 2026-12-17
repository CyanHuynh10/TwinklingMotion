import { ClipboardList, History } from 'lucide-react';
import { EmptyStatePanel } from '../components/EmptyStatePanel';
import { NeoCard } from '../components/NeoCard';
import { StatusBadge } from '../components/StatusBadge';

export function HistoryPage() {
  return (
    <div className="page-stack">
      <section className="page-hero" aria-labelledby="history-hero-title">
        <span className="page-hero-eyebrow">LỊCH SỬ CỤC BỘ · HỒ SƠ MẶC ĐỊNH</span>
        <h2 id="history-hero-title" className="page-hero-title">
          Lịch sử nhận diện và luyện tập
        </h2>
        <p className="page-hero-desc">
          Khu vực tổng hợp các phiên nhận diện tự do và luyện tập đã được lưu trong cơ sở dữ liệu
          SQLite cục bộ của ứng dụng.
        </p>
      </section>

      <NeoCard
        title="Danh sách phiên đã lưu"
        icon={History}
        accent="cyan"
        action={<StatusBadge variant="neutral" label="Chưa có bản ghi" />}
      >
        <EmptyStatePanel
          icon={ClipboardList}
          title="Chưa có dữ liệu lịch sử ở Phase 03"
          description="API truy xuất lịch sử phiên và chi tiết điểm số tương đồng chưa được triển khai. Giao diện không tạo thống kê hoặc lịch sử giả."
          phaseNote="Điểm tích hợp dự kiến: Phase 09 (History and Settings)."
        />
      </NeoCard>
    </div>
  );
}
