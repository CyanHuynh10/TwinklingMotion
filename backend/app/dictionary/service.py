import sqlite3
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from ..core.storage import StorageError
from ..database.sqlite import Database
from .assets import (
    LandmarksInspection,
    VideoInspection,
    inspect_landmarks_reference,
    inspect_video_reference,
)
from .errors import DictionaryError

DEFAULT_LIST_LIMIT = 20
MAX_LIST_LIMIT = 100
MAX_QUERY_LENGTH = 120


def normalize_term(value: str) -> str:
    """Chuẩn hóa chuỗi từ vựng về Unicode NFC và bỏ khoảng trắng thừa hai đầu."""
    return unicodedata.normalize("NFC", value).strip()


def fold_vietnamese_diacritics(value: str) -> str:
    """Bỏ dấu tiếng Việt (bao gồm đ/Đ -> d) và chuyển về chữ thường để tìm kiếm/sắp xếp ổn định."""
    nfc = unicodedata.normalize("NFC", value).casefold()
    # Thay thế đ trước khi tách NFD vì 'đ' không phân rã thành d + combining mark.
    replaced = nfc.replace("đ", "d")
    decomposed = unicodedata.normalize("NFD", replaced)
    return "".join(ch for ch in decomposed if unicodedata.category(ch) != "Mn")


def vietnamese_matches(term: str | None, query: str | None) -> int:
    """So khớp chuỗi con Unicode tiếng Việt: giữ phân biệt dấu khi query có dấu, khớp cả không dấu khi query không dấu."""
    if not term:
        return 0
    if not query:
        return 1

    term_nfc = unicodedata.normalize("NFC", term).casefold()
    query_nfc = unicodedata.normalize("NFC", query).strip().casefold()
    if not query_nfc:
        return 1

    if query_nfc in term_nfc:
        return 1

    query_folded = fold_vietnamese_diacritics(query_nfc)
    if query_folded == query_nfc:
        return 1 if query_folded in fold_vietnamese_diacritics(term_nfc) else 0
    return 0


def vietnamese_sort_key(term: str | None) -> str:
    """Khóa sắp xếp xác định theo tiếng Việt (không dấu -> có dấu -> gốc NFC)."""
    if not term:
        return ""
    nfc = unicodedata.normalize("NFC", term)
    return f"{fold_vietnamese_diacritics(nfc)}\x00{nfc.casefold()}\x00{nfc}"


@dataclass(frozen=True)
class ReferenceSampleRecord:
    id: int
    vocabulary_id: int
    video_path: str | None
    landmarks_path: str | None


@dataclass(frozen=True)
class ReferenceSampleView:
    id: int
    vocabulary_id: int
    video: VideoInspection
    landmarks: LandmarksInspection


@dataclass(frozen=True)
class VocabularySummaryView:
    id: int
    term: str
    reference_count: int
    available_video_count: int
    available_landmarks_count: int
    has_video: bool
    has_landmarks: bool


@dataclass(frozen=True)
class VocabularyListView:
    items: tuple[VocabularySummaryView, ...]
    total: int
    limit: int
    offset: int
    query: str | None
    has_more: bool


@dataclass(frozen=True)
class VocabularyDetailView:
    id: int
    term: str
    reference_count: int
    available_video_count: int
    available_landmarks_count: int
    has_video: bool
    has_landmarks: bool
    references: tuple[ReferenceSampleView, ...]


@dataclass(frozen=True)
class ResolvedVideoAsset:
    reference_id: int
    path: Path
    mime_type: str
    size_bytes: int


