import re
import unicodedata

PRACTICE_DATASET_PARTITION = "VieSign-SI447"
PRACTICE_SCOPE_MATCHING_RULE = "exact_nfc_underscore_space_no_diacritic_folding"
UNKNOWN_DISPLAY_LABEL = "Chưa xác định"

# 15 lớp từ vựng VieSign-SI447 đã chốt trong info.md v1.6 (phạm vi nghiệp vụ, không phải dữ liệu DB runtime).
TARGET_VOCABULARY_CLASSES: tuple[str, ...] = (
    "tình_cảm",
    "xe_máy",
    "môn_toán",
    "con_mực",
    "muối",
    "tự_tin",
    "trà",
    "thật_thà",
    "tủ",
    "tự_lập",
    "áo_phông",
    "con_gà",
    "gọt_bút_chì",
    "ô_tô",
    "bát",
)

PRACTICE_EXCLUDED_SCOPE: tuple[str, ...] = (
    "alphabet_letters",
    "backup_5_classes",
    "speed_scoring",
    "sequence_scoring",
    "facial_expression",
    "out_of_distribution_detection",
)

_WHITESPACE_OR_UNDERSCORE_RE = re.compile(r"[\s_]+")


def canonicalize_vocabulary_term(term: str) -> str:
    """Chuẩn hóa chuỗi từ vựng theo NFC, chữ thường có dấu và đồng nhất khoảng trắng/gạch dưới; tuyệt đối không bỏ dấu."""
    nfc = unicodedata.normalize("NFC", term).strip().casefold()
    return _WHITESPACE_OR_UNDERSCORE_RE.sub("_", nfc)


def format_class_display_label(canonical_class: str) -> str:
    """Chuyển tên lớp chuẩn có gạch dưới sang nhãn hiển thị đọc tự nhiên cho UI."""
    return canonical_class.replace("_", " ")


_TARGET_CLASS_LOOKUP: dict[str, str] = {
    canonicalize_vocabulary_term(class_name): class_name
    for class_name in TARGET_VOCABULARY_CLASSES
}


def resolve_target_vocabulary_class(term: str | None) -> str | None:
    """Ánh xạ tường minh một nhãn/từ vựng về đúng một trong 15 lớp VieSign-SI447 (không bỏ dấu tiếng Việt)."""
    if not isinstance(term, str) or not term.strip():
        return None
    return _TARGET_CLASS_LOOKUP.get(canonicalize_vocabulary_term(term))
