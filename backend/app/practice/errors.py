class PracticeError(Exception):
    """Lỗi điều phối nghiệp vụ Practice có mã HTTP và mã lỗi chuẩn hóa."""

    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
