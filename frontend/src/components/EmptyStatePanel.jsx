import { Inbox } from 'lucide-react';

// Khung trạng thái trống/chưa khả dụng cho các chức năng thuộc Phase sau
export function EmptyStatePanel({
  icon: Icon = Inbox,
  title,
  description,
  phaseNote = 'Chức năng này chưa được triển khai trong Phase 03.',
}) {
  return (
    <div className="empty-state">
      <div className="empty-state-head">
        <span className="empty-state-icon" aria-hidden="true">
          <Icon size={20} strokeWidth={2.5} />
        </span>
        <h3 className="empty-state-title">{title}</h3>
      </div>
      <p className="empty-state-desc">{description}</p>
      {phaseNote && <p className="empty-state-note">{phaseNote}</p>}
    </div>
  );
}
