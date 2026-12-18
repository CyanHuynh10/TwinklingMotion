from dataclasses import dataclass
from pathlib import Path
from time import monotonic

from ..database.sqlite import Database
from .config import SCORE_INTERPRETATION, AnalysisConfig
from .criteria import (
    MotionEvaluationResult,
    evaluate_motion_criteria,
    resolve_active_motion_indices,
)
from .dtw import DTWAlignmentResult, align_sequences_dtw
from .errors import AnalysisError
from .loader import (
    load_clip_sequence,
    load_reference_sequence,
    validate_sequence_compatibility,
)


@dataclass(frozen=True)
class MotionComparisonResult:
    """Kết quả đối chiếu hoàn chỉnh trả về cho tầng REST API (không lưu DB/lịch sử)."""

    clip_id: str
    reference_id: int
    vocabulary_id: int
    vocabulary_term: str
    pipeline_version: str
    config_version: str
    provisional: bool
    calibration_status: str
    score_interpretation: str
    user_has_skeleton: bool
    reference_has_skeleton: bool
    reference_has_video: bool
    user_normalized_shape: tuple[int, int, int]
    reference_normalized_shape: tuple[int, int, int]
    alignment: DTWAlignmentResult
    evaluation: MotionEvaluationResult


class MotionAnalysisService:
    """Dịch vụ đối chiếu chuyển động chỉ-đọc giữa artifact clip người dùng và mẫu từ điển."""

    def __init__(
        self,
        database: Database,
        storage_root: Path,
        config: AnalysisConfig | None = None,
    ) -> None:
        self._database = database
        self._storage_root = storage_root
        self._config = config or AnalysisConfig()

    @property
    def config(self) -> AnalysisConfig:
        return self._config

    def compare(self, clip_id: str, reference_id: int) -> MotionComparisonResult:
        deadline = monotonic() + self._config.max_analysis_seconds

        canonical_clip_id, clip_seq = load_clip_sequence(self._storage_root, clip_id, self._config)
        loaded_ref = load_reference_sequence(self._database, self._storage_root, reference_id, self._config)
        ref_seq = loaded_ref.sequence

        if monotonic() > deadline:
            raise AnalysisError(
                408,
                "analysis_timeout",
                "Motion analysis exceeded the maximum allowed execution time.",
            )

        validate_sequence_compatibility(clip_seq, ref_seq, self._config)

        active_indices = resolve_active_motion_indices(clip_seq.point_order)
        alignment = align_sequences_dtw(
            clip_seq.points,
            clip_seq.mask,
            clip_seq.timestamps_ms,
            ref_seq.points,
            ref_seq.mask,
            ref_seq.timestamps_ms,
            active_indices,
            self._config,
            deadline=deadline,
        )

        if monotonic() > deadline:
            raise AnalysisError(
                408,
                "analysis_timeout",
                "Motion analysis exceeded the maximum allowed execution time.",
            )

        evaluation = evaluate_motion_criteria(
            clip_seq.points,
            clip_seq.mask,
            ref_seq.points,
            ref_seq.mask,
            clip_seq.point_order,
            alignment,
            self._config,
        )

        return MotionComparisonResult(
            clip_id=canonical_clip_id,
            reference_id=loaded_ref.reference_id,
            vocabulary_id=loaded_ref.vocabulary_id,
            vocabulary_term=loaded_ref.vocabulary_term,
            pipeline_version=clip_seq.pipeline_version,
            config_version=self._config.config_version,
            provisional=self._config.provisional,
            calibration_status=self._config.calibration_status,
            score_interpretation=SCORE_INTERPRETATION,
            user_has_skeleton=clip_seq.has_skeleton,
            reference_has_skeleton=ref_seq.has_skeleton,
            reference_has_video=loaded_ref.has_video,
            user_normalized_shape=clip_seq.normalized_shape,
            reference_normalized_shape=ref_seq.normalized_shape,
            alignment=alignment,
            evaluation=evaluation,
        )
