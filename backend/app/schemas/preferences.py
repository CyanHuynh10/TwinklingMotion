from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, StrictBool, model_validator


class SettingsErrorDetail(BaseModel):
    code: str
    message: str


class SettingsErrorResponse(BaseModel):
    detail: SettingsErrorDetail


class DisplayPreferencesSchema(BaseModel):
    """Cấu hình hiển thị cho từng trang (chỉ whitelist boolean hiển thị)."""

    model_config = ConfigDict(extra="forbid")

    show_skeleton: StrictBool
    mirror_preview: StrictBool


class DisplayPreferencesDefaultsSchema(BaseModel):
    recognition: DisplayPreferencesSchema
    practice: DisplayPreferencesSchema


class SettingsPolicyMetadataSchema(BaseModel):
    single_local_profile: Literal[True] = True
    mirror_affects_preview_only: Literal[True] = True
    raw_input_mirrored_default: Literal[False] = False
    practice_default_mode: Literal["real"] = "real"
    practice_mock_mode_opt_in_only: Literal[True] = True
    auto_start_camera: Literal[False] = False
    persists_device_ids_or_secrets: Literal[False] = False
    ml_thresholds_configurable: Literal[False] = False
    notice: str


class AppSettingsResponse(BaseModel):
    """Hợp đồng GET/POST /api/settings cho một hồ sơ cục bộ."""

    recognition: DisplayPreferencesSchema
    practice: DisplayPreferencesSchema
    defaults: DisplayPreferencesDefaultsSchema
    persisted: bool
    updated_at: str | None
    policies: SettingsPolicyMetadataSchema


class DisplayPreferencesUpdateSchema(BaseModel):
    """Cập nhật một hoặc hai trường boolean whitelist; từ chối null, sai kiểu hoặc trường lạ."""

    model_config = ConfigDict(extra="forbid")

    show_skeleton: StrictBool | None = None
    mirror_preview: StrictBool | None = None

    @model_validator(mode="before")
    @classmethod
    def _reject_null_and_empty(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            raise ValueError("Settings section must be a JSON object.")
        if not data:
            raise ValueError("Settings section must provide at least one boolean field.")
        for key, value in data.items():
            if value is None:
                raise ValueError(f"Setting '{key}' must be a strict boolean, not null.")
        return data


class AppSettingsUpdateRequest(BaseModel):
    """Yêu cầu cập nhật nguyên tử cấu hình hiển thị Recognition và/hoặc Practice."""

    model_config = ConfigDict(extra="forbid")

    recognition: DisplayPreferencesUpdateSchema | None = None
    practice: DisplayPreferencesUpdateSchema | None = None

    @model_validator(mode="before")
    @classmethod
    def _reject_null_sections_and_empty(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            raise ValueError("Settings update payload must be a JSON object.")
        if not data:
            raise ValueError("Settings update payload must specify 'recognition' and/or 'practice'.")
        for key, value in data.items():
            if value is None:
                raise ValueError(f"Section '{key}' must be an object, not null.")
        return data
