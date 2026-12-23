from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from ..analysis.config import AnalysisConfig
from ..analysis.errors import AnalysisError
from ..analysis.service import MotionAnalysisService, MotionComparisonResult
from ..database.sqlite import Database
from ..dictionary.errors import DictionaryError
from ..dictionary.service import (
    MAX_LIST_LIMIT,
    DictionaryService,
    ReferenceSampleView,
    VocabularyDetailView,
)
from ..recognition.adapter import RecognitionResult, RecognitionService
from ..recognition.config import RecognitionConfig, RecognitionMode
from ..recognition.errors import RecognitionError
from ..vision.config import VisionConfig
from .constants import (
    PRACTICE_DATASET_PARTITION,
    TARGET_VOCABULARY_CLASSES,
    UNKNOWN_DISPLAY_LABEL,
    format_class_display_label,
    resolve_target_vocabulary_class,
)
from .errors import PracticeError

ReferencePracticeAvailability = Literal[
    "available",
    "missing",
    "missing_file",
    "invalid_reference",
    "incompatible",
    "insufficient_data",
    "out_of_scope",
    "unavailable",
]

PracticeRuntimeStatus = Literal[
    "empty",
    "ready",
    "partial",
    "no_eligible_references",
]

PracticeRecognitionStatus = Literal["ok", "unavailable", "rejected"]

REAL_UNAVAILABLE_PRACTICE_NOTICE = (
    "Chưa có model phân loại từ vựng thật được bàn giao từ luồng ML; hệ thống không fallback sang "
    "Mock Mode và giữ kết quả nhận diện là Chưa xác định. Phần đối chiếu bên dưới chỉ phản ánh "
    "mức tương đồng với mẫu tham chiếu được chọn và không khẳng định bạn đã ký hiệu đúng từ mục tiêu."
)
MOCK_PRACTICE_NOTICE = (
    "Chế độ giả lập (Mock Mode) đang được chọn tường minh: nhãn mock_XX và mock_score là dữ liệu "
    "giả lập chỉ phục vụ kiểm thử luồng, không phải dự đoán từ vựng VSL thật và không dùng để "
    "kết luận đúng/sai."
)
DECOUPLED_REAL_NOTICE = (
    "Kết quả phân loại từ vựng và điểm tương đồng chuyển động được tách độc lập; điểm tương đồng "
    "chỉ phản ánh mức khớp tương đối với mẫu tham chiếu đã chọn, không tự đổi nhãn hoặc áp ngưỡng đạt/trượt."
)
EMPTY_RUNTIME_NOTICE = (
    "Từ điển runtime hiện trống (0 từ vựng, 0 mẫu tham chiếu). Danh mục 15 lớp VieSign-SI447 "
    "chỉ là phạm vi mục tiêu nghiệp vụ, không phải dữ liệu mẫu sẵn dùng."
)


@dataclass(frozen=True)
class PracticeReferenceOptionView:
    """Thông tin mức sẵn sàng cho Practice của một mẫu tham chiếu thật trong Từ điển."""

    sample: ReferenceSampleView
    practice_ready: bool
    availability_status: ReferencePracticeAvailability
    reason: str | None


@dataclass(frozen=True)
class PracticeVocabularyOptionView:
    """Một mục từ vựng thật từ Từ điển kèm trạng thái thuộc phạm vi 15 lớp và danh sách mẫu."""

    id: int
    term: str
    canonical_class: str | None
    in_scope: bool
    scope_status: Literal["in_scope", "out_of_scope"]
    scope_reason: str | None
    practice_ready: bool
    reference_count: int
    practice_ready_reference_count: int
    references: tuple[PracticeReferenceOptionView, ...]


@dataclass(frozen=True)
class PracticeRuntimeCatalogView:
    """Tổng quan dữ liệu từ điển runtime hiện có phục vụ cấu hình Practice."""

    status: PracticeRuntimeStatus
    has_dictionary_data: bool
    total_dictionary_vocabulary: int
    in_scope_vocabulary_count: int
    out_of_scope_vocabulary_count: int
    practice_ready_vocabulary_count: int
    practice_ready_reference_count: int
    notice: str
    vocabulary: tuple[PracticeVocabularyOptionView, ...]


