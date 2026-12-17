import { Compass, Dumbbell, Hand, Move, Target, Video } from 'lucide-react';
import { EmptyStatePanel } from '../components/EmptyStatePanel';
import { NeoCard } from '../components/NeoCard';
import { StatusBadge } from '../components/StatusBadge';

const ANALYSIS_CRITERIA = [
  {
    key: 'position',
    label: 'Vị trí (Euclidean Distance)',
    icon: Target,
    description: 'Đánh giá sai lệch vị trí các điểm Landmarks so với mẫu tham chiếu.',
  },
  {
    key: 'hand-shape',
    label: 'Hình dạng bàn tay (Joint Angle)',
    icon: Hand,
    description: 'Đánh giá góc khớp bàn tay dựa trên chuỗi Landmarks chuẩn hóa.',
  },
  {
    key: 'direction',
    label: 'Hướng chuyển động (Motion Vector)',
    icon: Compass,
    description: 'Đánh giá hướng di chuyển tương đối của động tác.',
  },
  {
    key: 'amplitude',
    label: 'Biên độ chuyển động (Displacement)',
    icon: Move,
    description: 'Đánh giá độ rộng biên độ dịch chuyển của các điểm đặc trưng.',
  },
];

export function PracticePage() {
  return (
    <div className="page-stack">
      <section className="page-hero" aria-labelledby="practice-hero-title">
        <span className="page-hero-eyebrow">LUYỆN TẬP & PHÂN TÍCH TƯƠNG ĐỒNG</span>
        <h2 id="practice-hero-title" className="page-hero-title">
          Luyện tập theo video mẫu
        </h2>
        <p className="page-hero-desc">
          Khu vực hiển thị video mẫu tham chiếu, thu động tác luyện tập của người dùng và đối chiếu
          mức tương đồng dựa trên DTW cùng 4 tiêu chí chuyển động.
        </p>
      </section>

      <div className="grid-2">
        <NeoCard
          title="Video mẫu & Skeleton tham chiếu"
          icon={Video}
          accent="yellow"
          action={<StatusBadge variant="neutral" label="Chưa có mẫu" />}
        >
          <EmptyStatePanel
            icon={Video}
            title="Chưa có video mẫu để luyện tập"
            description="Danh sách từ vựng mẫu và dữ liệu Landmarks tham chiếu sẽ được kết nối từ backend ở Phase 06 và tích hợp vào luồng luyện tập ở Phase 08."
            phaseNote="Điểm tích hợp dự kiến: Phase 06 (Sign Dictionary) & Phase 08 (Practice System)."
          />
        </NeoCard>

        <NeoCard
          title="Khung thực hành & đối chiếu Skeleton"
          icon={Dumbbell}
          accent="cyan"
          action={<StatusBadge variant="neutral" label="Chưa kích hoạt" />}
        >
          <EmptyStatePanel
            icon={Dumbbell}
            title="Chưa triển khai ghi hình và phân tích sai lệch"
            description="Khu vực này dành cho video thực hành của người dùng, ảnh đánh dấu vùng sai lệch và video Skeleton đối chiếu sau khi backend hoàn thiện DTW và hệ thống luyện tập."
            phaseNote="Điểm tích hợp dự kiến: Phase 07 (Motion Analysis) & Phase 08 (Practice System)."
          />
        </NeoCard>
      </div>

      <NeoCard
        title="Bốn tiêu chí phân tích tương đồng"
        icon={Target}
        accent="lavender"
        action={<StatusBadge variant="neutral" label="Chưa có điểm số" />}
      >
        <div className="grid-4">
          {ANALYSIS_CRITERIA.map((criterion) => {
            const Icon = criterion.icon;
            return (
              <div key={criterion.key} className="meta-item">
                <p className="meta-label" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Icon size={14} strokeWidth={2.5} aria-hidden="true" />
                  <span>{criterion.label}</span>
                </p>
                <p style={{ margin: '6px 0 8px', fontSize: '0.86rem', color: 'var(--tm-ink-muted)' }}>
                  {criterion.description}
                </p>
                <p className="meta-value">Chưa khả dụng</p>
              </div>
            );
          })}
        </div>
      </NeoCard>
    </div>
  );
}
