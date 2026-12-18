from __future__ import annotations

from typing import TYPE_CHECKING, TypedDict

from camera_ui_ml import (
    detect_faces,
    follow_use,
    model_runtime,
    refresh_descriptions,
    rename_stored_values,
    reset_stored_settings,
    sensor_used,
)
from camera_ui_sdk import (
    FaceDetectorSensor,
    FaceResult,
    JsonSchema,
    ModelSpec,
    VideoFrameData,
)

from defaults import FACE_DETECTOR_MODELS, GLOBAL_OPTION, LEGACY_DEFAULT_OPTION, global_hint, resolve_model

if TYPE_CHECKING:
    from camera_ui_ml import ModelKey
    from camera_ui_sdk import CameraDevice, LoggerService

    from main import OpenVinoPlugin


class FaceStorageValues(TypedDict):
    detector_model: str


class OpenVinoFaceSensor(FaceDetectorSensor["FaceStorageValues"]):
    def __init__(
        self,
        plugin: OpenVinoPlugin,
        camera: CameraDevice,
        logger: LoggerService,
        name: str = "OpenVino Face",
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
                "description": "Face detection model.",
                "enumDescriptions": global_hint(self._plugin.face_detector_model()),
                "enum": [GLOBAL_OPTION, *FACE_DETECTOR_MODELS],
                "store": True,
                "defaultValue": GLOBAL_OPTION,
                "required": True,
                "onSet": self._on_change_detector,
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
        detector_name = self._model()
        size = FACE_DETECTOR_MODELS.get(detector_name, 320)
        return {
            "input": {"width": size, "height": size, "format": "rgb"},
            "triggerLabels": ["person"],
            **model_runtime((self._plugin.face_detectors.get(detector_name), "detect")),
        }

    async def detectFaces(self, frames: list[VideoFrameData]) -> list[FaceResult]:
        detector = self._plugin.face_detectors.get(self._model())
        if detector is None or not detector.initialized:
            return [{"detected": False, "detections": []} for _ in frames]

        return await detect_faces(detector, frames)

    async def destroy(self) -> None:
        pass

    def wanted_models(self) -> list[ModelKey]:
        return [("face", self._model())]

    async def on_start(self) -> None:
        await rename_stored_values(self.storage, {LEGACY_DEFAULT_OPTION: GLOBAL_OPTION})
        follow_use(self, lambda _used: self._plugin.model_usage.spawn(self.reload))
        await self.reload()

    async def reload(self) -> None:
        if sensor_used(self):
            await self._plugin.get_face_detector(self._model(), for_sensor=True)
        self.updateModelSpec()
        await refresh_descriptions(self.storage, self.storage_schema)
        await self._plugin.model_usage.release()

    async def _on_change_detector(self, new_model: str, _old_model: str) -> None:
        if new_model != _old_model:
            await self.reload()
            self._logger.log(f"Face detector changed to {self._model()}")

    async def _reset_settings(self) -> None:
        await reset_stored_settings(self.storage)
        self._logger.log("Settings reset to defaults")

    def _model(self) -> str:
        return resolve_model(self.storage.values.get("detector_model"), self._plugin.face_detector_model())
