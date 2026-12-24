class HistoryError(Exception):
    """Lỗi nghiệp vụ hoặc lưu trữ có mã trạng thái rõ ràng cho History và Dashboard."""

    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
