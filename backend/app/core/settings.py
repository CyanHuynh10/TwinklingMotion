import os
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlsplit

from ..alphabet.config import AlphabetConfig
from ..analysis.config import AnalysisConfig
from ..recognition.config import RecognitionConfig
from ..vision.config import VisionConfig

PROJECT_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_ORIGINS = ("http://localhost:5173", "http://127.0.0.1:5173")
ORIGINS_VARIABLE = "TWINKLING_MOTION_CORS_ORIGINS"


@dataclass(frozen=True)
class Settings:
    storage_root: Path = PROJECT_ROOT / "storage"
    cors_origins: tuple[str, ...] = DEFAULT_ORIGINS
    vision: VisionConfig = field(default_factory=VisionConfig)
    recognition: RecognitionConfig = field(default_factory=RecognitionConfig)
    analysis: AnalysisConfig = field(default_factory=AnalysisConfig)
    alphabet: AlphabetConfig = field(default_factory=AlphabetConfig)

    @classmethod
    def from_environment(cls) -> "Settings":
        configured_origins = os.environ.get(ORIGINS_VARIABLE)
        vision = VisionConfig.from_environment()
        recognition = RecognitionConfig.from_environment()
        analysis = AnalysisConfig.from_environment()
        alphabet = AlphabetConfig.from_environment()
        if configured_origins is None:
            return cls(vision=vision, recognition=recognition, analysis=analysis, alphabet=alphabet)

        origins = tuple(origin.strip() for origin in configured_origins.split(","))
        try:
            for origin in origins:
                url = urlsplit(origin)
                if (
                    url.scheme not in {"http", "https"}
                    or url.hostname not in {"localhost", "127.0.0.1", "::1"}
                    or url.username is not None
                    or url.password is not None
                ):
                    raise ValueError
                host = "[::1]" if url.hostname == "::1" else url.hostname
                port = f":{url.port}" if url.port is not None else ""
                if origin != f"{url.scheme}://{host}{port}":
                    raise ValueError
        except ValueError:
            raise ValueError(
                f"{ORIGINS_VARIABLE} requires comma-separated local HTTP origins."
            ) from None
        return cls(
            cors_origins=origins,
            vision=vision,
            recognition=recognition,
            analysis=analysis,
            alphabet=alphabet,
        )
