import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RecognitionPage } from '../pages/RecognitionPage';
import {
  fetchAlphabetGuide,
  resolveAlphabetOutput,
  sendAlphabetFrame,
} from '../services/alphabetService';
import {
  computeCaptureDimensions,
  drawGuideHandSkeleton,
  drawLiveHandsSkeleton,
  projectNormalizedHandLandmark,
} from '../utils/handSkeletonUtils';

const TARGET_23_LETTERS = [
  'A', 'B', 'C', 'D', 'Đ', 'E', 'G', 'H', 'I', 'K', 'L',
  'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'X', 'Y',
];

const HAND_21_EDGES = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
];

function buildFixtureHandLandmarks(offsetX = 0.25) {
  return Array.from({ length: 21 }, (_, idx) => ({
    index: idx,
    name: idx === 0 ? 'wrist' : `lm_${idx}`,
    x: Number((offsetX + (idx % 5) * 0.04).toFixed(4)),
    y: Number((0.2 + Math.floor(idx / 5) * 0.14).toFixed(4)),
    z: 0,
    in_bounds: true,
  }));
}

const FIXTURE_CONFIG_READY = {
  pipeline_version: 'alphabet-landmarks-v1-provisional',
  target_letters: TARGET_23_LETTERS,
  target_letter_count: 23,
  unknown_display_label: 'Chưa xác định',
  excluded_scope: ['Ă', 'Â', 'Ê', 'Ô', 'Ơ', 'Ư', 'tone_marks'],
  hand_landmark_names: Array.from({ length: 21 }, (_, idx) => `lm_${idx}`),
  hand_skeleton_edges: HAND_21_EDGES,
  detector: {
    status: 'ready',
    backend: 'mediapipe_hand_landmarker',
    mediapipe_version: '1.4.0',
    running_mode: 'IMAGE',
    max_num_hands: 2,
    model_reference: 'models/hand_landmarker.task',
    model_available: true,
    reason: null,
  },
  model: {
    status: 'unavailable',
    available: false,
    adapter: 'alphabet-classifier-unconfigured',
    input_spec_status: 'pending_ml_handoff',
    uses_rgb_directly: false,
    reason: 'Chưa có model phân loại chữ cái Alphabet được bàn giao.',
  },
  guides: {
    status: 'unavailable',
    total_target_letters: 23,
    available_count: 0,
    available_letters: [],
    source: null,
    specification_version: null,
    reason: 'guide_not_handed_off',
    selection_filters_prediction: false,
  },
  frame_limits: {
    supported_media_types: ['image/jpeg', 'image/png'],
    max_bytes: 2097152,
    min_width: 32,
    min_height: 32,
    max_width: 1920,
    max_height: 1920,
    timeout_seconds: 5.0,
    max_in_flight_requests: 1,
    persists_frames_or_landmarks: false,
  },
  mirror_policy: {
    default_input_mirrored: false,
    backend_flips_input: false,
    coordinate_space: 'input_image_normalized',
    guidance: 'Send unmirrored raw webcam frames with input_mirrored=false.',
  },
};

const FIXTURE_GUIDES_UNAVAILABLE = {
  status: 'unavailable',
  total_target_letters: 23,
  available_count: 0,
  available_letters: [],
  selection_filters_prediction: false,
  items: TARGET_23_LETTERS.map((letter) => ({
    letter,
    status: 'unavailable',
    available: false,
    reason: 'guide_not_handed_off',
  })),
};

function makeJsonResponse(status, body) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  };
}

function makeFrameResponse({
  frameId = 's1:1',
  hands = [
    {
      hand_index: 0,
      handedness: 'right',
      handedness_score: 0.983,
      landmark_count: 21,
      landmarks: buildFixtureHandLandmarks(0.3),
      skeleton_edges: HAND_21_EDGES,
    },
  ],
  classification = {
    status: 'model_unavailable',
    model_status: 'unavailable',
    adapter: 'alphabet-classifier-unconfigured',
    input_spec_status: 'pending_ml_handoff',
    label: null,
    display_label: 'Chưa xác định',
    confidence: null,
    is_valid: false,
    reason: 'model_unavailable',
    notice: 'Chưa có model phân loại chữ cái chính thức.',
  },
} = {}) {
  return {
    frame_id: frameId,
    pipeline_version: 'alphabet-landmarks-v1-provisional',
    persisted: false,
    image: {
      width: 640,
      height: 480,
      media_type: 'image/jpeg',
      byte_size: 4096,
      input_mirrored: false,
      backend_flipped: false,
      coordinate_space: 'input_image_normalized',
    },
    detector: {
      status: hands.length > 0 ? 'hand_detected' : 'no_hand',
      backend: 'mediapipe_hand_landmarker',
      mediapipe_version: '1.4.0',
      hand_count: hands.length,
      processing_time_ms: 95.4,
      hands,
    },
    classification,
  };
}

