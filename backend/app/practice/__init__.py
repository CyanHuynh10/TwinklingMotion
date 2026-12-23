"""Mô-đun điều phối backend cho luồng Practice (Phase 09)."""

from .constants import (
    PRACTICE_DATASET_PARTITION,
    PRACTICE_SCOPE_MATCHING_RULE,
    TARGET_VOCABULARY_CLASSES,
    UNKNOWN_DISPLAY_LABEL,
    canonicalize_vocabulary_term,
    format_class_display_label,
    resolve_target_vocabulary_class,
)
from .errors import PracticeError
from .service import PracticeService

__all__ = [
    "PRACTICE_DATASET_PARTITION",
    "PRACTICE_SCOPE_MATCHING_RULE",
    "TARGET_VOCABULARY_CLASSES",
    "UNKNOWN_DISPLAY_LABEL",
    "PracticeError",
    "PracticeService",
    "canonicalize_vocabulary_term",
    "format_class_display_label",
    "resolve_target_vocabulary_class",
]
