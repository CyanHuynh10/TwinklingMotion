import ntpath
from pathlib import Path, PurePosixPath, PureWindowsPath


class StorageError(ValueError):
    pass


def resolve_storage_path(storage_root: Path, reference: str) -> Path:
    """Resolve a storage-relative file path without creating it."""
    # Từ chối chuỗi rỗng, ký tự null, dấu gạch chéo ngược hoặc dấu hai chấm (ổ đĩa/ADS Windows) trước khi ghép đường dẫn.
    if (
        not isinstance(reference, str)
        or not reference
        or "\\" in reference
        or ":" in reference
        or "\x00" in reference
    ):
        raise StorageError("Invalid storage reference.")

    posix_path = PurePosixPath(reference)
    windows_path = PureWindowsPath(reference)
    # Chặn đường dẫn tuyệt đối, có ổ đĩa/root/UNC Windows, traversal hoặc tên tệp dành riêng trên Windows.
    if (
        not posix_path.parts
        or posix_path.is_absolute()
        or windows_path.is_absolute()
        or bool(windows_path.drive)
        or bool(windows_path.root)
        or any(
            part == ".."
            or ntpath.isreserved(part)
            or bool(PureWindowsPath(part).drive)
            or bool(PureWindowsPath(part).root)
            for part in posix_path.parts
        )
    ):
        raise StorageError("Invalid storage reference.")

    root = storage_root.absolute()
    try:
        if root.resolve() != root:
            raise StorageError("Invalid storage root.")
        target = (root / Path(*posix_path.parts)).resolve()
    except (OSError, RuntimeError):
        raise StorageError("Storage path is unavailable.") from None

    if target == root or not target.is_relative_to(root):
        raise StorageError("Storage reference is outside the data directory.")
    return target
