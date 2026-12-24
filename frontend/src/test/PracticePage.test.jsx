import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PracticePage } from '../pages/PracticePage';
import {
  parsePracticeApiError,
  resolvePracticeClipLandmarksUrl,
  resolvePracticeMediaUrls,
  validatePracticeVideoFile,
} from '../services/practiceService';
import {
  buildDeviationHighlightMap,
  findAlignmentPathIndexForPair,
  formatNullableScore,
  resolveRawSkeletonFrameByTimestamp,
} from '../utils/practiceComparisonUtils';
import { drawSkeletonFrame } from '../utils/skeletonUtils';

const API_BASE = 'http://127.0.0.1:8000';
const VALID_CLIP_UUID = 'a175ac02-068e-4967-a54a-c96f0e0cebbf';

const FIFTEEN_TARGET_CLASSES = [
  { canonical_class: 'tình_cảm', display_label: 'tình cảm' },
  { canonical_class: 'xe_máy', display_label: 'xe máy' },
  { canonical_class: 'môn_toán', display_label: 'môn toán' },
  { canonical_class: 'con_mực', display_label: 'con mực' },
  { canonical_class: 'muối', display_label: 'muối' },
  { canonical_class: 'tự_tin', display_label: 'tự tin' },
  { canonical_class: 'trà', display_label: 'trà' },
  { canonical_class: 'thật_thà', display_label: 'thật thà' },
  { canonical_class: 'tủ', display_label: 'tủ' },
  { canonical_class: 'tự_lập', display_label: 'tự lập' },
  { canonical_class: 'áo_phông', display_label: 'áo phông' },
  { canonical_class: 'con_gà', display_label: 'con gà' },
  { canonical_class: 'gọt_bút_chì', display_label: 'gọt bút chì' },
  { canonical_class: 'ô_tô', display_label: 'ô tô' },
  { canonical_class: 'bát', display_label: 'bát' },
];

function makeBaseConfig(runtimeOverrides = {}) {
  return {
    persists_attempts_or_history: false,
    unknown_display_label: 'Chưa xác định',
    decoupled_classifier_and_analysis: true,
    scope: {
      dataset_partition: 'VieSign-SI447',
      target_class_count: 15,
      is_runtime_data: false,
      matching_rule: 'exact_nfc_underscore_space_no_diacritic_folding',
      target_classes: FIFTEEN_TARGET_CLASSES,
      excluded_scope: ['alphabet_letters', 'backup_5_classes', 'speed_scoring'],
    },
    vision: {
      clip_upload_url: '/api/vision/clips',
      clip_landmarks_url_template: '/api/vision/clips/{clip_id}/landmarks',
      supported_media_types: ['video/mp4', 'video/webm'],
      max_bytes: 5 * 1024 * 1024, // 5 MiB để kiểm tra tôn trọng config động (không hardcode 32 MiB)
      max_duration_seconds: 10,
      max_frames: 300,
      mirror_policy: {
        default_input_mirrored: false,
        backend_flips_input: false,
        guidance: 'Gửi pixel gốc chưa lật ngang với mirrored=false.',
      },
    },
    recognition: {
      default_mode: 'mock',
      explicit_mode_required_for_practice: true,
      recommended_practice_mode: 'real',
      real_model_available: false,
      mock_mode_available: true,
      real_fallback_to_mock: false,
      supported_pipeline_versions: ['0.1.0-provisional'],
      modes: {
        mock: { available: true, is_mock: true, adapter: 'mock-deterministic', reason: null },
        real: {
          available: false,
          is_mock: false,
          adapter: 'real-model-unconfigured',
          reason: 'real_model_unavailable',
        },
      },
      notice: 'Chưa có model phân loại từ vựng thật được bàn giao.',
    },
    analysis: {
      config_version: '0.1.0-provisional',
      provisional: true,
      calibration_status: 'uncalibrated_provisional',
      score_mapping_formula: '100 * exp(-distance / scale)',
      score_interpretation: 'Provisional relative similarity score.',
      supported_pipeline_versions: ['0.1.0-provisional'],
      weights: {
        position: 0.35,
        hand_shape: 0.3,
        motion_direction: 0.2,
        motion_amplitude: 0.15,
      },
      distance_scales: {
        position: 0.5,
        hand_shape: 0.6,
        motion_direction: 0.5,
        motion_amplitude: 0.4,
      },
      limits: {
        max_frames_per_sequence: 120,
        max_dtw_cells: 14400,
        max_point_count: 64,
        max_analysis_seconds: 5.0,
        dtw_window_ratio: 0.25,
        min_valid_frames: 4,
        min_valid_frame_ratio: 0.25,
        min_common_landmarks_per_pair: 8,
        min_pair_landmark_overlap: 0.5,
        min_criterion_coverage: 0.5,
      },
    },
    runtime: {
      status: 'empty',
      has_dictionary_data: false,
      total_dictionary_vocabulary: 0,
      in_scope_vocabulary_count: 0,
      out_of_scope_vocabulary_count: 0,
      practice_ready_vocabulary_count: 0,
      practice_ready_reference_count: 0,
      notice: 'Từ điển runtime hiện chưa có từ vựng hoặc mẫu tham chiếu nào.',
      vocabulary: [],
      ...runtimeOverrides,
    },
  };
}