function createMockCanvasContext() {
  return {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    drawImage: vi.fn(),
  };
}

function createFakeMediaStream(deviceId = 'cam-1') {
  const stop = vi.fn();
  const track = {
    kind: 'video',
    stop,
    onended: null,
    getSettings: () => ({ deviceId, width: 640, height: 480 }),
  };
  return {
    track,
    stop,
    stream: {
      getTracks: () => [track],
      getVideoTracks: () => [track],
    },
  };
}

function renderRecognitionPage() {
  return render(
    <MemoryRouter initialEntries={['/recognition']}>
      <RecognitionPage />
    </MemoryRouter>
  );
}

describe('Alphabet Service & Hand Skeleton Utils (Unit)', () => {
  it('computeCaptureDimensions giữ tỷ lệ khung hình, ưu tiên 640px cạnh dài và tuân thủ frame_limits', () => {
    expect(computeCaptureDimensions(1280, 720, FIXTURE_CONFIG_READY.frame_limits)).toEqual({
      width: 640,
      height: 360,
    });
    expect(computeCaptureDimensions(640, 480, FIXTURE_CONFIG_READY.frame_limits)).toEqual({
      width: 640,
      height: 480,
    });
    expect(computeCaptureDimensions(480, 640, FIXTURE_CONFIG_READY.frame_limits)).toEqual({
      width: 480,
      height: 640,
    });
    expect(computeCaptureDimensions(320, 240, FIXTURE_CONFIG_READY.frame_limits)).toEqual({
      width: 320,
      height: 240,
    });
    expect(
      computeCaptureDimensions(800, 600, { min_width: 32, min_height: 32, max_width: 400, max_height: 400 })
    ).toEqual({
      width: 400,
      height: 300,
    });
    expect(computeCaptureDimensions(16, 16, FIXTURE_CONFIG_READY.frame_limits)).toBeNull();
  });

  it('drawLiveHandsSkeleton vẽ 0–2 tay từ landmarks/edges thật, bỏ qua điểm out-of-bounds và áp dụng clipping', () => {
    const ctx = createMockCanvasContext();

    // 0 tay
    const zeroStats = drawLiveHandsSkeleton(ctx, [], {
      containerWidth: 640,
      containerHeight: 480,
      sourceWidth: 640,
      sourceHeight: 480,
      mirrorHorizontal: false,
      visible: true,
    });
    expect(zeroStats.handCount).toBe(0);
    expect(zeroStats.validLandmarkCount).toBe(0);

    // 2 tay có 1 điểm in_bounds=false và 1 điểm NaN
    const hand1 = {
      handedness: 'left',
      landmarks: [
        { index: 0, x: 0.2, y: 0.8, in_bounds: true },
        { index: 1, x: 0.25, y: 0.6, in_bounds: true },
        { index: 2, x: 1.15, y: 0.4, in_bounds: false },
      ],
      skeleton_edges: [[0, 1], [1, 2]],
    };
    const hand2 = {
      handedness: 'right',
      landmarks: [
        { index: 0, x: 0.7, y: 0.8, in_bounds: true },
        { index: 1, x: Number.NaN, y: 0.5, in_bounds: true },
      ],
      skeleton_edges: [[0, 1]],
    };

    const twoStats = drawLiveHandsSkeleton(ctx, [hand1, hand2], {
      containerWidth: 800,
      containerHeight: 450,
      sourceWidth: 640,
      sourceHeight: 480,
      mirrorHorizontal: false,
      visible: true,
    });
    expect(twoStats.handCount).toBe(2);
    expect(twoStats.validLandmarkCount).toBe(3);
    expect(twoStats.drawnEdgesCount).toBe(1);
    expect(twoStats.skippedOutOfBoundsCount).toBe(2);
    expect(ctx.clip).toHaveBeenCalledTimes(1);

    // Kiểm tra chiếu bất đối xứng và phép lật gương đơn lẻ
    const rect = { offsetX: 100, offsetY: 0, drawWidth: 600, drawHeight: 450 };
    const normalPt = projectNormalizedHandLandmark({ index: 8, x: 0.2, y: 0.3, in_bounds: true }, rect, false);
    const mirrorPt = projectNormalizedHandLandmark({ index: 8, x: 0.2, y: 0.3, in_bounds: true }, rect, true);
    expect(normalPt.x).toBeCloseTo(220, 4);
    expect(mirrorPt.x).toBeCloseTo(580, 4);
    expect(normalPt.y).toBeCloseTo(mirrorPt.y, 4);
  });

  it('drawGuideHandSkeleton tự căn khung mẫu bàn tay hợp lệ', () => {
    const ctx = createMockCanvasContext();
    const stats = drawGuideHandSkeleton(
      ctx,
      {
        handedness: 'right',
        landmarks: buildFixtureHandLandmarks(0.35),
        skeleton_edges: HAND_21_EDGES,
      },
      { width: 280, height: 220 }
    );
    expect(stats.validLandmarkCount).toBe(21);
    expect(stats.drawnEdgesCount).toBe(21);
  });

  it('resolveAlphabetOutput không lấy detector score và luôn trả Chưa xác định khi chưa hợp lệ', () => {
    expect(
      resolveAlphabetOutput({
        status: 'model_unavailable',
        label: null,
        display_label: 'Chưa xác định',
        confidence: null,
        is_valid: false,
      })
    ).toMatchObject({ displayLabel: 'Chưa xác định', isRecognized: false, confidence: null });

    expect(
      resolveAlphabetOutput({
        status: 'no_hand',
        label: null,
        display_label: 'Chưa xác định',
        confidence: null,
        is_valid: false,
      })
    ).toMatchObject({ displayLabel: 'Chưa xác định', isRecognized: false, confidence: null });

    expect(
      resolveAlphabetOutput({
        status: 'ok',
        label: 'Đ',
        display_label: 'Đ',
        confidence: 0.91,
        is_valid: true,
      })
    ).toMatchObject({ displayLabel: 'Đ', isRecognized: true, confidence: 0.91 });
  });

  it('sendAlphabetFrame gửi raw binary đúng Content-Type/query và fetchAlphabetGuide encode Unicode Đ', async () => {
    const fetchMock = vi.fn(async (url, init) => {
      if (url.includes('/api/alphabet/frame')) {
        expect(url).toContain('input_mirrored=false');
        expect(url).toContain('frame_id=s1%3A1');
        expect(url).not.toContain('selected_letter');
        expect(init.headers['Content-Type']).toBe('image/jpeg');
        expect(init.body).toBeInstanceOf(Blob);
        return makeJsonResponse(200, makeFrameResponse({ frameId: 's1:1' }));
      }
      expect(url).toContain('/api/alphabet/guides/%C4%90');
      return makeJsonResponse(200, {
        letter: 'Đ',
        status: 'unavailable',
        available: false,
        skeleton: null,
        message: 'Chưa có mẫu hướng dẫn cho chữ Đ.',
      });
    });

    const blob = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' });
    await sendAlphabetFrame({ blob, frameId: 's1:1', fetchImpl: fetchMock });
    const guide = await fetchAlphabetGuide('Đ', { fetchImpl: fetchMock });
    expect(guide.letter).toBe('Đ');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('RecognitionPage — Phase 08 Alphabet Recognition Refactor (Integration)', () => {
  let mockCtx;
  let originalGetContext;
  let originalToBlob;
  let originalMediaDevices;
  let enumerateDevicesMock;
  let getUserMediaMock;

  beforeEach(() => {
    mockCtx = createMockCanvasContext();
    originalGetContext = HTMLCanvasElement.prototype.getContext;
    originalToBlob = HTMLCanvasElement.prototype.toBlob;
    originalMediaDevices = navigator.mediaDevices;

    HTMLCanvasElement.prototype.getContext = vi.fn(() => mockCtx);
    HTMLCanvasElement.prototype.toBlob = vi.fn((cb, type = 'image/jpeg') => {
      cb(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9])], { type }));
    });

    // Giả lập video kích thước 640x480 sẵn sàng capture
    Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', {
      configurable: true,
      get: () => 640,
    });
    Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', {
      configurable: true,
      get: () => 480,
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'readyState', {
      configurable: true,
      get: () => 4,
    });
    HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);

    enumerateDevicesMock = vi.fn().mockResolvedValue([
      { kind: 'videoinput', deviceId: 'cam-1', label: 'Webcam Fixture 1' },
      { kind: 'videoinput', deviceId: 'cam-2', label: 'Webcam Fixture 2' },
    ]);
    getUserMediaMock = vi.fn();

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        enumerateDevices: enumerateDevicesMock,
        getUserMedia: getUserMediaMock,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
  });

  afterEach(() => {
    HTMLCanvasElement.prototype.getContext = originalGetContext;
    HTMLCanvasElement.prototype.toBlob = originalToBlob;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: originalMediaDevices,
    });
    vi.restoreAllMocks();
  });

  it('TC01: hiển thị trang Recognition mới với đủ 23 nút chữ, camera tắt mặc định, không có upload/clip/slogan', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (url.endsWith('/api/settings')) {
        return makeJsonResponse(200, {
          recognition: { show_skeleton: true, mirror_preview: false },
          practice: { show_skeleton: true, mirror_preview: false },
          defaults: {
            recognition: { show_skeleton: true, mirror_preview: false },
            practice: { show_skeleton: true, mirror_preview: false },
          },
          persisted: false,
          updated_at: null,
          policies: {},
        });
      }
      if (url.endsWith('/api/alphabet/config')) {
        return makeJsonResponse(200, FIXTURE_CONFIG_READY);
      }
      if (url.endsWith('/api/alphabet/guides')) {
        return makeJsonResponse(200, FIXTURE_GUIDES_UNAVAILABLE);
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    renderRecognitionPage();

    expect(screen.getByRole('heading', { name: 'Nhận diện bảng chữ cái' })).toBeInTheDocument();
    expect(screen.getByTestId('alphabet-output-value')).toHaveTextContent('Chưa xác định');
    expect(screen.getByTestId('alphabet-live-viewport')).toHaveAttribute('data-mirrored', 'false');
    expect(screen.getByRole('button', { name: /Lật gương xem trước: Tắt/i })).toHaveAttribute(
      'aria-pressed',
      'false'
    );

    // Không tự bật camera khi chưa cấp quyền
    expect(getUserMediaMock).not.toHaveBeenCalled();

    // Không còn luồng upload/clip/mock-real từ Phase 05 và không có slogan
    expect(screen.queryByText(/Tải tệp MP4/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Chế độ giả lập/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Bắt đầu ghi/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Mỗi chuyển động, một lời nói/i)).not.toBeInTheDocument();

    // Đủ chính xác 23 nút chữ cái theo thứ tự backend
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: /^Xem mẫu hướng dẫn chữ /i })).toHaveLength(23);
    });
    const letterButtons = screen.getAllByRole('button', { name: /^Xem mẫu hướng dẫn chữ /i });
    expect(letterButtons.map((btn) => btn.textContent)).toEqual(TARGET_23_LETTERS);
    expect(screen.queryByRole('button', { name: /^Xem mẫu hướng dẫn chữ Ă$/i })).not.toBeInTheDocument();
    expect(screen.getByTestId('alphabet-model-unavailable-note')).toBeInTheDocument();
  });

  it('TC02 & TC03 & TC04: bật camera gửi raw JPEG (1 request in-flight), mirror 1 lần, không lấy handedness_score làm confidence và dọn dẹp khi tắt/rời trang', async () => {
    const user = userEvent.setup();
    const fakeCam1 = createFakeMediaStream('cam-1');
    const fakeCam2 = createFakeMediaStream('cam-2');
    getUserMediaMock.mockResolvedValueOnce(fakeCam1.stream).mockResolvedValueOnce(fakeCam2.stream);

    let inFlightCount = 0;
    let maxInFlight = 0;
    const frameRequests = [];
    let frameCallIndex = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (url.endsWith('/api/alphabet/config')) {
        return makeJsonResponse(200, FIXTURE_CONFIG_READY);
      }
      if (url.endsWith('/api/alphabet/guides')) {
        return makeJsonResponse(200, FIXTURE_GUIDES_UNAVAILABLE);
      }
      if (url.includes('/api/alphabet/frame')) {
        inFlightCount += 1;
        maxInFlight = Math.max(maxInFlight, inFlightCount);
        frameCallIndex += 1;
        const parsed = new URL(url);
        const frameId = parsed.searchParams.get('frame_id');
        frameRequests.push({
          url,
          frameId,
          inputMirrored: parsed.searchParams.get('input_mirrored'),
          contentType: init.headers['Content-Type'],
        });

        await new Promise((r) => setTimeout(r, 25));
        inFlightCount -= 1;

        if (frameCallIndex === 1) {
          // Trả 1 bàn tay có handedness_score=0.983 nhưng model_unavailable -> output vẫn phải "Chưa xác định"
          return makeJsonResponse(200, makeFrameResponse({ frameId }));
        }
        if (frameCallIndex === 2) {
          // Fixture mô phỏng backend trả chữ hợp lệ (chỉ kiểm chứng UI contract)
          return makeJsonResponse(
            200,
            makeFrameResponse({
              frameId,
              classification: {
                status: 'ok',
                model_status: 'ready',
                adapter: 'fixture-adapter',
                input_spec_status: 'ready',
                label: 'Đ',
                display_label: 'Đ',
                confidence: 0.91,
                is_valid: true,
                reason: null,
                notice: null,
              },
            })
          );
        }
        // Frame thứ 3 không có tay -> phải reset về "Chưa xác định" (không giữ stale Đ)
        return makeJsonResponse(
          200,
          makeFrameResponse({
            frameId,
            hands: [],
            classification: {
              status: 'no_hand',
              model_status: 'ready',
              adapter: 'fixture-adapter',
              input_spec_status: 'ready',
              label: null,
              display_label: 'Chưa xác định',
              confidence: null,
              is_valid: false,
              reason: 'no_hand',
              notice: null,
            },
          })
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const { unmount } = renderRecognitionPage();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^Xem mẫu hướng dẫn chữ Đ$/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /Bật camera/i }));

    await waitFor(() => {
      expect(frameRequests.length).toBeGreaterThanOrEqual(1);
    });

    expect(maxInFlight).toBe(1);
    expect(frameRequests[0].inputMirrored).toBe('false');
    expect(frameRequests[0].contentType).toBe('image/jpeg');
    expect(frameRequests[0].url).not.toContain('selected_letter');

    // Khung 1 có handedness_score=0.983 nhưng model unavailable -> không hiện 98% và output là "Chưa xác định"
    expect(screen.queryByText(/98%/)).not.toBeInTheDocument();

    // Bật lật gương xem trước -> chỉ bật class is-mirrored 1 lần trên viewport, request vẫn gửi input_mirrored=false
    await user.click(screen.getByRole('button', { name: /Lật gương xem trước: Tắt/i }));
    expect(screen.getByTestId('alphabet-live-viewport')).toHaveAttribute('data-mirrored', 'true');
    expect(screen.getByTestId('alphabet-live-viewport')).toHaveClass('is-mirrored');

    // Đợi khung 2 (fixture nhận chữ Đ) rồi khung 3 (no_hand reset về Chưa xác định)
    await waitFor(() => {
      expect(frameRequests.length).toBeGreaterThanOrEqual(3);
    });
    expect(frameRequests.every((req) => req.inputMirrored === 'false')).toBe(true);
    await waitFor(() => {
      expect(screen.getByTestId('alphabet-output-value')).toHaveTextContent('Chưa xác định');
    });

    // Đổi thiết bị camera -> dừng track cũ và tạo session mới
    const deviceSelect = screen.getByLabelText('Chọn thiết bị camera');
    await user.selectOptions(deviceSelect, 'cam-2');
    await waitFor(() => {
      expect(fakeCam1.stop).toHaveBeenCalled();
      expect(getUserMediaMock).toHaveBeenCalledTimes(2);
    });

    // Unmount -> dừng toàn bộ track cam-2
    unmount();
    expect(fakeCam2.stop).toHaveBeenCalled();
  });

  it('TC02: xử lý quyền camera bị từ chối và lỗi detector_unavailable mà không loop spam', async () => {
    const user = userEvent.setup();
    const deniedErr = new DOMException('Permission denied', 'NotAllowedError');
    const fakeCam = createFakeMediaStream('cam-1');
    getUserMediaMock.mockRejectedValueOnce(deniedErr).mockResolvedValueOnce(fakeCam.stream);

    let framePostCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (url.endsWith('/api/settings')) {
        return makeJsonResponse(200, {
          recognition: { show_skeleton: true, mirror_preview: false },
          practice: { show_skeleton: true, mirror_preview: false },
          defaults: {
            recognition: { show_skeleton: true, mirror_preview: false },
            practice: { show_skeleton: true, mirror_preview: false },
          },
          persisted: false,
          updated_at: null,
          policies: {},
        });
      }
      if (url.endsWith('/api/alphabet/config')) {
        return makeJsonResponse(200, FIXTURE_CONFIG_READY);
      }
      if (url.endsWith('/api/alphabet/guides')) {
        return makeJsonResponse(200, FIXTURE_GUIDES_UNAVAILABLE);
      }
      if (url.includes('/api/alphabet/frame')) {
        framePostCount += 1;
        return makeJsonResponse(503, {
          detail: { code: 'detector_unavailable', message: 'Missing hand_landmarker.task' },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    renderRecognitionPage();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Bật camera/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /Bật camera/i }));
    await waitFor(() => {
      expect(screen.getByText(/chưa được cấp quyền truy cập camera/i)).toBeInTheDocument();
    });

    // Thử bật lại -> gặp 503 detector_unavailable -> tạm dừng vòng lặp, không spam request
    await user.click(screen.getByRole('button', { name: /Thử bật lại/i }));
    await waitFor(() => {
      expect(screen.getByText(/Tạm dừng gửi khung hình tới backend/i)).toBeInTheDocument();
    });
    const countAfterPause = framePostCount;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 200));
    });
    expect(framePostCount).toBe(countAfterPause);
    expect(screen.getByTestId('alphabet-output-value')).toHaveTextContent('Chưa xác định');
  });

  it('TC02: hủy request đang in-flight và bỏ qua response stale khi tắt camera đột ngột hoặc gặp lỗi timeout', async () => {
    const user = userEvent.setup();
    const fakeCam = createFakeMediaStream('cam-1');
    getUserMediaMock.mockResolvedValue(fakeCam.stream);

    let capturedSignal = null;
    let resolveDelayedFrame = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (url.endsWith('/api/alphabet/config')) {
        return makeJsonResponse(200, FIXTURE_CONFIG_READY);
      }
      if (url.endsWith('/api/alphabet/guides')) {
        return makeJsonResponse(200, FIXTURE_GUIDES_UNAVAILABLE);
      }
      if (url.includes('/api/alphabet/frame')) {
        capturedSignal = init.signal;
        const frameId = new URL(url).searchParams.get('frame_id');
        return new Promise((resolve) => {
          resolveDelayedFrame = () =>
            resolve(
              makeJsonResponse(
                200,
                makeFrameResponse({
                  frameId,
                  classification: {
                    status: 'ok',
                    model_status: 'ready',
                    adapter: 'fixture',
                    input_spec_status: 'ready',
                    label: 'A',
                    display_label: 'A',
                    confidence: 0.95,
                    is_valid: true,
                    reason: null,
                    notice: null,
                  },
                })
              )
            );
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    renderRecognitionPage();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Bật camera/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /Bật camera/i }));
    await waitFor(() => {
      expect(capturedSignal).not.toBeNull();
    });

    // Tắt camera khi request đang bay -> signal phải bị abort, track dừng và response trễ bị loại bỏ
    await user.click(screen.getByRole('button', { name: /Tắt camera/i }));
    expect(capturedSignal.aborted).toBe(true);
    expect(fakeCam.stop).toHaveBeenCalled();

    await act(async () => {
      resolveDelayedFrame?.();
    });
    expect(screen.getByTestId('alphabet-output-value')).toHaveTextContent('Chưa xác định');
  });

  it('TC05: 23 nút guide hỗ trợ Đ Unicode, trạng thái unavailable/available, lỗi/retry và bỏ stale khi đổi chữ nhanh', async () => {
    const user = userEvent.setup();
    let resolveLetterA;
    let letterAFetchCount = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (url.endsWith('/api/settings')) {
        return makeJsonResponse(200, {
          recognition: { show_skeleton: true, mirror_preview: false },
          practice: { show_skeleton: true, mirror_preview: false },
          defaults: {
            recognition: { show_skeleton: true, mirror_preview: false },
            practice: { show_skeleton: true, mirror_preview: false },
          },
          persisted: false,
          updated_at: null,
          policies: {},
        });
      }
      if (url.endsWith('/api/alphabet/config')) {
        return makeJsonResponse(200, FIXTURE_CONFIG_READY);
      }
      if (url.endsWith('/api/alphabet/guides')) {
        return makeJsonResponse(200, FIXTURE_GUIDES_UNAVAILABLE);
      }
      if (url.endsWith('/api/alphabet/guides/A')) {
        letterAFetchCount += 1;
        if (letterAFetchCount === 1) {
          return new Promise((resolve) => {
            resolveLetterA = () =>
              resolve(
                makeJsonResponse(200, {
                  letter: 'A',
                  status: 'unavailable',
                  available: false,
                  skeleton: null,
                  message: 'Phản hồi chậm cho chữ A',
                })
              );
          });
        }
        return makeJsonResponse(503, {
          detail: { code: 'guide_error', message: 'Lỗi tạm thời khi tải mẫu A' },
        });
      }
      if (url.endsWith('/api/alphabet/guides/%C4%90')) {
        return makeJsonResponse(200, {
          letter: 'Đ',
          status: 'unavailable',
          available: false,
          skeleton: null,
          reason: 'guide_not_handed_off',
          message: 'Chưa có dữ liệu Skeleton hướng dẫn chính thức cho chữ Đ.',
        });
      }
      if (url.endsWith('/api/alphabet/guides/B')) {
        return makeJsonResponse(200, {
          letter: 'B',
          status: 'available',
          available: true,
          source: 'Fixture kỹ thuật thử nghiệm',
          specification_version: 'guide-fixture-v1',
          skeleton: {
            handedness: 'right',
            landmarks: buildFixtureHandLandmarks(0.3),
            skeleton_edges: HAND_21_EDGES,
            note: 'Ghi chú mẫu kỹ thuật cho chữ B.',
          },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    renderRecognitionPage();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Xem mẫu hướng dẫn chữ A' })).toBeInTheDocument();
    });

    // Bấm nhanh A rồi Đ -> response A đến muộn phải bị bỏ qua
    await user.click(screen.getByRole('button', { name: 'Xem mẫu hướng dẫn chữ A' }));
    await user.click(screen.getByRole('button', { name: 'Xem mẫu hướng dẫn chữ Đ' }));

    await waitFor(() => {
      expect(screen.getByTestId('guide-unavailable-state')).toBeInTheDocument();
      expect(screen.getByText('Chưa có mẫu hướng dẫn')).toBeInTheDocument();
      expect(screen.getByText(/chính thức cho chữ Đ/i)).toBeInTheDocument();
    });
    expect(screen.queryByTestId('guide-skeleton-canvas')).not.toBeInTheDocument();

    // Giải phóng phản hồi cũ của A -> UI vẫn giữ nguyên chữ Đ
    await act(async () => {
      resolveLetterA?.();
    });
    expect(screen.getByText(/chính thức cho chữ Đ/i)).toBeInTheDocument();
    expect(screen.queryByText(/Phản hồi chậm cho chữ A/i)).not.toBeInTheDocument();

    // Bấm chữ B có dữ liệu guide fixture hợp lệ -> vẽ Skeleton mẫu và hiện nguồn/ghi chú
    await user.click(screen.getByRole('button', { name: 'Xem mẫu hướng dẫn chữ B' }));
    await waitFor(() => {
      expect(screen.getByTestId('guide-skeleton-canvas')).toBeInTheDocument();
      expect(screen.getByText('Fixture kỹ thuật thử nghiệm')).toBeInTheDocument();
      expect(screen.getByText('Ghi chú mẫu kỹ thuật cho chữ B.')).toBeInTheDocument();
    });

    // Bấm lại A -> lỗi 503 -> hiển thị lỗi & nút Thử lại
    fireEvent.click(screen.getByRole('button', { name: 'Xem mẫu hướng dẫn chữ A' }));
    await waitFor(() => {
      expect(screen.getByText(/Không tải được mẫu hướng dẫn chữ A/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Thử lại/i })).toBeInTheDocument();
    });
  });

  it('TC03 UI Fix: kiểm chứng mirror OFF/ON đơn lẻ, raw capture không lật pixel, stop/start giữ đúng trạng thái và tọa độ bất đối xứng không bị lật hai lần', async () => {
    const user = userEvent.setup();
    const fakeCamA = createFakeMediaStream('cam-1');
    const fakeCamB = createFakeMediaStream('cam-1');
    getUserMediaMock.mockResolvedValueOnce(fakeCamA.stream).mockResolvedValueOnce(fakeCamB.stream);

    const sentMirrorFlags = [];
    // Bàn tay bất đối xứng ở rìa trái khung nguồn (x = 0.18) để kiểm chứng không tự đảo sang 0.82
    const asymmetricHand = [
      {
        hand_index: 0,
        handedness: 'right',
        handedness_score: 0.95,
        landmark_count: 21,
        landmarks: buildFixtureHandLandmarks(0.18),
        skeleton_edges: HAND_21_EDGES,
      },
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (url.endsWith('/api/settings')) {
        return makeJsonResponse(200, {
          recognition: { show_skeleton: true, mirror_preview: false },
          practice: { show_skeleton: true, mirror_preview: false },
          defaults: {
            recognition: { show_skeleton: true, mirror_preview: false },
            practice: { show_skeleton: true, mirror_preview: false },
          },
          persisted: false,
          updated_at: null,
          policies: {},
        });
      }
      if (url.endsWith('/api/alphabet/config')) {
        return makeJsonResponse(200, FIXTURE_CONFIG_READY);
      }
      if (url.endsWith('/api/alphabet/guides')) {
        return makeJsonResponse(200, FIXTURE_GUIDES_UNAVAILABLE);
      }
      if (url.includes('/api/alphabet/frame')) {
        const parsed = new URL(url);
        sentMirrorFlags.push(parsed.searchParams.get('input_mirrored'));
        return makeJsonResponse(
          200,
          makeFrameResponse({
            frameId: parsed.searchParams.get('frame_id'),
            hands: asymmetricHand,
          })
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const { container } = renderRecognitionPage();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Bật camera/i })).toBeInTheDocument();
    });

    const stage = container.querySelector('.alphabet-live-stage');
    Object.defineProperty(stage, 'clientWidth', { configurable: true, value: 640 });
    Object.defineProperty(stage, 'clientHeight', { configurable: true, value: 480 });

    const viewport = screen.getByTestId('alphabet-live-viewport');
    const canvas = screen.getByTestId('alphabet-skeleton-canvas');
    const video = container.querySelector('.alphabet-live-video');

    // Mặc định OFF: không có class is-mirrored trên viewport, video hay canvas
    expect(viewport).toHaveAttribute('data-mirrored', 'false');
    expect(viewport).not.toHaveClass('is-mirrored');
    expect(video).not.toHaveClass('is-mirrored');
    expect(canvas).not.toHaveClass('is-mirrored');

    await user.click(screen.getByRole('button', { name: /Bật camera/i }));
    await waitFor(() => {
      expect(sentMirrorFlags.length).toBeGreaterThanOrEqual(1);
    });

    // Kiểm tra capture canvas dùng ma trận đơn vị (không scaleX(-1)) và payload gửi input_mirrored=false
    expect(mockCtx.setTransform).toHaveBeenCalledWith(1, 0, 0, 1, 0, 0);
    expect(mockCtx.drawImage).toHaveBeenCalledWith(video, 0, 0, 640, 480);
    expect(sentMirrorFlags.every((flag) => flag === 'false')).toBe(true);

    // Kiểm tra các mốc vẽ ở phía trái (x=0.18 * 640 = 115.2), không bị đảo thành ~524.8
    await waitFor(() => {
      const arcXs = mockCtx.arc.mock.calls.map((call) => call[0]);
      expect(arcXs.some((x) => Math.abs(x - 0.18 * 640) < 1)).toBe(true);
    });

    // Bật ON -> chỉ viewport mang class is-mirrored (lật 1 lần đồng bộ video+canvas), pill và nút nằm ngoài viewport
    await user.click(screen.getByRole('button', { name: /Lật gương xem trước: Tắt/i }));
    expect(viewport).toHaveAttribute('data-mirrored', 'true');
    expect(viewport).toHaveClass('is-mirrored');
    expect(video).not.toHaveClass('is-mirrored');
    expect(canvas).not.toHaveClass('is-mirrored');
    const stagePill = container.querySelector('.alphabet-stage-pill');
    expect(stagePill).not.toBeNull();
    expect(viewport.contains(stagePill)).toBe(false);

    // Tắt về OFF rồi stop/start camera -> giữ OFF và không lật raw payload
    await user.click(screen.getByRole('button', { name: /Lật gương xem trước: Bật/i }));
    expect(viewport).toHaveAttribute('data-mirrored', 'false');
    expect(viewport).not.toHaveClass('is-mirrored');

    await user.click(screen.getByRole('button', { name: /Tắt camera/i }));
    expect(fakeCamA.stop).toHaveBeenCalled();

    const countBeforeRestart = sentMirrorFlags.length;
    await user.click(screen.getByRole('button', { name: /Bật camera/i }));
    await waitFor(() => {
      expect(sentMirrorFlags.length).toBeGreaterThan(countBeforeRestart);
    });
    expect(viewport).toHaveAttribute('data-mirrored', 'false');
    expect(viewport).not.toHaveClass('is-mirrored');
    expect(sentMirrorFlags.every((flag) => flag === 'false')).toBe(true);
  });
});
