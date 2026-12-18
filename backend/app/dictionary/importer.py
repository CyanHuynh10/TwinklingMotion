import json
import sqlite3
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from ..core.storage import StorageError
from ..database.schema import SCHEMA_VERSION
from ..database.sqlite import Database
from .assets import (
    _reject_non_finite,
    ensure_storage_root,
    inspect_landmarks_reference,
    inspect_video_reference,
)
from .errors import DictionaryError, ManifestImportError
from .service import MAX_QUERY_LENGTH, normalize_term

SUPPORTED_MANIFEST_VERSIONS = frozenset({"1.0"})
MAX_MANIFEST_BYTES = 16 * 1024 * 1024


@dataclass(frozen=True)
class PreparedSample:
    video_path: str | None
    landmarks_path: str | None


@dataclass(frozen=True)
class PreparedEntry:
    term: str
    term_key: str
    samples: tuple[PreparedSample, ...]


@dataclass(frozen=True)
class ManifestImportResult:
    manifest_version: str
    source_name: str
    dry_run: bool
    entries_processed: int
    vocabulary_created: int
    vocabulary_reused: int
    samples_created: int
    samples_skipped: int


def _validate_term(raw_term: Any, entry_index: int) -> tuple[str, str]:
    if not isinstance(raw_term, str):
        raise ManifestImportError("invalid_term", f"Entry #{entry_index} term must be a string.")
    normalized = normalize_term(raw_term)
    if not normalized or len(normalized) > MAX_QUERY_LENGTH:
        raise ManifestImportError(
            "invalid_term",
            f"Entry #{entry_index} term must be non-empty and at most {MAX_QUERY_LENGTH} characters.",
        )
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in normalized):
        raise ManifestImportError(
            "invalid_term",
            f"Entry #{entry_index} term must not contain control characters.",
        )
    return normalized, normalized.casefold()


def _validate_optional_asset_ref(raw_path: Any, field_name: str, entry_index: int, sample_index: int) -> str | None:
    if raw_path is None:
        return None
    if not isinstance(raw_path, str) or not raw_path.strip():
        raise ManifestImportError(
            "invalid_asset_path",
            f"Entry #{entry_index} sample #{sample_index} '{field_name}' must be a non-empty relative path string or null.",
        )
    if raw_path != raw_path.strip():
        raise ManifestImportError(
            "invalid_asset_path",
            f"Entry #{entry_index} sample #{sample_index} '{field_name}' must not have leading or trailing whitespace.",
        )
    return raw_path


