from typing import Literal

from fastapi import APIRouter, HTTPException, Path as FastAPIPath, Query, Response
from starlette.concurrency import run_in_threadpool

from ..history.errors import HistoryError
from ..history.service import DEFAULT_HISTORY_LIMIT, MAX_HISTORY_LIMIT, HistoryService
from ..schemas.history import (
    DashboardSummaryResponse,
    HistoryDetailResponse,
    HistoryErrorResponse,
    HistoryListResponse,
)


def _http_error(error: HistoryError) -> HTTPException:
    return HTTPException(
        status_code=error.status,
        detail={"code": error.code, "message": str(error)},
        headers={"Cache-Control": "no-store"},
    )


def create_history_router(history_service: HistoryService) -> APIRouter:
    """Router cho API tra cứu lịch sử (chỉ-đọc) và thống kê Dashboard trung thực."""
    router = APIRouter(prefix="/api", tags=["history"])

    @router.get(
        "/history",
        response_model=HistoryListResponse,
        responses={
            422: {"model": HistoryErrorResponse},
            503: {"model": HistoryErrorResponse},
        },
    )
    async def list_history(
        response: Response,
        kind: Literal["recognition", "practice"] | None = Query(
            None,
            description="Optional filter by attempt kind ('recognition' or 'practice').",
        ),
        limit: int = Query(
            DEFAULT_HISTORY_LIMIT,
            ge=1,
            le=MAX_HISTORY_LIMIT,
            description="Maximum items per page (1..100).",
        ),
        offset: int = Query(
            0,
            ge=0,
            description="Zero-based pagination offset.",
        ),
    ) -> HistoryListResponse:
        response.headers["Cache-Control"] = "no-store"
        try:
            payload = await run_in_threadpool(
                history_service.list_history,
                kind=kind,
                limit=limit,
                offset=offset,
            )
        except HistoryError as error:
            raise _http_error(error) from None
        return HistoryListResponse(**payload)

    @router.get(
        "/history/{attempt_id}",
        response_model=HistoryDetailResponse,
        responses={
            404: {"model": HistoryErrorResponse},
            422: {"model": HistoryErrorResponse},
            503: {"model": HistoryErrorResponse},
        },
    )
    async def get_history_detail(
        response: Response,
        attempt_id: int = FastAPIPath(..., ge=1, description="Positive integer attempt ID."),
    ) -> HistoryDetailResponse:
        response.headers["Cache-Control"] = "no-store"
        try:
            payload = await run_in_threadpool(history_service.get_history_detail, attempt_id)
        except HistoryError as error:
            raise _http_error(error) from None
        return HistoryDetailResponse(**payload)

    @router.get(
        "/dashboard/summary",
        response_model=DashboardSummaryResponse,
        responses={
            503: {"model": HistoryErrorResponse},
        },
    )
    async def get_dashboard_summary(response: Response) -> DashboardSummaryResponse:
        response.headers["Cache-Control"] = "no-store"
        try:
            payload = await run_in_threadpool(history_service.get_dashboard_summary)
        except HistoryError as error:
            raise _http_error(error) from None
        return DashboardSummaryResponse(**payload)

    return router
