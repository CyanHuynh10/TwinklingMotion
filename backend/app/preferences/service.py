import sqlite3
from dataclasses import dataclass
from datetime import datetime, timezone

from ..core.storage import StorageError
from ..database.sqlite import Database
from .errors import PreferencesError

KEY_RECOGNITION_SHOW_SKELETON = "ui.recognition.show_skeleton"
KEY_RECOGNITION_MIRROR_PREVIEW = "ui.recognition.mirror_preview"
KEY_PRACTICE_SHOW_SKELETON = "ui.practice.show_skeleton"
KEY_PRACTICE_MIRROR_PREVIEW = "ui.practice.mirror_preview"
KEY_SETTINGS_UPDATED_AT = "ui.settings.updated_at"

WHITELISTED_BOOL_KEYS = (
    KEY_RECOGNITION_SHOW_SKELETON,
    KEY_RECOGNITION_MIRROR_PREVIEW,
    KEY_PRACTICE_SHOW_SKELETON,
    KEY_PRACTICE_MIRROR_PREVIEW,
)
ALL_SETTING_KEYS = (*WHITELISTED_BOOL_KEYS, KEY_SETTINGS_UPDATED_AT)

DEFAULT_RECOGNITION_PREFERENCES = {
    "show_skeleton": True,
    "mirror_preview": False,
}
DEFAULT_PRACTICE_PREFERENCES = {
    "show_skeleton": True,
    "mirror_preview": False,
}


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def _encode_bool(value: bool) -> str:
    return "true" if value else "false"


def _decode_bool(raw: str, key: str) -> bool:
    if raw == "true":
        return True
    if raw == "false":
        return False
    raise PreferencesError(
        503,
        "settings_corrupted",
        f"Stored setting '{key}' has an invalid boolean representation.",
    )


@dataclass(frozen=True)
class DisplayPreferences:
    """Cấu hình hiển thị cục bộ cho từng luồng (không thay đổi pixel đầu vào hay tham số ML)."""

    show_skeleton: bool
    mirror_preview: bool


@dataclass(frozen=True)
class PreferencesSnapshot:
    """Ảnh chụp đầy đủ cấu hình hiển thị cục bộ kèm trạng thái đã lưu trong SQLite."""

    recognition: DisplayPreferences
    practice: DisplayPreferences
    persisted: bool
    updated_at: str | None


