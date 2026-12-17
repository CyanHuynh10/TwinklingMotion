import ntpath
from pathlib import Path, PurePosixPath


class StorageError(ValueError):
    pass


def resolve_storage_path(storage_root: Path, reference: str) -> Path:
    """Resolve a storage-relative file path without creating it."""
    path = PurePosixPath(reference)
    if (
        not path.parts
        or path.is_absolute()
        or any(part == ".." or ntpath.isreserved(part) for part in path.parts)
        or "\\" in reference
    ):
        raise StorageError("Invalid storage reference.")

    root = storage_root.absolute()
    try:
        if root.resolve() != root:
            raise StorageError("Invalid storage root.")
        target = (root / Path(*path.parts)).resolve()
    except (OSError, RuntimeError):
        raise StorageError("Storage path is unavailable.") from None

    if target == root or not target.is_relative_to(root):
        raise StorageError("Storage reference is outside the data directory.")
    return target