function makeReadyConfig() {
  return makeBaseConfig({
    status: 'partial',
    has_dictionary_data: true,
    total_dictionary_vocabulary: 3,
    in_scope_vocabulary_count: 2,
    out_of_scope_vocabulary_count: 1,
    practice_ready_vocabulary_count: 1,
    practice_ready_reference_count: 2,
    notice: 'Một số từ vựng hoặc mẫu chưa đủ điều kiện luyện tập.',
    vocabulary: [
      {
        id: 1,
        term: 'tình_cảm',
        canonical_class: 'tình_cảm',
        in_scope: true,
        scope_status: 'in_scope',
        scope_reason: null,
        practice_ready: true,
        reference_count: 3,
        practice_ready_reference_count: 2,
        references: [
          {
            id: 10,
            vocabulary_id: 1,
            practice_ready: true,
            availability_status: 'available',
            reason: null,
            video: {
              available: true,
              status: 'available',
              url: '/api/dictionary/references/10/video',
              mime_type: 'video/mp4',
              size_bytes: 12000,
              supports_range: true,
            },
            landmarks: {
              available: true,
              status: 'available',
              url: '/api/dictionary/references/10/landmarks',
              pipeline_version: '0.1.0-provisional',
              artifact_status: 'ok',
              point_count: 50,
              frame_count: 90,
              normalized_shape: [12, 50, 2],
              has_skeleton: true,
            },
          },
          {
            id: 11,
            vocabulary_id: 1,
            practice_ready: true,
            availability_status: 'available',
            reason: null,
            video: {
              available: false,
              status: 'missing',
              url: null,
              mime_type: null,
              size_bytes: null,
              supports_range: false,
            },
            landmarks: {
              available: true,
              status: 'available',
              url: '/api/dictionary/references/11/landmarks',
              pipeline_version: '0.1.0-provisional',
              artifact_status: 'ok',
              point_count: 50,
              frame_count: 80,
              normalized_shape: [12, 50, 2],
              has_skeleton: true,
            },
          },
          {
            id: 12,
            vocabulary_id: 1,
            practice_ready: false,
            availability_status: 'missing_file',
            reason: 'Thiếu tệp Landmarks trên bộ nhớ cục bộ.',
            video: { available: false, status: 'missing', url: null },
            landmarks: { available: false, status: 'missing_file', url: null },
          },
        ],
      },
      {
        id: 2,
        term: 'xe_máy',
        canonical_class: 'xe_máy',
        in_scope: true,
        scope_status: 'in_scope',
        scope_reason: null,
        practice_ready: false,
        reference_count: 1,
        practice_ready_reference_count: 0,
        references: [
          {
            id: 20,
            vocabulary_id: 2,
            practice_ready: false,
            availability_status: 'missing',
            reason: 'Mẫu chưa có Landmarks.',
            video: { available: true, status: 'available', url: '/api/dictionary/references/20/video' },
            landmarks: { available: false, status: 'missing', url: null },
          },
        ],
      },
      {
        id: 3,
        term: 'tinh_cam',
        canonical_class: null,
        in_scope: false,
        scope_status: 'out_of_scope',
        scope_reason: 'Không khớp chính xác 15 lớp VieSign-SI447 (không bỏ dấu).',
        practice_ready: false,
        reference_count: 0,
        practice_ready_reference_count: 0,
        references: [],
      },
    ],
  });
}

function makeAsymmetricSkeletonArtifact({ clipId = null, rawFrameCount = 120, stepMs = 50, width = 640, height = 480 } = {}) {
  const skeleton = [];
  for (let i = 0; i < rawFrameCount; i += 1) {
    skeleton.push({
      frame_index: i,
      timestamp_ms: i * stepMs,
      points_px: [
        [100 + i, 120],
        [200 + i, 140],
        null, // Điểm null phải bị bỏ qua khi vẽ
        [320, 260],
      ],
      edges: [
        [0, 1],
        [1, 2],
        [0, 3],
      ],
    });
  }
  return {
    ...(clipId ? { clip_id: clipId } : {}),
    status: 'ok',
    pipeline_version: '0.1.0-provisional',
    point_order: ['pose.left_shoulder', 'pose.right_shoulder', 'left_hand.wrist', 'right_hand.pinky_tip'],
    video: { width, height, fps: 1000 / stepMs, duration_ms: (rawFrameCount - 1) * stepMs, frame_count: rawFrameCount },
    normalized: { shape: [12, 50, 2], spatial_frames: 12 },
    skeleton,
  };
}

