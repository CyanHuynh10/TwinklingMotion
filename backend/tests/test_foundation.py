import asyncio
import http.client
import json
import os
import socket
import sqlite3
import threading
import time
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import uvicorn

from backend.app.core.settings import ORIGINS_VARIABLE, Settings
from backend.app.core.storage import StorageError, resolve_storage_path
from backend.app.database.sqlite import DATABASE_REFERENCE, Database
from backend.app.main import create_app


class DatabaseTests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(TemporaryDirectory())
        self.storage = Path(folder).resolve() / "storage"
        self.database = Database(self.storage)

    def test_schema_is_idempotent_and_transactions_roll_back(self):
        self.database.initialize()
        self.assertTrue((self.storage / DATABASE_REFERENCE).is_file())
        with self.database.transaction() as connection:
            tables = connection.execute(
                "SELECT name FROM sqlite_schema WHERE type = 'table'"
            ).fetchall()
            self.assertEqual(
                {name for (name,) in tables},
                {"vocabulary", "reference_samples", "attempts", "attempt_results", "app_settings"},
            )
            connection.execute("INSERT INTO vocabulary (term) VALUES (?)", ("sample",))
        self.database.initialize()

        with self.assertRaises(sqlite3.IntegrityError):
            with self.database.transaction() as connection:
                connection.execute("INSERT INTO app_settings VALUES (?, ?)", ("rolled_back", "yes"))
                connection.execute(
                    "INSERT INTO reference_samples (vocabulary_id, video_path) VALUES (?, ?)",
                    (999, "references/sample.mp4"),
                )

        with self.database.transaction() as connection:
            self.assertEqual(connection.execute("SELECT term FROM vocabulary").fetchall(), [("sample",)])
            self.assertEqual(connection.execute("SELECT * FROM app_settings").fetchall(), [])
        with self.assertRaises(sqlite3.ProgrammingError):
            connection.execute("SELECT 1")

    def test_storage_boundary_and_unavailable_database(self):
        self.assertEqual(
            resolve_storage_path(self.storage, "references/sample.mp4"),
            self.storage / "references" / "sample.mp4",
        )
        unsafe_references = (
            "../outside.db",
            "a/../../outside.db",
            "/outside.db",
            "C:/outside.db",
            "a\\..\\outside.db",
            "NUL",
            "references/file.db:stream",
        )
        for reference in unsafe_references:
            with self.subTest(reference=reference), self.assertRaises(StorageError):
                resolve_storage_path(self.storage, reference)
        self.assertFalse(self.database.is_available())
        self.assertFalse(self.storage.exists())
        self.storage.mkdir()
        (self.storage / "database").write_text("not a directory", encoding="utf-8")
        with self.assertRaises(OSError):
            self.database.initialize()

    def test_startup_error_does_not_expose_local_path(self):
        self.storage.write_text("not a directory", encoding="utf-8")
        app = create_app(Settings(storage_root=self.storage))

        async def start():
            async with app.router.lifespan_context(app):
                self.fail("Startup succeeded without usable storage")

        with self.assertRaisesRegex(
            RuntimeError, r"^Unable to initialize local SQLite storage\.$"
        ) as error:
            asyncio.run(start())
        self.assertTrue(error.exception.__suppress_context__)


class SettingsTests(unittest.TestCase):
    def test_configured_origins_are_exact_local_origins(self):
        with patch.dict(os.environ, {ORIGINS_VARIABLE: "http://localhost:3000, http://[::1]:3000"}):
            self.assertEqual(
                Settings.from_environment().cors_origins,
                ("http://localhost:3000", "http://[::1]:3000"),
            )
        invalid_origins = ("*", "https://example.com", "http://localhost:5173/path",
                           "http://user@localhost", "")
        for origin in invalid_origins:
            with self.subTest(origin=origin), patch.dict(os.environ, {ORIGINS_VARIABLE: origin}):
                with self.assertRaisesRegex(ValueError, ORIGINS_VARIABLE):
                    Settings.from_environment()


class HealthTests(unittest.TestCase):
    def test_health_openapi_cors_and_database_failure(self):
        folder = self.enterContext(TemporaryDirectory())
        storage = Path(folder).resolve() / "storage"
        origin = "http://localhost:3000"
        app = create_app(Settings(storage_root=storage, cors_origins=(origin,)))
        server = uvicorn.Server(uvicorn.Config(app, log_level="warning", lifespan="on"))
        listener = self.enterContext(socket.socket())
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
        worker = threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
        worker.start()
        self.addCleanup(self.stop_server, server, worker)

        deadline = time.monotonic() + 10
        while worker.is_alive() and not server.started and time.monotonic() < deadline:
            time.sleep(0.02)
        self.assertTrue(server.started, "Local ASGI server did not start")

        def request(method, path, headers=None):
            connection = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
            try:
                connection.request(method, path, headers=headers or {})
                response = connection.getresponse()
                return response.status, response.headers, response.read()
            finally:
                connection.close()

        status, headers, body = request("GET", "/api/health", {"Origin": origin})
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body), {"status": "ok", "database": "available"})
        self.assertEqual(headers.get("Access-Control-Allow-Origin"), origin)

        status, headers, _ = request("OPTIONS", "/api/health", {
            "Origin": origin, "Access-Control-Request-Method": "GET",
        })
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("Access-Control-Allow-Origin"), origin)
        _, headers, _ = request("GET", "/api/health", {"Origin": "https://example.com"})
        self.assertIsNone(headers.get("Access-Control-Allow-Origin"))

        status, _, body = request("GET", "/openapi.json")
        self.assertEqual(status, 200)
        operations = json.loads(body)["paths"]
        self.assertEqual(set(operations), {"/api/health"})
        self.assertIn("503", operations["/api/health"]["get"]["responses"])

        database_file = storage / DATABASE_REFERENCE
        database_file.rename(database_file.with_suffix(".offline"))
        status, _, body = request("GET", "/api/health")
        self.assertEqual(status, 503)
        self.assertEqual(json.loads(body), {"status": "degraded", "database": "unavailable"})
        self.assertFalse(database_file.exists())

    def stop_server(self, server, worker):
        server.should_exit = True
        worker.join(timeout=10)
        self.assertFalse(worker.is_alive(), "Local ASGI server did not stop")
