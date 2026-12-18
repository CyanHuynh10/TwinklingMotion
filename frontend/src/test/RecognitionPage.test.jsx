import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RecognitionPage } from '../pages/RecognitionPage';
import {
  CLIP_LIMITS,
  resolveArtifactUrl,
  resolveUploadContentType,
  sanitizeFilename,
} from '../services/recognitionService';
import {
  computeVideoContentRect,
  drawSkeletonFrame,
  findSkeletonFrameByTime,
  projectSkeletonPoint,
} from '../utils/skeletonUtils';

const SAMPLE_CLIP_ID = 'ceca0084-317c-4e04-8bda-8b08a6e21ac8';
const SECOND_CLIP_ID = '11111111-2222-4333-8444-555555555555';

const STATUS_MOCK_READY = {
  default_mode: 'mock',
  supported_pipeline_versions: ['0.1.0-provisional'],
  modes: {
    mock: {
      available: true,
      is_mock: true,
      adapter: 'mock-deterministic-v1',
      reason: null,
    },
    real: {
      available: false,
      is_mock: false,
      adapter: 'real-model-unconfigured',
      reason: 'Real Mode is unavailable because no trained sign recognition model has been handed off.',
    },
  },
};

const SAMPLE_VISION_OK = {
  id: SAMPLE_CLIP_ID,
  status: 'ok',
  pipeline_version: '0.1.0-provisional',
  video: {
    container: 'mp4',
    width: 480,
    height: 848,
    fps: 30,
    frame_count: 2,
    duration_ms: 1000,
    input_mirrored: false,
  },
  artifact_url: `/api/vision/clips/${SAMPLE_CLIP_ID}/landmarks`,
};

const SAMPLE_ARTIFACT_OK = {
  id: SAMPLE_CLIP_ID,
  status: 'ok',
  pipeline_version: '0.1.0-provisional',
  video: SAMPLE_VISION_OK.video,
  point_order: ['pose_left_shoulder', 'pose_right_shoulder', 'left_hand_wrist'],
  normalized: {
    status: 'ok',
    shape: [32, 50, 2],
    spatial_frames: 2,
  },
  skeleton: [
    {
      timestamp_ms: 0,
      points_px: [
        [120, 200],
        [360, 200],
        null,
      ],
      edges: [
        [0, 1],
        [1, 2],
      ],
    },
    {
      timestamp_ms: 650,
      points_px: [null, null, null],
      edges: [[0, 1]],
    },
  ],
};

const SAMPLE_RECOGNITION_OK = {
  clip_id: SAMPLE_CLIP_ID,
  status: 'ok',
  mode: 'mock',
  is_mock: true,
  adapter: 'mock-deterministic-v1',
  pipeline_version: '0.1.0-provisional',
  label: 'mock_09',
  mock_score: 0.919,
  score_is_synthetic: true,
  score_note:
    'Synthetic deterministic score for Mock Mode contract testing only; not a real ML probability or motion quality score.',
  rejection_reason: null,
  input_summary: {
    normalized_shape: [32, 50, 2],
    raw_frame_count: 245,
    valid_hand_frames: 30,
  },
  notice:
    'Mock Mode active: synthetic test label and score for local workflow verification only; not real VSL classification.',
};

function makeJsonResponse(status, body) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  };
}

function renderRecognitionPage() {
  return render(
    <MemoryRouter initialEntries={['/recognition']}>
      <RecognitionPage />
    </MemoryRouter>
  );
}

let createObjectUrlSpy;
let revokeObjectUrlSpy;
let originalCreateObjectURL;
let originalRevokeObjectURL;
let urlCounter = 0;

