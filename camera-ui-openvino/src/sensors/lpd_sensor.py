from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, TypedDict

from camera_ui_ml import (
    detect_plates,
    follow_use,
    model_runtime,
    refresh_descriptions,
    rename_stored_values,
    reset_stored_settings,
    sensor_used,
)
from camera_ui_sdk import (
    JsonSchema,
    LicensePlateDetectorSensor,
    LicensePlateResult,
    ModelSpec,
    VideoFrameData,
)

from defaults import (
    GLOBAL_OPTION,
    LEGACY_DEFAULT_OPTION,
    LPD_DETECTOR_MODELS,
    OCR_MODELS,
    global_hint,
    resolve_model,
)

if TYPE_CHECKING:
    from camera_ui_ml import ModelKey
    from camera_ui_sdk import CameraDevice, LoggerService

    from main import OpenVinoPlugin


class LPDStorageValues(TypedDict):
    detector_model: str
    ocr_model: str


class OpenVinoLPDSensor(LicensePlateDetectorSensor["LPDStorageValues"]):
    def __init__(
        self,
        plugin: OpenVinoPlugin,
        camera: CameraDevice,
        logger: LoggerService,
        name: str = "OpenVino License Plate",
    ) -> None:
        super().__init__(name)
        self._camera = camera
        self._plugin = plugin
        self._logger = logger

    @property
    def storage_schema(self) -> list[JsonSchema]:
        return [
            {
                "type": "string",
                "key": "detector_model",
                "title": "Detector Model",
                "description": "YOLOv9 model for plate detection.",
                "enumDescriptions": global_hint(self._plugin.plate_detector_model()),
                "enum": [GLOBAL_OPTION, *LPD_DETECTOR_MODELS],
                "store": True,
                "defaultValue": GLOBAL_OPTION,
                "required": True,
                "onSet": self._on_change_detector,
            },
            {
                "type": "string",
                "key": "ocr_model",
                "title": "OCR Model",
                "description": "CCT model for plate text recognition.",
                "enumDescriptions": global_hint(self._plugin.ocr_model()),
                "enum": [GLOBAL_OPTION, *OCR_MODELS],
                "store": True,
                "defaultValue": GLOBAL_OPTION,
                "required": True,
                "onSet": self._on_change_ocr,
            },
            {
                "type": "button",
                "key": "reset_defaults",
                "title": "Reset to Defaults",
                "description": "Reset all settings to their default values",
                "color": "danger",
                "onSet": self._reset_settings,
            },
        ]

    @property
    def modelSpec(self) -> ModelSpec:
        detector_name = self._detector_model()
        size = LPD_DETECTOR_MODELS.get(detector_name, 384)
        return {
            "input": {"width": size, "height": size, "format": "rgb"},
            "triggerLabels": ["vehicle"],
            **model_runtime(
                (self._plugin.plate_detectors.get(detector_name), "detect"),
                (self._plugin.ocr_models.get(self._ocr_model()), "ocr"),
            ),
        }

    async def detectLicensePlates(self, frames: list[VideoFrameData]) -> list[LicensePlateResult]:
        detector = self._plugin.plate_detectors.get(self._detector_model())
        ocr = self._plugin.ocr_models.get(self._ocr_model())

        if detector is None or not detector.initialized or ocr is None or not ocr.initialized:
            return [{"detected": False, "detections": []} for _ in frames]

        return await detect_plates(detector, ocr, frames)

    async def destroy(self) -> None:
        pass

    def wanted_models(self) -> list[ModelKey]:
        return [("plate", self._detector_model()), ("ocr", self._ocr_model())]

    async def on_start(self) -> None:
        await rename_stored_values(self.storage, {LEGACY_DEFAULT_OPTION: GLOBAL_OPTION})
        follow_use(self, lambda _used: self._plugin.model_usage.spawn(self.reload))
        await self.reload()

    async def reload(self) -> None:
        if sensor_used(self):
            await asyncio.gather(
                self._plugin.get_plate_detector(self._detector_model(), for_sensor=True),
                self._plugin.get_ocr(self._ocr_model(), for_sensor=True),
            )
        self.updateModelSpec()
        await refresh_descriptions(self.storage, self.storage_schema)
        await self._plugin.model_usage.release()

    async def _on_change_detector(self, new_model: str, _old_model: str) -> None:
        if new_model != _old_model:
            await self.reload()
            self._logger.log(f"Plate detector changed to {self._detector_model()}")

    async def _on_change_ocr(self, new_model: str, _old_model: str) -> None:
        if new_model != _old_model:
            await self.reload()
            self._logger.log(f"OCR model changed to {self._ocr_model()}")

    async def _reset_settings(self) -> None:
        await reset_stored_settings(self.storage)
        self._logger.log("Settings reset to defaults")

    def _detector_model(self) -> str:
        return resolve_model(self.storage.values.get("detector_model"), self._plugin.plate_detector_model())

    def _ocr_model(self) -> str:
        return resolve_model(self.storage.values.get("ocr_model"), self._plugin.ocr_model())
