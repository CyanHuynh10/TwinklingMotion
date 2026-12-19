class AlphabetError(Exception):
    """Lỗi có cấu trúc của luồng nhận diện chữ cái theo từng ảnh."""

    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
