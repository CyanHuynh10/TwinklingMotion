# Danh sách đúng 23 chữ cái VSL tĩnh mục tiêu theo đặc tả Phase 08 (info.md v1.4).
TARGET_ALPHABET_LETTERS: tuple[str, ...] = (
    "A",
    "B",
    "C",
    "D",
    "Đ",
    "E",
    "G",
    "H",
    "I",
    "K",
    "L",
    "M",
    "N",
    "O",
    "P",
    "Q",
    "R",
    "S",
    "T",
    "U",
    "V",
    "X",
    "Y",
)

TARGET_ALPHABET_LETTER_SET: frozenset[str] = frozenset(TARGET_ALPHABET_LETTERS)

EXCLUDED_ALPHABET_SCOPE: tuple[str, ...] = (
    "Ă",
    "Â",
    "Ê",
    "Ô",
    "Ơ",
    "Ư",
    "tone_marks",
    "word_or_sentence_chaining",
    "clip_recognition",
)

UNKNOWN_DISPLAY_LABEL = "Chưa xác định"

# Phiên bản pipeline trích xuất Landmarks bàn tay độc lập cho luồng Alphabet.
# Không khóa input spec (số chiều, chuẩn hóa, thứ tự tay) của classifier ML trước khi bàn giao chính thức.
ALPHABET_PIPELINE_VERSION = "alphabet-landmarks-v1-provisional"

# 21 mốc giải phẫu tiêu chuẩn của MediaPipe Hand Landmarker (chỉ số 0..20).
HAND_LANDMARK_NAMES: tuple[str, ...] = (
    "wrist",
    "thumb_cmc",
    "thumb_mcp",
    "thumb_ip",
    "thumb_tip",
    "index_mcp",
    "index_pip",
    "index_dip",
    "index_tip",
    "middle_mcp",
    "middle_pip",
    "middle_dip",
    "middle_tip",
    "ring_mcp",
    "ring_pip",
    "ring_dip",
    "ring_tip",
    "pinky_mcp",
    "pinky_pip",
    "pinky_dip",
    "pinky_tip",
)

# 21 cạnh kết nối Skeleton cho một bàn tay theo đúng chỉ số 0..20.
HAND_SKELETON_EDGES: tuple[tuple[int, int], ...] = (
    (0, 1),
    (1, 2),
    (2, 3),
    (3, 4),
    (0, 5),
    (5, 6),
    (6, 7),
    (7, 8),
    (5, 9),
    (9, 10),
    (10, 11),
    (11, 12),
    (9, 13),
    (13, 14),
    (14, 15),
    (15, 16),
    (13, 17),
    (0, 17),
    (17, 18),
    (18, 19),
    (19, 20),
)

SUPPORTED_IMAGE_MEDIA_TYPES: tuple[str, ...] = ("image/jpeg", "image/png")
