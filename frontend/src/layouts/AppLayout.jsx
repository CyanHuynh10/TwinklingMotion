import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  BookOpen,
  Camera,
  Dumbbell,
  History,
  LayoutDashboard,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Settings,
  Sparkles,
} from 'lucide-react';
import { StatusBadge } from '../components/StatusBadge';

export const NAVIGATION_ITEMS = [
  { path: '/', label: 'Tổng quan', shortKey: '01', icon: LayoutDashboard, end: true },
  { path: '/recognition', label: 'Nhận diện', shortKey: '02', icon: Camera },
  { path: '/practice', label: 'Luyện tập', shortKey: '03', icon: Dumbbell },
  { path: '/dictionary', label: 'Từ điển', shortKey: '04', icon: BookOpen },
  { path: '/history', label: 'Lịch sử', shortKey: '05', icon: History },
  { path: '/settings', label: 'Cài đặt', shortKey: '06', icon: Settings },
];

const COMPACT_HEALTH_LABELS = {
  loading: 'Đang kiểm tra API...',
  ok: 'Backend OK (200)',
  degraded: 'DB lỗi (503)',
  unreachable: 'Mất kết nối API',
};

export function AppLayout({ health, onRefreshHealth }) {
  const location = useLocation();
  const mainContentRef = useRef(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  const currentNav =
    NAVIGATION_ITEMS.find((item) =>
      item.end ? location.pathname === item.path : location.pathname.startsWith(item.path)
    ) ?? null;

  const sidebarToggleLabel = sidebarCollapsed ? 'Mở rộng thanh bên' : 'Thu gọn thanh bên';

  // Đưa vùng nội dung chính về đầu trang khi chuyển route
  useEffect(() => {
    if (mainContentRef.current) {
      mainContentRef.current.scrollTop = 0;
    }
  }, [location.pathname]);

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        Chuyển đến nội dung chính
      </a>

      <aside
        id="app-sidebar"
        className={`sidebar ${sidebarCollapsed ? 'is-collapsed' : ''}`.trim()}
        data-collapsed={sidebarCollapsed ? 'true' : 'false'}
        aria-label="Thanh điều hướng ứng dụng"
      >
        <div className="sidebar-brand" title="TwinklingMotion">
          <div className="brand-row">
            <span className="brand-mark" aria-hidden="true">
              <Sparkles size={20} strokeWidth={2.6} />
            </span>
            <p className="brand-name">TwinklingMotion</p>
          </div>
        </div>

        <nav className="sidebar-nav" aria-label="Điều hướng chính">
          <ul className="nav-list">
            {NAVIGATION_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <li key={item.path}>
                  <NavLink
                    to={item.path}
                    end={item.end}
                    title={item.label}
                    aria-label={item.label}
                    className={({ isActive }) =>
                      `nav-link ${isActive ? 'is-active' : ''}`.trim()
                    }
                  >
                    <Icon size={18} strokeWidth={2.5} aria-hidden="true" className="nav-link-icon" />
                    <span className="nav-link-label">{item.label}</span>
                    <span className="nav-link-badge">{item.shortKey}</span>
                  </NavLink>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="sidebar-footer">
          <p className="sidebar-footer-line">Ứng dụng web local — Ngôn ngữ ký hiệu tiếng Việt</p>
          <p className="sidebar-footer-line">Nền tảng giao diện Phase 03</p>
        </div>
      </aside>

      <div className="app-main-wrap">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="neo-btn neo-btn--secondary sidebar-toggle-btn"
              onClick={() => setSidebarCollapsed((prev) => !prev)}
              aria-controls="app-sidebar"
              aria-expanded={!sidebarCollapsed}
              aria-label={sidebarToggleLabel}
              title={sidebarToggleLabel}
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen size={18} strokeWidth={2.5} aria-hidden="true" />
              ) : (
                <PanelLeftClose size={18} strokeWidth={2.5} aria-hidden="true" />
              )}
            </button>
            <h1 className="topbar-title">{currentNav ? currentNav.label : 'Không tìm thấy trang'}</h1>
          </div>

          <div className="topbar-right">
            <StatusBadge
              variant={health.state}
              label={COMPACT_HEALTH_LABELS[health.state] ?? 'Chưa kiểm tra'}
            />
            <button
              type="button"
              className="neo-btn neo-btn--secondary neo-btn--sm"
              onClick={onRefreshHealth}
              disabled={health.state === 'loading'}
              aria-label="Kiểm tra lại kết nối backend"
            >
              <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
              <span>Làm mới</span>
            </button>
          </div>
        </header>

        <main
          id="main-content"
          ref={mainContentRef}
          className="app-content"
          tabIndex={-1}
        >
          <div className="app-content-inner">
            <Outlet context={{ health, onRefreshHealth }} />
          </div>
        </main>
      </div>
    </div>
  );
}