@dataclass(frozen=True)
class PracticeConfigView:
    """Ảnh chụp cấu hình Practice kết hợp từ Vision, Dictionary, Recognition và Motion Analysis."""

    vision_config: VisionConfig
    recognition_service: RecognitionService
    analysis_config: AnalysisConfig
    runtime: PracticeRuntimeCatalogView


@dataclass(frozen=True)
class PracticeRecognitionView:
    """Kết quả nhận diện từ vựng tách biệt khỏi điểm tương đồng chuyển động."""

    status: PracticeRecognitionStatus
    mode: RecognitionMode
    is_mock: bool
    adapter: str
    pipeline_version: str | None
    label: str | None
    display_label: str
    confidence: float | None
    mock_score: float | None
    score_is_synthetic: bool
    score_note: str | None
    matches_target: bool | None
    normalized_shape: tuple[int, int, int] | None
    raw_frame_count: int | None
    valid_hand_frames: int | None
    reason: str | None
    notice: str


@dataclass(frozen=True)
class PracticeTargetView:
    """Thông tin từ vựng mục tiêu và mẫu tham chiếu đã xác thực."""

    vocabulary_id: int
    term: str
    canonical_class: str
    display_label: str
    reference_id: int
    dataset_partition: str
    in_scope: bool


@dataclass(frozen=True)
class PracticeEvaluationView:
    """Kết quả điều phối một lượt luyện tập (chỉ-đọc, không lưu attempts/history)."""

    clip_id: str
    target: PracticeTargetView
    recognition: PracticeRecognitionView
    analysis: MotionComparisonResult


