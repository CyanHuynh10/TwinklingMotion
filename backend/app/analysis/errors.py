class AnalysisError(Exception):
    """Lỗi có cấu trúc của dịch vụ phân tích chuyển động."""

    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
