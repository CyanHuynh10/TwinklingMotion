from pathlib import Path
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response
from starlette.concurrency import run_in_threadpool

from ..analysis.config import AnalysisConfig
from ..analysis.service import MotionAnalysisService
from ..database.sqlite import Database
from ..dictionary.service import DictionaryService
from ..history.errors import HistoryError
from ..history.service import HistoryService, SavedAttemptOutcome
from ..practice.constants import (
    PRACTICE_DATASET_PARTITION,
    PRACTICE_EXCLUDED_SCOPE,
    PRACTICE_SCOPE_MATCHING_RULE,
    TARGET_VOCABULARY_CLASSES,
    UNKNOWN_DISPLAY_LABEL,
    format_class_display_label,
)
from ..practice.errors import PracticeError
from ..practice.service import PracticeService
from ..recognition.adapter import RecognitionService
from ..recognition.config import RecognitionConfig
from ..schemas.practice import (
    PracticeConfigResponse,
    PracticeErrorResponse,
    PracticeEvaluateRequest,
    PracticeEvaluateResponse,
    PracticeHistoryPersistenceConfig,
    PracticeInterpretationMetadata,
    PracticeMirrorPolicy,
    PracticeRecognitionCapabilities,
    PracticeRecognitionResponse,
    PracticeReferenceOption,
    PracticeRuntimeCatalog,
    PracticeScopeClassItem,
    PracticeScopeMetadata,
    PracticeTargetResponse,
    PracticeVisionInputConfig,
    PracticeVisualizationMetadata,
    PracticeVocabularyOption,
)
from ..schemas.recognition import RecognitionInputSummary, RecognitionModeStatus
from ..vision.config import VisionConfig
from .analysis import serialize_analysis_config, serialize_motion_comparison
from .dictionary import serialize_reference_sample

VISUALIZATION_TIMELINE_GUIDANCE = (
    "Sử dụng user_timestamp_ms và reference_timestamp_ms từ alignment.path, "
    "representative_frame_pairs hoặc group_deviations[].peak_frame_pair để tua video và khớp "
    "khung Skeleton gốc theo timestamp gần nhất. Không dùng trực tiếp chỉ số frame normalized "
    "(user_frame_index/reference_frame_index) để truy cập mảng artifact.skeleton[] gốc."
)
INTERPRETATION_NOTICE = (
    "Điểm phân tích 0–100 chỉ phản ánh mức tương đồng tương đối với mẫu tham chiếu đã chọn "
    "theo tham số provisional; không đặt ngưỡng đạt/trượt, không khẳng định người dùng ký hiệu "
    "đúng VSL và tách độc lập với kết quả bộ phân loại từ vựng."
)
PRACTICE_HISTORY_NOTICE = (
    "Mặc định POST /api/practice/evaluate không lưu lịch sử để bảo toàn hợp đồng chỉ-đọc. "
    "Truyền save_attempt_id (UUID chuẩn) để lưu chủ động đúng 1 lượt kết quả do server tính "
    "(hỗ trợ idempotent retry, không lưu video thô người dùng)."
)


def _http_error(error: PracticeError | HistoryError) -> HTTPException:
    return HTTPException(
        error.status,
        detail={"code": error.code, "message": str(error)},
    )


