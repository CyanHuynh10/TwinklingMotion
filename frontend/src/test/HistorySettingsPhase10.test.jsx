import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DashboardPage } from '../pages/DashboardPage';
import { HistoryPage } from '../pages/HistoryPage';
import { PracticePage } from '../pages/PracticePage';
import { RecognitionPage } from '../pages/RecognitionPage';
import { SettingsPage } from '../pages/SettingsPage';
import {
  buildStrictSettingsUpdatePayload,
  DEFAULT_APP_SETTINGS,
} from '../services/settingsService';
import {
  generateCanonicalUuid,
  resolveHistoryDetailMedia,
} from '../services/historyService';

const API_BASE = 'http://127.0.0.1:8000';
const CLIP_UUID = 'a175ac02-068e-4967-a54a-c96f0e0cebbf';
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function makeJsonResponse(status, body) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  };
}

function makeSettingsPayload(overrides = {}) {
  return {
    recognition: {
      show_skeleton: true,
      mirror_preview: false,
      ...(overrides.recognition || {}),
    },
    practice: {
      show_skeleton: true,
      mirror_preview: false,
      ...(overrides.practice || {}),
    },
    defaults: DEFAULT_APP_SETTINGS,
    persisted: overrides.persisted ?? false,
    updated_at: overrides.updated_at ?? null,
    policies: {
      single_local_profile: true,
      mirror_affects_preview_only: true,
      raw_input_mirrored_default: false,
      practice_default_mode: 'real',
      practice_mock_mode_opt_in_only: true,
      auto_start_camera: false,
      persists_device_ids_or_secrets: false,
      ml_thresholds_configurable: false,
      notice:
        'Cài đặt chỉ áp dụng cho hiển thị cục bộ (4 tùy chọn boolean bật/tắt Skeleton và lật gương xem trước riêng cho Recognition/Practice).',
    },
  };
}

function makePracticeSummaryItem(overrides = {}) {
  return {
    id: 12,
    kind: 'practice',
    created_at: '2026-12-24T01:20:10.415Z',
    request_id: '550e8400-e29b-41d4-a716-446655440000',
    mode: 'real',
    is_mock: false,
    source: 'practice_evaluate',
    target_vocabulary_id: 1,
    target_term: 'tình_cảm',
    target_display_label: 'tình cảm',
    reference_id: 10,
    clip_id: CLIP_UUID,
    frame_id: null,
    recognition_status: 'unavailable',
    predicted_label: null,
    predicted_display_label: 'Chưa xác định',
    confidence: null,
    mock_score: null,
    score_is_synthetic: false,
    matches_target: null,
    analysis_status: 'ok',
    overall_score: 82.45,
    overall_score_provisional: true,
    pipeline_version: '0.1.0-provisional',
    config_version: '0.1.0-provisional',
    ...overrides,
  };
}

function makeRecognitionSummaryItem(overrides = {}) {
  return {
    id: 11,
    kind: 'recognition',
    created_at: '2026-12-24T01:10:00.000Z',
    request_id: '550e8400-e29b-41d4-a716-446655440011',
    mode: 'real',
    is_mock: false,
    source: 'alphabet_frame',
    target_vocabulary_id: null,
    target_term: null,
    target_display_label: null,
    reference_id: null,
    clip_id: null,
    frame_id: 's1:2',
    recognition_status: 'ok',
    predicted_label: 'Đ',
    predicted_display_label: 'Đ',
    confidence: 0.91,
    mock_score: null,
    score_is_synthetic: false,
    matches_target: null,
    analysis_status: null,
    overall_score: null,
    overall_score_provisional: null,
    pipeline_version: 'alphabet-landmarks-v1-provisional',
    config_version: null,
    ...overrides,
  };
}

function makePracticeDetail(overrides = {}) {
  const base = makePracticeSummaryItem(overrides);
  return {
    ...base,
    target: {
      vocabulary_id: 1,
      term: 'tình_cảm',
      canonical_class: 'tình_cảm',
      display_label: 'tình cảm',
      reference_id: 10,
      dataset_partition: 'VieSign-SI447',
      in_scope: true,
    },
    frame: null,
    recognition: {
      status: base.recognition_status,
      mode: base.mode,
      is_mock: base.is_mock,
      adapter: base.is_mock ? 'mock-deterministic' : 'real-model-unconfigured',
      label: base.predicted_label,
      display_label: base.predicted_display_label,
      confidence: base.confidence,
      mock_score: base.mock_score,
      score_is_synthetic: base.score_is_synthetic,
      notice: base.is_mock
        ? 'Nhãn giả lập để kiểm thử hợp đồng API.'
        : 'Chưa có Vocabulary Model thật được bàn giao.',
    },
    analysis: {
      status: base.analysis_status,
      pipeline_version: '0.1.0-provisional',
      config_version: '0.1.0-provisional',
      provisional: true,
      calibration_status: 'uncalibrated_provisional',
      overall_score: base.overall_score,
      overall_reason:
        base.overall_score === null
          ? 'Tiêu chí hướng và biên độ chuyển động không đủ dữ liệu.'
          : null,
      criteria: {
        position: { status: 'ok', score: 85.0, coverage: 1.0 },
        hand_shape: { status: 'ok', score: 80.5, coverage: 0.95 },
        motion_direction:
          base.overall_score === null
            ? { status: 'unavailable', score: null, coverage: 0.0, reason: 'static_clip' }
            : { status: 'ok', score: 81.2, coverage: 0.9 },
        motion_amplitude:
          base.overall_score === null
            ? { status: 'unavailable', score: null, coverage: 0.0, reason: 'static_clip' }
            : { status: 'ok', score: 83.1, coverage: 0.9 },
      },
      group_deviations: [
        {
          group_name: 'right_hand',
          status: 'ok',
          severity: 'moderate',
          coverage: 0.95,
          position_score: 79.4,
          hand_shape_score: 80.5,
        },
      ],
      feedback: [
        {
          code: 'position_adjust',
          severity: 'moderate',
          group: 'right_hand',
          message: 'Giữ bàn tay phải cao hơn nhẹ theo mẫu tham chiếu.',
        },
      ],
    },
    visualization: null,
    interpretation: {
      notice:
        'Điểm tương đồng 0–100 là chỉ số provisional, không phải độ chính xác phân loại VSL.',
    },
    media: {
      image_persisted: false,
      video_persisted: false,
      user_video: {
        available: false,
        status: 'unavailable',
        url: null,
        reason: 'Video người dùng chỉ tồn tại tạm trong phiên trình duyệt và không được lưu.',
      },
      user_landmarks: {
        available: false,
        status: 'missing_file',
        url: null,
        reason: 'Tệp Landmarks của clip người dùng không còn tồn tại trên đĩa.',
      },
      reference_landmarks: {
        available: true,
        status: 'available',
        url: '/api/dictionary/references/10/landmarks',
        reason: null,
      },
      reference_video: {
        available: false,
        status: 'missing_file',
        url: null,
        reason: 'Tệp video mẫu không còn tồn tại trên đĩa.',
      },
    },
    ...overrides,
  };
}

