class RecognitionError(Exception):
    """Lỗi nghiệp vụ hoặc xác thực đầu vào trong luồng nhận diện ký hiệu."""

    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
