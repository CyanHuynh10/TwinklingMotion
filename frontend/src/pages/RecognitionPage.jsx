import { Camera, Cpu, Upload } from 'lucide-react';
import { EmptyStatePanel } from '../components/EmptyStatePanel';
import { NeoCard } from '../components/NeoCard';
import { StatusBadge } from '../components/StatusBadge';

export function RecognitionPage() {
  return (
    <div className="page-stack">
      <section className="page-hero" aria-labelledby="recognition-hero-title">
        <span className="page-hero-eyebrow">NHẬN DIỆN TỰ DO · MỖI LƯỢT MỘT TỪ</span>
        <h2 id="recognition-hero-title" className="page-hero-title">
          Nhận diện ngôn ngữ ký hiệu
        </h2>
        <p className="page-hero-desc">
          Khu vực dành cho nguồn đầu vào webcam trực tiếp hoặc video tải lên, trích xuất MediaPipe
          Landmarks hai bàn tay cùng phần thân trên và hiển thị kết quả nhận diện theo từng ký hiệu.
        </p>
      </section>

      <div className="grid-2">
        <NeoCard
          title="Khung tiếp nhận webcam / video"
          icon={Camera}
          accent="yellow"
          action={<StatusBadge variant="neutral" label="Chưa kích hoạt" />}
        >
          <EmptyStatePanel
            icon={Upload}
            title="Chưa triển khai thu webcam và tải video"
            description="Ở Phase 03, giao diện chỉ chuẩn bị bố cục cho khung hiển thị đầu vào và lớp vẽ Skeleton. Tính năng mở webcam, chủ động bắt đầu/kết thúc ký hiệu và tải video lên sẽ được bổ sung sau khi hoàn thiện API xử lý ảnh và nhận diện."
            phaseNote="Điểm tích hợp dự kiến: Phase 04 (Image Processing) & Phase 05 (Sign Recognition)."
          />
        </NeoCard>

        <NeoCard
          title="Kết quả nhận diện & trực quan hóa Skeleton"
          icon={Cpu}
          accent="cyan"
          action={<StatusBadge variant="neutral" label="Chưa có dữ liệu" />}
        >
          <EmptyStatePanel
            icon={Cpu}
            title="Chưa có kết quả nhận diện"
            description="Nhãn ký hiệu, điểm tin cậy và chế độ Mock/Real Mode của Model Adapter chưa được kết nối trong Phase 03. Giao diện không hiển thị kết quả giả lập khi chưa có phản hồi từ backend."
            phaseNote="Điểm tích hợp dự kiến: Phase 05 (Mock Mode) & Phase 10 (Real Mode)."
          />
        </NeoCard>
      </div>
    </div>
  );
}
