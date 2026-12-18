from pathlib import Path, PurePosixPath

from ..core.storage import StorageError, resolve_storage_path

REFERENCES_ROOT_SEGMENT = "references"


def _is_link_or_junction(path: Path) -> bool:
    if path.is_symlink():
        return True
    is_junction = getattr(path, "is_junction", None)
    return bool(is_junction and is_junction())


def resolve_reference_path(storage_root: Path, reference: str) -> Path:
    """Giải đường dẫn tương đối chỉ trong phạm vi storage/references, chặn traversal và symlink/junction."""
    if not isinstance(reference, str) or not reference:
        raise StorageError("Invalid reference storage path.")

    # Từ chối đường dẫn có dấu gạch chéo đầu/cuối, rỗng giữa hai dấu '/', hoặc segment '.' / '..'.
    raw_segments = reference.split("/")
    if any(segment in ("", ".", "..") for segment in raw_segments):
        raise StorageError("Reference storage path must be a normalized relative POSIX path.")

    if len(raw_segments) < 2 or raw_segments[0] != REFERENCES_ROOT_SEGMENT:
        raise StorageError("Reference assets must stay inside storage/references.")

    resolved = resolve_storage_path(storage_root, reference)
    root = storage_root.absolute()
    posix_path = PurePosixPath(reference)
    expected = root / Path(*posix_path.parts)
    references_root = root / REFERENCES_ROOT_SEGMENT

    # Chặn mọi chuyển hướng qua symlink/junction trên các thư mục trung gian hoặc tệp đích.
    current = expected
    while current != root:
        if _is_link_or_junction(current):
            raise StorageError("Reference storage path must not use symbolic links or junctions.")
        current = current.parent

    if resolved != expected or not resolved.is_relative_to(references_root):
        raise StorageError("Reference storage path must stay inside storage/references without redirection.")

    return resolved
