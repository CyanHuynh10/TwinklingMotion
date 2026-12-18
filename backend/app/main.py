import sqlite3
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .api.analysis import create_analysis_router
from .api.dictionary import create_dictionary_router
from .api.health import router as health_router
from .api.recognition import create_recognition_router
from .api.vision import create_vision_router
from .core.settings import Settings
from .core.storage import StorageError
from .database.sqlite import Database


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings.from_environment()
    database = Database(settings.storage_root)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        try:
            database.initialize()
        except (sqlite3.Error, StorageError, OSError):
            raise RuntimeError("Unable to initialize local SQLite storage.") from None
        app.state.database = database
        yield

    app = FastAPI(title="TwinklingMotion", lifespan=lifespan)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_methods=["GET", "POST"],
        allow_headers=["Content-Type", "Range"],
        expose_headers=["Accept-Ranges", "Content-Length", "Content-Range"],
    )
    app.include_router(health_router)
    app.include_router(create_dictionary_router(database, settings.storage_root))
    app.include_router(create_vision_router(settings.storage_root, settings.vision))
    app.include_router(create_recognition_router(settings.storage_root, settings.recognition))
    app.include_router(create_analysis_router(database, settings.storage_root, settings.analysis))
    return app


app = create_app()