function makeEvaluationResponse({
  clipId = VALID_CLIP_UUID,
  vocabularyId = 1,
  referenceId = 10,
  mode = 'real',
  recognitionOverrides = {},
  analysisOverrides = {},
  referenceVideoUrl = '/api/dictionary/references/10/video',
} = {}) {
  return {
    clip_id: clipId,
    persisted: false,
    target: {
      vocabulary_id: vocabularyId,
      term: 'tình_cảm',
      canonical_class: 'tình_cảm',
      display_label: 'tình cảm',
      reference_id: referenceId,
      dataset_partition: 'VieSign-SI447',
      in_scope: true,
    },
    recognition: {
      status: mode === 'mock' ? 'ok' : 'unavailable',
      mode,
      is_mock: mode === 'mock',
      adapter: mode === 'mock' ? 'mock-deterministic' : 'real-model-unconfigured',
      pipeline_version: '0.1.0-provisional',
      label: mode === 'mock' ? 'mock_07' : null,
      display_label: mode === 'mock' ? 'mock_07' : 'Chưa xác định',
      confidence: null,
      mock_score: mode === 'mock' ? 0.842 : null,
      score_is_synthetic: mode === 'mock',
      score_note: mode === 'mock' ? 'Synthetic deterministic score for testing only.' : null,
      matches_target: null,
      input_summary: null,
      reason: mode === 'mock' ? null : 'real_model_unavailable',
      notice:
        mode === 'mock'
          ? 'Kết quả giả lập Mock Mode, không phải nhận diện thật.'
          : 'Chưa có model phân loại từ vựng thật được bàn giao; không fallback Mock Mode.',
      ...recognitionOverrides,
    },
    analysis: {
      status: 'ok',
      clip_id: clipId,
      reference_id: referenceId,
      vocabulary_id: vocabularyId,
      vocabulary_term: 'tình_cảm',
      pipeline_version: '0.1.0-provisional',
      config_version: '0.1.0-provisional',
      provisional: true,
      calibration_status: 'uncalibrated_provisional',
      score_interpretation: 'Provisional relative similarity score (0-100).',
      overall_score: 84.5,
      overall_reason: null,
      user_normalized_shape: [12, 50, 2],
      reference_normalized_shape: [12, 50, 2],
      media: {
        user_landmarks_url: `/api/vision/clips/${clipId}/landmarks`,
        reference_landmarks_url: `/api/dictionary/references/${referenceId}/landmarks`,
        reference_video_url: referenceVideoUrl,
        user_has_skeleton: true,
        reference_has_skeleton: true,
      },
      criteria: {
        position: {
          name: 'position',
          method: 'euclidean_distance',
          status: 'ok',
          distance: 0.19,
          score: 76.25,
          unit: 'normalized_shoulder_width',
          coverage: 1.0,
          valid_observations: 12,
          total_observations: 12,
          weight: 0.35,
          distance_scale: 0.5,
          reason: null,
          details: {},
        },
        hand_shape: {
          name: 'hand_shape',
          method: 'joint_angle_analysis',
          status: 'ok',
          distance: 0.22,
          score: 81.0,
          unit: 'radians',
          coverage: 0.92,
          valid_observations: 11,
          total_observations: 12,
          weight: 0.3,
          distance_scale: 0.6,
          reason: null,
          details: {},
        },
        motion_direction: {
          name: 'motion_direction',
          method: 'motion_vector_cosine',
          status: 'ok',
          distance: 0.08,
          score: 92.5,
          unit: 'cosine_distance',
          coverage: 1.0,
          valid_observations: 11,
          total_observations: 11,
          weight: 0.2,
          distance_scale: 0.5,
          reason: null,
          details: {},
        },
        motion_amplitude: {
          name: 'motion_amplitude',
          method: 'landmark_displacement',
          status: 'ok',
          distance: 0.05,
          score: 95.0,
          unit: 'relative_displacement',
          coverage: 1.0,
          valid_observations: 12,
          total_observations: 12,
          weight: 0.15,
          distance_scale: 0.4,
          reason: null,
          details: {},
        },
      },
      alignment: {
        algorithm: 'sakoe_chiba_dtw',
        user_frame_count: 12,
        reference_frame_count: 12,
        user_valid_frame_count: 12,
        reference_valid_frame_count: 12,
        path_length: 3,
        strictly_advancing_segment_count: 2,
        effective_window_ratio: 0.25,
        total_cost: 0.5,
        normalized_cost: 0.16,
        cost_unit: 'normalized_shoulder_width',
        mean_pair_overlap: 1.0,
        path: [
          {
            user_frame_index: 0,
            reference_frame_index: 0,
            user_timestamp_ms: 100,
            reference_timestamp_ms: 150,
            cost: 0.1,
            raw_position_distance: 0.1,
            common_landmark_count: 46,
            union_landmark_count: 46,
            overlap_ratio: 1.0,
          },
          {
            user_frame_index: 4,
            reference_frame_index: 5,
            user_timestamp_ms: 2500, // Khớp raw frame #50 (step 50ms), KHÔNG phải raw frame #4!
            reference_timestamp_ms: 3000, // Khớp raw frame #60 (step 50ms), KHÔNG phải raw frame #5!
            cost: 0.39,
            raw_position_distance: 0.39,
            common_landmark_count: 46,
            union_landmark_count: 46,
            overlap_ratio: 1.0,
          },
          {
            user_frame_index: 11,
            reference_frame_index: 11,
            user_timestamp_ms: 5000,
            reference_timestamp_ms: 4800,
            cost: 0.15,
            raw_position_distance: 0.15,
            common_landmark_count: 46,
            union_landmark_count: 46,
            overlap_ratio: 1.0,
          },
        ],
      },
      group_deviations: [
        {
          group_name: 'right_hand',
          landmark_names: ['right_hand.pinky_tip'],
          landmark_indices: [3],
          status: 'ok',
          coverage: 1.0,
          position_distance: 0.35,
          position_score: 68.5,
          hand_shape_distance_rad: 0.21,
          hand_shape_score: 79.0,
          motion_direction_distance: 0.09,
          motion_direction_score: 91.0,
          motion_amplitude_distance: 0.05,
          motion_amplitude_score: 94.0,
          severity: 'high',
          peak_frame_pair: {
            user_frame_index: 4,
            reference_frame_index: 5,
            user_timestamp_ms: 2500,
            reference_timestamp_ms: 3000,
            position_distance: 0.39,
          },
          top_deviating_landmarks: [
            { name: 'right_hand.pinky_tip', point_index: 3, mean_distance: 0.42, max_distance: 0.51, coverage: 1.0 },
          ],
        },
      ],
      representative_frame_pairs: [
        {
          kind: 'peak_position_deviation',
          user_frame_index: 4,
          reference_frame_index: 5,
          user_timestamp_ms: 2500,
          reference_timestamp_ms: 3000,
          metric_name: 'position_distance',
          metric_value: 0.39,
          metric_unit: 'normalized_shoulder_width',
          affected_groups: ['right_hand'],
          affected_landmarks: [{ name: 'right_hand.pinky_tip', point_index: 3, distance: 0.51 }],
        },
      ],
      feedback: [
        {
          code: 'position_deviation',
          criterion: 'position',
          group: 'right_hand',
          severity: 'high',
          metric_name: 'position_distance',
          metric_value: 0.39,
          metric_unit: 'normalized_shoulder_width',
          message: 'Độ lệch vị trí lớn nhất tại bàn tay phải ở mốc 2500 ms.',
        },
      ],
      ...analysisOverrides,
    },
    visualization: {
      frame_index_space: 'normalized_sequence',
      video_sync_key: 'timestamp_ms',
      do_not_index_raw_skeleton_with_normalized_index: true,
      user_video_source: 'browser_local_blob',
      reference_video_supports_range: referenceVideoUrl !== null,
      user_normalized_frame_count: 12,
      reference_normalized_frame_count: 12,
      media: {
        user_landmarks_url: `/api/vision/clips/${clipId}/landmarks`,
        reference_landmarks_url: `/api/dictionary/references/${referenceId}/landmarks`,
        reference_video_url: referenceVideoUrl,
        user_has_skeleton: true,
        reference_has_skeleton: true,
      },
      guidance: 'Dùng user_timestamp_ms và reference_timestamp_ms để tua và khớp khung Skeleton gốc.',
    },
    interpretation: {
      similarity_is_not_sign_correctness: true,
      recognition_decoupled_from_similarity: true,
      pass_fail_threshold_configured: false,
      notice:
        'Điểm phân tích 0–100 chỉ phản ánh mức tương đồng tương đối với mẫu tham chiếu theo tham số provisional; không đặt ngưỡng đạt/trượt và không khẳng định đúng VSL.',
    },
  };
}

let createObjectUrlSpy;
let revokeObjectUrlSpy;
let objectUrlCounter = 0;