class PreferencesService:
    """Dịch vụ đọc/ghi nguyên tử các tùy chọn giao diện được whitelist trong bảng app_settings."""

    def __init__(self, database: Database) -> None:
        self._database = database

    def _read_from_connection(self, connection: sqlite3.Connection) -> PreferencesSnapshot:
        placeholders = ",".join("?" for _ in ALL_SETTING_KEYS)
        rows = connection.execute(
            f"SELECT key, value FROM app_settings WHERE key IN ({placeholders})",
            ALL_SETTING_KEYS,
        ).fetchall()
        stored = {str(key): str(value) for key, value in rows}

        persisted = any(key in stored for key in WHITELISTED_BOOL_KEYS)
        rec_show = (
            _decode_bool(stored[KEY_RECOGNITION_SHOW_SKELETON], KEY_RECOGNITION_SHOW_SKELETON)
            if KEY_RECOGNITION_SHOW_SKELETON in stored
            else DEFAULT_RECOGNITION_PREFERENCES["show_skeleton"]
        )
        rec_mirror = (
            _decode_bool(stored[KEY_RECOGNITION_MIRROR_PREVIEW], KEY_RECOGNITION_MIRROR_PREVIEW)
            if KEY_RECOGNITION_MIRROR_PREVIEW in stored
            else DEFAULT_RECOGNITION_PREFERENCES["mirror_preview"]
        )
        prac_show = (
            _decode_bool(stored[KEY_PRACTICE_SHOW_SKELETON], KEY_PRACTICE_SHOW_SKELETON)
            if KEY_PRACTICE_SHOW_SKELETON in stored
            else DEFAULT_PRACTICE_PREFERENCES["show_skeleton"]
        )
        prac_mirror = (
            _decode_bool(stored[KEY_PRACTICE_MIRROR_PREVIEW], KEY_PRACTICE_MIRROR_PREVIEW)
            if KEY_PRACTICE_MIRROR_PREVIEW in stored
            else DEFAULT_PRACTICE_PREFERENCES["mirror_preview"]
        )
        updated_at = stored.get(KEY_SETTINGS_UPDATED_AT) if persisted else None

        return PreferencesSnapshot(
            recognition=DisplayPreferences(show_skeleton=rec_show, mirror_preview=rec_mirror),
            practice=DisplayPreferences(show_skeleton=prac_show, mirror_preview=prac_mirror),
            persisted=persisted,
            updated_at=updated_at,
        )

    def get_preferences(self) -> PreferencesSnapshot:
        """Đọc cấu hình hiển thị chỉ-đọc từ SQLite; trả giá trị mặc định nếu chưa cấu hình."""
        try:
            with self._database.read_only() as connection:
                return self._read_from_connection(connection)
        except PreferencesError:
            raise
        except (sqlite3.Error, StorageError, OSError):
            raise PreferencesError(
                503,
                "database_unavailable",
                "Local settings database is unavailable.",
            ) from None

    def update_preferences(
        self,
        *,
        recognition_show_skeleton: bool | None = None,
        recognition_mirror_preview: bool | None = None,
        practice_show_skeleton: bool | None = None,
        practice_mirror_preview: bool | None = None,
    ) -> PreferencesSnapshot:
        """Cập nhật nguyên tử các tùy chọn hiển thị đã whitelist; lỗi giữ nguyên bản lưu trước đó."""
        if (
            recognition_show_skeleton is None
            and recognition_mirror_preview is None
            and practice_show_skeleton is None
            and practice_mirror_preview is None
        ):
            raise PreferencesError(
                422,
                "empty_settings_update",
                "At least one whitelisted display setting must be provided.",
            )

        try:
            with self._database.transaction(immediate=True) as connection:
                current = self._read_from_connection(connection)
                next_rec_show = (
                    current.recognition.show_skeleton
                    if recognition_show_skeleton is None
                    else bool(recognition_show_skeleton)
                )
                next_rec_mirror = (
                    current.recognition.mirror_preview
                    if recognition_mirror_preview is None
                    else bool(recognition_mirror_preview)
                )
                next_prac_show = (
                    current.practice.show_skeleton
                    if practice_show_skeleton is None
                    else bool(practice_show_skeleton)
                )
                next_prac_mirror = (
                    current.practice.mirror_preview
                    if practice_mirror_preview is None
                    else bool(practice_mirror_preview)
                )
                updated_at = _utc_now_iso()

                pairs = (
                    (KEY_RECOGNITION_SHOW_SKELETON, _encode_bool(next_rec_show)),
                    (KEY_RECOGNITION_MIRROR_PREVIEW, _encode_bool(next_rec_mirror)),
                    (KEY_PRACTICE_SHOW_SKELETON, _encode_bool(next_prac_show)),
                    (KEY_PRACTICE_MIRROR_PREVIEW, _encode_bool(next_prac_mirror)),
                    (KEY_SETTINGS_UPDATED_AT, updated_at),
                )
                connection.executemany(
                    """
                    INSERT INTO app_settings (key, value)
                    VALUES (?, ?)
                    ON CONFLICT(key) DO UPDATE SET value = excluded.value
                    """,
                    pairs,
                )
        except PreferencesError:
            raise
        except (sqlite3.Error, StorageError, OSError):
            raise PreferencesError(
                503,
                "settings_persistence_failed",
                "Unable to persist local display settings atomically.",
            ) from None

        return PreferencesSnapshot(
            recognition=DisplayPreferences(
                show_skeleton=next_rec_show,
                mirror_preview=next_rec_mirror,
            ),
            practice=DisplayPreferences(
                show_skeleton=next_prac_show,
                mirror_preview=next_prac_mirror,
            ),
            persisted=True,
            updated_at=updated_at,
        )
