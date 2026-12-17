import sqlite3
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .api.health import router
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
        allow_methods=["GET"],
    )
    app.include_router(router)
    return app


app = create_app()
