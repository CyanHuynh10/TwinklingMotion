from fastapi import APIRouter, Request, Response, status

from ..schemas.health import HealthStatus

router = APIRouter(prefix="/api")


@router.get(
    "/health",
    response_model=HealthStatus,
    responses={
        status.HTTP_503_SERVICE_UNAVAILABLE: {
            "model": HealthStatus,
            "description": "SQLite is unavailable.",
        },
    },
)
def health(request: Request, response: Response) -> HealthStatus:
    if request.app.state.database.is_available():
        return HealthStatus(status="ok", database="available")
    response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
    return HealthStatus(status="degraded", database="unavailable")
