import argparse
import json
import sys
from dataclasses import asdict
from pathlib import Path

from ..core.settings import Settings
from ..database.sqlite import Database
from .errors import ManifestImportError
from .importer import import_reference_manifest


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m backend.app.dictionary.cli",
        description=(
            "Controlled local importer for verified Sign Dictionary reference manifests "
            "(writes only to SQLite inside storage; never copies or deletes files)."
        ),
    )
    parser.add_argument(
        "--manifest",
        required=True,
        type=Path,
        help="Path to the local JSON reference manifest file.",
    )
    parser.add_argument(
        "--storage-root",
        type=Path,
        default=None,
        help="Optional override for storage root directory (defaults to workspace storage/).",
    )
    parser.add_argument(
        "--confirm-verified-source",
        action="store_true",
        help="Required confirmation that the manifest source and labels have been verified by the user.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Validate manifest, assets, and duplicate rules without modifying SQLite.",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        dest="json_output",
        help="Emit machine-readable JSON output.",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    storage_root = (
        args.storage_root.resolve()
        if args.storage_root is not None
        else Settings.from_environment().storage_root
    )
    database = Database(storage_root)

    try:
        result = import_reference_manifest(
            database,
            storage_root,
            args.manifest.resolve(),
            confirm_verified_source=args.confirm_verified_source,
            dry_run=args.dry_run,
        )
    except ManifestImportError as error:
        payload = {"status": "error", "code": error.code, "message": str(error)}
        if args.json_output:
            print(json.dumps(payload, ensure_ascii=False))
        else:
            print(f"Import failed [{error.code}]: {error}", file=sys.stderr)
        return 1

    output = {"status": "ok", **asdict(result)}
    if args.json_output:
        print(json.dumps(output, ensure_ascii=False))
    else:
        mode_label = "DRY RUN" if result.dry_run else "IMPORTED"
        print(
            f"[{mode_label}] source={result.source_name} entries={result.entries_processed} "
            f"vocabulary_created={result.vocabulary_created} vocabulary_reused={result.vocabulary_reused} "
            f"samples_created={result.samples_created} samples_skipped={result.samples_skipped}"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