def create_practice_router(
    database: Database,
    storage_root: Path,
    vision_config: VisionConfig | None = None,
    recognition_config: RecognitionConfig | None = None,
    analysis_config: AnalysisConfig | None = None,
    *,
    service: PracticeService | None = None,
    dictionary_service: DictionaryService | None = None,
    recognition_service: RecognitionService | None = None,
    analysis_service: MotionAnalysisService | None = None,
    history_service: HistoryService | None = None,
) -> APIRouter:
    router = APIRouter(prefix="/api/practice", tags=["practice"])
    practice_service = service or PracticeService(
        database,
        storage_root,
        vision_config=vision_config,
        recognition_config=recognition_config,
        analysis_config=analysis_config,
        dictionary_service=dictionary_service,
        recognition_service=recognition_service,
        analysis_service=analysis_service,
    )
    persistence_service = history_service or HistoryService(
        database,
        storage_root,
        practice_service=practice_service,
    )

    @router.get(
        "/config",
        response_model=PracticeConfigResponse,
        responses={
            503: {"model": PracticeErrorResponse},
        },
    )
    async def get_practice_config(response: Response) -> PracticeConfigResponse:
        response.headers["Cache-Control"] = "no-store"
        try:
            cfg_view = await run_in_threadpool(practice_service.get_config)
        except PracticeError as error:
            raise _http_error(error) from None

        raw_modes = cfg_view.recognition_service.mode_status()
        mode_map = {
            mode_name: RecognitionModeStatus(**info)
            for mode_name, info in raw_modes.items()
        }
        real_available = bool(mode_map["real"].available)
        mock_available = bool(mode_map["mock"].available)

        recognition_notice = (
            "Model phân loại từ vựng thật đã sẵn sàng."
            if real_available
            else (
                "Chưa có model phân loại từ vựng thật được bàn giao; Real Mode sẽ trả "
                "unavailable / Chưa xác định và không fallback sang Mock Mode. Đối chiếu "
                "tương đồng chuyển động vẫn chạy độc lập nếu clip và mẫu hợp lệ."
            )
        )

        vocab_options: list[PracticeVocabularyOption] = []
        for item in cfg_view.runtime.vocabulary:
            ref_options: list[PracticeReferenceOption] = []
            for ref in item.references:
                detail = serialize_reference_sample(ref.sample)
                ref_options.append(
                    PracticeReferenceOption(
                        id=detail.id,
                        vocabulary_id=detail.vocabulary_id,
                        practice_ready=ref.practice_ready,
                        availability_status=ref.availability_status,
                        reason=ref.reason,
                        video=detail.video,
                        landmarks=detail.landmarks,
                    )
                )
            vocab_options.append(
                PracticeVocabularyOption(
                    id=item.id,
                    term=item.term,
                    canonical_class=item.canonical_class,
                    in_scope=item.in_scope,
                    scope_status=item.scope_status,
                    scope_reason=item.scope_reason,
                    practice_ready=item.practice_ready,
                    reference_count=item.reference_count,
                    practice_ready_reference_count=item.practice_ready_reference_count,
                    references=ref_options,
                )
            )

        return PracticeConfigResponse(
            history_persistence=PracticeHistoryPersistenceConfig(notice=PRACTICE_HISTORY_NOTICE),
            unknown_display_label=UNKNOWN_DISPLAY_LABEL,
            scope=PracticeScopeMetadata(
                dataset_partition=PRACTICE_DATASET_PARTITION,
                target_class_count=len(TARGET_VOCABULARY_CLASSES),
                target_classes=[
                    PracticeScopeClassItem(
                        canonical_class=class_name,
                        display_label=format_class_display_label(class_name),
                    )
                    for class_name in TARGET_VOCABULARY_CLASSES
                ],
                matching_rule=PRACTICE_SCOPE_MATCHING_RULE,
                excluded_scope=list(PRACTICE_EXCLUDED_SCOPE),
            ),
            vision=PracticeVisionInputConfig(
                clip_upload_url="/api/vision/clips",
                clip_landmarks_url_template="/api/vision/clips/{clip_id}/landmarks",
                supported_media_types=["video/mp4", "video/webm"],
                max_bytes=cfg_view.vision_config.max_bytes,
                max_duration_seconds=cfg_view.vision_config.max_duration_seconds,
                max_frames=cfg_view.vision_config.max_frames,
                mirror_policy=PracticeMirrorPolicy(
                    default_input_mirrored=False,
                    backend_flips_input=False,
                    guidance=(
                        "Gửi pixel gốc chưa lật ngang với mirrored=false. Chỉ đặt mirrored=true "
                        "nếu pixel clip đã bị lật ngang trước khi gửi. Lật gương xem trước chỉ áp "
                        "dụng hiển thị trên UI."
                    ),
                ),
            ),
            recognition=PracticeRecognitionCapabilities(
                default_mode=cfg_view.recognition_service.config.default_mode,
                real_model_available=real_available,
                mock_mode_available=mock_available,
                supported_pipeline_versions=list(
                    cfg_view.recognition_service.config.supported_pipeline_versions
                ),
                modes=mode_map,
                notice=recognition_notice,
            ),
            analysis=serialize_analysis_config(cfg_view.analysis_config),
            runtime=PracticeRuntimeCatalog(
                status=cfg_view.runtime.status,
                has_dictionary_data=cfg_view.runtime.has_dictionary_data,
                total_dictionary_vocabulary=cfg_view.runtime.total_dictionary_vocabulary,
                in_scope_vocabulary_count=cfg_view.runtime.in_scope_vocabulary_count,
                out_of_scope_vocabulary_count=cfg_view.runtime.out_of_scope_vocabulary_count,
                practice_ready_vocabulary_count=cfg_view.runtime.practice_ready_vocabulary_count,
                practice_ready_reference_count=cfg_view.runtime.practice_ready_reference_count,
                notice=cfg_view.runtime.notice,
                vocabulary=vocab_options,
            ),
        )

    @router.post(
        "/evaluate",
        response_model=PracticeEvaluateResponse,
        responses={
            404: {"model": PracticeErrorResponse},
            408: {"model": PracticeErrorResponse},
            409: {"model": PracticeErrorResponse},
            422: {"model": PracticeErrorResponse},
            503: {"model": PracticeErrorResponse},
        },
    )
    async def evaluate_practice(
        payload: PracticeEvaluateRequest,
        response: Response,
    ) -> PracticeEvaluateResponse:
        response.headers["Cache-Control"] = "no-store"
        try:
            result = await run_in_threadpool(
                practice_service.evaluate,
                clip_id=str(payload.clip_id),
                vocabulary_id=int(payload.vocabulary_id),
                reference_id=int(payload.reference_id),
                mode=payload.mode,
            )
        except PracticeError as error:
            raise _http_error(error) from None

        analysis_response = serialize_motion_comparison(result.analysis)
        rec = result.recognition
        input_summary = (
            RecognitionInputSummary(
                normalized_shape=list(rec.normalized_shape),
                raw_frame_count=rec.raw_frame_count,
                valid_hand_frames=rec.valid_hand_frames,
            )
            if (
                rec.normalized_shape is not None
                and rec.raw_frame_count is not None
                and rec.valid_hand_frames is not None
            )
            else None
        )
        recognition_response = PracticeRecognitionResponse(
            status=rec.status,
            mode=rec.mode,
            is_mock=rec.is_mock,
            adapter=rec.adapter,
            pipeline_version=rec.pipeline_version,
            label=rec.label,
            display_label=rec.display_label,
            confidence=rec.confidence,
            mock_score=rec.mock_score,
            score_is_synthetic=rec.score_is_synthetic,
            score_note=rec.score_note,
            matches_target=rec.matches_target,
            input_summary=input_summary,
            reason=rec.reason,
            notice=rec.notice,
        )
        visualization_meta = PracticeVisualizationMetadata(
            reference_video_supports_range=analysis_response.media.reference_video_url is not None,
            user_normalized_frame_count=result.analysis.user_normalized_shape[0],
            reference_normalized_frame_count=result.analysis.reference_normalized_shape[0],
            media=analysis_response.media,
            guidance=VISUALIZATION_TIMELINE_GUIDANCE,
        )
        interpretation_meta = PracticeInterpretationMetadata(
            notice=INTERPRETATION_NOTICE,
        )

        save_outcome: SavedAttemptOutcome | None = None
        if payload.save_attempt_id is not None:
            try:
                save_outcome = await run_in_threadpool(
                    persistence_service.save_practice_attempt,
                    request_id=str(payload.save_attempt_id),
                    evaluation=result,
                    recognition_payload=recognition_response.model_dump(mode="json"),
                    analysis_payload=analysis_response.model_dump(mode="json"),
                    visualization_payload=visualization_meta.model_dump(mode="json"),
                    interpretation_payload=interpretation_meta.model_dump(mode="json"),
                )
            except HistoryError as error:
                raise _http_error(error) from None

        return PracticeEvaluateResponse(
            clip_id=UUID(result.clip_id),
            persisted=save_outcome.persisted if save_outcome is not None else False,
            attempt_id=save_outcome.attempt_id if save_outcome is not None else None,
            save_status=save_outcome.save_status if save_outcome is not None else "not_requested",
            saved_at=save_outcome.saved_at if save_outcome is not None else None,
            target=PracticeTargetResponse(
                vocabulary_id=result.target.vocabulary_id,
                term=result.target.term,
                canonical_class=result.target.canonical_class,
                display_label=result.target.display_label,
                reference_id=result.target.reference_id,
                dataset_partition=result.target.dataset_partition,
                in_scope=result.target.in_scope,
            ),
            recognition=recognition_response,
            analysis=analysis_response,
            visualization=visualization_meta,
            interpretation=interpretation_meta,
        )

    return router