def _parse_and_validate_manifest(
    storage_root: Path,
    manifest_path: Path,
    *,
    confirm_verified_source: bool,
    dry_run: bool,
) -> tuple[str, str, tuple[PreparedEntry, ...]]:
    try:
        ensure_storage_root(storage_root)
    except DictionaryError:
        raise ManifestImportError("storage_unavailable", "Local storage root is unavailable.") from None

    if not dry_run and not confirm_verified_source:
        raise ManifestImportError(
            "source_confirmation_required",
            "Explicit user confirmation (--confirm-verified-source) is required before importing reference data.",
        )

    try:
        if not manifest_path.is_file():
            raise ManifestImportError("manifest_not_found", "Manifest file does not exist.")
        size_bytes = manifest_path.stat().st_size
        if size_bytes <= 0 or size_bytes > MAX_MANIFEST_BYTES:
            raise ManifestImportError("invalid_manifest", "Manifest file is empty or exceeds the maximum size.")
        raw_text = manifest_path.read_text(encoding="utf-8")
    except ManifestImportError:
        raise
    except UnicodeDecodeError:
        raise ManifestImportError("invalid_manifest", "Manifest file must be valid UTF-8 JSON.") from None
    except OSError:
        raise ManifestImportError("manifest_unreadable", "Unable to read manifest file.") from None

    try:
        payload = json.loads(raw_text, parse_constant=_reject_non_finite)
    except (json.JSONDecodeError, ValueError):
        raise ManifestImportError("invalid_manifest", "Manifest file is not valid JSON.") from None

    if not isinstance(payload, dict):
        raise ManifestImportError("invalid_manifest", "Manifest root must be a JSON object.")

    manifest_version = payload.get("manifest_version")
    if not isinstance(manifest_version, str) or manifest_version not in SUPPORTED_MANIFEST_VERSIONS:
        raise ManifestImportError(
            "unsupported_manifest_version",
            f"Unsupported manifest_version; supported versions: {sorted(SUPPORTED_MANIFEST_VERSIONS)}.",
        )

    source = payload.get("source")
    if not isinstance(source, dict):
        raise ManifestImportError("invalid_source", "Manifest must include a 'source' metadata object.")
    source_name = source.get("name")
    if not isinstance(source_name, str) or not source_name.strip():
        raise ManifestImportError("invalid_source", "Manifest source.name must be a non-empty string.")
    source_verified = source.get("verified")
    if source_verified is not True:
        raise ManifestImportError(
            "unverified_source",
            "Manifest source.verified must be true before reference data can be imported.",
        )

    # Khối ml_handoff tùy chọn giúp mở rộng tương thích ở Phase 10 mà không đổi schema v1 hiện tại.
    ml_handoff = payload.get("ml_handoff")
    if ml_handoff is not None and not isinstance(ml_handoff, dict):
        raise ManifestImportError("invalid_manifest", "Manifest ml_handoff must be an object when present.")

    raw_entries = payload.get("entries")
    if not isinstance(raw_entries, list) or not raw_entries:
        raise ManifestImportError("invalid_entries", "Manifest entries must be a non-empty list.")

    seen_term_keys: set[str] = set()
    asset_owner_by_path: dict[str, str] = {}
    prepared_entries: list[PreparedEntry] = []

    for entry_index, raw_entry in enumerate(raw_entries, start=1):
        if not isinstance(raw_entry, dict):
            raise ManifestImportError("invalid_entry", f"Entry #{entry_index} must be a JSON object.")
        term, term_key = _validate_term(raw_entry.get("term"), entry_index)
        if term_key in seen_term_keys:
            raise ManifestImportError(
                "duplicate_manifest_term",
                f"Manifest contains duplicate term '{term}' at entry #{entry_index}.",
            )
        seen_term_keys.add(term_key)

        raw_samples = raw_entry.get("samples")
        if not isinstance(raw_samples, list) or not raw_samples:
            raise ManifestImportError(
                "invalid_samples",
                f"Entry #{entry_index} ('{term}') must include at least one reference sample.",
            )

        seen_sample_pairs: set[tuple[str | None, str | None]] = set()
        prepared_samples: list[PreparedSample] = []

        for sample_index, raw_sample in enumerate(raw_samples, start=1):
            if not isinstance(raw_sample, dict):
                raise ManifestImportError(
                    "invalid_sample",
                    f"Entry #{entry_index} sample #{sample_index} must be a JSON object.",
                )

            video_path = _validate_optional_asset_ref(
                raw_sample.get("video_path"), "video_path", entry_index, sample_index
            )
            landmarks_path = _validate_optional_asset_ref(
                raw_sample.get("landmarks_path"), "landmarks_path", entry_index, sample_index
            )
            if video_path is None and landmarks_path is None:
                raise ManifestImportError(
                    "empty_sample",
                    f"Entry #{entry_index} sample #{sample_index} must provide video_path, landmarks_path, or both.",
                )

            pair = (video_path, landmarks_path)
            if pair in seen_sample_pairs:
                raise ManifestImportError(
                    "duplicate_manifest_sample",
                    f"Entry #{entry_index} ('{term}') contains duplicate sample #{sample_index}.",
                )
            seen_sample_pairs.add(pair)

            # Kiểm tra một tệp tham chiếu không bị gán nhầm cho hai từ vựng khác nhau trong cùng manifest.
            for asset_ref in (video_path, landmarks_path):
                if asset_ref is None:
                    continue
                previous_owner = asset_owner_by_path.get(asset_ref)
                if previous_owner is not None and previous_owner != term_key:
                    raise ManifestImportError(
                        "conflicting_asset_mapping",
                        f"Asset '{asset_ref}' is mapped to multiple different vocabulary terms in the manifest.",
                    )
                asset_owner_by_path[asset_ref] = term_key

            if video_path is not None:
                video_check = inspect_video_reference(storage_root, video_path)
                if not video_check.available:
                    raise ManifestImportError(
                        f"video_{video_check.status}",
                        f"Entry #{entry_index} sample #{sample_index} video failed validation: {video_check.reason}",
                    )

            if landmarks_path is not None:
                landmarks_check = inspect_landmarks_reference(storage_root, landmarks_path)
                if not landmarks_check.available:
                    raise ManifestImportError(
                        f"landmarks_{landmarks_check.status}",
                        f"Entry #{entry_index} sample #{sample_index} landmarks failed validation: {landmarks_check.reason}",
                    )

            prepared_samples.append(PreparedSample(video_path=video_path, landmarks_path=landmarks_path))

        prepared_entries.append(
            PreparedEntry(term=term, term_key=term_key, samples=tuple(prepared_samples))
        )

    return manifest_version, source_name.strip(), tuple(prepared_entries)