beforeEach(() => {
  urlCounter = 0;
  originalCreateObjectURL = URL.createObjectURL;
  originalRevokeObjectURL = URL.revokeObjectURL;
  createObjectUrlSpy = vi.fn(() => {
    urlCounter += 1;
    return `blob:http://localhost:5173/test-clip-${urlCounter}`;
  });
  revokeObjectUrlSpy = vi.fn();
  Object.defineProperty(URL, 'createObjectURL', {
    value: createObjectUrlSpy,
    writable: true,
    configurable: true,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    value: revokeObjectUrlSpy,
    writable: true,
    configurable: true,
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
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
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  Object.defineProperty(URL, 'createObjectURL', {
    value: originalCreateObjectURL,
    writable: true,
    configurable: true,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    value: originalRevokeObjectURL,
    writable: true,
    configurable: true,
  });
});

describe('Tiện ích dịch vụ Recognition & Skeleton (Unit)', () => {
  it('sanitizeFilename tách basename an toàn và loại bỏ đường dẫn cục bộ', () => {
    expect(sanitizeFilename('C:\\Users\\cyan\\Videos\\hello sign.mp4')).toBe('hello sign.mp4');
    expect(sanitizeFilename('/tmp/dir/sample.webm')).toBe('sample.webm');
    expect(sanitizeFilename('..')).toBeNull();
    expect(sanitizeFilename('   ')).toBeNull();
  });

  it('resolveUploadContentType bỏ codec và fallback octet-stream khi MIME lạ', () => {
    expect(resolveUploadContentType({ type: 'video/webm;codecs=vp9' })).toBe('video/webm');
    expect(resolveUploadContentType({ type: 'video/mp4;codecs=avc1.42E01E' })).toBe('video/mp4');
    expect(resolveUploadContentType({ type: 'text/plain' })).toBe('application/octet-stream');
  });

  it('resolveArtifactUrl chỉ cho phép đường dẫn API cục bộ, chặn origin ngoại lai', () => {
    expect(
      resolveArtifactUrl(`/api/vision/clips/${SAMPLE_CLIP_ID}/landmarks`, 'http://127.0.0.1:8000')
    ).toBe(`http://127.0.0.1:8000/api/vision/clips/${SAMPLE_CLIP_ID}/landmarks`);

    expect(() =>
      resolveArtifactUrl('https://evil.example/api/vision/clips/1/landmarks', 'http://127.0.0.1:8000')
    ).toThrow();
    expect(() =>
      resolveArtifactUrl('//evil.example/api/vision/clips/1/landmarks', 'http://127.0.0.1:8000')
    ).toThrow();
    expect(() => resolveArtifactUrl('/api/other/path', 'http://127.0.0.1:8000')).toThrow();
  });

  it('findSkeletonFrameByTime chọn khung theo timestamp_ms, xử lý đầu/cuối clip chính xác', () => {
    const frames = [
      { timestamp_ms: 100, points_px: [], edges: [] },
      { timestamp_ms: 450, points_px: [], edges: [] },
      { timestamp_ms: 900, points_px: [], edges: [] },
    ];
    expect(findSkeletonFrameByTime(frames, 0).index).toBe(0);
    expect(findSkeletonFrameByTime(frames, 0.42).index).toBe(1);
    expect(findSkeletonFrameByTime(frames, 5.0).index).toBe(2);
    expect(findSkeletonFrameByTime([], 0.5).frame).toBeNull();
  });

  it('computeVideoContentRect và projectSkeletonPoint giữ đúng tỷ lệ, offset letterbox/pillarbox và mirror', () => {
    // Video dọc 480x848 trong khung ngang 600x400 -> pillarbox
    const portraitRect = computeVideoContentRect(600, 400, 480, 848);
    expect(portraitRect.offsetY).toBe(0);
    expect(portraitRect.offsetX).toBeGreaterThan(0);
    expect(portraitRect.drawHeight).toBeCloseTo(400, 3);

    const pNormal = projectSkeletonPoint([120, 424], 480, 848, portraitRect, false);
    const pMirrored = projectSkeletonPoint([120, 424], 480, 848, portraitRect, true);
    expect(pNormal.y).toBeCloseTo(200, 2);
    expect(pMirrored.y).toBeCloseTo(200, 2);
    expect(pNormal.x + pMirrored.x).toBeCloseTo(600, 2);

    // Điểm null / NaN / Infinity không được chiếu thành tọa độ giả
    expect(projectSkeletonPoint(null, 480, 848, portraitRect, false)).toBeNull();
    expect(projectSkeletonPoint([Number.NaN, 100], 480, 848, portraitRect, false)).toBeNull();
    expect(projectSkeletonPoint([100, Infinity], 480, 848, portraitRect, false)).toBeNull();
  });

  it('drawSkeletonFrame bỏ qua điểm null/edge thiếu đầu mút và không phụ thuộc cứng số điểm', () => {
    const mockCtx = {
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
    };

    const stats = drawSkeletonFrame(
      mockCtx,
      {
        timestamp_ms: 0,
        points_px: [
          [100, 100],
          [200, 100],
          null,
          [Number.NaN, 50],
        ],
        edges: [
          [0, 1], // hợp lệ
          [1, 2], // đầu mút 2 là null -> phải bỏ qua
          [0, 99], // vượt biên -> phải bỏ qua
        ],
      },
      {
        containerWidth: 400,
        containerHeight: 400,
        videoWidth: 400,
        videoHeight: 400,
        visible: true,
      }
    );

    expect(stats.validPointsCount).toBe(2);
    expect(stats.drawnEdgesCount).toBe(1);
    expect(mockCtx.arc).toHaveBeenCalledTimes(2);
    // Mỗi cạnh vẽ 2 lớp stroke (viền mực đen + màu nổi)
    expect(mockCtx.lineTo).toHaveBeenCalledTimes(2);
  });
});

describe('Trang Nhận diện tự do — RecognitionPage (Phase 05)', () => {
  it('TC01: hiển thị trạng thái chế độ thật từ GET /api/recognition/status, Real bị khóa không fallback', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(makeJsonResponse(200, STATUS_MOCK_READY));

    renderRecognitionPage();

    await waitFor(() => {
      expect(screen.getByText('mock-deterministic-v1', { exact: false })).toBeInTheDocument();
    });

    const mockRadio = screen.getByRole('radio', { name: /Chế độ giả lập/i });
    const realRadio = screen.getByRole('radio', { name: /Chế độ thật/i });
    expect(mockRadio).toBeEnabled();
    expect(mockRadio).toHaveAttribute('aria-checked', 'true');
    expect(realRadio).toBeDisabled();
    expect(screen.getByText(/Chưa khả dụng \(Phase 10\)/i)).toBeInTheDocument();
    expect(screen.queryByText(/Mỗi chuyển động, một lời nói/i)).not.toBeInTheDocument();
  });

  it('TC01: khi backend mất kết nối ở /status, báo lỗi rõ và có nút thử lại, không bịa trạng thái', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(makeJsonResponse(200, STATUS_MOCK_READY));

    const user = userEvent.setup();
    renderRecognitionPage();

    await waitFor(() => {
      expect(screen.getByText(/Không lấy được trạng thái từ GET \/api\/recognition\/status/i)).toBeInTheDocument();
    });
    expect(screen.queryByRole('radio', { name: /Chế độ giả lập/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Thử kết nối lại/i }));
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: /Chế độ giả lập/i })).toBeInTheDocument();
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('TC03, TC04 & TC05: tải MP4 -> gửi raw bytes -> GET artifact -> POST recognition -> hiển thị Mock Mode & Skeleton', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (url.endsWith('/api/recognition/status')) {
        return makeJsonResponse(200, STATUS_MOCK_READY);
      }
      if (url.includes('/api/vision/clips?')) {
        expect(init.method).toBe('POST');
        expect(init.headers['Content-Type']).toBe('video/mp4');
        expect(init.body).toBeInstanceOf(Blob);
        expect(url).toContain('mirrored=false');
        expect(url).toContain('filename=sign-demo.mp4');
        return makeJsonResponse(201, SAMPLE_VISION_OK);
      }
      if (url.endsWith(`/api/vision/clips/${SAMPLE_CLIP_ID}/landmarks`)) {
        return makeJsonResponse(200, SAMPLE_ARTIFACT_OK);
      }
      if (url.endsWith('/api/recognition')) {
        expect(init.method).toBe('POST');
        expect(init.headers['Content-Type']).toBe('application/json');
        expect(JSON.parse(init.body)).toEqual({
          clip_id: SAMPLE_CLIP_ID,
          mode: 'mock',
        });
        return makeJsonResponse(200, SAMPLE_RECOGNITION_OK);
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const user = userEvent.setup();
    renderRecognitionPage();

    await waitFor(() => {
      expect(screen.getByRole('radio', { name: /Chế độ giả lập/i })).toBeEnabled();
    });

    const fileInput = document.getElementById('recognition-video-input');
    const mp4File = new File([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])], 'sign-demo.mp4', {
      type: 'video/mp4',
    });
    await user.upload(fileInput, mp4File);

    expect(screen.getByText('sign-demo.mp4')).toBeInTheDocument();
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: /Phân tích ký hiệu/i }));

    await waitFor(() => {
      expect(screen.getByTestId('recognition-label')).toHaveTextContent('mock_09');
    });

    expect(screen.getByTestId('recognition-score')).toHaveTextContent('0.919');
    expect(screen.getAllByText(/Chế độ giả lập \(Mock Mode\)/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/độ chính xác, xác suất mô hình học máy/i)).toBeInTheDocument();
    expect(screen.getByText(/Khung 1\/2 · 0 ms · 2\/3 điểm hợp lệ/i)).toBeInTheDocument();

    // Kiểm tra đồng bộ seek sang khung không có điểm hợp lệ (650ms -> 0/3 điểm)
    const videoEl = screen.getByLabelText(/Khung xem trước video ký hiệu/i);
    Object.defineProperty(videoEl, 'currentTime', { value: 0.65, writable: true, configurable: true });
    fireEvent(videoEl, new Event('seeked'));

    await waitFor(() => {
      expect(screen.getByText(/Khung 2\/2 · 650 ms · 0\/3 điểm hợp lệ/i)).toBeInTheDocument();
    });
    expect(
      screen.getByText(/không phát hiện điểm bàn tay\/thân trên hợp lệ/i)
    ).toBeInTheDocument();

    // Kiểm tra nút bật/tắt Skeleton và lật gương đồng bộ
    const toggleSkeletonBtn = screen.getByRole('button', { name: /Đang hiện Skeleton/i });
    await user.click(toggleSkeletonBtn);
    expect(screen.getByTestId('skeleton-canvas')).toHaveAttribute('data-overlay-visible', 'false');

    const mirrorBtn = screen.getByRole('button', { name: /Lật gương khung xem: Tắt/i });
    expect(mirrorBtn).toHaveAttribute('aria-pressed', 'false');
    expect(videoEl).toHaveAttribute('data-mirrored', 'false');
    expect(videoEl).not.toHaveClass('is-mirrored');

    await user.click(mirrorBtn);
    expect(screen.getByRole('button', { name: /Lật gương khung xem: Bật/i })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByTestId('skeleton-canvas')).toHaveAttribute('data-mirrored', 'true');
    expect(videoEl).toHaveAttribute('data-mirrored', 'true');
    expect(videoEl).toHaveClass('is-mirrored');

    expect(fetchSpy).toHaveBeenCalledTimes(4);
  });

  it('TC05: khi Vision trả insufficient_data, hiển thị Skeleton + hướng dẫn và không gọi POST /api/recognition', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (url.endsWith('/api/recognition/status')) {
        return makeJsonResponse(200, STATUS_MOCK_READY);
      }
      if (url.includes('/api/vision/clips?')) {
        return makeJsonResponse(201, { ...SAMPLE_VISION_OK, status: 'insufficient_data' });
      }
      if (url.endsWith(`/api/vision/clips/${SAMPLE_CLIP_ID}/landmarks`)) {
        return makeJsonResponse(200, { ...SAMPLE_ARTIFACT_OK, status: 'insufficient_data' });
      }
      if (url.endsWith('/api/recognition')) {
        throw new Error('Không được gọi POST /api/recognition khi Vision trả insufficient_data');
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const user = userEvent.setup();
    renderRecognitionPage();

    await waitFor(() => {
      expect(screen.getByRole('radio', { name: /Chế độ giả lập/i })).toBeEnabled();
    });

    const fileInput = document.getElementById('recognition-video-input');
    const mp4File = new File([new Uint8Array([1, 2, 3, 4])], 'blank.mp4', { type: 'video/mp4' });
    await user.upload(fileInput, mp4File);
    await user.click(screen.getByRole('button', { name: /Phân tích ký hiệu/i }));

    await waitFor(() => {
      expect(screen.getByText(/Không đủ dữ liệu để nhận diện \(insufficient_data\)/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/thấy rõ cả hai vai và hai bàn tay/i)).toBeInTheDocument();
    expect(screen.queryByTestId('recognition-label')).not.toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it('TC05: khi POST /api/recognition trả 503 real_model_unavailable, không fallback sang Mock Mode', async () => {
    const realDefaultStatus = {
      default_mode: 'real',
      supported_pipeline_versions: ['0.1.0-provisional'],
      modes: {
        mock: STATUS_MOCK_READY.modes.mock,
        real: {
          available: true,
          is_mock: false,
          adapter: 'real-probe',
          reason: null,
        },
      },
    };

    const recognitionModesCalled = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (url.endsWith('/api/recognition/status')) {
        return makeJsonResponse(200, realDefaultStatus);
      }
      if (url.includes('/api/vision/clips?')) {
        return makeJsonResponse(201, SAMPLE_VISION_OK);
      }
      if (url.endsWith(`/api/vision/clips/${SAMPLE_CLIP_ID}/landmarks`)) {
        return makeJsonResponse(200, SAMPLE_ARTIFACT_OK);
      }
      if (url.endsWith('/api/recognition')) {
        const body = JSON.parse(init.body);
        recognitionModesCalled.push(body.mode);
        return makeJsonResponse(503, {
          detail: {
            code: 'real_model_unavailable',
            message: 'Real Mode unavailable',
          },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const user = userEvent.setup();
    renderRecognitionPage();

    await waitFor(() => {
      expect(screen.getByRole('radio', { name: /Chế độ thật/i })).toHaveAttribute(
        'aria-checked',
        'true'
      );
    });

    const fileInput = document.getElementById('recognition-video-input');
    await user.upload(fileInput, new File([new Uint8Array([1, 2, 3])], 'clip.mp4', { type: 'video/mp4' }));
    await user.click(screen.getByRole('button', { name: /Phân tích ký hiệu/i }));

    await waitFor(() => {
      expect(screen.getByText(/Real Mode chưa khả dụng \(Phase 10\)/i)).toBeInTheDocument();
    });
    expect(recognitionModesCalled).toEqual(['real']);
    expect(screen.queryByTestId('recognition-label')).not.toBeInTheDocument();
  });

  it('TC06: chặn tệp vượt 32 MiB và ngăn phản hồi cũ lẫn sang clip mới', async () => {
    let resolveSlowUpload;
    vi.spyOn(globalThis, 'fetch').mockImplementation((url) => {
      if (url.endsWith('/api/recognition/status')) {
        return Promise.resolve(makeJsonResponse(200, STATUS_MOCK_READY));
      }
      if (url.includes('first.mp4')) {
        return new Promise((resolve) => {
          resolveSlowUpload = resolve;
        });
      }
      if (url.includes('second.mp4')) {
        return Promise.resolve(
          makeJsonResponse(201, {
            ...SAMPLE_VISION_OK,
            id: SECOND_CLIP_ID,
            artifact_url: `/api/vision/clips/${SECOND_CLIP_ID}/landmarks`,
          })
        );
      }
      if (url.endsWith(`/api/vision/clips/${SECOND_CLIP_ID}/landmarks`)) {
        return Promise.resolve(makeJsonResponse(200, { ...SAMPLE_ARTIFACT_OK, id: SECOND_CLIP_ID }));
      }
      if (url.endsWith('/api/recognition')) {
        return Promise.resolve(
          makeJsonResponse(200, {
            ...SAMPLE_RECOGNITION_OK,
            clip_id: SECOND_CLIP_ID,
            label: 'mock_02',
            mock_score: 0.777,
          })
        );
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });

    const user = userEvent.setup();
    renderRecognitionPage();

    await waitFor(() => {
      expect(screen.getByRole('radio', { name: /Chế độ giả lập/i })).toBeEnabled();
    });

    const fileInput = document.getElementById('recognition-video-input');

    // 1. Tệp giả lập kích thước > 32 MiB bị chặn gửi
    const hugeFile = new File([new Uint8Array([1])], 'huge.mp4', { type: 'video/mp4' });
    Object.defineProperty(hugeFile, 'size', { value: CLIP_LIMITS.maxBytes + 1024 });
    await user.upload(fileInput, hugeFile);
    expect(screen.getByText(/vượt quá giới hạn tối đa 32 MiB/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Phân tích ký hiệu/i })).toBeDisabled();

    // 2. Gửi clip 1 chậm, hủy yêu cầu, thay clip 2 và xác minh phản hồi cũ của clip 1 bị bỏ qua
    await user.upload(fileInput, new File([new Uint8Array([1, 2])], 'first.mp4', { type: 'video/mp4' }));
    await user.click(screen.getByRole('button', { name: /Phân tích ký hiệu/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Hủy yêu cầu/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /Hủy yêu cầu/i }));
    await user.upload(fileInput, new File([new Uint8Array([3, 4])], 'second.mp4', { type: 'video/mp4' }));
    await user.click(screen.getByRole('button', { name: /Phân tích ký hiệu/i }));

    // Hoàn tất phản hồi cũ từ clip 1 sau khi clip 2 đã chạy
    await act(async () => {
      resolveSlowUpload?.(makeJsonResponse(201, SAMPLE_VISION_OK));
    });

    await waitFor(() => {
      expect(screen.getByTestId('recognition-label')).toHaveTextContent('mock_02');
    });
    expect(screen.getByText(SECOND_CLIP_ID)).toBeInTheDocument();
    expect(screen.queryByText(SAMPLE_CLIP_ID)).not.toBeInTheDocument();
  });

  it('TC02: webcam chỉ xin quyền khi bấm Bật camera, ghi 1 clip Blob và dừng toàn bộ track khi rời trang', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(makeJsonResponse(200, STATUS_MOCK_READY));

    const stopTrackSpy = vi.fn();
    const fakeStream = {
      getTracks: () => [{ stop: stopTrackSpy, onended: null }],
      getVideoTracks: () => [{ stop: stopTrackSpy, onended: null }],
    };
    const getUserMediaMock = vi.fn().mockResolvedValue(fakeStream);

    const originalMediaDevices = navigator.mediaDevices;
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: getUserMediaMock },
      configurable: true,
    });

    let recorderInstance = null;
    class FakeMediaRecorder {
      static isTypeSupported(mime) {
        return mime === 'video/webm;codecs=vp9' || mime === 'video/webm';
      }
      constructor(stream, options = {}) {
        this.stream = stream;
        this.mimeType = options.mimeType || 'video/webm';
        this.state = 'inactive';
        recorderInstance = this;
      }
      start() {
        this.state = 'recording';
      }
      stop() {
        if (this.state === 'inactive') return;
        this.state = 'inactive';
        if (typeof this.ondataavailable === 'function') {
          this.ondataavailable({ data: new Blob([new Uint8Array([9, 8, 7])], { type: 'video/webm' }) });
        }
        if (typeof this.onstop === 'function') {
          this.onstop();
        }
      }
    }

    const originalMediaRecorder = globalThis.MediaRecorder;
    globalThis.MediaRecorder = FakeMediaRecorder;

    try {
      const user = userEvent.setup();
      const { unmount } = renderRecognitionPage();

      // Chưa xin quyền camera khi chỉ mới mở trang
      expect(getUserMediaMock).not.toHaveBeenCalled();

      await user.click(screen.getByRole('tab', { name: /Webcam trực tiếp/i }));
      expect(getUserMediaMock).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: /Bật camera/i }));
      await waitFor(() => {
        expect(getUserMediaMock).toHaveBeenCalledTimes(1);
      });
      // Đảm bảo không yêu cầu âm thanh
      expect(getUserMediaMock.mock.calls[0][0].audio).toBe(false);

      await user.click(screen.getByRole('button', { name: /Bắt đầu ghi ký hiệu/i }));
      expect(recorderInstance?.state).toBe('recording');
      // Đang ghi thì khóa nút chuyển nguồn để tránh xung đột
      expect(screen.getByRole('tab', { name: /Tải tệp MP4 \/ WebM/i })).toBeDisabled();

      await user.click(screen.getByRole('button', { name: /Kết thúc ghi/i }));

      await waitFor(() => {
        expect(screen.getByText(/Clip vừa ghi: webcam-sign\.webm/i)).toBeInTheDocument();
      });

      // Rời trang phải dừng toàn bộ track và thu hồi Blob URL
      unmount();
      expect(stopTrackSpy).toHaveBeenCalled();
      expect(revokeObjectUrlSpy).toHaveBeenCalled();
    } finally {
      Object.defineProperty(navigator, 'mediaDevices', {
        value: originalMediaDevices,
        configurable: true,
      });
      globalThis.MediaRecorder = originalMediaRecorder;
    }
  });

  it('TC02: xử lý rõ ràng khi người dùng từ chối quyền camera', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(makeJsonResponse(200, STATUS_MOCK_READY));

    const deniedError = new DOMException('Permission denied', 'NotAllowedError');
    const originalMediaDevices = navigator.mediaDevices;
    const originalMediaRecorder = globalThis.MediaRecorder;

    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: vi.fn().mockRejectedValue(deniedError) },
      configurable: true,
    });
    globalThis.MediaRecorder = class {
      static isTypeSupported() {
        return true;
      }
    };

    try {
      const user = userEvent.setup();
      renderRecognitionPage();

      await user.click(screen.getByRole('tab', { name: /Webcam trực tiếp/i }));
      await user.click(screen.getByRole('button', { name: /Bật camera/i }));

      await waitFor(() => {
        expect(screen.getByText(/Quyền truy cập camera đã bị từ chối/i)).toBeInTheDocument();
      });
    } finally {
      Object.defineProperty(navigator, 'mediaDevices', {
        value: originalMediaDevices,
        configurable: true,
      });
      globalThis.MediaRecorder = originalMediaRecorder;
    }
  });

  it('Fix 01 (TC01–TC03): đồng nhất trạng thái lật gương Off/On khi chuyển nguồn, ghi/dừng, vẽ Skeleton bất đối xứng và giữ nguyên Blob mirrored=false', async () => {
    const uploadCalls = [];
    const recordedBytes = new Uint8Array([26, 69, 223, 163, 1, 2, 3, 4]);
    const asymmetricArtifact = {
      ...SAMPLE_ARTIFACT_OK,
      video: {
        ...SAMPLE_VISION_OK.video,
        width: 400,
        height: 200,
      },
      skeleton: [
        {
          timestamp_ms: 0,
          // Điểm bất đối xứng mạnh về bên trái (x=60/400) để kiểm chứng lật ngang sang x=340/400
          points_px: [[60, 100], null, null],
          edges: [],
        },
      ],
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (url.endsWith('/api/recognition/status')) {
        return makeJsonResponse(200, STATUS_MOCK_READY);
      }
      if (url.includes('/api/vision/clips?')) {
        uploadCalls.push({ url, body: init.body });
        return makeJsonResponse(201, {
          ...SAMPLE_VISION_OK,
          video: asymmetricArtifact.video,
        });
      }
      if (url.endsWith(`/api/vision/clips/${SAMPLE_CLIP_ID}/landmarks`)) {
        return makeJsonResponse(200, asymmetricArtifact);
      }
      if (url.endsWith('/api/recognition')) {
        return makeJsonResponse(200, SAMPLE_RECOGNITION_OK);
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const arcCalls = [];
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      arc: vi.fn((x, y) => {
        arcCalls.push({ x, y });
      }),
      fill: vi.fn(),
    });

    const stopTrackSpy = vi.fn();
    const fakeStream = {
      getTracks: () => [{ stop: stopTrackSpy, onended: null }],
      getVideoTracks: () => [{ stop: stopTrackSpy, onended: null }],
    };

    const originalMediaDevices = navigator.mediaDevices;
    const originalMediaRecorder = globalThis.MediaRecorder;
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: vi.fn().mockResolvedValue(fakeStream) },
      configurable: true,
    });
    globalThis.MediaRecorder = class {
      static isTypeSupported(mime) {
        return mime === 'video/webm';
      }
      constructor(stream, options = {}) {
        this.stream = stream;
        this.mimeType = options.mimeType || 'video/webm';
        this.state = 'inactive';
      }
      start() {
        this.state = 'recording';
      }
      stop() {
        if (this.state === 'inactive') return;
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob([recordedBytes], { type: 'video/webm' }) });
        this.onstop?.();
      }
    };

    try {
      const user = userEvent.setup();
      renderRecognitionPage();

      await waitFor(() => {
        expect(screen.getByRole('radio', { name: /Chế độ giả lập/i })).toBeEnabled();
      });

      // 1. Ở tab Upload: bật lật gương lên On rồi chuyển sang tab Webcam -> phải tự đặt lại mặc định Off
      const fileInput = document.getElementById('recognition-video-input');
      await user.upload(
        fileInput,
        new File([new Uint8Array([1, 2, 3, 4])], 'sample.mp4', { type: 'video/mp4' })
      );
      await user.click(screen.getByRole('button', { name: /Lật gương khung xem: Tắt/i }));
      expect(screen.getByLabelText(/Khung xem trước video ký hiệu/i)).toHaveClass('is-mirrored');

      await user.click(screen.getByRole('tab', { name: /Webcam trực tiếp/i }));
      await user.click(screen.getByRole('button', { name: /Bật camera/i }));

      const liveVideo = await screen.findByLabelText(/Khung xem trước webcam trực tiếp/i);
      const webcamMirrorOffBtn = screen.getByRole('button', { name: /Lật gương xem trước: Tắt/i });
      expect(liveVideo).not.toHaveClass('is-mirrored');
      expect(liveVideo).toHaveAttribute('data-mirrored', 'false');
      expect(webcamMirrorOffBtn).toHaveAttribute('aria-pressed', 'false');
      expect(webcamMirrorOffBtn).toHaveClass('neo-btn--secondary');

      // 2. Bật mirror On ở webcam -> nút nổi bật cyan, video có is-mirrored, giữ nhất quán qua ghi/dừng
      await user.click(webcamMirrorOffBtn);
      const webcamMirrorOnBtn = screen.getByRole('button', { name: /Lật gương xem trước: Bật/i });
      expect(webcamMirrorOnBtn).toHaveAttribute('aria-pressed', 'true');
      expect(webcamMirrorOnBtn).toHaveClass('neo-btn--cyan');
      expect(liveVideo).toHaveClass('is-mirrored');
      expect(liveVideo).toHaveAttribute('data-mirrored', 'true');

      await user.click(screen.getByRole('button', { name: /Bắt đầu ghi ký hiệu/i }));
      // Trong khi ghi vẫn hiển thị đúng trạng thái Bật
      expect(screen.getByRole('button', { name: /Lật gương xem trước: Bật/i })).toHaveAttribute(
        'aria-pressed',
        'true'
      );

      await user.click(screen.getByRole('button', { name: /Kết thúc ghi/i }));
      const playbackVideo = await screen.findByLabelText(/Khung xem trước video ký hiệu/i);
      const playerMirrorOnBtn = screen.getByRole('button', { name: /Lật gương khung xem: Bật/i });
      expect(playbackVideo).toHaveClass('is-mirrored');
      expect(playbackVideo).toHaveAttribute('data-mirrored', 'true');
      expect(playerMirrorOnBtn).toHaveAttribute('aria-pressed', 'true');
      expect(playerMirrorOnBtn).toHaveClass('neo-btn--cyan');

      // 3. Gửi phân tích khi mirror đang Bật -> Blob gốc không đổi và query vẫn mirrored=false
      const stageEl = playbackVideo.parentElement;
      Object.defineProperty(stageEl, 'clientWidth', { value: 400, configurable: true });
      Object.defineProperty(stageEl, 'clientHeight', { value: 200, configurable: true });

      arcCalls.length = 0;
      await user.click(screen.getByRole('button', { name: /Phân tích ký hiệu/i }));
      await waitFor(() => {
        expect(screen.getByTestId('recognition-label')).toHaveTextContent('mock_09');
      });

      expect(uploadCalls).toHaveLength(1);
      expect(uploadCalls[0].url).toContain('mirrored=false');
      expect(uploadCalls[0].body).toBeInstanceOf(Blob);
      expect(uploadCalls[0].body.size).toBe(recordedBytes.length);

      // Khi mirror=true, điểm [60, 100] trên khung 400x200 phải chiếu sang x = 340
      const mirroredDraw = arcCalls[arcCalls.length - 1];
      expect(mirroredDraw.x).toBeCloseTo(340, 1);
      expect(mirroredDraw.y).toBeCloseTo(100, 1);

      // 4. Tắt mirror từ nút trên player -> đồng bộ tắt cả live preview, playback và tọa độ Skeleton về x = 60
      arcCalls.length = 0;
      await user.click(playerMirrorOnBtn);

      expect(liveVideo).not.toHaveClass('is-mirrored');
      expect(liveVideo).toHaveAttribute('data-mirrored', 'false');
      expect(playbackVideo).not.toHaveClass('is-mirrored');
      expect(playbackVideo).toHaveAttribute('data-mirrored', 'false');
      expect(screen.getByTestId('skeleton-canvas')).toHaveAttribute('data-mirrored', 'false');
      expect(screen.getByRole('button', { name: /Lật gương xem trước: Tắt/i })).toHaveAttribute(
        'aria-pressed',
        'false'
      );
      expect(screen.getByRole('button', { name: /Lật gương khung xem: Tắt/i })).toHaveAttribute(
        'aria-pressed',
        'false'
      );

      const unmirroredDraw = arcCalls[arcCalls.length - 1];
      expect(unmirroredDraw.x).toBeCloseTo(60, 1);
      expect(unmirroredDraw.y).toBeCloseTo(100, 1);
    } finally {
      Object.defineProperty(navigator, 'mediaDevices', {
        value: originalMediaDevices,
        configurable: true,
      });
      globalThis.MediaRecorder = originalMediaRecorder;
    }
  });
});
