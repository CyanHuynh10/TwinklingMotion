SCHEMA_VERSION = 1

SCHEMA_STATEMENTS = (
    """
    CREATE TABLE IF NOT EXISTS vocabulary (
        id INTEGER PRIMARY KEY,
        term TEXT NOT NULL UNIQUE
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS reference_samples (
        id INTEGER PRIMARY KEY,
        vocabulary_id INTEGER NOT NULL REFERENCES vocabulary(id),
        video_path TEXT,
        landmarks_path TEXT,
        CHECK (video_path IS NOT NULL OR landmarks_path IS NOT NULL)
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS attempts (
        id INTEGER PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('recognition', 'practice')),
        reference_sample_id INTEGER REFERENCES reference_samples(id),
        recording_path TEXT,
        landmarks_path TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS attempt_results (
        attempt_id INTEGER PRIMARY KEY REFERENCES attempts(id),
        vocabulary_id INTEGER REFERENCES vocabulary(id),
        details_json TEXT NOT NULL CHECK (json_valid(details_json))
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY NOT NULL,
        value TEXT NOT NULL
    )
    """,
)
