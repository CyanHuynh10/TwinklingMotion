from pathlib import Path
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response
from starlette.concurrency import run_in_threadpool

from ..analysis.config import SCORE_INTERPRETATION, AnalysisConfig
from ..analysis.errors import AnalysisError
from ..analysis.service import MotionAnalysisService
from ..database.sqlite import Database
from ..schemas.analysis import (
    AnalysisAlignmentResponse,
    AnalysisCompareRequest,
    AnalysisCompareResponse,
    AnalysisConfigResponse,
    AnalysisCriterionResponse,
    AnalysisErrorResponse,
    AnalysisFeedbackItemResponse,
    AnalysisFrameLandmarkErrorResponse,
    AnalysisGroupDeviationResponse,
    AnalysisLandmarkDeviationResponse,
    AnalysisLimitsSchema,
    AnalysisMediaUrlsResponse,
    AnalysisPathPointResponse,
    AnalysisPeakFramePairResponse,
    AnalysisRepresentativeFramePairResponse,
)


def _http_error(error: AnalysisError) -> HTTPException:
    return HTTPException(error.status, detail={"code": error.code, "message": str(error)})


def create_analysis_router(
    database: Database,
    storage_root: Path,
    config: AnalysisConfig | None = None,
    service: MotionAnalysisService | None = None,
) -> APIRouter:
    router = APIRouter(prefix="/api/analysis", tags=["analysis"])
    analysis_service = service or MotionAnalysisService(database, storage_root, config)

    @router.get(
        "/config",
        response_model=AnalysisConfigResponse,
    )
    def get_analysis_config(response: Response) -> AnalysisConfigResponse:
        response.headers["Cache-Control"] = "no-store"
        cfg = analysis_service.config
        return AnalysisConfigResponse(
            config_version=cfg.config_version,
            provisional=cfg.provisional,
            calibration_status=cfg.calibration_status,
            score_mapping_formula="score = 100 * exp(-distance / distance_scale)",
            score_interpretation=SCORE_INTERPRETATION,
            supported_pipeline_versions=list(cfg.supported_pipeline_versions),
            weights=cfg.weights,
            distance_scales=cfg.distance_scales,
            limits=AnalysisLimitsSchema(
                max_frames_per_sequence=cfg.max_frames_per_sequence,
                max_dtw_cells=cfg.max_dtw_cells,
                max_point_count=cfg.max_point_count,
                max_analysis_seconds=cfg.max_analysis_seconds,
                dtw_window_ratio=cfg.dtw_window_ratio,
                min_valid_frames=cfg.min_valid_frames,
                min_valid_frame_ratio=cfg.min_valid_frame_ratio,
                min_common_landmarks_per_pair=cfg.min_common_landmarks_per_pair,
                min_pair_landmark_overlap=cfg.min_pair_landmark_overlap,
                min_criterion_coverage=cfg.min_criterion_coverage,
            ),
        )

    @router.post(
        "/compare",
        response_model=AnalysisCompareResponse,
        responses={
            404: {"model": AnalysisErrorResponse},
            408: {"model": AnalysisErrorResponse},
            422: {"model": AnalysisErrorResponse},
            503: {"model": AnalysisErrorResponse},
        },
    )
    async def compare_motion(
        payload: AnalysisCompareRequest,
        response: Response,
    ) -> AnalysisCompareResponse:
        response.headers["Cache-Control"] = "no-store"
        try:
            result = await run_in_threadpool(
                analysis_service.compare,
                str(payload.clip_id),
                int(payload.reference_id),
            )
        except AnalysisError as error:
            raise _http_error(error) from None

        alignment = result.alignment
        evaluation = result.evaluation

        return AnalysisCompareResponse(
            status=evaluation.status,
            clip_id=UUID(result.clip_id),
            reference_id=result.reference_id,
            vocabulary_id=result.vocabulary_id,
            vocabulary_term=result.vocabulary_term,
            pipeline_version=result.pipeline_version,
            config_version=result.config_version,
            provisional=result.provisional,
            calibration_status=result.calibration_status,
            score_interpretation=result.score_interpretation,
            overall_score=evaluation.overall_score,
            overall_reason=evaluation.overall_reason,
            user_normalized_shape=list(result.user_normalized_shape),
            reference_normalized_shape=list(result.reference_normalized_shape),
            media=AnalysisMediaUrlsResponse(
                user_landmarks_url=f"/api/vision/clips/{result.clip_id}/landmarks",
                reference_landmarks_url=f"/api/dictionary/references/{result.reference_id}/landmarks",
                reference_video_url=(
                    f"/api/dictionary/references/{result.reference_id}/video"
                    if result.reference_has_video
                    else None
                ),
                user_has_skeleton=result.user_has_skeleton,
                reference_has_skeleton=result.reference_has_skeleton,
            ),
            criteria={
                name: AnalysisCriterionResponse(
                    name=crit.name,
                    method=crit.method,
                    status=crit.status,
                    distance=crit.distance,
                    score=crit.score,
                    unit=crit.unit,
                    coverage=crit.coverage,
                    valid_observations=crit.valid_observations,
                    total_observations=crit.total_observations,
                    weight=crit.weight,
                    distance_scale=crit.distance_scale,
                    reason=crit.reason,
                    details=dict(crit.details),
                )
                for name, crit in evaluation.criteria.items()
            },
            alignment=AnalysisAlignmentResponse(
                algorithm=alignment.algorithm,
                user_frame_count=alignment.user_frame_count,
                reference_frame_count=alignment.reference_frame_count,
                user_valid_frame_count=alignment.user_valid_frame_count,
                reference_valid_frame_count=alignment.reference_valid_frame_count,
                path_length=len(alignment.path),
                strictly_advancing_segment_count=len(alignment.advancing_segments),
                effective_window_ratio=round(alignment.effective_window_ratio, 4),
                total_cost=round(alignment.total_cost, 6),
                normalized_cost=round(alignment.normalized_cost, 6),
                cost_unit="normalized_shoulder_width",
                mean_pair_overlap=round(alignment.mean_pair_overlap, 4),
                path=[
                    AnalysisPathPointResponse(
                        user_frame_index=item.user_frame_index,
                        reference_frame_index=item.reference_frame_index,
                        user_timestamp_ms=round(item.user_timestamp_ms, 3),
                        reference_timestamp_ms=round(item.reference_timestamp_ms, 3),
                        cost=round(item.cost, 6),
                        raw_position_distance=round(item.raw_position_distance, 6),
                        common_landmark_count=item.common_landmark_count,
                        union_landmark_count=item.union_landmark_count,
                        overlap_ratio=round(item.overlap_ratio, 4),
                    )
                    for item in alignment.path
                ],
            ),
            group_deviations=[
                AnalysisGroupDeviationResponse(
                    group_name=group.group_name,
                    landmark_names=list(group.landmark_names),
                    landmark_indices=list(group.landmark_indices),
                    status=group.status,
                    coverage=group.coverage,
                    position_distance=group.position_distance,
                    position_score=group.position_score,
                    hand_shape_distance_rad=group.hand_shape_distance_rad,
                    hand_shape_score=group.hand_shape_score,
                    motion_direction_distance=group.motion_direction_distance,
                    motion_direction_score=group.motion_direction_score,
                    motion_amplitude_distance=group.motion_amplitude_distance,
                    motion_amplitude_score=group.motion_amplitude_score,
                    severity=group.severity,
                    peak_frame_pair=(
                        AnalysisPeakFramePairResponse(
                            user_frame_index=group.peak_frame_pair.user_frame_index,
                            reference_frame_index=group.peak_frame_pair.reference_frame_index,
                            user_timestamp_ms=round(group.peak_frame_pair.user_timestamp_ms, 3),
                            reference_timestamp_ms=round(group.peak_frame_pair.reference_timestamp_ms, 3),
                            position_distance=group.peak_frame_pair.position_distance,
                        )
                        if group.peak_frame_pair is not None
                        else None
                    ),
                    top_deviating_landmarks=[
                        AnalysisLandmarkDeviationResponse(
                            name=lm.name,
                            point_index=lm.point_index,
                            mean_distance=lm.mean_distance,
                            max_distance=lm.max_distance,
                            coverage=lm.coverage,
                        )
                        for lm in group.top_deviating_landmarks
                    ],
                )
                for group in evaluation.group_deviations
            ],
            representative_frame_pairs=[
                AnalysisRepresentativeFramePairResponse(
                    kind=pair.kind,
                    user_frame_index=pair.user_frame_index,
                    reference_frame_index=pair.reference_frame_index,
                    user_timestamp_ms=round(pair.user_timestamp_ms, 3),
                    reference_timestamp_ms=round(pair.reference_timestamp_ms, 3),
                    metric_name=pair.metric_name,
                    metric_value=pair.metric_value,
                    metric_unit=pair.metric_unit,
                    affected_groups=list(pair.affected_groups),
                    affected_landmarks=[
                        AnalysisFrameLandmarkErrorResponse(
                            name=err.name,
                            point_index=err.point_index,
                            distance=err.distance,
                        )
                        for err in pair.affected_landmarks
                    ],
                )
                for pair in evaluation.representative_frame_pairs
            ],
            feedback=[
                AnalysisFeedbackItemResponse(
                    code=fb.code,
                    criterion=fb.criterion,
                    group=fb.group,
                    severity=fb.severity,
                    metric_name=fb.metric_name,
                    metric_value=fb.metric_value,
                    metric_unit=fb.metric_unit,
                    message=fb.message,
                )
                for fb in evaluation.feedback
            ],
        )

    return router
