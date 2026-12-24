import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager
from pathlib import Path

from .schema import (
    MIGRATION_V1_TO_V2_STATEMENTS,
    SCHEMA_INDEX_STATEMENTS,
    SCHEMA_STATEMENTS,
    SCHEMA_VERSION,
)
from ..core.storage import StorageError, resolve_storage_path

DATABASE_REFERENCE = "database/twinkling-motion.sqlite3"


class Database:
    def __init__(self, storage_root: Path) -> None:
        self.storage_root = storage_root

    @contextmanager
    def transaction(
        self,
        *,
        initialize: bool = False,
        immediate: bool = False,
    ) -> Iterator[sqlite3.Connection]:
        path = resolve_storage_path(self.storage_root, DATABASE_REFERENCE)
        if initialize:
            path.parent.mkdir(parents=True, exist_ok=True)
            path = resolve_storage_path(self.storage_root, DATABASE_REFERENCE)

        mode = "rwc" if initialize else "rw"
        with closing(sqlite3.connect(f"{path.as_uri()}?mode={mode}", uri=True)) as connection:
            connection.execute("PRAGMA foreign_keys = ON")
            connection.execute("BEGIN IMMEDIATE" if (initialize or immediate) else "BEGIN")
            with connection:
                yield connection

    @contextmanager
    def read_only(self) -> Iterator[sqlite3.Connection]:
        """Mở kết nối SQLite chỉ-đọc để truy vấn mà không ghi hoặc tạo tệp DB."""
        path = resolve_storage_path(self.storage_root, DATABASE_REFERENCE)
        with closing(sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True)) as connection:
            connection.execute("PRAGMA query_only = ON")
            yield connection

    def _migrate_v1_to_v2(self, connection: sqlite3.Connection) -> None:
        """Nâng cấp additive từ schema v1 sang v2 trong cùng transaction, giữ nguyên toàn bộ bản ghi và khóa ngoại."""
        existing_columns = {
            str(row[1]) for row in connection.execute("PRAGMA table_info(attempts)").fetchall()
        }
        if "request_id" not in existing_columns:
            connection.execute(MIGRATION_V1_TO_V2_STATEMENTS[0])
        for statement in SCHEMA_INDEX_STATEMENTS:
            connection.execute(statement)
        fk_violations = connection.execute("PRAGMA foreign_key_check").fetchall()
        if fk_violations:
            raise sqlite3.IntegrityError("Foreign key check failed during schema migration.")
        connection.execute("PRAGMA user_version = 2")

    def initialize(self) -> None:
        with self.transaction(initialize=True) as connection:
            version = int(connection.execute("PRAGMA user_version").fetchone()[0])
            if version == SCHEMA_VERSION:
                return
            if version == 0:
                for statement in SCHEMA_STATEMENTS:
                    connection.execute(statement)
                for statement in SCHEMA_INDEX_STATEMENTS:
                    connection.execute(statement)
                connection.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
                return
            if version == 1:
                self._migrate_v1_to_v2(connection)
                return
            raise sqlite3.DatabaseError("Unsupported database schema version.")

    def is_available(self) -> bool:
        try:
            with self.transaction() as connection:
                connection.execute("SELECT 1 FROM app_settings LIMIT 1").fetchone()
        except (sqlite3.Error, StorageError, OSError):
            return False
        return True