def import_reference_manifest(
    database: Database,
    storage_root: Path,
    manifest_path: Path,
    *,
    confirm_verified_source: bool = False,
    dry_run: bool = False,
) -> ManifestImportResult:
    """Nhập dữ liệu từ điển tham chiếu từ manifest local trong một transaction duy nhất, không sao chép/xóa tệp."""
    manifest_version, source_name, entries = _parse_and_validate_manifest(
        storage_root,
        manifest_path,
        confirm_verified_source=confirm_verified_source,
        dry_run=dry_run,
    )

    vocabulary_created = 0
    vocabulary_reused = 0
    samples_created = 0
    samples_skipped = 0

    try:
        if dry_run:
            # Chế độ kiểm tra trước chỉ đọc DB hiện có (nếu sẵn có) để tính toán dự kiến mà không ghi.
            existing_vocab_by_key: dict[str, tuple[int, str]] = {}
            existing_samples_by_vocab: dict[int, set[tuple[str | None, str | None]]] = {}
            existing_video_owner: dict[str, int] = {}
            existing_landmarks_owner: dict[str, int] = {}

            with database.read_only() as connection:
                version = int(connection.execute("PRAGMA user_version").fetchone()[0])
                if version != SCHEMA_VERSION:
                    raise ManifestImportError(
                        "incompatible_schema_version",
                        f"Unsupported database schema version {version}; expected {SCHEMA_VERSION}.",
                    )
                for vocab_id, term in connection.execute("SELECT id, term FROM vocabulary").fetchall():
                    normalized = normalize_term(str(term))
                    existing_vocab_by_key[normalized.casefold()] = (int(vocab_id), normalized)
                for vocab_id, video_path, landmarks_path in connection.execute(
                    "SELECT vocabulary_id, video_path, landmarks_path FROM reference_samples"
                ).fetchall():
                    vid = int(vocab_id)
                    existing_samples_by_vocab.setdefault(vid, set()).add((video_path, landmarks_path))
                    if video_path is not None:
                        existing_video_owner[video_path] = vid
                    if landmarks_path is not None:
                        existing_landmarks_owner[landmarks_path] = vid

            for entry in entries:
                existing = existing_vocab_by_key.get(entry.term_key)
                if existing is not None:
                    vocab_id, existing_term = existing
                    if existing_term != entry.term:
                        raise ManifestImportError(
                            "term_case_conflict",
                            f"Term '{entry.term}' conflicts with existing vocabulary term '{existing_term}'.",
                        )
                    vocabulary_reused += 1
                    vocab_samples = existing_samples_by_vocab.get(vocab_id, set())
                else:
                    vocab_id = None
                    vocabulary_created += 1
                    vocab_samples = set()

                for sample in entry.samples:
                    if sample.video_path is not None:
                        owner = existing_video_owner.get(sample.video_path)
                        if owner is not None and owner != vocab_id:
                            raise ManifestImportError(
                                "conflicting_asset_mapping",
                                f"Video '{sample.video_path}' is already linked to a different vocabulary entry.",
                            )
                    if sample.landmarks_path is not None:
                        owner = existing_landmarks_owner.get(sample.landmarks_path)
                        if owner is not None and owner != vocab_id:
                            raise ManifestImportError(
                                "conflicting_asset_mapping",
                                f"Landmarks '{sample.landmarks_path}' is already linked to a different vocabulary entry.",
                            )
                    if (sample.video_path, sample.landmarks_path) in vocab_samples:
                        samples_skipped += 1
                    else:
                        samples_created += 1

            return ManifestImportResult(
                manifest_version=manifest_version,
                source_name=source_name,
                dry_run=True,
                entries_processed=len(entries),
                vocabulary_created=vocabulary_created,
                vocabulary_reused=vocabulary_reused,
                samples_created=samples_created,
                samples_skipped=samples_skipped,
            )

        with database.transaction() as connection:
            version = int(connection.execute("PRAGMA user_version").fetchone()[0])
            if version != SCHEMA_VERSION:
                raise ManifestImportError(
                    "incompatible_schema_version",
                    f"Unsupported database schema version {version}; expected {SCHEMA_VERSION}.",
                )
            existing_vocab_by_key = {}
            for vocab_id, term in connection.execute("SELECT id, term FROM vocabulary").fetchall():
                normalized = normalize_term(str(term))
                existing_vocab_by_key[normalized.casefold()] = (int(vocab_id), normalized)

            for entry in entries:
                existing = existing_vocab_by_key.get(entry.term_key)
                if existing is not None:
                    vocab_id, existing_term = existing
                    if existing_term != entry.term:
                        raise ManifestImportError(
                            "term_case_conflict",
                            f"Term '{entry.term}' conflicts with existing vocabulary term '{existing_term}'.",
                        )
                    vocabulary_reused += 1
                else:
                    cursor = connection.execute(
                        "INSERT INTO vocabulary (term) VALUES (?)",
                        (entry.term,),
                    )
                    vocab_id = int(cursor.lastrowid)
                    existing_vocab_by_key[entry.term_key] = (vocab_id, entry.term)
                    vocabulary_created += 1

                for sample in entry.samples:
                    if sample.video_path is not None:
                        conflict = connection.execute(
                            """
                            SELECT vocabulary_id FROM reference_samples
                            WHERE video_path = ? AND vocabulary_id != ?
                            LIMIT 1
                            """,
                            (sample.video_path, vocab_id),
                        ).fetchone()
                        if conflict is not None:
                            raise ManifestImportError(
                                "conflicting_asset_mapping",
                                f"Video '{sample.video_path}' is already linked to a different vocabulary entry.",
                            )

                    if sample.landmarks_path is not None:
                        conflict = connection.execute(
                            """
                            SELECT vocabulary_id FROM reference_samples
                            WHERE landmarks_path = ? AND vocabulary_id != ?
                            LIMIT 1
                            """,
                            (sample.landmarks_path, vocab_id),
                        ).fetchone()
                        if conflict is not None:
                            raise ManifestImportError(
                                "conflicting_asset_mapping",
                                f"Landmarks '{sample.landmarks_path}' is already linked to a different vocabulary entry.",
                            )

                    duplicate = connection.execute(
                        """
                        SELECT id FROM reference_samples
                        WHERE vocabulary_id = ?
                          AND video_path IS ?
                          AND landmarks_path IS ?
                        LIMIT 1
                        """,
                        (vocab_id, sample.video_path, sample.landmarks_path),
                    ).fetchone()
                    if duplicate is not None:
                        samples_skipped += 1
                        continue

                    connection.execute(
                        """
                        INSERT INTO reference_samples (vocabulary_id, video_path, landmarks_path)
                        VALUES (?, ?, ?)
                        """,
                        (vocab_id, sample.video_path, sample.landmarks_path),
                    )
                    samples_created += 1
    except ManifestImportError:
        raise
    except (sqlite3.Error, StorageError, OSError) as error:
        raise ManifestImportError(
            "database_error",
            f"Unable to commit dictionary import transaction: {error.__class__.__name__}.",
        ) from None

    return ManifestImportResult(
        manifest_version=manifest_version,
        source_name=source_name,
        dry_run=False,
        entries_processed=len(entries),
        vocabulary_created=vocabulary_created,
        vocabulary_reused=vocabulary_reused,
        samples_created=samples_created,
        samples_skipped=samples_skipped,
    )