class DictionaryService:
    """Dịch vụ truy vấn chỉ-đọc cho từ vựng và tài nguyên tham chiếu của Sign Dictionary."""

    def __init__(self, database: Database, storage_root: Path) -> None:
        self.database = database
        self.storage_root = storage_root

    def _register_functions(self, connection: sqlite3.Connection) -> None:
        connection.create_function("vn_matches", 2, vietnamese_matches, deterministic=True)
        connection.create_function("vn_sort_key", 1, vietnamese_sort_key, deterministic=True)

    def _inspect_sample(self, record: ReferenceSampleRecord) -> ReferenceSampleView:
        return ReferenceSampleView(
            id=record.id,
            vocabulary_id=record.vocabulary_id,
            video=inspect_video_reference(self.storage_root, record.video_path),
            landmarks=inspect_landmarks_reference(self.storage_root, record.landmarks_path),
        )

    def list_vocabulary(
        self,
        *,
        q: str | None = None,
        limit: int = DEFAULT_LIST_LIMIT,
        offset: int = 0,
    ) -> VocabularyListView:
        normalized_query = normalize_term(q) if q is not None else None
        if normalized_query == "":
            normalized_query = None

        try:
            with self.database.read_only() as connection:
                self._register_functions(connection)
                if normalized_query is None:
                    total = int(connection.execute("SELECT COUNT(*) FROM vocabulary").fetchone()[0])
                    vocab_rows = connection.execute(
                        """
                        SELECT id, term
                        FROM vocabulary
                        ORDER BY vn_sort_key(term) ASC, id ASC
                        LIMIT ? OFFSET ?
                        """,
                        (limit, offset),
                    ).fetchall()
                else:
                    total = int(
                        connection.execute(
                            "SELECT COUNT(*) FROM vocabulary WHERE vn_matches(term, ?) = 1",
                            (normalized_query,),
                        ).fetchone()[0]
                    )
                    vocab_rows = connection.execute(
                        """
                        SELECT id, term
                        FROM vocabulary
                        WHERE vn_matches(term, ?) = 1
                        ORDER BY vn_sort_key(term) ASC, id ASC
                        LIMIT ? OFFSET ?
                        """,
                        (normalized_query, limit, offset),
                    ).fetchall()

                samples_by_vocab: dict[int, list[ReferenceSampleRecord]] = {
                    int(vocab_id): [] for vocab_id, _ in vocab_rows
                }
                if samples_by_vocab:
                    placeholders = ",".join("?" for _ in samples_by_vocab)
                    sample_rows = connection.execute(
                        f"""
                        SELECT id, vocabulary_id, video_path, landmarks_path
                        FROM reference_samples
                        WHERE vocabulary_id IN ({placeholders})
                        ORDER BY vocabulary_id ASC, id ASC
                        """,
                        tuple(samples_by_vocab.keys()),
                    ).fetchall()
                    for sample_id, vocabulary_id, video_path, landmarks_path in sample_rows:
                        samples_by_vocab[int(vocabulary_id)].append(
                            ReferenceSampleRecord(
                                id=int(sample_id),
                                vocabulary_id=int(vocabulary_id),
                                video_path=video_path,
                                landmarks_path=landmarks_path,
                            )
                        )
        except (sqlite3.Error, StorageError, OSError):
            raise DictionaryError(
                503,
                "database_unavailable",
                "Local dictionary database is unavailable.",
            ) from None

        items: list[VocabularySummaryView] = []
        for vocab_id, term in vocab_rows:
            records = samples_by_vocab.get(int(vocab_id), [])
            inspected = [self._inspect_sample(record) for record in records]
            available_video_count = sum(1 for item in inspected if item.video.available)
            available_landmarks_count = sum(1 for item in inspected if item.landmarks.available)
            items.append(
                VocabularySummaryView(
                    id=int(vocab_id),
                    term=str(term),
                    reference_count=len(inspected),
                    available_video_count=available_video_count,
                    available_landmarks_count=available_landmarks_count,
                    has_video=available_video_count > 0,
                    has_landmarks=available_landmarks_count > 0,
                )
            )

        return VocabularyListView(
            items=tuple(items),
            total=total,
            limit=limit,
            offset=offset,
            query=normalized_query,
            has_more=(offset + len(items)) < total,
        )

    def get_vocabulary_detail(self, vocabulary_id: int) -> VocabularyDetailView:
        try:
            with self.database.read_only() as connection:
                vocab_row = connection.execute(
                    "SELECT id, term FROM vocabulary WHERE id = ?",
                    (vocabulary_id,),
                ).fetchone()
                if vocab_row is None:
                    raise DictionaryError(404, "vocabulary_not_found", "Vocabulary entry was not found.")

                sample_rows = connection.execute(
                    """
                    SELECT id, vocabulary_id, video_path, landmarks_path
                    FROM reference_samples
                    WHERE vocabulary_id = ?
                    ORDER BY id ASC
                    """,
                    (vocabulary_id,),
                ).fetchall()
        except DictionaryError:
            raise
        except (sqlite3.Error, StorageError, OSError):
            raise DictionaryError(
                503,
                "database_unavailable",
                "Local dictionary database is unavailable.",
            ) from None

        inspected = tuple(
            self._inspect_sample(
                ReferenceSampleRecord(
                    id=int(sample_id),
                    vocabulary_id=int(sample_vocab_id),
                    video_path=video_path,
                    landmarks_path=landmarks_path,
                )
            )
            for sample_id, sample_vocab_id, video_path, landmarks_path in sample_rows
        )
        available_video_count = sum(1 for item in inspected if item.video.available)
        available_landmarks_count = sum(1 for item in inspected if item.landmarks.available)

        return VocabularyDetailView(
            id=int(vocab_row[0]),
            term=str(vocab_row[1]),
            reference_count=len(inspected),
            available_video_count=available_video_count,
            available_landmarks_count=available_landmarks_count,
            has_video=available_video_count > 0,
            has_landmarks=available_landmarks_count > 0,
            references=inspected,
        )

    def _get_reference_record(self, reference_id: int) -> ReferenceSampleRecord:
        try:
            with self.database.read_only() as connection:
                row = connection.execute(
                    """
                    SELECT id, vocabulary_id, video_path, landmarks_path
                    FROM reference_samples
                    WHERE id = ?
                    """,
                    (reference_id,),
                ).fetchone()
        except (sqlite3.Error, StorageError, OSError):
            raise DictionaryError(
                503,
                "database_unavailable",
                "Local dictionary database is unavailable.",
            ) from None

        if row is None:
            raise DictionaryError(404, "reference_not_found", "Reference sample was not found.")

        return ReferenceSampleRecord(
            id=int(row[0]),
            vocabulary_id=int(row[1]),
            video_path=row[2],
            landmarks_path=row[3],
        )

    def get_reference_record(self, reference_id: int) -> ReferenceSampleRecord:
        """Tra cứu chỉ-đọc bản ghi mẫu tham chiếu theo ID mà không tự mở rộng phạm vi dữ liệu."""
        return self._get_reference_record(reference_id)

    def get_reference_video(self, reference_id: int) -> ResolvedVideoAsset:
        record = self._get_reference_record(reference_id)
        inspection = inspect_video_reference(self.storage_root, record.video_path)
        if inspection.available and inspection.resolved_path and inspection.mime_type and inspection.size_bytes:
            return ResolvedVideoAsset(
                reference_id=record.id,
                path=inspection.resolved_path,
                mime_type=inspection.mime_type,
                size_bytes=inspection.size_bytes,
            )

        status_map = {
            "missing": (404, "video_not_configured"),
            "missing_file": (404, "video_file_missing"),
            "invalid_reference": (422, "invalid_reference_path"),
            "incompatible": (422, "incompatible_video"),
            "unavailable": (503, "storage_unavailable"),
        }
        http_status, error_code = status_map.get(inspection.status, (503, "storage_unavailable"))
        raise DictionaryError(
            http_status,
            error_code,
            inspection.reason or "Reference video is unavailable.",
        )

    def get_reference_landmarks(self, reference_id: int) -> dict[str, Any]:
        record = self._get_reference_record(reference_id)
        inspection = inspect_landmarks_reference(
            self.storage_root,
            record.landmarks_path,
            include_payload=True,
        )
        if inspection.available and inspection.payload is not None:
            return inspection.payload

        status_map = {
            "missing": (404, "landmarks_not_configured"),
            "missing_file": (404, "landmarks_file_missing"),
            "invalid_reference": (422, "invalid_reference_path"),
            "incompatible": (422, "incompatible_landmarks_artifact"),
            "unavailable": (503, "storage_unavailable"),
        }
        http_status, error_code = status_map.get(inspection.status, (503, "storage_unavailable"))
        raise DictionaryError(
            http_status,
            error_code,
            inspection.reason or "Reference landmarks artifact is unavailable.",
        )