function makeDashboardSummary(overrides = {}) {
  return {
    generated_at: '2026-12-24T01:30:00.000Z',
    has_history: false,
    counts: {
      total_attempts: 0,
      recognition_attempts: 0,
      practice_attempts: 0,
      practice_real_mode_attempts: 0,
      practice_mock_mode_attempts: 0,
      practice_classifier_unavailable_attempts: 0,
      practice_classifier_ok_real_attempts: 0,
      practice_analysis_ok_attempts: 0,
      practice_analysis_insufficient_data_attempts: 0,
      recognition_real_valid_attempts: 0,
    },
    practice_similarity: {
      provisional: true,
      calibration_status: 'uncalibrated_provisional',
      config_version: '0.1.0-provisional',
      scored_attempt_count: 0,
      unscored_attempt_count: 0,
      mean_overall_score: null,
      latest_overall_score: null,
      real_mode_scored_attempt_count: 0,
      real_mode_mean_overall_score: null,
      mock_mode_scored_attempt_count: 0,
      mock_mode_mean_overall_score: null,
      is_accuracy_metric: false,
      notice:
        'Điểm trung bình chỉ tính trên lượt có overall_score hợp lệ (không đếm null thành 0), không phải độ chính xác (accuracy).',
    },
    runtime_inventory: {
      dictionary_vocabulary_count: 0,
      dictionary_reference_count: 0,
      practice_ready_vocabulary_count: 0,
      practice_ready_reference_count: 0,
      alphabet_guides_available_count: 0,
      vocabulary_scope_target_count: 15,
      alphabet_scope_target_count: 23,
      scope_counts_are_not_runtime_data: true,
    },
    models: {
      alphabet_model_available: false,
      alphabet_adapter: 'alphabet-classifier-unconfigured',
      vocabulary_real_model_available: false,
      vocabulary_mock_mode_available: true,
      hand_detector_available: true,
    },
    latest_attempt: null,
    latest_recognition_attempt: null,
    latest_practice_attempt: null,
    recent_attempts: [],
    notices: [
      'Chưa có lượt nhận diện hoặc luyện tập nào được lưu trong lịch sử cục bộ.',
      'Từ điển runtime hiện chưa có từ vựng/mẫu tham chiếu thực tế; con số 15 từ vựng và 23 chữ cái chỉ là phạm vi mục tiêu.',
    ],
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Phase 10 Service Utilities', () => {
  it('generateCanonicalUuid sinh UUID v4 chuẩn và buildStrictSettingsUpdatePayload chỉ chấp nhận boolean whitelist', () => {
    const id1 = generateCanonicalUuid();
    const id2 = generateCanonicalUuid();
    expect(id1).toMatch(UUID_REGEX);
    expect(id2).toMatch(UUID_REGEX);
    expect(id1).not.toBe(id2);

    expect(
      buildStrictSettingsUpdatePayload({
        recognition: { show_skeleton: false, mirror_preview: true, device_id: 'ignored' },
        practice: { show_skeleton: true, mirror_preview: false },
        backend_url: 'http://evil',
      })
    ).toEqual({
      recognition: { show_skeleton: false, mirror_preview: true },
      practice: { show_skeleton: true, mirror_preview: false },
    });

    expect(() =>
      buildStrictSettingsUpdatePayload({ recognition: { show_skeleton: 'true' } })
    ).toThrow();
    expect(() => buildStrictSettingsUpdatePayload({})).toThrow();
  });

  it('resolveHistoryDetailMedia chỉ nhận URL hợp lệ khi available=true và chặn đường dẫn ngoại lai', () => {
    const resolved = resolveHistoryDetailMedia(
      {
        clip_id: CLIP_UUID,
        reference_id: 10,
        media: {
          user_video: { available: false, status: 'unavailable', url: null },
          user_landmarks: {
            available: true,
            status: 'available',
            url: 'https://evil.example/api/vision/clips/leak',
          },
          reference_landmarks: {
            available: true,
            status: 'available',
            url: '/api/dictionary/references/10/landmarks',
          },
          reference_video: {
            available: false,
            status: 'missing_file',
            url: '/api/dictionary/references/10/video',
          },
        },
      },
      { apiBaseUrl: API_BASE }
    );

    expect(resolved.userLandmarksUrl).toBeNull();
    expect(resolved.userLandmarksUrlError).toBeTruthy();
    expect(resolved.referenceLandmarksUrl).toBe(
      `${API_BASE}/api/dictionary/references/10/landmarks`
    );
    // Không resolve URL khi available=false
    expect(resolved.referenceVideoUrl).toBeNull();
  });
});

