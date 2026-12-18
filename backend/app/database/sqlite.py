import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager
from pathlib import Path

from .schema import SCHEMA_STATEMENTS, SCHEMA_VERSION
from ..core.storage import StorageError, resolve_storage_path

DATABASE_REFERENCE = "database/twinkling-motion.sqlite3"


class Database:
    def __init__(self, storage_root: Path) -> None:
        self.storage_root = storage_root

    @contextmanager
    def transaction(self, *, initialize: bool = False) -> Iterator[sqlite3.Connection]:
        path = resolve_storage_path(self.storage_root, DATABASE_REFERENCE)
        if initialize:
            path.parent.mkdir(parents=True, exist_ok=True)
            path = resolve_storage_path(self.storage_root, DATABASE_REFERENCE)

        mode = "rwc" if initialize else "rw"
        with closing(sqlite3.connect(f"{path.as_uri()}?mode={mode}", uri=True)) as connection:
            connection.execute("PRAGMA foreign_keys = ON")
            connection.execute("BEGIN IMMEDIATE" if initialize else "BEGIN")
            with connection:
                yield connection

    @contextmanager
    def read_only(self) -> Iterator[sqlite3.Connection]:
        """Mở kết nối SQLite chỉ-đọc để truy vấn mà không ghi hoặc tạo tệp DB."""
        path = resolve_storage_path(self.storage_root, DATABASE_REFERENCE)
        with closing(sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True)) as connection:
            connection.execute("PRAGMA query_only = ON")
            yield connection

    def initialize(self) -> None:
        with self.transaction(initialize=True) as connection:
            version = connection.execute("PRAGMA user_version").fetchone()[0]
            if version == SCHEMA_VERSION:
                return
            if version != 0:
                raise sqlite3.DatabaseError("Unsupported database schema version.")
            for statement in SCHEMA_STATEMENTS:
                connection.execute(statement)
            connection.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")

    def is_available(self) -> bool:
        try:
            with self.transaction() as connection:
                connection.execute("SELECT 1 FROM app_settings LIMIT 1").fetchone()
        except (sqlite3.Error, StorageError, OSError):
            return False
        return True
