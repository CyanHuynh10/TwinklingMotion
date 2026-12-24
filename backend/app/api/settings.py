from fastapi import APIRouter, HTTPException, Response
from starlette.concurrency import run_in_threadpool

from ..preferences.errors import PreferencesError
from ..preferences.service import (
    DEFAULT_PRACTICE_PREFERENCES,
    DEFAULT_RECOGNITION_PREFERENCES,
    PreferencesService,
    PreferencesSnapshot,
)
from ..schemas.preferences import (
    AppSettingsResponse,
    AppSettingsUpdateRequest,
    DisplayPreferencesDefaultsSchema,
    DisplayPreferencesSchema,
    SettingsErrorResponse,
    SettingsPolicyMetadataSchema,
)

SETTINGS_POLICY_NOTICE = (
    "Cài đặt chỉ áp dụng cho hiển thị cục bộ (bật/tắt Skeleton và lật gương xem trước riêng cho "
    "Recognition/Practice). Bật lật gương chỉ lật hiển thị trên UI, không đổi pixel gốc gửi API, "
    "không tự bật webcam, không thay đổi chế độ mặc định Real của Practice (Mock luôn opt-in) và "
    "không tùy chỉnh ngưỡng mô hình ML."
)


def _http_error(error: PreferencesError) -> HTTPException:
    return HTTPException(
        status_code=error.status,
        detail={"code": error.code, "message": str(error)},
        headers={"Cache-Control": "no-store"},
    )


def _serialize_preferences(snapshot: PreferencesSnapshot) -> AppSettingsResponse:
    return AppSettingsResponse(
        recognition=DisplayPreferencesSchema(
            show_skeleton=snapshot.recognition.show_skeleton,
            mirror_preview=snapshot.recognition.mirror_preview,
        ),
        practice=DisplayPreferencesSchema(
            show_skeleton=snapshot.practice.show_skeleton,
            mirror_preview=snapshot.practice.mirror_preview,
        ),
        defaults=DisplayPreferencesDefaultsSchema(
            recognition=DisplayPreferencesSchema(**DEFAULT_RECOGNITION_PREFERENCES),
            practice=DisplayPreferencesSchema(**DEFAULT_PRACTICE_PREFERENCES),
        ),
        persisted=snapshot.persisted,
        updated_at=snapshot.updated_at,
        policies=SettingsPolicyMetadataSchema(notice=SETTINGS_POLICY_NOTICE),
    )


def create_settings_router(preferences_service: PreferencesService) -> APIRouter:
    """Router cho GET/POST /api/settings quản lý tùy chọn hiển thị cục bộ trong app_settings."""
    router = APIRouter(prefix="/api/settings", tags=["settings"])

    @router.get(
        "",
        response_model=AppSettingsResponse,
        responses={
            503: {"model": SettingsErrorResponse},
        },
    )
    async def get_settings(response: Response) -> AppSettingsResponse:
        response.headers["Cache-Control"] = "no-store"
        try:
            snapshot = await run_in_threadpool(preferences_service.get_preferences)
        except PreferencesError as error:
            raise _http_error(error) from None
        return _serialize_preferences(snapshot)

    @router.post(
        "",
        response_model=AppSettingsResponse,
        responses={
            422: {"model": SettingsErrorResponse},
            503: {"model": SettingsErrorResponse},
        },
    )
    async def update_settings(
        payload: AppSettingsUpdateRequest,
        response: Response,
    ) -> AppSettingsResponse:
        response.headers["Cache-Control"] = "no-store"
        try:
            snapshot = await run_in_threadpool(
                preferences_service.update_preferences,
                recognition_show_skeleton=(
                    payload.recognition.show_skeleton if payload.recognition is not None else None
                ),
                recognition_mirror_preview=(
                    payload.recognition.mirror_preview if payload.recognition is not None else None
                ),
                practice_show_skeleton=(
                    payload.practice.show_skeleton if payload.practice is not None else None
                ),
                practice_mirror_preview=(
                    payload.practice.mirror_preview if payload.practice is not None else None
                ),
            )
        except PreferencesError as error:
            raise _http_error(error) from None
        return _serialize_preferences(snapshot)

    return router