describe('TC02: HistoryPage — list, filter, paging, anti-stale, detail, mock/null & missing assets', () => {
  it('hiển thị trạng thái trống, lỗi 503 + thử lại và phân trang/lọc không bị stale', async () => {
    let callCount = 0;
    let resolveSlowAll;

    const fetchMock = vi.fn(async (url) => {
      callCount += 1;
      if (callCount === 1) {
        return makeJsonResponse(503, {
          detail: { code: 'database_unavailable', message: 'SQLite down' },
        });
      }
      if (url.includes('/api/history?limit=1&offset=0') && !url.includes('kind=')) {
        if (callCount === 2) {
          return makeJsonResponse(200, {
            items: [makePracticeSummaryItem({ id: 12 }), ],
            total: 2,
            limit: 1,
            offset: 0,
            kind: null,
            has_more: true,
            empty: false,
          });
        }
        // Lần gọi chậm để kiểm tra anti-stale khi chuyển nhanh sang filter recognition
        return new Promise((resolve) => {
          resolveSlowAll = () =>
            resolve(
              makeJsonResponse(200, {
                items: [makePracticeSummaryItem({ id: 99, target_display_label: 'stale_item' })],
                total: 1,
                limit: 1,
                offset: 0,
                kind: null,
                has_more: false,
                empty: false,
              })
            );
        });
      }
      if (url.includes('/api/history?limit=1&offset=1')) {
        return makeJsonResponse(200, {
          items: [makeRecognitionSummaryItem({ id: 11 })],
          total: 2,
          limit: 1,
          offset: 1,
          kind: null,
          has_more: false,
          empty: false,
        });
      }
      if (url.includes('kind=recognition')) {
        return makeJsonResponse(200, {
          items: [makeRecognitionSummaryItem({ id: 11 })],
          total: 1,
          limit: 1,
          offset: 0,
          kind: 'recognition',
          has_more: false,
          empty: false,
        });
      }
      if (url.endsWith('/api/history/12')) {
        return makeJsonResponse(200, makePracticeDetail({ id: 12 }));
      }
      if (url.endsWith('/api/history/11')) {
        return makeJsonResponse(200, {
          ...makeRecognitionSummaryItem({ id: 11 }),
          target: null,
          frame: { frame_id: 's1:2', hand_count: 1 },
          recognition: { status: 'ok', label: 'Đ', confidence: 0.91 },
          analysis: null,
          visualization: null,
          interpretation: null,
          media: {
            image_persisted: false,
            video_persisted: false,
            user_video: { available: false, status: 'not_stored', url: null, reason: 'Không lưu.' },
            user_landmarks: { available: false, status: 'not_stored', url: null, reason: 'Không lưu.' },
            reference_landmarks: { available: false, status: 'not_stored', url: null, reason: 'Không lưu.' },
            reference_video: { available: false, status: 'not_stored', url: null, reason: 'Không lưu.' },
          },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/history']}>
        <Routes>
          <Route
            path="/history"
            element={<HistoryPage apiBaseUrl={API_BASE} fetchImpl={fetchMock} pageSize={1} />}
          />
        </Routes>
      </MemoryRouter>
    );

    // Lỗi 503 ban đầu + bấm thử lại
    await waitFor(() => {
      expect(screen.getByTestId('history-list-error')).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /Thử lại/i }));

    // Trang 1 hiển thị bản ghi Practice #12 và tự tải chi tiết (kèm missing asset fallback)
    await waitFor(() => {
      expect(screen.getByTestId('history-item-12')).toBeInTheDocument();
      expect(screen.getByTestId('history-detail-panel')).toBeInTheDocument();
    });
    expect(screen.getByTestId('history-pagination-info')).toHaveTextContent('1–1 / 2');
    expect(screen.getByTestId('history-criterion-position')).toBeInTheDocument();
    expect(screen.getByTestId('history-detail-feedback-list')).toHaveTextContent(
      /Giữ bàn tay phải cao hơn nhẹ/i
    );
    expect(screen.getByTestId('history-asset-user_video')).toHaveTextContent(/không được lưu/i);
    expect(screen.getByTestId('history-asset-user_landmarks')).toHaveTextContent(/Thiếu tệp trên đĩa/i);
    expect(screen.getByTestId('history-asset-reference_video')).toHaveTextContent(/Thiếu tệp trên đĩa/i);

    // Trang sau -> offset=1 hiển thị #11
    await user.click(screen.getByTestId('history-next-page'));
    await waitFor(() => {
      expect(screen.getByTestId('history-item-11')).toBeInTheDocument();
    });

    // Đổi nhanh về Tất cả (chậm) rồi sang Nhận diện chữ cái -> bỏ qua response stale
    await user.click(screen.getByTestId('history-filter-all'));
    await user.click(screen.getByTestId('history-filter-recognition'));
    await waitFor(() => {
      expect(screen.getByTestId('history-item-11')).toBeInTheDocument();
    });
    await act(async () => {
      resolveSlowAll?.();
    });
    expect(screen.queryByText(/stale_item/i)).not.toBeInTheDocument();

    // Xem chi tiết bản ghi Nhận diện chữ cái #11
    await user.click(screen.getByTestId('history-item-11'));
    await waitFor(() => {
      expect(screen.getByTestId('history-detail-predicted-label')).toHaveTextContent('Đ');
      expect(screen.getByTestId('history-detail-confidence')).toHaveTextContent('91.0%');
    });
    expect(screen.getByText(/Không lưu ảnh webcam, video hay Landmarks thô/i)).toBeInTheDocument();
  });

  it('hiển thị bản ghi Practice Mock + overall_score null trung thực (không biến thành 0 hay accuracy)', async () => {
    const mockItem = makePracticeSummaryItem({
      id: 20,
      mode: 'mock',
      is_mock: true,
      recognition_status: 'ok',
      predicted_label: 'mock_04',
      predicted_display_label: 'mock_04',
      confidence: null,
      mock_score: 0.527,
      score_is_synthetic: true,
      analysis_status: 'insufficient_data',
      overall_score: null,
    });

    const fetchMock = vi.fn(async (url) => {
      if (url.includes('/api/history?')) {
        return makeJsonResponse(200, {
          items: [mockItem],
          total: 1,
          limit: 20,
          offset: 0,
          kind: null,
          has_more: false,
          empty: false,
        });
      }
      if (url.endsWith('/api/history/20')) {
        return makeJsonResponse(200, makePracticeDetail(mockItem));
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    render(
      <MemoryRouter initialEntries={['/history?attempt=20']}>
        <Routes>
          <Route
            path="/history"
            element={<HistoryPage apiBaseUrl={API_BASE} fetchImpl={fetchMock} />}
          />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('history-detail-mock-banner')).toBeInTheDocument();
    });
    expect(screen.getByTestId('history-detail-confidence')).toHaveTextContent('0.527 (synthetic)');
    expect(screen.getByTestId('history-detail-overall-reason')).toHaveTextContent(/không đủ dữ liệu/i);
    expect(screen.getByTestId('history-item-20')).toHaveTextContent(/Không đủ dữ liệu/i);
  });
});

describe('TC03: DashboardPage — số liệu thực, tách scope 15/23, tách real/mock/null & lỗi', () => {
  it('hiển thị đúng runtime trống, lỗi + retry và thống kê thực tách biệt real/mock/unscored', async () => {
    let stage = 0;
    const fetchMock = vi.fn(async () => {
      stage += 1;
      if (stage === 1) {
        return makeJsonResponse(503, {
          detail: { code: 'database_unavailable', message: 'DB error' },
        });
      }
      if (stage === 2) {
        return makeJsonResponse(200, makeDashboardSummary());
      }
      return makeJsonResponse(
        200,
        makeDashboardSummary({
          has_history: true,
          counts: {
            total_attempts: 4,
            recognition_attempts: 1,
            practice_attempts: 3,
            practice_real_mode_attempts: 2,
            practice_mock_mode_attempts: 1,
            practice_classifier_unavailable_attempts: 2,
            practice_classifier_ok_real_attempts: 0,
            practice_analysis_ok_attempts: 2,
            practice_analysis_insufficient_data_attempts: 1,
            recognition_real_valid_attempts: 1,
          },
          practice_similarity: {
            provisional: true,
            calibration_status: 'uncalibrated_provisional',
            config_version: '0.1.0-provisional',
            scored_attempt_count: 2,
            unscored_attempt_count: 1,
            mean_overall_score: 76.5,
            latest_overall_score: 82.45,
            real_mode_scored_attempt_count: 1,
            real_mode_mean_overall_score: 82.45,
            mock_mode_scored_attempt_count: 1,
            mock_mode_mean_overall_score: 70.55,
            is_accuracy_metric: false,
            notice: 'Điểm tương đồng provisional, không phải accuracy.',
          },
          recent_attempts: [makePracticeSummaryItem({ id: 12 }), makeRecognitionSummaryItem({ id: 11 })],
        })
      );
    });

    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/']}>
        <DashboardPage apiBaseUrl={API_BASE} fetchImpl={fetchMock} />
      </MemoryRouter>
    );

    // Lỗi ban đầu -> retry -> runtime trống
    await waitFor(() => {
      expect(screen.getByTestId('dashboard-summary-error')).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /Thử lại/i }));

    await waitFor(() => {
      expect(screen.getByTestId('dashboard-recent-empty')).toBeInTheDocument();
    });
    expect(screen.getByTestId('dashboard-total-attempts')).toHaveTextContent('0');
    expect(screen.getByTestId('dashboard-runtime-dict')).toHaveTextContent('0 từ · 0 mẫu');
    expect(screen.getByTestId('dashboard-scope-targets')).toHaveTextContent('15 từ vựng · 23 chữ cái');
    expect(screen.getByTestId('dashboard-real-mean-score')).toHaveTextContent('Không có dữ liệu');

    // Làm mới -> dữ liệu thực hỗn hợp Real/Mock/Unscored
    await user.click(screen.getByRole('button', { name: /Làm mới thống kê/i }));
    await waitFor(() => {
      expect(screen.getByTestId('dashboard-total-attempts')).toHaveTextContent('4');
    });
    expect(screen.getByTestId('dashboard-practice-breakdown')).toHaveTextContent('2 / 1');
    expect(screen.getByTestId('dashboard-real-mean-score')).toHaveTextContent('82.45 / 100');
    expect(screen.getByTestId('dashboard-mock-mean-score')).toHaveTextContent('70.55 / 100');
    expect(screen.getByTestId('dashboard-recent-list')).toHaveTextContent('#12');
    expect(screen.getByTestId('dashboard-recent-list')).toHaveTextContent('#11');
  });
});

describe('TC04: SettingsPage — defaults, strict boolean save, reload & rollback on error', () => {
  it('hiển thị defaults, gửi payload strict boolean khi lưu và rollback về giá trị đã lưu gần nhất khi POST lỗi', async () => {
    let saved = makeSettingsPayload();
    let failNextPost = false;
    const postedBodies = [];

    const fetchMock = vi.fn(async (url, options = {}) => {
      if (url === `${API_BASE}/api/settings` && (!options.method || options.method === 'GET')) {
        return makeJsonResponse(200, saved);
      }
      if (url === `${API_BASE}/api/settings` && options.method === 'POST') {
        const parsed = JSON.parse(options.body);
        postedBodies.push(parsed);
        if (failNextPost) {
          return makeJsonResponse(503, {
            detail: { code: 'settings_persistence_failed', message: 'SQLite write failed' },
          });
        }
        saved = makeSettingsPayload({
          recognition: parsed.recognition,
          practice: parsed.practice,
          persisted: true,
          updated_at: '2026-12-24T02:00:00.000Z',
        });
        return makeJsonResponse(200, saved);
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/settings']}>
        <SettingsPage apiBaseUrl={API_BASE} fetchImpl={fetchMock} />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('toggle-recognition-show-skeleton')).toHaveAttribute(
        'aria-checked',
        'true'
      );
    });
    expect(screen.getByTestId('toggle-recognition-mirror-preview')).toHaveAttribute(
      'aria-checked',
      'false'
    );
    expect(screen.getByTestId('settings-save-btn')).toBeDisabled();

    // Đổi Recognition mirror=true, Practice show_skeleton=false -> chỉ ghi khi bấm Lưu cài đặt
    await user.click(screen.getByTestId('toggle-recognition-mirror-preview'));
    await user.click(screen.getByTestId('toggle-practice-show-skeleton'));
    expect(postedBodies).toHaveLength(0);
    expect(screen.getByTestId('settings-save-btn')).toBeEnabled();

    await user.click(screen.getByTestId('settings-save-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('settings-save-success')).toBeInTheDocument();
    });
    expect(postedBodies[0]).toEqual({
      recognition: { show_skeleton: true, mirror_preview: true },
      practice: { show_skeleton: false, mirror_preview: false },
    });
    expect(screen.getByTestId('saved-recognition-mirror-preview')).toHaveTextContent('Bật');
    expect(screen.getByTestId('saved-practice-show-skeleton')).toHaveTextContent('Tắt');

    // Kích hoạt lỗi POST 503 -> rollback về giá trị đã lưu gần nhất (mirror=true, show_skeleton=false)
    failNextPost = true;
    await user.click(screen.getByTestId('toggle-recognition-mirror-preview'));
    expect(screen.getByTestId('toggle-recognition-mirror-preview')).toHaveAttribute(
      'aria-checked',
      'false'
    );
    await user.click(screen.getByTestId('settings-save-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('settings-save-error')).toBeInTheDocument();
    });
    expect(screen.getByTestId('toggle-recognition-mirror-preview')).toHaveAttribute(
      'aria-checked',
      'true'
    );
  });
});

describe('TC05: PracticePage — settings apply, read-only default & opt-in UUID idempotent save', () => {
  it('áp dụng settings, giữ Đánh giá thường chỉ đọc, và gửi cùng UUID khi retry cùng context / UUID mới khi đổi mode', async () => {
    const evaluateBodies = [];
    let evaluateCalls = 0;

    const configPayload = {
      persists_attempts_or_history: false,
      unknown_display_label: 'Chưa xác định',
      decoupled_classifier_and_analysis: true,
      scope: {
        dataset_partition: 'VieSign-SI447',
        target_class_count: 15,
        is_runtime_data: false,
        target_classes: [{ canonical_class: 'bát', display_label: 'bát' }],
      },
      vision: {
        supported_media_types: ['video/mp4', 'video/webm'],
        max_bytes: 5 * 1024 * 1024,
        max_duration_seconds: 10,
        max_frames: 300,
      },
      recognition: {
        default_mode: 'mock',
        recommended_practice_mode: 'real',
        real_model_available: false,
        mock_mode_available: true,
        real_fallback_to_mock: false,
      },
      analysis: { config_version: '0.1.0-provisional', provisional: true },
      runtime: {
        status: 'ready',
        has_dictionary_data: true,
        total_dictionary_vocabulary: 1,
        in_scope_vocabulary_count: 1,
        out_of_scope_vocabulary_count: 0,
        practice_ready_vocabulary_count: 1,
        practice_ready_reference_count: 1,
        vocabulary: [
          {
            id: 1,
            term: 'bát',
            canonical_class: 'bát',
            in_scope: true,
            scope_status: 'in_scope',
            practice_ready: true,
            reference_count: 1,
            practice_ready_reference_count: 1,
            references: [
              {
                id: 10,
                vocabulary_id: 1,
                practice_ready: true,
                availability_status: 'available',
                video: { available: false, status: 'missing', url: null },
                landmarks: {
                  available: true,
                  status: 'available',
                  url: '/api/dictionary/references/10/landmarks',
                  pipeline_version: '0.1.0-provisional',
                  artifact_status: 'ok',
                  point_count: 50,
                  frame_count: 10,
                  has_skeleton: true,
                },
              },
            ],
          },
        ],
      },
    };

    const fetchMock = vi.fn(async (url, options = {}) => {
      if (url === `${API_BASE}/api/settings`) {
        // Bật mirror_preview=true, tắt show_skeleton=false trong Settings để kiểm tra apply
        return makeJsonResponse(
          200,
          makeSettingsPayload({
            practice: { show_skeleton: false, mirror_preview: true },
            persisted: true,
          })
        );
      }
      if (url === `${API_BASE}/api/practice/config`) {
        return makeJsonResponse(200, configPayload);
      }
      if (url.includes('/api/dictionary/references/10/landmarks')) {
        return makeJsonResponse(200, {
          pipeline_version: '0.1.0-provisional',
          status: 'ok',
          point_order: [],
          skeleton: [],
        });
      }
      if (url.startsWith(`${API_BASE}/api/vision/clips?`)) {
        expect(url).toContain('mirrored=false');
        return makeJsonResponse(201, {
          id: CLIP_UUID,
          status: 'ok',
          pipeline_version: '0.1.0-provisional',
          video: { width: 640, height: 480, fps: 20, duration_ms: 1000, frame_count: 20 },
          artifact_url: `/api/vision/clips/${CLIP_UUID}/landmarks`,
        });
      }
      if (url === `${API_BASE}/api/vision/clips/${CLIP_UUID}/landmarks`) {
        return makeJsonResponse(200, {
          clip_id: CLIP_UUID,
          pipeline_version: '0.1.0-provisional',
          status: 'ok',
          point_order: [],
          skeleton: [],
        });
      }
      if (url === `${API_BASE}/api/practice/evaluate`) {
        evaluateCalls += 1;
        const body = JSON.parse(options.body);
        evaluateBodies.push(body);
        if (evaluateCalls === 2) {
          // Giả lập lỗi 503 ở lần bấm lưu đầu tiên để kiểm tra retry dùng cùng UUID
          return makeJsonResponse(503, {
            detail: { code: 'history_persistence_failed', message: 'Temporary DB lock' },
          });
        }
        const persisted = Boolean(body.save_attempt_id);
        return makeJsonResponse(200, {
          clip_id: CLIP_UUID,
          persisted,
          attempt_id: persisted ? (body.mode === 'mock' ? 42 : 41) : null,
          save_status: persisted ? (evaluateCalls === 3 ? 'already_saved' : 'saved') : 'not_requested',
          saved_at: persisted ? '2026-12-24T02:10:00.000Z' : null,
          target: { vocabulary_id: 1, term: 'bát', display_label: 'bát', reference_id: 10 },
          recognition: {
            status: body.mode === 'mock' ? 'ok' : 'unavailable',
            mode: body.mode,
            is_mock: body.mode === 'mock',
            adapter: body.mode === 'mock' ? 'mock-deterministic' : 'real-model-unconfigured',
            label: body.mode === 'mock' ? 'mock_04' : null,
            display_label: body.mode === 'mock' ? 'mock_04' : 'Chưa xác định',
            confidence: null,
            mock_score: body.mode === 'mock' ? 0.527 : null,
            notice: 'Thông báo nhận diện.',
          },
          analysis: {
            status: 'ok',
            config_version: '0.1.0-provisional',
            provisional: true,
            calibration_status: 'uncalibrated_provisional',
            overall_score: 79.2,
            criteria: {
              position: { status: 'ok', score: 80, coverage: 1 },
              hand_shape: { status: 'ok', score: 78, coverage: 1 },
              motion_direction: { status: 'ok', score: 79, coverage: 1 },
              motion_amplitude: { status: 'ok', score: 80, coverage: 1 },
            },
            alignment: { path_length: 0, path: [] },
            group_deviations: [],
            representative_frame_pairs: [],
            feedback: [],
          },
          visualization: { media: {} },
          interpretation: { notice: 'Provisional score.' },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/practice']}>
        <PracticePage apiBaseUrl={API_BASE} fetchImpl={fetchMock} />
      </MemoryRouter>
    );

    // Settings được áp dụng (mirror ON, skeleton OFF) nhưng Real Mode giữ nguyên mặc định & không tự ghi POST /api/settings
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Lật gương xem trước: Bật/i })).toBeInTheDocument();
      expect(screen.getByTestId('practice-toggle-skeleton-btn')).toHaveTextContent('Skeleton: Ẩn');
    });
    expect(screen.getByRole('radio', { name: /Real Mode/i })).toHaveAttribute('aria-checked', 'true');

    // Tải tệp MP4 giả lập và đánh giá chỉ đọc trước
    await user.click(screen.getByRole('tab', { name: /Tải tệp video/i }));
    const fileInput = document.getElementById('practice-video-file-input');
    const mp4 = new File([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])], 'test.mp4', {
      type: 'video/mp4',
    });
    fireEvent.change(fileInput, { target: { files: [mp4] } });

    await user.click(screen.getByRole('button', { name: /Xử lý & Đánh giá luyện tập/i }));
    await waitFor(() => {
      expect(screen.getByTestId('practice-save-status-banner')).toHaveTextContent(/chưa lưu/i);
    });
    // Lần 1 chỉ đọc: tuyệt đối không gửi save_attempt_id
    expect(evaluateBodies[0].save_attempt_id).toBeUndefined();

    // Bấm chủ động "Lưu lượt này vào lịch sử" -> lần 2 lỗi 503 -> bấm "Thử lưu lại (cùng mã UUID)" -> lần 3 thành công với CÙNG UUID
    await user.click(screen.getByTestId('practice-save-existing-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('practice-eval-error')).toBeInTheDocument();
    });
    const firstSaveUuid = evaluateBodies[1].save_attempt_id;
    expect(firstSaveUuid).toMatch(UUID_REGEX);

    await user.click(screen.getByTestId('practice-retry-evaluate-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('practice-view-saved-history-link')).toHaveAttribute(
        'href',
        '/history?attempt=41'
      );
    });
    expect(evaluateBodies[2].save_attempt_id).toBe(firstSaveUuid);
    expect(screen.getByTestId('practice-save-status-banner')).toHaveTextContent(/idempotent/i);

    // Đổi sang Mock Mode (context mới) và bấm "Đánh giá và lưu vào lịch sử" -> sinh UUID MỚI hoàn toàn
    await user.click(screen.getByRole('radio', { name: /Mock Mode/i }));
    await user.click(screen.getByTestId('practice-evaluate-and-save-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('practice-view-saved-history-link')).toHaveAttribute(
        'href',
        '/history?attempt=42'
      );
    });
    expect(evaluateBodies[3].mode).toBe('mock');
    expect(evaluateBodies[3].save_attempt_id).toMatch(UUID_REGEX);
    expect(evaluateBodies[3].save_attempt_id).not.toBe(firstSaveUuid);
  });
});

