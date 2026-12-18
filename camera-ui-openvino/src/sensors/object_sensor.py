from __future__ import annotations

from typing import TYPE_CHECKING, TypedDict

from camera_ui_ml import (
    detect_objects,
    follow_use,
    model_runtime,
    refresh_descriptions,
    rename_stored_values,
    reset_stored_settings,
    sensor_used,
)
from camera_ui_sdk import (
    JsonSchema,
    ObjectDetectorSensor,
    ObjectModelSpec,
    ObjectResult,
    VideoFrameData,
)

from defaults import GLOBAL_OPTION, LEGACY_DEFAULT_OPTION, OBJECT_MODELS, global_hint, resolve_model

if TYPE_CHECKING:
    from camera_ui_ml import ModelKey
    from camera_ui_sdk import CameraDevice, LoggerService

    from main import OpenVinoPlugin


class ObjectStorageValues(TypedDict):
    model: str


class OpenVinoObjectSensor(ObjectDetectorSensor["ObjectStorageValues"]):
    def __init__(
        self,
        plugin: OpenVinoPlugin,
        camera: CameraDevice,
        logger: LoggerService,
        name: str = "OpenVino Object",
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
                "key": "model",
                "title": "Model",
                "description": "YOLO model for object detection.",
                "enumDescriptions": global_hint(self._plugin.object_model()),
                "enum": [GLOBAL_OPTION, *OBJECT_MODELS],
                "store": True,
                "defaultValue": GLOBAL_OPTION,
                "required": True,
                "onSet": self._on_change_model,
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
    def modelSpec(self) -> ObjectModelSpec:
        detector = self._plugin.object_detectors.get(self._model())
        return {
            "input": {"width": 320, "height": 320, "format": "rgb"},
            **model_runtime((detector, "detect")),
        }

    async def detectObjects(self, frame: VideoFrameData) -> ObjectResult:
        detector = self._plugin.object_detectors.get(self._model())
        if detector is None or not detector.initialized:
            return {"detected": False, "detections": []}
        return await detect_objects(detector, frame)

    async def destroy(self) -> None:
        pass

    def wanted_models(self) -> list[ModelKey]:
        return [("object", self._model())]

    async def on_start(self) -> None:
        await rename_stored_values(self.storage, {LEGACY_DEFAULT_OPTION: GLOBAL_OPTION})
        follow_use(self, lambda _used: self._plugin.model_usage.spawn(self.reload))
        await self.reload()

    async def reload(self) -> None:
        if sensor_used(self):
            await self._plugin.get_object_detector(self._model(), for_sensor=True)
        self.updateModelSpec()
        await refresh_descriptions(self.storage, self.storage_schema)
        await self._plugin.model_usage.release()

    async def _on_change_model(self, new_model: str, _old_model: str) -> None:
        if new_model != _old_model:
            await self.reload()
            self._logger.log(f"Object model changed to {self._model()}")

    async def _reset_settings(self) -> None:
        await reset_stored_settings(self.storage)
        self._logger.log("Settings reset to defaults")

    def _model(self) -> str:
        return resolve_model(self.storage.values.get("model"), self._plugin.object_model())
