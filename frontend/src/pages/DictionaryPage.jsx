import { BookOpen, Search } from 'lucide-react';
import { EmptyStatePanel } from '../components/EmptyStatePanel';
import { NeoCard } from '../components/NeoCard';
import { StatusBadge } from '../components/StatusBadge';

export function DictionaryPage() {
  return (
    <div className="page-stack">
      <section className="page-hero" aria-labelledby="dictionary-hero-title">
        <span className="page-hero-eyebrow">TỪ ĐIỂN KÝ HIỆU · 10–20 TỪ VỰNG</span>
        <h2 id="dictionary-hero-title" className="page-hero-title">
          Từ điển ngôn ngữ ký hiệu
        </h2>
        <p className="page-hero-desc">
          Khu vực tra cứu danh sách từ vựng ngôn ngữ ký hiệu tiếng Việt, xem video mẫu và dữ liệu
          Landmarks tham chiếu phục vụ luyện tập.
        </p>
      </section>

      <NeoCard
        title="Bộ lọc & danh sách từ vựng"
        icon={BookOpen}
        accent="lavender"
        action={<StatusBadge variant="neutral" label="0 mục · Chưa triển khai" />}
      >
        <EmptyStatePanel
          icon={Search}
          title="Chưa có dữ liệu từ điển trong Phase 03"
          description="Danh sách từ vựng, bộ lọc tìm kiếm và trình xem video mẫu chưa được triển khai ở Phase này. Giao diện không tạo nhãn từ vựng giả hoặc bản ghi mẫu không có nguồn API."
          phaseNote="Điểm tích hợp dự kiến: Phase 06 (Sign Dictionary)."
        />
      </NeoCard>
    </div>
  );
}
