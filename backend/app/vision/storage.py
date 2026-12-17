from pathlib import Path

from ..core.storage import StorageError, resolve_storage_path


def vision_path(storage_root: Path, reference: str) -> Path:
    resolved = resolve_storage_path(storage_root, reference)
    if resolved != storage_root.absolute() / reference:
        raise StorageError("Vision storage references must not redirect.")
    return resolved