describe('TC06: RecognitionPage — disabled khi unavailable & one-shot next-frame save với future real model fixture', () => {
  it('khóa nút lưu khi history_save.available=false và áp dụng settings từ GET /api/settings', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (url.endsWith('/api/settings')) {
        return makeJsonResponse(
          200,
          makeSettingsPayload({
            recognition: { show_skeleton: false, mirror_preview: true },
            persisted: true,
          })
        );
      }
      if (url.endsWith('/api/alphabet/config')) {
        return makeJsonResponse(200, {
          target_letters: ['A', 'Đ'],
          unknown_display_label: 'Chưa xác định',
          detector: { status: 'ready' },
          model: { status: 'unavailable', available: false },
          guides: { status: 'unavailable', available_count: 0 },
          frame_limits: {
            supported_media_types: ['image/jpeg'],
            max_bytes: 2097152,
            min_width: 32,
            min_height: 32,
            max_width: 1920,
            max_height: 1920,
            timeout_seconds: 5,
            max_in_flight_requests: 1,
          },
          history_save: {
            supported: true,
            available: false,
            reason: 'model_unavailable',
            notice:
              'Chức năng lưu lịch sử nhận diện chữ cái hiện tạm khóa vì chưa có model phân loại Alphabet thật được bàn giao.',
          },
        });
      }
      if (url.endsWith('/api/alphabet/guides')) {
        return makeJsonResponse(200, { status: 'unavailable', items: [] });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    render(
      <MemoryRouter initialEntries={['/recognition']}>
        <RecognitionPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('recognition-save-btn')).toBeDisabled();
      expect(screen.getByTestId('recognition-save-unavailable-note')).toHaveTextContent(
        /tạm khóa vì chưa có model/i
      );
    });
    // Settings được áp dụng đúng (mirror ON, skeleton OFF) mà không tự bật camera
    expect(screen.getByTestId('alphabet-live-viewport')).toHaveAttribute('data-mirrored', 'true');
    expect(screen.getByTestId('alphabet-skeleton-canvas')).toHaveAttribute(
      'data-overlay-visible',
      'false'
    );
  });

  it('với fixture future real model: chỉ gửi save_attempt_id cho đúng 1 frame kế tiếp, xử lý saved/not_saved/error & không tái sử dụng UUID cho frame khác', async () => {
    const mockCtx = {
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
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(mockCtx);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb, mime) => {
      cb(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: mime || 'image/jpeg' }));
    });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { configurable: true, get: () => 640 });
    Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', { configurable: true, get: () => 480 });
    Object.defineProperty(HTMLVideoElement.prototype, 'readyState', { configurable: true, get: () => 4 });

    const track = {
      kind: 'video',
      stop: vi.fn(),
      onended: null,
      getSettings: () => ({ deviceId: 'cam-1', width: 640, height: 480 }),
    };
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue({
          getTracks: () => [track],
          getVideoTracks: () => [track],
        }),
        enumerateDevices: vi.fn().mockResolvedValue([]),
      },
    });

    const frameUrls = [];
    let saveCallIndex = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (url.endsWith('/api/settings')) {
        return makeJsonResponse(200, makeSettingsPayload());
      }
      if (url.endsWith('/api/alphabet/config')) {
        return makeJsonResponse(200, {
          target_letters: ['A', 'Đ'],
          unknown_display_label: 'Chưa xác định',
          detector: { status: 'ready' },
          model: { status: 'ready', available: true, adapter: 'fixture-real-alphabet' },
          guides: { status: 'unavailable', available_count: 0 },
          frame_limits: {
            supported_media_types: ['image/jpeg'],
            max_bytes: 2097152,
            min_width: 32,
            min_height: 32,
            max_width: 1920,
            max_height: 1920,
            timeout_seconds: 5,
            max_in_flight_requests: 1,
          },
          history_save: {
            supported: true,
            available: true,
            reason: null,
            notice: 'Sẵn sàng lưu kết quả nhận diện thật.',
          },
        });
      }
      if (url.endsWith('/api/alphabet/guides')) {
        return makeJsonResponse(200, { status: 'unavailable', items: [] });
      }
      if (url.includes('/api/alphabet/frame?')) {
        frameUrls.push(url);
        const parsed = new URL(url);
        const frameId = parsed.searchParams.get('frame_id');
        const saveUuid = parsed.searchParams.get('save_attempt_id');
        expect(parsed.searchParams.get('input_mirrored')).toBe('false');

        if (!saveUuid) {
          return makeJsonResponse(200, {
            frame_id: frameId,
            persisted: false,
            attempt_id: null,
            save_status: 'not_requested',
            save_reason: null,
            saved_at: null,
            image: { width: 640, height: 480 },
            detector: { status: 'hand_detected', hand_count: 1, hands: [] },
            classification: {
              status: 'ok',
              model_status: 'ready',
              label: 'Đ',
              display_label: 'Đ',
              confidence: 0.91,
              is_valid: true,
            },
          });
        }

        saveCallIndex += 1;
        if (saveCallIndex === 1) {
          return makeJsonResponse(200, {
            frame_id: frameId,
            persisted: true,
            attempt_id: 77,
            save_status: 'saved',
            save_reason: null,
            saved_at: '2026-12-24T02:20:00.000Z',
            image: { width: 640, height: 480 },
            detector: { status: 'hand_detected', hand_count: 1, hands: [] },
            classification: {
              status: 'ok',
              model_status: 'ready',
              label: 'Đ',
              display_label: 'Đ',
              confidence: 0.91,
              is_valid: true,
            },
          });
        }
        if (saveCallIndex === 2) {
          return makeJsonResponse(200, {
            frame_id: frameId,
            persisted: false,
            attempt_id: null,
            save_status: 'not_saved',
            save_reason: 'no_hand',
            saved_at: null,
            image: { width: 640, height: 480 },
            detector: { status: 'no_hand', hand_count: 0, hands: [] },
            classification: {
              status: 'no_hand',
              model_status: 'ready',
              label: null,
              display_label: 'Chưa xác định',
              confidence: null,
              is_valid: false,
            },
          });
        }
        if (saveCallIndex === 3) {
          return makeJsonResponse(503, {
            detail: { code: 'history_persistence_failed', message: 'SQLite busy' },
          });
        }
        return makeJsonResponse(200, {
          frame_id: frameId,
          persisted: true,
          attempt_id: 78,
          save_status: 'saved',
          save_reason: null,
          saved_at: '2026-12-24T02:21:00.000Z',
          image: { width: 640, height: 480 },
          detector: { status: 'hand_detected', hand_count: 1, hands: [] },
          classification: {
            status: 'ok',
            model_status: 'ready',
            label: 'A',
            display_label: 'A',
            confidence: 0.88,
            is_valid: true,
          },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/recognition']}>
        <RecognitionPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Bật camera' })).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: 'Bật camera' }));

    // Đợi frame đầu tiên đi qua KHÔNG mang save_attempt_id
    await waitFor(() => {
      expect(frameUrls.length).toBeGreaterThanOrEqual(1);
    });
    expect(new URL(frameUrls[0]).searchParams.get('save_attempt_id')).toBeNull();

    // Lần lưu 1 -> thành công (attempt #77), sau đó các frame tiếp theo KHÔNG tự gửi save_attempt_id
    await user.click(screen.getByTestId('recognition-save-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('recognition-save-success')).toHaveTextContent('#77');
    });
    expect(screen.getByTestId('recognition-view-saved-history-link')).toHaveAttribute(
      'href',
      '/history?attempt=77'
    );

    const savedUrlCountAfterFirst = frameUrls.filter((u) =>
      new URL(u).searchParams.has('save_attempt_id')
    ).length;
    expect(savedUrlCountAfterFirst).toBe(1);

    // Lần lưu 2 -> no_hand => not_saved
    await user.click(screen.getByTestId('recognition-save-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('recognition-save-not-saved')).toHaveTextContent(/no_hand/i);
    });

    // Lần lưu 3 -> lỗi 503 => bấm thử lưu khung kế tiếp sinh UUID MỚI khác UUID lỗi
    await user.click(screen.getByTestId('recognition-save-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('recognition-save-error')).toBeInTheDocument();
    });

    await user.click(screen.getByTestId('recognition-retry-save-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('recognition-save-success')).toHaveTextContent('#78');
    });

    const usedUuids = frameUrls
      .map((u) => new URL(u).searchParams.get('save_attempt_id'))
      .filter(Boolean);
    expect(usedUuids).toHaveLength(4);
    expect(new Set(usedUuids).size).toBe(4);
    for (const u of usedUuids) {
      expect(u).toMatch(UUID_REGEX);
    }

    // Tắt camera -> reset trạng thái lưu sạch sẽ
    await user.click(screen.getByRole('button', { name: 'Tắt camera' }));
    expect(screen.queryByTestId('recognition-save-success')).not.toBeInTheDocument();
  });
});
