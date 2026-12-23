import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../App';

function renderAtRoute(initialRoute = '/') {
  return render(
    <MemoryRouter initialEntries={[initialRoute]}>
      <AppRoutes />
    </MemoryRouter>
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('TwinklingMotion Frontend Foundation (Phase 03)', () => {
  it('hiển thị đúng 6 trang và trạng thái active khi điều hướng', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      status: 200,
      json: async () => ({ status: 'ok', database: 'available' }),
    });

    const user = userEvent.setup();
    renderAtRoute('/');

    expect(screen.getAllByText('TwinklingMotion').length).toBeGreaterThan(0);
    expect(screen.queryByText(/Mỗi chuyển động, một lời nói/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /menu điều hướng/i })).not.toBeInTheDocument();

    const routes = [
      { navName: /Nhận diện/i, heading: 'Nhận diện bảng chữ cái' },
      { navName: /Luyện tập/i, heading: 'Luyện tập theo video mẫu' },
      { navName: /Từ điển/i, heading: 'Từ điển ngôn ngữ ký hiệu' },
      { navName: /Lịch sử/i, heading: 'Lịch sử nhận diện và luyện tập' },
      { navName: /Cài đặt/i, heading: 'Cài đặt ứng dụng' },
      { navName: /Tổng quan/i, heading: 'TwinklingMotion' },
    ];

    for (const item of routes) {
      const navLink = screen.getByRole('link', { name: item.navName });
      await user.click(navLink);
      expect(navLink).toHaveAttribute('aria-current', 'page');
      expect(screen.getByRole('heading', { name: item.heading })).toBeInTheDocument();
      expect(screen.queryByText(/Mỗi chuyển động, một lời nói/i)).not.toBeInTheDocument();
    }
  });

  it('hiển thị đúng trạng thái Health HTTP 200 khi backend và SQLite khả dụng', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      status: 200,
      json: async () => ({ status: 'ok', database: 'available' }),
    });

    renderAtRoute('/');

    await waitFor(() => {
      expect(screen.getByText('Backend & SQLite sẵn sàng')).toBeInTheDocument();
    });
    expect(screen.getByText('HTTP 200')).toBeInTheDocument();
    expect(screen.getByText('ok')).toBeInTheDocument();
    expect(screen.getByText('available')).toBeInTheDocument();
  });

  it('hiển thị đúng trạng thái suy giảm HTTP 503 từ mock response biệt lập', async () => {
    // Mock response HTTP 503 có ghi rõ để kiểm thử TC05 mà không tác động SQLite thật
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      status: 503,
      json: async () => ({ status: 'degraded', database: 'unavailable' }),
    });

    renderAtRoute('/');

    await waitFor(() => {
      expect(screen.getByText('Suy giảm (HTTP 503)')).toBeInTheDocument();
    });
    expect(screen.getByText('HTTP 503')).toBeInTheDocument();
    expect(screen.getByText('degraded')).toBeInTheDocument();
    expect(screen.getByText('unavailable')).toBeInTheDocument();
  });

  it('hiển thị trạng thái không truy cập được backend khi fetch thất bại', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));

    renderAtRoute('/');

    await waitFor(() => {
      expect(screen.getByText('Không truy cập được backend')).toBeInTheDocument();
    });
    expect(screen.getByText('Mất kết nối API')).toBeInTheDocument();
    expect(screen.getByText('Chưa có phản hồi')).toBeInTheDocument();
  });

  it('trực tiếp tải lại URL hợp lệ vẫn vào đúng trang và không lỗi với route lạ', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      status: 200,
      json: async () => ({ status: 'ok', database: 'available' }),
    });

    const { unmount } = renderAtRoute('/practice');
    expect(screen.getByRole('heading', { name: 'Luyện tập theo video mẫu' })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText('Backend OK (200)')).toBeInTheDocument();
    });
    unmount();

    renderAtRoute('/duong-dan-khong-ton-tai');
    expect(screen.getByText('Không tìm thấy đường dẫn')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText('Backend OK (200)')).toBeInTheDocument();
    });
  });

  it('TC01 UI Fix: thu gọn/mở rộng sidebar trên desktop giữ đủ 6 icon, active, tooltip/aria-label, keyboard và duy trì trạng thái khi chuyển trang', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      status: 200,
      json: async () => ({ status: 'ok', database: 'available' }),
    });

    const user = userEvent.setup();
    renderAtRoute('/');

    const sidebar = document.getElementById('app-sidebar');
    expect(sidebar).not.toBeNull();
    expect(sidebar).toHaveAttribute('data-collapsed', 'false');
    expect(sidebar).not.toHaveClass('is-collapsed');

    const collapseBtn = screen.getByRole('button', { name: 'Thu gọn thanh bên' });
    expect(collapseBtn).toHaveAttribute('aria-controls', 'app-sidebar');
    expect(collapseBtn).toHaveAttribute('aria-expanded', 'true');
    expect(collapseBtn).toHaveAttribute('title', 'Thu gọn thanh bên');

    // Kích hoạt bằng bàn phím (focus + Enter)
    collapseBtn.focus();
    expect(collapseBtn).toHaveFocus();
    await user.keyboard('{Enter}');

    expect(sidebar).toHaveAttribute('data-collapsed', 'true');
    expect(sidebar).toHaveClass('is-collapsed');

    const expandBtn = screen.getByRole('button', { name: 'Mở rộng thanh bên' });
    expect(expandBtn).toHaveAttribute('aria-expanded', 'false');
    expect(expandBtn).toHaveAttribute('title', 'Mở rộng thanh bên');

    // Đủ 6 link điều hướng với aria-label và title khi đã thu gọn
    const expectedLabels = ['Tổng quan', 'Nhận diện', 'Luyện tập', 'Từ điển', 'Lịch sử', 'Cài đặt'];
    for (const label of expectedLabels) {
      const link = screen.getByRole('link', { name: label });
      expect(link).toHaveAttribute('aria-label', label);
      expect(link).toHaveAttribute('title', label);
    }

    // Chuyển route trong khi đang thu gọn -> trạng thái thu gọn phải được giữ nguyên và active cập nhật đúng
    const recognitionLink = screen.getByRole('link', { name: 'Nhận diện' });
    await user.click(recognitionLink);
    expect(recognitionLink).toHaveAttribute('aria-current', 'page');
    expect(sidebar).toHaveAttribute('data-collapsed', 'true');
    expect(sidebar).toHaveClass('is-collapsed');

    const dictionaryLink = screen.getByRole('link', { name: 'Từ điển' });
    await user.click(dictionaryLink);
    expect(dictionaryLink).toHaveAttribute('aria-current', 'page');
    expect(sidebar).toHaveAttribute('data-collapsed', 'true');

    // Mở rộng lại bằng click -> phục hồi trạng thái mở rộng
    await user.click(screen.getByRole('button', { name: 'Mở rộng thanh bên' }));
    expect(sidebar).toHaveAttribute('data-collapsed', 'false');
    expect(sidebar).not.toHaveClass('is-collapsed');
    expect(screen.getByRole('button', { name: 'Thu gọn thanh bên' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
  });
});