beforeEach(() => {
  objectUrlCounter = 0;
  createObjectUrlSpy = vi.fn(() => {
    objectUrlCounter += 1;
    return `blob:http://localhost:5173/practice-${objectUrlCounter}`;
  });
  revokeObjectUrlSpy = vi.fn();
  globalThis.URL.createObjectURL = createObjectUrlSpy;
  globalThis.URL.revokeObjectURL = revokeObjectUrlSpy;

  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({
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
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Practice utilities & URL/DTW guards (Phase 09)', () => {
  it('chặn URL ngoại lai, path traversal, query/hash và sai ID cho media đối chiếu', () => {
    expect(
      resolvePracticeClipLandmarksUrl(`/api/vision/clips/${VALID_CLIP_UUID}/landmarks`, VALID_CLIP_UUID, API_BASE)
    ).toBe(`${API_BASE}/api/vision/clips/${VALID_CLIP_UUID}/landmarks`);

    expect(() =>
      resolvePracticeClipLandmarksUrl('https://evil.example/api/vision/clips/x/landmarks', VALID_CLIP_UUID, API_BASE)
    ).toThrow();
    expect(() =>
      resolvePracticeClipLandmarksUrl(`/api/vision/clips/${VALID_CLIP_UUID}/landmarks?foo=1`, VALID_CLIP_UUID, API_BASE)
    ).toThrow();
    expect(() =>
      resolvePracticeClipLandmarksUrl(
        '/api/vision/clips/11111111-1111-4111-8111-111111111111/landmarks',
        VALID_CLIP_UUID,
        API_BASE
      )
    ).toThrow();

    const resolved = resolvePracticeMediaUrls(
      {
        user_landmarks_url: `/api/vision/clips/${VALID_CLIP_UUID}/landmarks`,
        reference_landmarks_url: '/api/dictionary/references/99/landmarks', // lệch referenceId=10
        reference_video_url: 'http://evil.local/video.mp4',
      },
      { clipId: VALID_CLIP_UUID, referenceId: 10, apiBaseUrl: API_BASE }
    );
    expect(resolved.userLandmarksUrl).toBe(`${API_BASE}/api/vision/clips/${VALID_CLIP_UUID}/landmarks`);
    expect(resolved.referenceLandmarksUrl).toBeNull();
    expect(resolved.referenceLandmarksError).toBeTruthy();
    expect(resolved.referenceVideoUrl).toBeNull();
    expect(resolved.referenceVideoError).toBeTruthy();
  });

  it('ánh xạ timestamp_ms thật sang raw skeleton (không dùng normalized index) và vẽ highlight bỏ điểm null', () => {
    const artifact = makeAsymmetricSkeletonArtifact({ rawFrameCount: 120, stepMs: 50 });
    // normalized index = 4 nhưng timestamp_ms = 2500 -> phải khớp raw index = 50 (2500 / 50), KHÔNG phải index 4!
    const matched = resolveRawSkeletonFrameByTimestamp(artifact.skeleton, 2500);
    expect(matched.index).toBe(50);
    expect(matched.frame.timestamp_ms).toBe(2500);

    const path = [
      { user_frame_index: 0, reference_frame_index: 0, user_timestamp_ms: 100, reference_timestamp_ms: 150 },
      { user_frame_index: 4, reference_frame_index: 5, user_timestamp_ms: 2500, reference_timestamp_ms: 3000 },
    ];
    expect(
      findAlignmentPathIndexForPair(path, {
        user_frame_index: 4,
        reference_frame_index: 5,
        user_timestamp_ms: 2500,
        reference_timestamp_ms: 3000,
      })
    ).toBe(1);

    const hlMap = buildDeviationHighlightMap({
      groupDeviations: [
        {
          group_name: 'right_hand',
          landmark_indices: [3],
          status: 'ok',
          severity: 'moderate',
          peak_frame_pair: { user_frame_index: 4, reference_frame_index: 5 },
          top_deviating_landmarks: [{ point_index: 3 }],
        },
      ],
      representativeFramePairs: [
        {
          user_frame_index: 4,
          reference_frame_index: 5,
          affected_groups: ['right_hand'],
          affected_landmarks: [{ point_index: 3 }],
        },
      ],
      selectedPair: path[1],
    });
    expect(hlMap.get(3)).toMatchObject({ severity: 'high', isPeakPoint: true });
    expect(hlMap.has(2)).toBe(false);

    // Kiểm tra drawSkeletonFrame bỏ điểm null (index 2) và chỉ tô điểm hợp lệ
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
    const stats = drawSkeletonFrame(mockCtx, matched.frame, {
      containerWidth: 640,
      containerHeight: 480,
      videoWidth: 640,
      videoHeight: 480,
      mirrorHorizontal: false,
      pointOrder: artifact.point_order,
      visible: true,
      highlightMap: hlMap,
    });
    expect(stats.validPointsCount).toBe(3); // 4 điểm trừ 1 điểm null
    expect(stats.drawnEdgesCount).toBe(2); // cạnh [1,2] bị bỏ do điểm 2 là null
    expect(stats.highlightedPointsCount).toBe(1);
  });

  it('phân giải lỗi chuẩn backend & FastAPI validation array và formatNullableScore không đổi null thành 0/100', () => {
    expect(formatNullableScore(null)).toBeNull();
    expect(formatNullableScore(undefined)).toBeNull();
    expect(formatNullableScore(87.36)).toBe('87.36');

    const errArray = parsePracticeApiError(
      { detail: [{ loc: ['body', 'mode'], msg: "Input should be 'real' or 'mock'" }] },
      422,
      'evaluate'
    );
    expect(errArray.code).toBe('validation_error');
    expect(errArray.message).toContain('body.mode');

    const errTimeout = parsePracticeApiError(
      { detail: { code: 'analysis_timeout', message: 'Timed out' } },
      408,
      'evaluate'
    );
    expect(errTimeout.code).toBe('analysis_timeout');
    expect(errTimeout.httpStatus).toBe(408);

    const oversized = validatePracticeVideoFile(
      { name: 'clip.mp4', type: 'video/mp4', size: 6 * 1024 * 1024 },
      { max_bytes: 5 * 1024 * 1024, supported_media_types: ['video/mp4', 'video/webm'] }
    );
    expect(oversized.valid).toBe(false);
    expect(oversized.message).toContain('5 MiB');
  });
});

describe('PracticePage UI Integration (Phase 09)', () => {
  it('TC01: hiển thị đúng runtime trống (0 từ/mẫu), tách biệt 15 lớp scope và khóa ghi/tải/đánh giá', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      status: 200,
      json: async () => makeBaseConfig(),
    });

    const user = userEvent.setup();
    render(<PracticePage apiBaseUrl={API_BASE} fetchImpl={fetchMock} />);

    await waitFor(() => {
      expect(screen.getByText(/Chưa có từ vựng hoặc mẫu tham chiếu trong Từ điển runtime/i)).toBeInTheDocument();
    });

    expect(screen.getByTestId('runtime-total-vocab')).toHaveTextContent('0');
    expect(screen.getByTestId('runtime-ready-refs')).toHaveTextContent('0');
    expect(screen.getByText(/Phạm vi mục tiêu: 15 lớp \(VieSign-SI447\)/i)).toBeInTheDocument();
    expect(screen.getByTestId('practice-input-locked')).toBeInTheDocument();

    // Có thể mở xem danh sách 15 lớp chỉ dạng siêu dữ liệu tham khảo
    await user.click(screen.getByRole('button', { name: /Xem 15 lớp mục tiêu/i }));
    expect(screen.getByText('tình cảm')).toBeInTheDocument();
    expect(screen.getByText('gọt bút chì')).toBeInTheDocument();
  });

  it('TC01: không xem lỗi mạng/503 là trạng thái trống và cho phép thử lại', async () => {
    let configCalls = 0;
    const fetchMock = vi.fn(async (url) => {
      if (url === `${API_BASE}/api/settings`) {
        return {
          status: 200,
          json: async () => ({
            recognition: { show_skeleton: true, mirror_preview: false },
            practice: { show_skeleton: true, mirror_preview: false },
            defaults: {
              recognition: { show_skeleton: true, mirror_preview: false },
              practice: { show_skeleton: true, mirror_preview: false },
            },
            persisted: false,
            updated_at: null,
            policies: {},
          }),
        };
      }
      configCalls += 1;
      if (configCalls === 1) {
        return {
          status: 503,
          json: async () => ({ detail: { code: 'database_unavailable', message: 'DB down' } }),
        };
      }
      return {
        status: 200,
        json: async () => makeBaseConfig(),
      };
    });

    const user = userEvent.setup();
    render(<PracticePage apiBaseUrl={API_BASE} fetchImpl={fetchMock} />);

    await waitFor(() => {
      expect(screen.getByText('Không thể tải cấu hình Luyện tập')).toBeInTheDocument();
    });
    expect(screen.queryByText(/Chưa có từ vựng hoặc mẫu tham chiếu/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Thử tải lại cấu hình/i }));
    await waitFor(() => {
      expect(screen.getByText(/Chưa có từ vựng hoặc mẫu tham chiếu trong Từ điển runtime/i)).toBeInTheDocument();
    });
  });

  it('TC02 + TC03 + TC04 + TC05: luồng đầy đủ tải MP4 -> Vision -> Evaluate (Real unavailable + DTW asymmetric timestamp + highlight + Object URL cleanup)', async () => {
    const refArtifact = makeAsymmetricSkeletonArtifact({ rawFrameCount: 120, stepMs: 50 });
    const userArtifact = makeAsymmetricSkeletonArtifact({ clipId: VALID_CLIP_UUID, rawFrameCount: 120, stepMs: 50 });
    const evalResp = makeEvaluationResponse({ mode: 'real' });

    const fetchMock = vi.fn(async (url, options = {}) => {
      if (url === `${API_BASE}/api/practice/config`) {
        return { status: 200, json: async () => makeReadyConfig() };
      }
      if (url === `${API_BASE}/api/dictionary/references/10/landmarks`) {
        return { status: 200, json: async () => refArtifact };
      }
      if (url.startsWith(`${API_BASE}/api/vision/clips?`)) {
        expect(options.method).toBe('POST');
        expect(url).toContain('mirrored=false');
        expect(url).toContain('filename=sample.mp4');
        expect(options.headers['Content-Type']).toBe('video/mp4');
        return {
          status: 201,
          json: async () => ({
            id: VALID_CLIP_UUID,
            status: 'ok',
            pipeline_version: '0.1.0-provisional',
            video: { width: 640, height: 480, fps: 20, duration_ms: 5950, frame_count: 120 },
            artifact_url: `/api/vision/clips/${VALID_CLIP_UUID}/landmarks`,
          }),
        };
      }
      if (url === `${API_BASE}/api/practice/evaluate`) {
        const body = JSON.parse(options.body);
        expect(body).toEqual({
          clip_id: VALID_CLIP_UUID,
          vocabulary_id: 1,
          reference_id: 10,
          mode: 'real',
        });
        return { status: 200, json: async () => evalResp };
      }
      if (url === `${API_BASE}/api/vision/clips/${VALID_CLIP_UUID}/landmarks`) {
        return { status: 200, json: async () => userArtifact };
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const user = userEvent.setup();
    const { unmount } = render(<PracticePage apiBaseUrl={API_BASE} fetchImpl={fetchMock} />);

    // Tự động chọn từ/mẫu đủ điều kiện (id=1, ref=10), vô hiệu hóa từ out_of_scope (tinh_cam) & mẫu thiếu file (ID 12)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /tình_cảm/i })).toHaveAttribute('aria-pressed', 'true');
    });
    expect(screen.getByRole('button', { name: /tinh_cam/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /xe_máy/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /ID 12/i })).toBeDisabled();

    // Camera KHÔNG tự bật; mirror mặc định OFF
    expect(screen.getByRole('button', { name: /Lật gương xem trước: Tắt/i })).toHaveAttribute(
      'aria-pressed',
      'false'
    );

    // Chuyển sang tải tệp MP4 và kiểm tra tôn trọng giới hạn 5 MiB từ config
    await user.click(screen.getByRole('tab', { name: /Tải tệp video MP4 \/ WebM/i }));
    const fileInput = document.getElementById('practice-video-file-input');

    const tooLargeFile = new File([new Uint8Array(16)], 'big.mp4', { type: 'video/mp4' });
    Object.defineProperty(tooLargeFile, 'size', { value: 6 * 1024 * 1024 });
    fireEvent.change(fileInput, { target: { files: [tooLargeFile] } });
    expect(screen.getByText(/vượt quá giới hạn 5 MiB/i)).toBeInTheDocument();

    const validFile = new File([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])], 'sample.mp4', {
      type: 'video/mp4',
    });
    fireEvent.change(fileInput, { target: { files: [validFile] } });
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);

    // Gọi xử lý & đánh giá với Real Mode mặc định
    await user.click(screen.getByRole('button', { name: /Xử lý & Đánh giá luyện tập/i }));

    await waitFor(() => {
      expect(screen.getByTestId('practice-results-panel')).toBeInTheDocument();
    });

    // TC03: Real unavailable hiển thị "Chưa xác định", KHÔNG fallback Mock, nhưng vẫn hiển thị analysis độc lập
    expect(screen.getByTestId('practice-recognition-section')).toHaveTextContent('Chưa xác định');
    expect(screen.getByTestId('practice-recognition-section')).toHaveTextContent('real_model_unavailable');
    expect(screen.getByTestId('practice-overall-score')).toHaveTextContent('84.50 / 100');
    expect(screen.getByTestId('criterion-score-position')).toHaveTextContent('76.25 / 100');
    expect(screen.getByTestId('criterion-score-hand_shape')).toHaveTextContent('81.00 / 100');
    expect(screen.getByTestId('criterion-score-motion_direction')).toHaveTextContent('92.50 / 100');
    expect(screen.getByTestId('criterion-score-motion_amplitude')).toHaveTextContent('95.00 / 100');

    // Không gọi /api/recognition hay /api/analysis/compare riêng
    const calledUrls = fetchMock.mock.calls.map(([u]) => u);
    expect(calledUrls.some((u) => u.includes('/api/recognition'))).toBe(false);
    expect(calledUrls.some((u) => u.includes('/api/analysis/compare'))).toBe(false);

    // TC05: Chuyển tới mốc lệch lớn nhất (timestamp 2500 ms ↔ 3000 ms -> Raw #51 và Raw #61, KHÔNG phải #5/#6)
    await waitFor(() => {
      expect(screen.getByTestId('dtw-controls-panel')).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /Mốc lệch vị trí lớn nhất/i }));
    await waitFor(() => {
      expect(screen.getByTestId('dtw-user-timestamp')).toHaveTextContent('2500 ms');
      expect(screen.getByTestId('dtw-user-timestamp')).toHaveTextContent('Raw #51/120');
      expect(screen.getByTestId('dtw-ref-timestamp')).toHaveTextContent('3000 ms');
      expect(screen.getByTestId('dtw-ref-timestamp')).toHaveTextContent('Raw #61/120');
    });

    // Rời trang phải revoke Object URL cục bộ
    unmount();
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:http://localhost:5173/practice-1');
  });

  it('TC02: clip insufficient_data dừng lại với hướng dẫn rõ vai/tay và KHÔNG gọi POST /api/practice/evaluate', async () => {
    const fetchMock = vi.fn(async (url) => {
      if (url === `${API_BASE}/api/practice/config`) {
        return { status: 200, json: async () => makeReadyConfig() };
      }
      if (url === `${API_BASE}/api/dictionary/references/10/landmarks`) {
        return { status: 200, json: async () => makeAsymmetricSkeletonArtifact() };
      }
      if (url.startsWith(`${API_BASE}/api/vision/clips?`)) {
        return {
          status: 201,
          json: async () => ({
            id: VALID_CLIP_UUID,
            status: 'insufficient_data',
            pipeline_version: '0.1.0-provisional',
            video: { width: 640, height: 480, fps: 20, duration_ms: 1000, frame_count: 20 },
            artifact_url: `/api/vision/clips/${VALID_CLIP_UUID}/landmarks`,
          }),
        };
      }
      if (url === `${API_BASE}/api/vision/clips/${VALID_CLIP_UUID}/landmarks`) {
        return { status: 200, json: async () => makeAsymmetricSkeletonArtifact({ clipId: VALID_CLIP_UUID, rawFrameCount: 20 }) };
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const user = userEvent.setup();
    render(<PracticePage apiBaseUrl={API_BASE} fetchImpl={fetchMock} />);

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /Tải tệp video MP4 \/ WebM/i })).toBeInTheDocument();
    });
    await user.click(screen.getByRole('tab', { name: /Tải tệp video MP4 \/ WebM/i }));
    const fileInput = document.getElementById('practice-video-file-input');
    fireEvent.change(fileInput, {
      target: { files: [new File([new Uint8Array(16)], 'blank.webm', { type: 'video/webm' })] },
    });

    await user.click(screen.getByRole('button', { name: /Xử lý & Đánh giá luyện tập/i }));

    await waitFor(() => {
      expect(screen.getByTestId('practice-clip-insufficient')).toBeInTheDocument();
    });
    expect(screen.getByText(/hai vai và hai bàn tay/i)).toBeInTheDocument();
    const calledUrls = fetchMock.mock.calls.map(([u]) => u);
    expect(calledUrls.some((u) => u.includes('/api/practice/evaluate'))).toBe(false);
  });

  it('TC03 + TC04 + TC05: Mock Mode tường minh + overall_score null (không đổi thành 0/100) + fallback Skeleton-only khi mẫu không có video', async () => {
    const refArtifact = makeAsymmetricSkeletonArtifact({ rawFrameCount: 80, stepMs: 50 });
    const userArtifact = makeAsymmetricSkeletonArtifact({ clipId: VALID_CLIP_UUID, rawFrameCount: 80, stepMs: 50 });
    const staticEvalResp = makeEvaluationResponse({
      referenceId: 11,
      mode: 'mock',
      referenceVideoUrl: null,
      analysisOverrides: {
        status: 'insufficient_data',
        overall_score: null,
        overall_reason: 'Động tác tĩnh nên thiếu hướng và biên độ chuyển động.',
        criteria: {
          position: { name: 'position', method: 'euclidean_distance', status: 'ok', score: 90.0, coverage: 1.0, valid_observations: 12, total_observations: 12 },
          hand_shape: { name: 'hand_shape', method: 'joint_angle_analysis', status: 'ok', score: 88.0, coverage: 1.0, valid_observations: 12, total_observations: 12 },
          motion_direction: {
            name: 'motion_direction',
            method: 'motion_vector_cosine',
            status: 'unavailable',
            score: null,
            coverage: 0.0,
            valid_observations: 0,
            total_observations: 11,
            reason: 'insufficient_motion_magnitude',
          },
          motion_amplitude: {
            name: 'motion_amplitude',
            method: 'landmark_displacement',
            status: 'unavailable',
            score: null,
            coverage: 0.0,
            valid_observations: 0,
            total_observations: 12,
            reason: 'static_reference_or_user',
          },
        },
      },
    });

    const fetchMock = vi.fn(async (url, options = {}) => {
      if (url === `${API_BASE}/api/practice/config`) {
        return { status: 200, json: async () => makeReadyConfig() };
      }
      if (url === `${API_BASE}/api/dictionary/references/10/landmarks` || url === `${API_BASE}/api/dictionary/references/11/landmarks`) {
        return { status: 200, json: async () => refArtifact };
      }
      if (url.startsWith(`${API_BASE}/api/vision/clips?`)) {
        return {
          status: 201,
          json: async () => ({
            id: VALID_CLIP_UUID,
            status: 'ok',
            pipeline_version: '0.1.0-provisional',
            video: { width: 640, height: 480, fps: 20, duration_ms: 3950, frame_count: 80 },
            artifact_url: `/api/vision/clips/${VALID_CLIP_UUID}/landmarks`,
          }),
        };
      }
      if (url === `${API_BASE}/api/practice/evaluate`) {
        const body = JSON.parse(options.body);
        expect(body.mode).toBe('mock');
        expect(body.reference_id).toBe(11);
        return { status: 200, json: async () => staticEvalResp };
      }
      if (url === `${API_BASE}/api/vision/clips/${VALID_CLIP_UUID}/landmarks`) {
        return { status: 200, json: async () => userArtifact };
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const user = userEvent.setup();
    render(<PracticePage apiBaseUrl={API_BASE} fetchImpl={fetchMock} />);

    // Chọn mẫu #2 (ID 11 — chỉ có Landmarks, không có video)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /ID 11/i })).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /ID 11/i }));

    await user.click(screen.getByRole('tab', { name: /Tải tệp video MP4 \/ WebM/i }));
    const fileInput = document.getElementById('practice-video-file-input');
    fireEvent.change(fileInput, {
      target: { files: [new File([new Uint8Array(16)], 'static.mp4', { type: 'video/mp4' })] },
    });

    // Chủ động chọn Mock Mode
    await user.click(screen.getByRole('radio', { name: /Mock Mode/i }));
    await user.click(screen.getByRole('button', { name: /Xử lý & Đánh giá luyện tập/i }));

    await waitFor(() => {
      expect(screen.getByTestId('practice-results-panel')).toBeInTheDocument();
    });

    // Mock hiển thị nhãn mock_07 + cảnh báo synthetic rõ ràng
    expect(screen.getByTestId('practice-recognition-label')).toHaveTextContent('mock_07');
    expect(screen.getByTestId('practice-recognition-mock-score')).toHaveTextContent('0.842');
    expect(screen.getByText(/Chế độ giả lập \(Mock Mode · Synthetic\)/i)).toBeInTheDocument();

    // Overall score null hiển thị "Không đủ dữ liệu", không chuyển thành 0/100; tiêu chí unavailable hiển thị "—"
    expect(screen.getByTestId('practice-overall-score')).toHaveTextContent('Không đủ dữ liệu');
    expect(screen.getByTestId('criterion-score-motion_direction')).toHaveTextContent('—');
    expect(screen.getByTestId('criterion-score-motion_amplitude')).toHaveTextContent('—');

    // Fallback Skeleton-only khi reference_video_url === null
    await waitFor(() => {
      expect(screen.getAllByText(/Chỉ Skeleton mẫu/i).length).toBeGreaterThan(0);
    });
    expect(screen.getByTestId('media-stage-badge')).toHaveTextContent(
      'Chỉ Skeleton mẫu (mẫu không có tệp video)'
    );
  });

  it('TC03: future real classifier trả ok khác từ mục tiêu (matches_target=false) vẫn giữ nguyên điểm tương đồng độc lập', async () => {
    const refArtifact = makeAsymmetricSkeletonArtifact({ rawFrameCount: 60, stepMs: 50 });
    const userArtifact = makeAsymmetricSkeletonArtifact({ clipId: VALID_CLIP_UUID, rawFrameCount: 60, stepMs: 50 });
    const futureRealResp = makeEvaluationResponse({
      mode: 'real',
      recognitionOverrides: {
        status: 'ok',
        mode: 'real',
        is_mock: false,
        adapter: 'viesign-real-v1',
        label: 'xe_máy',
        display_label: 'xe máy',
        confidence: 0.912,
        mock_score: null,
        score_is_synthetic: false,
        matches_target: false,
        reason: null,
        notice: 'Model thật dự đoán xe_máy.',
      },
    });

    const fetchMock = vi.fn(async (url) => {
      if (url === `${API_BASE}/api/practice/config`) {
        return { status: 200, json: async () => makeReadyConfig() };
      }
      if (url === `${API_BASE}/api/dictionary/references/10/landmarks`) {
        return { status: 200, json: async () => refArtifact };
      }
      if (url.startsWith(`${API_BASE}/api/vision/clips?`)) {
        return {
          status: 201,
          json: async () => ({
            id: VALID_CLIP_UUID,
            status: 'ok',
            pipeline_version: '0.1.0-provisional',
            video: { width: 640, height: 480, fps: 20, duration_ms: 2950, frame_count: 60 },
            artifact_url: `/api/vision/clips/${VALID_CLIP_UUID}/landmarks`,
          }),
        };
      }
      if (url === `${API_BASE}/api/practice/evaluate`) {
        return { status: 200, json: async () => futureRealResp };
      }
      if (url === `${API_BASE}/api/vision/clips/${VALID_CLIP_UUID}/landmarks`) {
        return { status: 200, json: async () => userArtifact };
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const user = userEvent.setup();
    render(<PracticePage apiBaseUrl={API_BASE} fetchImpl={fetchMock} />);

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /Tải tệp video MP4 \/ WebM/i })).toBeInTheDocument();
    });
    await user.click(screen.getByRole('tab', { name: /Tải tệp video MP4 \/ WebM/i }));
    fireEvent.change(document.getElementById('practice-video-file-input'), {
      target: { files: [new File([new Uint8Array(16)], 'clip.mp4', { type: 'video/mp4' })] },
    });
    await user.click(screen.getByRole('button', { name: /Xử lý & Đánh giá luyện tập/i }));

    await waitFor(() => {
      expect(screen.getByTestId('practice-recognition-label')).toHaveTextContent('xe_máy');
    });
    expect(screen.getByTestId('practice-recognition-confidence')).toHaveTextContent('91.2%');
    expect(screen.getByText(/Khác từ mục tiêu/i)).toBeInTheDocument();
    // Điểm tương đồng vẫn hiển thị độc lập đầy đủ
    expect(screen.getByTestId('practice-overall-score')).toHaveTextContent('84.50 / 100');
  });

  it('TC02 + TC03: xử lý lỗi 408 analysis_timeout khi đánh giá và cho phép thử gọi lại đánh giá tái sử dụng clip đã trích xuất', async () => {
    const refArtifact = makeAsymmetricSkeletonArtifact({ rawFrameCount: 60, stepMs: 50 });
    const userArtifact = makeAsymmetricSkeletonArtifact({ clipId: VALID_CLIP_UUID, rawFrameCount: 60, stepMs: 50 });
    let evalAttempts = 0;

    const fetchMock = vi.fn(async (url) => {
      if (url === `${API_BASE}/api/practice/config`) {
        return { status: 200, json: async () => makeReadyConfig() };
      }
      if (url === `${API_BASE}/api/dictionary/references/10/landmarks`) {
        return { status: 200, json: async () => refArtifact };
      }
      if (url.startsWith(`${API_BASE}/api/vision/clips?`)) {
        return {
          status: 201,
          json: async () => ({
            id: VALID_CLIP_UUID,
            status: 'ok',
            pipeline_version: '0.1.0-provisional',
            video: { width: 640, height: 480, fps: 20, duration_ms: 2950, frame_count: 60 },
            artifact_url: `/api/vision/clips/${VALID_CLIP_UUID}/landmarks`,
          }),
        };
      }
      if (url === `${API_BASE}/api/practice/evaluate`) {
        evalAttempts += 1;
        if (evalAttempts === 1) {
          return {
            status: 408,
            json: async () => ({ detail: { code: 'analysis_timeout', message: 'DTW timed out' } }),
          };
        }
        return { status: 200, json: async () => makeEvaluationResponse({ mode: 'real' }) };
      }
      if (url === `${API_BASE}/api/vision/clips/${VALID_CLIP_UUID}/landmarks`) {
        return { status: 200, json: async () => userArtifact };
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const user = userEvent.setup();
    render(<PracticePage apiBaseUrl={API_BASE} fetchImpl={fetchMock} />);

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /Tải tệp video MP4 \/ WebM/i })).toBeInTheDocument();
    });
    await user.click(screen.getByRole('tab', { name: /Tải tệp video MP4 \/ WebM/i }));
    fireEvent.change(document.getElementById('practice-video-file-input'), {
      target: { files: [new File([new Uint8Array(16)], 'clip.mp4', { type: 'video/mp4' })] },
    });
    await user.click(screen.getByRole('button', { name: /Xử lý & Đánh giá luyện tập/i }));

    await waitFor(() => {
      expect(screen.getByTestId('practice-eval-error')).toBeInTheDocument();
    });
    expect(screen.getByTestId('practice-eval-error')).toHaveTextContent('analysis_timeout');
    expect(screen.getByTestId('practice-eval-error')).toHaveTextContent('HTTP 408');

    await user.click(screen.getByRole('button', { name: /Thử gọi lại đánh giá/i }));
    await waitFor(() => {
      expect(screen.getByTestId('practice-results-panel')).toBeInTheDocument();
    });
    expect(evalAttempts).toBe(2);
  });

  it('TC03: khi đổi mẫu tham chiếu trong lúc đã có kết quả, reset kết quả cũ và revoke Object URL cũ', async () => {
    const refArtifact = makeAsymmetricSkeletonArtifact({ rawFrameCount: 60, stepMs: 50 });
    const userArtifact = makeAsymmetricSkeletonArtifact({ clipId: VALID_CLIP_UUID, rawFrameCount: 60, stepMs: 50 });

    const fetchMock = vi.fn(async (url) => {
      if (url === `${API_BASE}/api/practice/config`) {
        return { status: 200, json: async () => makeReadyConfig() };
      }
      if (url.includes('/api/dictionary/references/') && url.endsWith('/landmarks')) {
        return { status: 200, json: async () => refArtifact };
      }
      if (url.startsWith(`${API_BASE}/api/vision/clips?`)) {
        return {
          status: 201,
          json: async () => ({
            id: VALID_CLIP_UUID,
            status: 'ok',
            pipeline_version: '0.1.0-provisional',
            video: { width: 640, height: 480, fps: 20, duration_ms: 2950, frame_count: 60 },
            artifact_url: `/api/vision/clips/${VALID_CLIP_UUID}/landmarks`,
          }),
        };
      }
      if (url === `${API_BASE}/api/practice/evaluate`) {
        return { status: 200, json: async () => makeEvaluationResponse({ mode: 'real' }) };
      }
      if (url === `${API_BASE}/api/vision/clips/${VALID_CLIP_UUID}/landmarks`) {
        return { status: 200, json: async () => userArtifact };
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const user = userEvent.setup();
    render(<PracticePage apiBaseUrl={API_BASE} fetchImpl={fetchMock} />);

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /Tải tệp video MP4 \/ WebM/i })).toBeInTheDocument();
    });
    await user.click(screen.getByRole('tab', { name: /Tải tệp video MP4 \/ WebM/i }));
    fireEvent.change(document.getElementById('practice-video-file-input'), {
      target: { files: [new File([new Uint8Array(16)], 'clip.mp4', { type: 'video/mp4' })] },
    });
    await user.click(screen.getByRole('button', { name: /Xử lý & Đánh giá luyện tập/i }));

    await waitFor(() => {
      expect(screen.getByTestId('practice-results-panel')).toBeInTheDocument();
    });

    // Đổi sang mẫu #2 (ID 11) -> phải reset kết quả cũ và revoke Object URL cũ
    await user.click(screen.getByRole('button', { name: /ID 11/i }));
    expect(screen.queryByTestId('practice-results-panel')).not.toBeInTheDocument();
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:http://localhost:5173/practice-1');
  });
});