class PracticeService:
    """Dịch vụ điều phối mỏng cho Practice Phase 09, tái sử dụng trực tiếp Dictionary, Recognition và Analysis."""

    def __init__(
        self,
        database: Database,
        storage_root: Path,
        *,
        vision_config: VisionConfig | None = None,
        recognition_config: RecognitionConfig | None = None,
        analysis_config: AnalysisConfig | None = None,
        dictionary_service: DictionaryService | None = None,
        recognition_service: RecognitionService | None = None,
        analysis_service: MotionAnalysisService | None = None,
    ) -> None:
        self._database = database
        self._storage_root = storage_root
        self._vision_config = vision_config or VisionConfig()
        self._dictionary = dictionary_service or DictionaryService(database, storage_root)
        self._recognition = recognition_service or RecognitionService(
            storage_root,
            recognition_config or RecognitionConfig(),
        )
        self._analysis = analysis_service or MotionAnalysisService(
            database,
            storage_root,
            analysis_config or AnalysisConfig(),
        )

    @property
    def vision_config(self) -> VisionConfig:
        return self._vision_config

    @property
    def recognition_service(self) -> RecognitionService:
        return self._recognition

    @property
    def analysis_service(self) -> MotionAnalysisService:
        return self._analysis

    def _assess_reference_readiness(
        self,
        sample: ReferenceSampleView,
        *,
        in_scope: bool,
    ) -> tuple[bool, ReferencePracticeAvailability, str | None, int | None, str | None]:
        """Đánh giá mức sẵn sàng đối chiếu của một mẫu tham chiếu theo hợp đồng Analysis hiện hành."""
        if not in_scope:
            return (
                False,
                "out_of_scope",
                "Từ vựng chứa mẫu này nằm ngoài 15 lớp VieSign-SI447 đã chốt cho Practice.",
                422,
                "vocabulary_out_of_scope",
            )

        lm = sample.landmarks
        if not lm.available:
            error_map: dict[str, tuple[int, str]] = {
                "missing": (404, "reference_landmarks_not_configured"),
                "missing_file": (404, "reference_landmarks_file_missing"),
                "invalid_reference": (422, "invalid_reference_path"),
                "incompatible": (422, "invalid_reference_artifact"),
                "unavailable": (503, "storage_unavailable"),
            }
            http_status, error_code = error_map.get(lm.status, (503, "storage_unavailable"))
            return (
                False,
                lm.status,
                lm.reason or "Reference landmarks artifact is unavailable.",
                http_status,
                error_code,
            )

        if lm.artifact_status != "ok":
            return (
                False,
                "insufficient_data",
                "Reference sample artifact status is 'insufficient_data' and cannot be compared.",
                422,
                "reference_insufficient_data",
            )

        cfg = self._analysis.config
        if (
            cfg.supported_pipeline_versions
            and lm.pipeline_version not in cfg.supported_pipeline_versions
        ):
            return (
                False,
                "incompatible",
                f"Unsupported reference pipeline_version '{lm.pipeline_version}' for motion analysis.",
                422,
                "incompatible_pipeline_version",
            )

        shape = lm.normalized_shape
        if shape is None or len(shape) != 3:
            return (
                False,
                "incompatible",
                "Reference landmarks artifact is missing a valid normalized_shape.",
                422,
                "invalid_reference_artifact",
            )

        time_steps, point_count, dims = shape
        if time_steps < cfg.min_valid_frames:
            return (
                False,
                "insufficient_data",
                f"Reference sequence requires at least {cfg.min_valid_frames} frames.",
                422,
                "reference_insufficient_data",
            )
        if time_steps > cfg.max_frames_per_sequence or point_count > cfg.max_point_count:
            return (
                False,
                "incompatible",
                "Reference sequence exceeds configured motion analysis frame or landmark limits.",
                422,
                "sequence_limit_exceeded",
            )
        if dims < 2:
            return (
                False,
                "incompatible",
                "Reference landmarks coordinate dimensions must be at least 2.",
                422,
                "incompatible_coordinate_dims",
            )

        return (True, "available", None, None, None)

    def _load_all_vocabulary_details(self) -> list[VocabularyDetailView]:
        """Đọc toàn bộ từ vựng hiện có trong Từ điển qua DictionaryService (chỉ-đọc, phân trang an toàn)."""
        details: list[VocabularyDetailView] = []
        offset = 0
        try:
            while True:
                page = self._dictionary.list_vocabulary(limit=MAX_LIST_LIMIT, offset=offset)
                for summary in page.items:
                    details.append(self._dictionary.get_vocabulary_detail(summary.id))
                if not page.has_more or not page.items:
                    break
                offset += len(page.items)
        except DictionaryError as error:
            raise PracticeError(error.status, error.code, str(error)) from None
        return details

    def get_config(self) -> PracticeConfigView:
        details = self._load_all_vocabulary_details()
        options: list[PracticeVocabularyOptionView] = []

        in_scope_vocab_count = 0
        out_of_scope_vocab_count = 0
        ready_vocab_count = 0
        ready_ref_count = 0
        has_unavailable_in_scope = False

        for detail in details:
            canonical_class = resolve_target_vocabulary_class(detail.term)
            in_scope = canonical_class is not None
            if in_scope:
                in_scope_vocab_count += 1
                scope_status: Literal["in_scope", "out_of_scope"] = "in_scope"
                scope_reason = None
            else:
                out_of_scope_vocab_count += 1
                scope_status = "out_of_scope"
                scope_reason = (
                    f"Từ vựng '{detail.term}' không thuộc 15 lớp {PRACTICE_DATASET_PARTITION} đã chốt."
                )

            ref_options: list[PracticeReferenceOptionView] = []
            vocab_ready_refs = 0
            for sample in detail.references:
                ready, avail_status, reason, _, _ = self._assess_reference_readiness(
                    sample,
                    in_scope=in_scope,
                )
                if ready:
                    vocab_ready_refs += 1
                elif in_scope:
                    has_unavailable_in_scope = True
                ref_options.append(
                    PracticeReferenceOptionView(
                        sample=sample,
                        practice_ready=ready,
                        availability_status=avail_status,
                        reason=reason,
                    )
                )

            if in_scope and not ref_options:
                has_unavailable_in_scope = True

            vocab_ready = in_scope and vocab_ready_refs > 0
            if vocab_ready:
                ready_vocab_count += 1
            ready_ref_count += vocab_ready_refs

            options.append(
                PracticeVocabularyOptionView(
                    id=detail.id,
                    term=detail.term,
                    canonical_class=canonical_class,
                    in_scope=in_scope,
                    scope_status=scope_status,
                    scope_reason=scope_reason,
                    practice_ready=vocab_ready,
                    reference_count=len(ref_options),
                    practice_ready_reference_count=vocab_ready_refs,
                    references=tuple(ref_options),
                )
            )

        total_vocab = len(options)
        if total_vocab == 0:
            runtime_status: PracticeRuntimeStatus = "empty"
            notice = EMPTY_RUNTIME_NOTICE
        elif ready_ref_count == 0:
            runtime_status = "no_eligible_references"
            notice = (
                "Từ điển hiện có dữ liệu nhưng chưa có mẫu tham chiếu hợp lệ thuộc 15 lớp "
                f"{PRACTICE_DATASET_PARTITION} sẵn sàng cho Practice."
            )
        elif out_of_scope_vocab_count > 0 or has_unavailable_in_scope:
            runtime_status = "partial"
            notice = (
                f"Có {ready_vocab_count} từ vựng và {ready_ref_count} mẫu tham chiếu sẵn sàng "
                "cho Practice; một số mục khác chưa đủ Landmarks tương thích hoặc nằm ngoài phạm vi 15 lớp."
            )
        else:
            runtime_status = "ready"
            notice = (
                f"Có {ready_vocab_count} từ vựng và {ready_ref_count} mẫu tham chiếu sẵn sàng "
                "cho đối chiếu Practice."
            )

        catalog = PracticeRuntimeCatalogView(
            status=runtime_status,
            has_dictionary_data=total_vocab > 0,
            total_dictionary_vocabulary=total_vocab,
            in_scope_vocabulary_count=in_scope_vocab_count,
            out_of_scope_vocabulary_count=out_of_scope_vocab_count,
            practice_ready_vocabulary_count=ready_vocab_count,
            practice_ready_reference_count=ready_ref_count,
            notice=notice,
            vocabulary=tuple(options),
        )
        return PracticeConfigView(
            vision_config=self._vision_config,
            recognition_service=self._recognition,
            analysis_config=self._analysis.config,
            runtime=catalog,
        )

    def _run_recognition(
        self,
        *,
        clip_id: str,
        mode: RecognitionMode,
        canonical_target_class: str,
        fallback_pipeline_version: str,
    ) -> PracticeRecognitionView:
        """Gọi Vocabulary RecognitionService tách biệt; không fallback mock và không ép nhãn."""
        mode_info = self._recognition.mode_status().get(mode, {})
        adapter_name = str(mode_info.get("adapter") or f"{mode}-adapter")

        try:
            result: RecognitionResult = self._recognition.recognize_clip(clip_id, mode)
        except RecognitionError as error:
            if error.code == "real_model_unavailable":
                return PracticeRecognitionView(
                    status="unavailable",
                    mode=mode,
                    is_mock=False,
                    adapter=adapter_name,
                    pipeline_version=fallback_pipeline_version,
                    label=None,
                    display_label=UNKNOWN_DISPLAY_LABEL,
                    confidence=None,
                    mock_score=None,
                    score_is_synthetic=False,
                    score_note=None,
                    matches_target=None,
                    normalized_shape=None,
                    raw_frame_count=None,
                    valid_hand_frames=None,
                    reason="real_model_unavailable",
                    notice=REAL_UNAVAILABLE_PRACTICE_NOTICE,
                )
            if error.code == "insufficient_data":
                return PracticeRecognitionView(
                    status="rejected",
                    mode=mode,
                    is_mock=(mode == "mock"),
                    adapter=adapter_name,
                    pipeline_version=fallback_pipeline_version,
                    label=None,
                    display_label=UNKNOWN_DISPLAY_LABEL,
                    confidence=None,
                    mock_score=None,
                    score_is_synthetic=False,
                    score_note=None,
                    matches_target=None,
                    normalized_shape=None,
                    raw_frame_count=None,
                    valid_hand_frames=None,
                    reason="insufficient_data",
                    notice="Clip không đủ khung bàn tay hợp lệ cho bộ nhận diện từ vựng; không tạo nhãn giả.",
                )
            if error.code == "incompatible_pipeline_version":
                return PracticeRecognitionView(
                    status="unavailable",
                    mode=mode,
                    is_mock=(mode == "mock"),
                    adapter=adapter_name,
                    pipeline_version=fallback_pipeline_version,
                    label=None,
                    display_label=UNKNOWN_DISPLAY_LABEL,
                    confidence=None,
                    mock_score=None,
                    score_is_synthetic=False,
                    score_note=None,
                    matches_target=None,
                    normalized_shape=None,
                    raw_frame_count=None,
                    valid_hand_frames=None,
                    reason="incompatible_pipeline_version",
                    notice=str(error),
                )
            raise PracticeError(error.status, error.code, str(error)) from None

        if result.status == "rejected":
            return PracticeRecognitionView(
                status="rejected",
                mode=result.mode,
                is_mock=result.is_mock,
                adapter=result.adapter,
                pipeline_version=result.pipeline_version,
                label=None,
                display_label=UNKNOWN_DISPLAY_LABEL,
                confidence=None,
                mock_score=None,
                score_is_synthetic=result.score_is_synthetic,
                score_note=result.score_note if result.score_is_synthetic else None,
                matches_target=None,
                normalized_shape=result.normalized_shape,
                raw_frame_count=result.raw_frame_count,
                valid_hand_frames=result.valid_hand_frames,
                reason=result.rejection_reason or "recognition_rejected",
                notice="Bộ nhận diện từ chối gán nhãn cho clip này; không tạo nhãn giả.",
            )

        if result.is_mock:
            return PracticeRecognitionView(
                status="ok",
                mode="mock",
                is_mock=True,
                adapter=result.adapter,
                pipeline_version=result.pipeline_version,
                label=result.label,
                display_label=result.label or UNKNOWN_DISPLAY_LABEL,
                confidence=None,
                mock_score=result.mock_score,
                score_is_synthetic=True,
                score_note=result.score_note,
                matches_target=None,
                normalized_shape=result.normalized_shape,
                raw_frame_count=result.raw_frame_count,
                valid_hand_frames=result.valid_hand_frames,
                reason=None,
                notice=MOCK_PRACTICE_NOTICE,
            )

        # Nhánh Real Mode khi có classifier thật được bàn giao/tích hợp sau này: không tự ép nhãn hay gate điểm phân tích.
        predicted_canonical = resolve_target_vocabulary_class(result.label)
        matches_target: bool | None = None
        if result.label is not None:
            matches_target = predicted_canonical == canonical_target_class

        real_confidence = None if result.score_is_synthetic else result.mock_score
        return PracticeRecognitionView(
            status="ok",
            mode=result.mode,
            is_mock=False,
            adapter=result.adapter,
            pipeline_version=result.pipeline_version,
            label=result.label,
            display_label=result.label or UNKNOWN_DISPLAY_LABEL,
            confidence=real_confidence,
            mock_score=result.mock_score if result.score_is_synthetic else None,
            score_is_synthetic=result.score_is_synthetic,
            score_note=result.score_note if result.score_is_synthetic else None,
            matches_target=matches_target,
            normalized_shape=result.normalized_shape,
            raw_frame_count=result.raw_frame_count,
            valid_hand_frames=result.valid_hand_frames,
            reason=None,
            notice=DECOUPLED_REAL_NOTICE,
        )

    def evaluate(
        self,
        *,
        clip_id: str,
        vocabulary_id: int,
        reference_id: int,
        mode: RecognitionMode,
    ) -> PracticeEvaluationView:
        """Điều phối một lượt luyện tập hoàn chỉnh: kiểm tra phạm vi/quan hệ mẫu -> đối chiếu DTW -> nhận diện tách biệt."""
        if mode not in ("real", "mock"):
            raise PracticeError(422, "invalid_mode", "Practice recognition mode must be explicitly 'real' or 'mock'.")

        # 1. Xác thực từ vựng mục tiêu tồn tại và nằm trong đúng 15 lớp VieSign-SI447 (không bỏ dấu).
        try:
            vocab_detail = self._dictionary.get_vocabulary_detail(vocabulary_id)
        except DictionaryError as error:
            raise PracticeError(error.status, error.code, str(error)) from None

        canonical_class = resolve_target_vocabulary_class(vocab_detail.term)
        if canonical_class is None:
            raise PracticeError(
                422,
                "vocabulary_out_of_scope",
                (
                    f"Vocabulary '{vocab_detail.term}' is outside the {len(TARGET_VOCABULARY_CLASSES)} "
                    f"approved {PRACTICE_DATASET_PARTITION} practice classes."
                ),
            )

        # 2. Xác thực mẫu tham chiếu tồn tại và đúng thuộc từ vựng mục tiêu (không tự chọn mẫu khác).
        selected_sample = next(
            (sample for sample in vocab_detail.references if sample.id == reference_id),
            None,
        )
        if selected_sample is None:
            try:
                existing_ref = self._dictionary.get_reference_record(reference_id)
            except DictionaryError as error:
                raise PracticeError(error.status, error.code, str(error)) from None
            if existing_ref.vocabulary_id != vocabulary_id:
                raise PracticeError(
                    422,
                    "reference_vocabulary_mismatch",
                    "Selected reference sample does not belong to the chosen target vocabulary.",
                )
            raise PracticeError(404, "reference_not_found", "Reference sample was not found.")

        # 3. Xác thực mẫu tham chiếu có Landmarks hợp lệ và tương thích trước khi chạy phân tích.
        ready, _, reason, err_status, err_code = self._assess_reference_readiness(
            selected_sample,
            in_scope=True,
        )
        if not ready:
            raise PracticeError(
                err_status or 422,
                err_code or "reference_unavailable",
                reason or "Selected reference sample is not ready for practice.",
            )

        # 4. Chạy đối chiếu chuyển động bằng MotionAnalysisService Phase 07 (không nhân bản DTW/tiêu chí).
        try:
            analysis_result = self._analysis.compare(clip_id, reference_id)
        except AnalysisError as error:
            raise PracticeError(error.status, error.code, str(error)) from None

        if analysis_result.vocabulary_id != vocabulary_id:
            raise PracticeError(
                422,
                "reference_vocabulary_mismatch",
                "Selected reference sample does not belong to the chosen target vocabulary.",
            )

        # 5. Chạy Vocabulary RecognitionService tách biệt; không buộc classifier thật phải sẵn sàng.
        recognition_view = self._run_recognition(
            clip_id=analysis_result.clip_id,
            mode=mode,
            canonical_target_class=canonical_class,
            fallback_pipeline_version=analysis_result.pipeline_version,
        )

        target_view = PracticeTargetView(
            vocabulary_id=vocab_detail.id,
            term=vocab_detail.term,
            canonical_class=canonical_class,
            display_label=format_class_display_label(canonical_class),
            reference_id=selected_sample.id,
            dataset_partition=PRACTICE_DATASET_PARTITION,
            in_scope=True,
        )

        return PracticeEvaluationView(
            clip_id=analysis_result.clip_id,
            target=target_view,
            recognition=recognition_view,
            analysis=analysis_result,
        )
