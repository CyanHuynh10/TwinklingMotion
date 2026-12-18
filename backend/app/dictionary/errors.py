class DictionaryError(Exception):
    """Lỗi nghiệp vụ/truy cập tài nguyên của module Từ điển ký hiệu."""

    def __init__(
        self,
        status: int,
        code: str,
        message: str,
        *,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.headers = headers or {}


class ManifestImportError(ValueError):
    """Lỗi xác thực hoặc nhập manifest dữ liệu tham chiếu cục bộ."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
