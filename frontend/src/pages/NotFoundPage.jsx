import { Link } from 'react-router-dom';
import { ArrowLeft, Compass } from 'lucide-react';
import { NeoCard } from '../components/NeoCard';

export function NotFoundPage() {
  return (
    <div className="page-stack">
      <NeoCard title="Không tìm thấy đường dẫn" icon={Compass} accent="yellow">
        <p style={{ margin: '0 0 16px', fontWeight: 600 }}>
          Đường dẫn bạn truy cập không thuộc 6 trang chính của ứng dụng TwinklingMotion.
        </p>
        <Link to="/" className="neo-btn">
          <ArrowLeft size={16} strokeWidth={2.5} aria-hidden="true" />
          <span>Quay về Tổng quan</span>
        </Link>
      </NeoCard>
    </div>
  );
}
