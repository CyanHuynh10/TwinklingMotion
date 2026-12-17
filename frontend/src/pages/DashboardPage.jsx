import { Link, useOutletContext } from 'react-router-dom';
import {
  ArrowRight,
  BookOpen,
  Camera,
  Dumbbell,
  History,
  Settings,
} from 'lucide-react';
import { HealthStatusCard } from '../components/HealthStatusCard';
import { NeoCard } from '../components/NeoCard';
import { StatusBadge } from '../components/StatusBadge';

const MODULE_LINKS = [
  {
    path: '/recognition',
    title: 'Nhận diện',
    icon: Camera,
    accent: 'yellow',
    description:
      'Khu vực tiếp nhận webcam hoặc video tải lên để nhận diện từng ký hiệu đơn lẻ và hiển thị Skeleton.',
    phaseLabel: 'Khung sẵn sàng · Phase 05',
  },
  {
    path: '/practice',
    title: 'Luyện tập',
    icon: Dumbbell,
    accent: 'cyan',
    description:
      'Khu vực luyện tập theo video mẫu và đối chiếu 4 tiêu chí chuyển động: vị trí, hình dạng bàn tay, hướng và biên độ.',
    phaseLabel: 'Khung sẵn sàng · Phase 08',
  },
  {
    path: '/dictionary',
    title: 'Từ điển',
    icon: BookOpen,
    accent: 'lavender',
    description:
      'Danh mục từ vựng ngôn ngữ ký hiệu tiếng Việt kèm video mẫu và dữ liệu Landmarks tham chiếu.',
    phaseLabel: 'Khung sẵn sàng · Phase 06',
  },
  {
    path: '/history',
    title: 'Lịch sử',
    icon: History,
    accent: 'default',
    description:
      'Theo dõi các lượt nhận diện và luyện tập đã lưu cục bộ trong SQLite của hồ sơ mặc định.',
    phaseLabel: 'Khung sẵn sàng · Phase 09',
  },
  {
    path: '/settings',
    title: 'Cài đặt',
    icon: Settings,
    accent: 'default',
    description:
      'Xem thông tin cấu hình kết nối backend local và các mục tùy chỉnh ứng dụng cho các Phase tiếp theo.',
    phaseLabel: 'Kết nối local · Phase 09',
  },
];

export function DashboardPage() {
  const { health, onRefreshHealth } = useOutletContext();

  return (
    <div className="page-stack">
      <section className="page-hero" aria-labelledby="dashboard-hero-title">
        <span className="page-hero-eyebrow">TỔNG QUAN · ỨNG DỤNG WEB LOCAL</span>
        <h2 id="dashboard-hero-title" className="page-hero-title">
          TwinklingMotion
        </h2>
        <p className="page-hero-desc">
          Nền tảng giao diện hỗ trợ nhận diện tự do, luyện tập theo mẫu và phân tích mức tương đồng
          động tác ngôn ngữ ký hiệu tiếng Việt. Các chức năng xử lý ảnh, nhận diện, từ điển và luyện
          tập sẽ được tích hợp lần lượt ở các Phase tiếp theo.
        </p>
      </section>

      <HealthStatusCard
        health={health}
        onRefresh={onRefreshHealth}
        title="Trạng thái Backend & SQLite"
      />

      <section aria-labelledby="dashboard-modules-heading">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            flexWrap: 'wrap',
            marginBottom: '14px',
          }}
        >
          <h2 id="dashboard-modules-heading" style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800 }}>
            Các khu vực chức năng
          </h2>
          <StatusBadge variant="neutral" label="Chưa có dữ liệu thống kê ở Phase 03" />
        </div>

        <div className="grid-3">
          {MODULE_LINKS.map((item) => (
            <NeoCard key={item.path} title={item.title} icon={item.icon} accent={item.accent}>
              <div className="module-card">
                <p className="module-card-desc">{item.description}</p>
                <div className="module-card-footer">
                  <StatusBadge variant="neutral" label={item.phaseLabel} />
                  <Link to={item.path} className="neo-btn neo-btn--sm">
                    <span>Mở trang</span>
                    <ArrowRight size={15} strokeWidth={2.5} aria-hidden="true" />
                  </Link>
                </div>
              </div>
            </NeoCard>
          ))}
        </div>
      </section>
    </div>
  );
}
