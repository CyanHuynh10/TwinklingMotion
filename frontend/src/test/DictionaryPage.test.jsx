import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DictionaryPage } from '../pages/DictionaryPage';
import {
  parseDictionaryApiError,
  resolveDictionaryAssetUrl,
} from '../services/dictionaryService';
import { evaluateSkeletonOverlayCompatibility } from '../utils/skeletonUtils';

const API_BASE = 'http://127.0.0.1:8000';

function makeJsonResponse(payload, status = 200) {
  return {
    status,
    json: async () => payload,
  };
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createMockCanvasContext() {
  return {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
  };
}

const FIXTURE_LIST_PAGE_1 = {
  items: [
    {
      id: 1,
      term: 'Cảm biến mẫu A',
      reference_count: 3,
      available_video_count: 2,
      available_landmarks_count: 2,
      has_video: true,
      has_landmarks: true,
    },
    {
      id: 2,
      term: 'Cắm chốt mẫu B',
      reference_count: 1,
      available_video_count: 0,
      available_landmarks_count: 0,
      has_video: false,
      has_landmarks: false,
    },
  ],
  total: 3,
  limit: 20,
  offset: 0,
  query: null,
  has_more: true,
};

const FIXTURE_LIST_PAGE_2 = {
  items: [
    {
      id: 3,
      term: 'Đèn báo mẫu C',
      reference_count: 1,
      available_video_count: 1,
      available_landmarks_count: 1,
      has_video: true,
      has_landmarks: true,
    },
  ],
  total: 3,
  limit: 20,
  offset: 20,
  query: null,
  has_more: false,
};

// Mẫu tổng hợp nhiều trạng thái cho Từ ID 1 (dùng số điểm không cố định 4 điểm & shape [16, 4, 2])
const FIXTURE_DETAIL_VOCAB_1 = {
  id: 1,
  term: 'Cảm biến mẫu A',
  reference_count: 3,
  available_video_count: 2,
  available_landmarks_count: 2,
  has_video: true,
  has_landmarks: true,
  references: [
    {
      id: 10,
      vocabulary_id: 1,
      video: {
        configured: true,
        available: true,
        status: 'available',
        url: '/api/dictionary/references/10/video',
        mime_type: 'video/mp4',
        size_bytes: 24576,
        supports_range: true,
        reason: null,
      },
      landmarks: {
        configured: true,
        available: true,
        status: 'available',
        url: '/api/dictionary/references/10/landmarks',
        mime_type: 'application/json',
        pipeline_version: '0.2.0-fixture',
        artifact_status: 'ok',
        has_skeleton: true,
        point_count: 4,
        frame_count: 2,
        normalized_shape: [16, 4, 2],
        reason: null,
      },
    },
    {
      id: 11,
      vocabulary_id: 1,
      video: {
        configured: true,
        available: true,
        status: 'available',
        url: '/api/dictionary/references/11/video',
        mime_type: 'video/webm',
        size_bytes: 10240,
        supports_range: true,
        reason: null,
      },
      landmarks: {
        configured: false,
        available: false,
        status: 'missing',
        url: null,
        mime_type: null,
        pipeline_version: null,
        artifact_status: null,
        has_skeleton: false,
        point_count: null,
        frame_count: null,
        normalized_shape: null,
        reason: 'No reference landmarks configured.',
      },
    },
    {
      id: 12,
      vocabulary_id: 1,
      video: {
        configured: false,
        available: false,
        status: 'missing',
        url: null,
        mime_type: null,
        size_bytes: null,
        supports_range: false,
        reason: 'No reference video configured.',
      },
      landmarks: {
        configured: true,
        available: true,
        status: 'available',
        url: '/api/dictionary/references/12/landmarks',
        mime_type: 'application/json',
        pipeline_version: '0.3.0-norm-only',
        artifact_status: 'ok',
        has_skeleton: false,
        point_count: 12,
        frame_count: 16,
        normalized_shape: [16, 12, 2],
        reason: null,
      },
    },
  ],
};

const FIXTURE_ARTIFACT_10 = {
  status: 'ok',
  pipeline_version: '0.2.0-fixture',
  video: {
    width: 400,
    height: 200,
    fps: 25,
    duration_ms: 800,
  },
  point_order: [
    'pose_left_shoulder',
    'pose_right_shoulder',
    'left_hand_wrist',
    'right_hand_wrist',
  ],
  normalized: {
    shape: [16, 4, 2],
  },
  skeleton: [
    {
      timestamp_ms: 0,
      points_px: [[60, 100], [340, 100], null, [200, 150]],
      edges: [
        [0, 1],
        [1, 2],
        [1, 3],
      ],
    },
    {
      timestamp_ms: 500,
      points_px: [[80, 90], [320, 90], [100, 140], [300, 140]],
      edges: [[0, 1]],
    },
  ],
};

const FIXTURE_ARTIFACT_12_NORM_ONLY = {
  status: 'ok',
  pipeline_version: '0.3.0-norm-only',
  point_order: Array.from({ length: 12 }, (_, idx) => `fixture_pt_${idx}`),
  normalized: {
    shape: [16, 12, 2],
  },
};

let mockCtx;

beforeEach(() => {
  mockCtx = createMockCanvasContext();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(mockCtx);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 400,
    height: 200,
    top: 0,
    left: 0,
    bottom: 200,
    right: 400,
    x: 0,
    y: 0,
    toJSON: () => {},
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('dictionaryService & evaluateSkeletonOverlayCompatibility (Unit)', () => {
  it('chỉ chấp nhận URL tương đối đúng hợp đồng /api/dictionary/references/{id}/(video|landmarks) và chặn URL ngoại lai', () => {
    expect(resolveDictionaryAssetUrl('/api/dictionary/references/10/video', 'video', 10, API_BASE)).toBe(
      `${API_BASE}/api/dictionary/references/10/video`
    );
    expect(
      resolveDictionaryAssetUrl('/api/dictionary/references/10/landmarks', 'landmarks', 10, API_BASE)
    ).toBe(`${API_BASE}/api/dictionary/references/10/landmarks`);

    const blockedUrls = [
      'https://evil.example/api/dictionary/references/10/video',
      'http://127.0.0.1:8000/api/dictionary/references/10/video',
      '//evil.example/api/dictionary/references/10/video',
      '/api/dictionary/references/10/landmarks', // sai loại video vs landmarks
      '/api/dictionary/references/11/video', // lệch referenceId
      '/api/dictionary/references/10/../10/video',
      '/api/dictionary/references/10/video?foo=bar',
      '/api/dictionary/references/0/video',
      '/api/vision/clips/abc/landmarks',
      'javascript:alert(1)',
    ];

    for (const badUrl of blockedUrls) {
      expect(() => resolveDictionaryAssetUrl(badUrl, 'video', 10, API_BASE)).toThrow();
    }
  });

  it('phân tích đúng cả chuẩn detail.code/message và mảng detail validation của FastAPI', () => {
    const structured = parseDictionaryApiError(
      { detail: { code: 'database_unavailable', message: 'SQLite offline' } },
      503,
      'list'
    );
    expect(structured.code).toBe('database_unavailable');
    expect(structured.httpStatus).toBe(503);
    expect(structured.message).toContain('SQLite');

    const validation = parseDictionaryApiError(
      { detail: [{ loc: ['query', 'limit'], msg: 'Input should be <= 100', type: 'less_than_equal' }] },
      422,
      'list'
    );
    expect(validation.code).toBe('validation_error');
    expect(validation.message).toContain('query.limit');
    expect(validation.message).toContain('HTTP 422');
  });

  it('kiểm tra tương thích lớp phủ Skeleton theo dữ liệu thực và phát hiện thiếu/lệch kích thước', () => {
    expect(evaluateSkeletonOverlayCompatibility(FIXTURE_ARTIFACT_10, { width: 400, height: 200 })).toMatchObject({
      compatible: true,
      reasonCode: 'ok',
    });

    expect(evaluateSkeletonOverlayCompatibility(FIXTURE_ARTIFACT_12_NORM_ONLY)).toMatchObject({
      compatible: false,
      reasonCode: 'no_skeleton',
    });

    const missingDims = {
      ...FIXTURE_ARTIFACT_10,
      video: null,
    };
    expect(evaluateSkeletonOverlayCompatibility(missingDims)).toMatchObject({
      compatible: false,
      reasonCode: 'missing_video_dimensions',
    });

    expect(evaluateSkeletonOverlayCompatibility(FIXTURE_ARTIFACT_10, { width: 640, height: 480 })).toMatchObject({
      compatible: false,
      reasonCode: 'video_dimension_mismatch',
    });
  });
});

describe('DictionaryPage (TC01–TC05)', () => {
  it('TC01: hiển thị trạng thái DB trống rõ ràng, không sinh từ giả và không đẩy CLI kỹ thuật vào UI', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeJsonResponse({
        items: [],
        total: 0,
        limit: 20,
        offset: 0,
        query: null,
        has_more: false,
      })
    );

    render(<DictionaryPage apiBaseUrl={API_BASE} fetchImpl={fetchMock} />);

    await waitFor(() => {
      expect(screen.getByTestId('dictionary-empty-db')).toBeInTheDocument();
    });

    expect(fetchMock).toHaveBeenCalledWith(
      `${API_BASE}/api/dictionary/vocabulary?limit=20&offset=0`,
      expect.objectContaining({ method: 'GET' })
    );
    expect(screen.getByText('Chưa có dữ liệu từ điển')).toBeInTheDocument();
    expect(screen.getByText(/TwinklingMotionModel/i)).toBeInTheDocument();
    expect(screen.queryByText(/--confirm-verified-source/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/--manifest/i)).not.toBeInTheDocument();
  });

  it('TC01: không biến lỗi 503 database_unavailable thành danh sách trống và hỗ trợ nút Thử lại', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        makeJsonResponse(
          { detail: { code: 'database_unavailable', message: 'SQLite read-only open failed' } },
          503
        )
      )
      .mockResolvedValueOnce(
        makeJsonResponse({
          items: [],
          total: 0,
          limit: 20,
          offset: 0,
          query: null,
          has_more: false,
        })
      );

    const user = userEvent.setup();
    render(<DictionaryPage apiBaseUrl={API_BASE} fetchImpl={fetchMock} />);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });
    expect(screen.getByText('database_unavailable')).toBeInTheDocument();
    expect(screen.queryByTestId('dictionary-empty-db')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Thử lại/i }));

    await waitFor(() => {
      expect(screen.getByTestId('dictionary-empty-db')).toBeInTheDocument();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('TC02: hiển thị danh sách fixture, tìm kiếm tiếng Việt giữ nguyên dấu, phân trang/reset offset và phân biệt kết quả tìm kiếm trống', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      const parsed = new URL(url);
      const q = parsed.searchParams.get('q');
      const offset = Number(parsed.searchParams.get('offset') || '0');

      if (q === 'cảm') {
        return makeJsonResponse({
          items: [FIXTURE_LIST_PAGE_1.items[0]],
          total: 1,
          limit: 20,
          offset: 0,
          query: 'cảm',
          has_more: false,
        });
      }
      if (q === 'khong-khop') {
        return makeJsonResponse({
          items: [],
          total: 0,
          limit: 20,
          offset: 0,
          query: 'khong-khop',
          has_more: false,
        });
      }
      if (offset === 20) {
        return makeJsonResponse(FIXTURE_LIST_PAGE_2);
      }
      return makeJsonResponse(FIXTURE_LIST_PAGE_1);
    });

    const user = userEvent.setup();
    render(<DictionaryPage apiBaseUrl={API_BASE} fetchImpl={fetchMock} />);

    await waitFor(() => {
      expect(screen.getByText('Cảm biến mẫu A')).toBeInTheDocument();
    });
    expect(screen.getByText('3 mẫu')).toBeInTheDocument();
    expect(screen.getByText('Video: 2')).toBeInTheDocument();
    expect(screen.getByText('Landmarks: 2')).toBeInTheDocument();

    // Sang trang 2 (offset=20)
    await user.click(screen.getByRole('button', { name: /Trang sau/i }));
    await waitFor(() => {
      expect(screen.getByText('Đèn báo mẫu C')).toBeInTheDocument();
    });
    expect(fetchMock).toHaveBeenLastCalledWith(
      `${API_BASE}/api/dictionary/vocabulary?limit=20&offset=20`,
      expect.anything()
    );

    // Tìm kiếm tiếng Việt có dấu -> phải giữ nguyên dấu và reset offset về 0
    const searchInput = screen.getByLabelText(/Tìm kiếm tiếng Việt/i);
    await user.type(searchInput, 'cảm');
    await user.click(screen.getByRole('button', { name: /^Tìm kiếm$/i }));

    await waitFor(() => {
      expect(screen.getByText('Cảm biến mẫu A')).toBeInTheDocument();
    });
    expect(fetchMock).toHaveBeenLastCalledWith(
      `${API_BASE}/api/dictionary/vocabulary?q=c%E1%BA%A3m&limit=20&offset=0`,
      expect.anything()
    );

    // Tìm kiếm không có kết quả -> phân biệt với DB trống
    await user.clear(searchInput);
    await user.type(searchInput, 'khong-khop');
    await user.click(screen.getByRole('button', { name: /^Tìm kiếm$/i }));

    await waitFor(() => {
      expect(screen.getByTestId('dictionary-empty-search')).toBeInTheDocument();
    });
    expect(screen.getByText('Không tìm thấy kết quả')).toBeInTheDocument();
    expect(screen.queryByTestId('dictionary-empty-db')).not.toBeInTheDocument();

    // Xóa bộ lọc -> trở lại danh sách ban đầu
    const emptyBox = screen.getByTestId('dictionary-empty-search');
    await user.click(within(emptyBox).getByRole('button', { name: /Xóa bộ lọc/i }));
    await waitFor(() => {
      expect(screen.getByText('Cắm chốt mẫu B')).toBeInTheDocument();
    });
  });

  it('TC02: loại bỏ phản hồi search và detail đến muộn (stale response) để không hiển thị dữ liệu cũ', async () => {
    const slowSearch = createDeferred();
    const fastSearch = createDeferred();
    const slowDetail = createDeferred();
    const fastDetail = createDeferred();

    const fetchMock = vi.fn().mockImplementation((url) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/api/dictionary/vocabulary') {
        const q = parsed.searchParams.get('q');
        if (q === 'cham') {
          return slowSearch.promise;
        }
        if (q === 'nhanh') {
          return fastSearch.promise;
        }
        return Promise.resolve(makeJsonResponse(FIXTURE_LIST_PAGE_1));
      }
      if (parsed.pathname === '/api/dictionary/vocabulary/1') {
        return slowDetail.promise;
      }
      if (parsed.pathname === '/api/dictionary/vocabulary/2') {
        return fastDetail.promise;
      }
      return Promise.resolve(makeJsonResponse({}, 404));
    });

    const user = userEvent.setup();
    render(<DictionaryPage apiBaseUrl={API_BASE} fetchImpl={fetchMock} />);

    await waitFor(() => {
      expect(screen.getByText('Cảm biến mẫu A')).toBeInTheDocument();
    });

    // Bấm chọn từ 1 (chậm), ngay sau đó bấm từ 2 (nhanh)
    await user.click(screen.getByRole('button', { name: /Cảm biến mẫu A/i }));
    await user.click(screen.getByRole('button', { name: /Cắm chốt mẫu B/i }));

    await act(async () => {
      fastDetail.resolve(
        makeJsonResponse({
          id: 2,
          term: 'Cắm chốt mẫu B',
          reference_count: 0,
          available_video_count: 0,
          available_landmarks_count: 0,
          has_video: false,
          has_landmarks: false,
          references: [],
        })
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('dictionary-detail-panel')).toHaveTextContent('Cắm chốt mẫu B');
    });

    // Phản hồi chậm của từ 1 đến sau -> phải bị bỏ qua
    await act(async () => {
      slowDetail.resolve(makeJsonResponse(FIXTURE_DETAIL_VOCAB_1));
    });
    expect(screen.getByTestId('dictionary-detail-panel')).toHaveTextContent('Cắm chốt mẫu B');
    expect(screen.getByTestId('dictionary-detail-panel')).not.toHaveTextContent('Mẫu 1 (ID #10)');

    // Tương tự với search chậm vs nhanh
    const searchInput = screen.getByLabelText(/Tìm kiếm tiếng Việt/i);
    await user.type(searchInput, 'cham');
    await user.click(screen.getByRole('button', { name: /^Tìm kiếm$/i }));

    await user.clear(searchInput);
    await user.type(searchInput, 'nhanh');
    // Chờ nút Tìm kiếm có thể bấm bằng Enter trên form (submit kể cả khi request cũ đang chạy)
    fireEvent.submit(searchInput.closest('form'));

    await act(async () => {
      fastSearch.resolve(
        makeJsonResponse({
          items: [FIXTURE_LIST_PAGE_2.items[0]],
          total: 1,
          limit: 20,
          offset: 0,
          query: 'nhanh',
          has_more: false,
        })
      );
    });

    await waitFor(() => {
      expect(screen.getByText('Đèn báo mẫu C')).toBeInTheDocument();
    });

    // Phản hồi chậm đến sau phải bị bỏ qua
    await act(async () => {
      slowSearch.resolve(makeJsonResponse(FIXTURE_LIST_PAGE_1));
    });
    expect(screen.getByText('Đèn báo mẫu C')).toBeInTheDocument();
    expect(screen.queryByText('Cảm biến mẫu A')).not.toBeInTheDocument();
  });

  it('TC03 & TC04: chuyển nhiều mẫu (đủ Video+Skeleton, chỉ video, chỉ Landmarks), vẽ Skeleton thật theo mirror/null và không gọi asset unavailable', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url === `${API_BASE}/api/dictionary/vocabulary?limit=20&offset=0`) {
        return makeJsonResponse(FIXTURE_LIST_PAGE_1);
      }
      if (url === `${API_BASE}/api/dictionary/vocabulary/1`) {
        return makeJsonResponse(FIXTURE_DETAIL_VOCAB_1);
      }
      if (url === `${API_BASE}/api/dictionary/references/10/landmarks`) {
        return makeJsonResponse(FIXTURE_ARTIFACT_10);
      }
      if (url === `${API_BASE}/api/dictionary/references/12/landmarks`) {
        return makeJsonResponse(FIXTURE_ARTIFACT_12_NORM_ONLY);
      }
      return makeJsonResponse({ detail: { code: 'not_found', message: 'Not found' } }, 404);
    });

    const user = userEvent.setup();
    render(<DictionaryPage apiBaseUrl={API_BASE} fetchImpl={fetchMock} />);

    await waitFor(() => {
      expect(screen.getByText('Cảm biến mẫu A')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /Cảm biến mẫu A/i }));

    // Mẫu 1 (ID #10): Video + Landmarks có Skeleton thật (4 điểm, 3 điểm hợp lệ ở khung 0 do 1 điểm null)
    await waitFor(() => {
      expect(screen.getByText(/Khung 1\/2 · 0 ms · 3\/4 điểm hợp lệ/i)).toBeInTheDocument();
    });

    const videoEl = screen.getByLabelText(/Video mẫu cho từ vựng Cảm biến mẫu A/i);
    expect(videoEl).toHaveAttribute('src', `${API_BASE}/api/dictionary/references/10/video`);
    expect(videoEl).toHaveAttribute('data-mirrored', 'false');
    expect(videoEl).not.toHaveClass('is-mirrored');
    expect(screen.getByText('[16, 4, 2]')).toBeInTheDocument();
    expect(screen.getByText('0.2.0-fixture')).toBeInTheDocument();

    // Kiểm tra tọa độ điểm đầu [60, 100] trước khi lật gương và sau khi lật gương (x=60 -> x=340)
    const unmirroredArcXs = mockCtx.arc.mock.calls.map((call) => Math.round(call[0]));
    expect(unmirroredArcXs).toContain(60);

    mockCtx.arc.mockClear();
    await user.click(screen.getByRole('button', { name: /Lật gương khung xem: Tắt/i }));
    expect(videoEl).toHaveAttribute('data-mirrored', 'true');
    expect(videoEl).toHaveClass('is-mirrored');

    // Seek tới 0.5s -> khung 2/2 (500 ms, 4/4 điểm hợp lệ) và mirror tọa độ [80, 90] -> x=320
    mockCtx.arc.mockClear();
    Object.defineProperty(videoEl, 'currentTime', { configurable: true, value: 0.5 });
    fireEvent.seeked(videoEl);

    await waitFor(() => {
      expect(screen.getByText(/Khung 2\/2 · 500 ms · 4\/4 điểm hợp lệ/i)).toBeInTheDocument();
    });
    const mirroredArcXs = mockCtx.arc.mock.calls.map((call) => Math.round(call[0]));
    expect(mirroredArcXs).toContain(320);
    // Dữ liệu artifact gốc không bị đột biến
    expect(FIXTURE_ARTIFACT_10.skeleton[1].points_px[0]).toEqual([80, 90]);

    // Giả lập video đang phát (paused=false) trước khi chuyển sang Mẫu 2
    Object.defineProperty(videoEl, 'paused', { configurable: true, value: false });

    // Chuyển sang Mẫu 2 (ID #11): Chỉ có video -> phải dừng playback mẫu cũ, đặt mirror về Tắt, không gọi /11/landmarks
    await user.click(screen.getByRole('button', { name: /Mẫu 2 \(ID #11\)/i }));
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();

    const videoSample11 = screen.getByLabelText(/Video mẫu cho từ vựng Cảm biến mẫu A/i);
    expect(videoSample11).toHaveAttribute('src', `${API_BASE}/api/dictionary/references/11/video`);
    expect(videoSample11).toHaveAttribute('data-mirrored', 'false');
    expect(screen.getByText(/Mẫu chỉ có video, không cấu hình Landmarks đi kèm/i)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining('/references/11/landmarks'),
      expect.anything()
    );

    // Kích hoạt lỗi phát video -> hiện hộp lỗi phát video và nút thử tải lại
    fireEvent.error(videoSample11);
    expect(screen.getByText('Không thể phát video mẫu')).toBeInTheDocument();

    // Chuyển sang Mẫu 3 (ID #12): Chỉ có Landmarks (không có Skeleton) -> không render <video>, hiện metadata thật
    await user.click(screen.getByRole('button', { name: /Mẫu 3 \(ID #12\)/i }));
    await waitFor(() => {
      expect(screen.getByText('[16, 12, 2]')).toBeInTheDocument();
    });
    expect(screen.queryByLabelText(/Video mẫu cho từ vựng/i)).not.toBeInTheDocument();
    expect(screen.getByText('0.3.0-norm-only')).toBeInTheDocument();
    expect(screen.getByText('Không có khung Skeleton')).toBeInTheDocument();
  });

  it('TC03 & TC04: hiển thị trạng thái thiếu/hỏng tài nguyên, chặn URL ngoại lai và tắt overlay khi thiếu skeleton/lệch kích thước', async () => {
    const corruptedAndMaliciousDetail = {
      id: 2,
      term: 'Cắm chốt mẫu B',
      reference_count: 3,
      available_video_count: 1,
      available_landmarks_count: 1,
      has_video: true,
      has_landmarks: true,
      references: [
        {
          id: 20,
          vocabulary_id: 2,
          video: {
            configured: true,
            available: false,
            status: 'missing_file',
            url: null,
            mime_type: null,
            size_bytes: null,
            supports_range: false,
            reason: 'Missing file',
          },
          landmarks: {
            configured: true,
            available: false,
            status: 'invalid_reference',
            url: null,
            mime_type: null,
            pipeline_version: null,
            artifact_status: null,
            has_skeleton: false,
            point_count: null,
            frame_count: null,
            normalized_shape: null,
            reason: 'Outside boundary',
          },
        },
        {
          id: 21,
          vocabulary_id: 2,
          video: {
            configured: true,
            available: true,
            status: 'available',
            url: 'https://evil.example/video.mp4',
            mime_type: 'video/mp4',
            size_bytes: 1234,
            supports_range: true,
            reason: null,
          },
          landmarks: {
            configured: true,
            available: true,
            status: 'available',
            url: '/api/dictionary/references/999/landmarks', // lệch sample id 21
            mime_type: 'application/json',
            pipeline_version: '0.1.0',
            artifact_status: 'ok',
            has_skeleton: true,
            point_count: 4,
            frame_count: 1,
            normalized_shape: [16, 4, 2],
            reason: null,
          },
        },
        {
          id: 22,
          vocabulary_id: 2,
          video: {
            configured: true,
            available: true,
            status: 'available',
            url: '/api/dictionary/references/22/video',
            mime_type: 'video/mp4',
            size_bytes: 5000,
            supports_range: true,
            reason: null,
          },
          landmarks: {
            configured: true,
            available: true,
            status: 'available',
            url: '/api/dictionary/references/22/landmarks',
            mime_type: 'application/json',
            pipeline_version: '0.3.0-norm-only',
            artifact_status: 'ok',
            has_skeleton: false,
            point_count: 12,
            frame_count: 16,
            normalized_shape: [16, 12, 2],
            reason: null,
          },
        },
      ],
    };

    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url === `${API_BASE}/api/dictionary/vocabulary?limit=20&offset=0`) {
        return makeJsonResponse(FIXTURE_LIST_PAGE_1);
      }
      if (url === `${API_BASE}/api/dictionary/vocabulary/2`) {
        return makeJsonResponse(corruptedAndMaliciousDetail);
      }
      if (url === `${API_BASE}/api/dictionary/references/22/landmarks`) {
        return makeJsonResponse(FIXTURE_ARTIFACT_12_NORM_ONLY);
      }
      return makeJsonResponse({}, 404);
    });

    const user = userEvent.setup();
    render(<DictionaryPage apiBaseUrl={API_BASE} fetchImpl={fetchMock} />);

    await waitFor(() => {
      expect(screen.getByText('Cắm chốt mẫu B')).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /Cắm chốt mẫu B/i }));

    // Mẫu 20: missing_file & invalid_reference -> hiển thị rõ, không gọi fetch asset
    await waitFor(() => {
      expect(screen.getByText('Thiếu tệp cục bộ')).toBeInTheDocument();
    });
    expect(screen.getByText('Liên kết không hợp lệ')).toBeInTheDocument();
    expect(screen.queryByLabelText(/Video mẫu cho từ vựng/i)).not.toBeInTheDocument();

    // Mẫu 21: URL ngoại lai & URL lệch ID bị chặn tuyệt đối
    await user.click(screen.getByRole('button', { name: /Mẫu 2 \(ID #21\)/i }));
    expect(screen.getByText('Đã chặn đường dẫn video ngoài hợp đồng API')).toBeInTheDocument();
    expect(screen.getAllByText('URL bị chặn').length).toBe(2);
    expect(screen.queryByLabelText(/Video mẫu cho từ vựng/i)).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining('evil.example'),
      expect.anything()
    );
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining('/references/999/landmarks'),
      expect.anything()
    );

    // Mẫu 22: Video hợp lệ nhưng artifact chỉ có normalized (không có skeleton) -> phát video, không vẽ skeleton giả
    await user.click(screen.getByRole('button', { name: /Mẫu 3 \(ID #22\)/i }));
    await waitFor(() => {
      expect(
        screen.getByText(/Artifact Landmarks không chứa dữ liệu khung Skeleton để vẽ lớp phủ/i)
      ).toBeInTheDocument();
    });
    expect(screen.getByLabelText(/Video mẫu cho từ vựng Cắm chốt mẫu B/i)).toHaveAttribute(
      'src',
      `${API_BASE}/api/dictionary/references/22/video`
    );
    expect(screen.getByText('[16, 12, 2]')).toBeInTheDocument();
  });

  it('TC05: hủy request đang chạy và dừng playback khi rời khỏi trang Từ điển', async () => {
    const signals = [];
    const pendingLandmarks = createDeferred();

    const fetchMock = vi.fn().mockImplementation((url, options) => {
      if (options?.signal) {
        signals.push(options.signal);
      }
      if (url === `${API_BASE}/api/dictionary/vocabulary?limit=20&offset=0`) {
        return Promise.resolve(makeJsonResponse(FIXTURE_LIST_PAGE_1));
      }
      if (url === `${API_BASE}/api/dictionary/vocabulary/1`) {
        return Promise.resolve(makeJsonResponse(FIXTURE_DETAIL_VOCAB_1));
      }
      if (url === `${API_BASE}/api/dictionary/references/10/landmarks`) {
        return pendingLandmarks.promise;
      }
      return Promise.resolve(makeJsonResponse({}, 404));
    });

    const user = userEvent.setup();
    const { unmount } = render(<DictionaryPage apiBaseUrl={API_BASE} fetchImpl={fetchMock} />);

    await waitFor(() => {
      expect(screen.getByText('Cảm biến mẫu A')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /Cảm biến mẫu A/i }));
    const activeVideo = await screen.findByLabelText(/Video mẫu cho từ vựng Cảm biến mẫu A/i);
    Object.defineProperty(activeVideo, 'paused', { configurable: true, value: false });

    const landmarksSignal = signals[signals.length - 1];
    expect(landmarksSignal.aborted).toBe(false);

    unmount();

    expect(landmarksSignal.aborted).toBe(true);
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
  });

  it('TC04 & TC01: tắt overlay khi kích thước video thực tế lệch artifact và xử lý lỗi 404/422 rõ ràng', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url === `${API_BASE}/api/dictionary/vocabulary?limit=20&offset=0`) {
        return makeJsonResponse(FIXTURE_LIST_PAGE_1);
      }
      if (url === `${API_BASE}/api/dictionary/vocabulary/1`) {
        return makeJsonResponse(FIXTURE_DETAIL_VOCAB_1);
      }
      if (url === `${API_BASE}/api/dictionary/vocabulary/2`) {
        return makeJsonResponse(
          { detail: { code: 'vocabulary_not_found', message: 'Vocabulary not found' } },
          404
        );
      }
      if (url === `${API_BASE}/api/dictionary/references/10/landmarks`) {
        return makeJsonResponse(FIXTURE_ARTIFACT_10);
      }
      return makeJsonResponse(
        { detail: [{ loc: ['query', 'q'], msg: 'String should have at most 120 characters' }] },
        422
      );
    });

    const user = userEvent.setup();
    render(<DictionaryPage apiBaseUrl={API_BASE} fetchImpl={fetchMock} />);

    await waitFor(() => {
      expect(screen.getByText('Cảm biến mẫu A')).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /Cảm biến mẫu A/i }));

    await waitFor(() => {
      expect(screen.getByText(/Khung 1\/2 · 0 ms · 3\/4 điểm hợp lệ/i)).toBeInTheDocument();
    });

    // Giả lập video thực tế giải mã ra 640x480, lệch artifact 400x200 -> phải tắt lớp phủ Skeleton
    const videoEl = screen.getByLabelText(/Video mẫu cho từ vựng Cảm biến mẫu A/i);
    Object.defineProperty(videoEl, 'videoWidth', { configurable: true, value: 640 });
    Object.defineProperty(videoEl, 'videoHeight', { configurable: true, value: 480 });
    fireEvent.loadedMetadata(videoEl);

    await waitFor(() => {
      expect(
        screen.getByText(/Kích thước video thực tế \(640×480\) không khớp metadata artifact \(400×200\)/i)
      ).toBeInTheDocument();
    });

    // Chọn từ 2 trả 404 vocabulary_not_found -> hiện thông báo lỗi + nút Thử lại
    await user.click(screen.getByRole('button', { name: /Cắm chốt mẫu B/i }));
    await waitFor(() => {
      expect(screen.getByText('vocabulary_not_found')).toBeInTheDocument();
    });
    expect(screen.getByText(/Không tìm thấy từ vựng tương ứng/i)).toBeInTheDocument();
  });
});
