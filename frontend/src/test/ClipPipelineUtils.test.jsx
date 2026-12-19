import { describe, expect, it, vi } from 'vitest';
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

describe('Preserved Clip Pipeline Utils (phục vụ Practice Phase 09)', () => {
  it('chuẩn hóa tên tệp thuần, Content-Type và chặn artifact_url ngoại lai', () => {
    expect(sanitizeFilename('C:\\Users\\demo\\sign.mp4')).toBe('sign.mp4');
    expect(sanitizeFilename('../secret.webm')).toBe('secret.webm');
    expect(sanitizeFilename('   ')).toBeNull();

    expect(resolveUploadContentType({ type: 'video/webm;codecs=vp8' })).toBe('video/webm');
    expect(resolveUploadContentType({ type: 'video/mp4' })).toBe('video/mp4');
    expect(resolveUploadContentType({ type: 'text/plain' })).toBe('application/octet-stream');
    expect(CLIP_LIMITS.maxBytes).toBe(32 * 1024 * 1024);

    expect(
      resolveArtifactUrl('/api/vision/clips/abc/landmarks', 'http://127.0.0.1:8000')
    ).toBe('http://127.0.0.1:8000/api/vision/clips/abc/landmarks');
    expect(() =>
      resolveArtifactUrl('https://evil.example/api/vision/clips/abc/landmarks', 'http://127.0.0.1:8000')
    ).toThrow();
  });

  it('tính toán khung video contain, đồng bộ timestamp và vẽ Skeleton clip bỏ qua điểm null', () => {
    const rect = computeVideoContentRect(600, 400, 480, 848);
    expect(rect).not.toBeNull();
    expect(rect.drawHeight).toBeCloseTo(400, 3);
    expect(rect.offsetX).toBeGreaterThan(0);

    const pNormal = projectSkeletonPoint([120, 200], 480, 848, rect, false);
    const pMirrored = projectSkeletonPoint([120, 200], 480, 848, rect, true);
    expect(pNormal).not.toBeNull();
    expect(pMirrored).not.toBeNull();
    expect(pNormal.x + pMirrored.x).toBeCloseTo(600, 3);
    expect(projectSkeletonPoint(null, 480, 848, rect, false)).toBeNull();

    const frames = [
      { timestamp_ms: 0, points_px: [[100, 100], [200, 200], null], edges: [[0, 1], [1, 2]] },
      { timestamp_ms: 500, points_px: [null, null, null], edges: [[0, 1]] },
    ];
    expect(findSkeletonFrameByTime(frames, 0.45).index).toBe(1);

    const ctx = {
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
    const stats = drawSkeletonFrame(ctx, frames[0], {
      containerWidth: 600,
      containerHeight: 400,
      videoWidth: 480,
      videoHeight: 848,
      mirrorHorizontal: false,
      visible: true,
    });
    expect(stats.validPointsCount).toBe(2);
    expect(stats.drawnEdgesCount).toBe(1);
  });
});
