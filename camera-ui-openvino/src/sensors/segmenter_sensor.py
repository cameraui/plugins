from __future__ import annotations

from typing import TYPE_CHECKING, TypedDict

from camera_ui_ml import (
    follow_use,
    model_runtime,
    refresh_descriptions,
    rename_stored_values,
    reset_stored_settings,
    segment_objects,
    sensor_used,
)
from camera_ui_sdk import (
    JsonSchema,
    ModelSpec,
    SegmentationFrame,
    SegmentationResult,
    SegmenterSensor,
)

from defaults import GLOBAL_OPTION, LEGACY_DEFAULT_OPTION, SEGMENTATION_MODELS, global_hint, resolve_model

if TYPE_CHECKING:
    from camera_ui_ml import ModelKey
    from camera_ui_sdk import LoggerService

    from main import OpenVinoPlugin


class SegmenterStorageValues(TypedDict):
    model: str


class OpenVinoSegmenterSensor(SegmenterSensor["SegmenterStorageValues"]):
    def __init__(
        self, plugin: OpenVinoPlugin, logger: LoggerService, name: str = "OpenVino Segmenter"
    ) -> None:
        super().__init__(name)
        self._plugin = plugin
        self._logger = logger

    @property
    def storage_schema(self) -> list[JsonSchema]:
        return [
            {
                "type": "string",
                "key": "model",
                "title": "Model",
                "description": "Model that outlines people, vehicles and animals.",
                "enumDescriptions": global_hint(self._plugin.segmentation_model()),
                "enum": [GLOBAL_OPTION, *SEGMENTATION_MODELS],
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
    def modelSpec(self) -> ModelSpec:
        return {
            "input": {"width": 320, "height": 320, "format": "rgb"},
            "triggerLabels": ["person", "vehicle", "animal"],
            **model_runtime((self._plugin.segmenters.get(self._model()), "segment")),
        }

    async def segmentObjects(self, frames: list[SegmentationFrame]) -> list[SegmentationResult]:
        segmenter = self._plugin.segmenters.get(self._model())
        if segmenter is None or not segmenter.initialized:
            return [{} for _ in frames]
        return await segment_objects(segmenter, frames)

    async def destroy(self) -> None:
        pass

    def wanted_models(self) -> list[ModelKey]:
        return [("segmenter", self._model())]

    async def on_start(self) -> None:
        await rename_stored_values(self.storage, {LEGACY_DEFAULT_OPTION: GLOBAL_OPTION})
        follow_use(self, lambda _used: self._plugin.model_usage.spawn(self.reload))
        await self.reload()

    async def reload(self) -> None:
        if sensor_used(self):
            await self._plugin.get_segmenter(self._model(), for_sensor=True)
        self.updateModelSpec()
        await refresh_descriptions(self.storage, self.storage_schema)
        await self._plugin.model_usage.release()

    async def _on_change_model(self, new_model: str, _old_model: str) -> None:
        if new_model != _old_model:
            await self.reload()
            self._logger.log(f"Segmentation model changed to {self._model()}")

    async def _reset_settings(self) -> None:
        await reset_stored_settings(self.storage)
        self._logger.log("Settings reset to defaults")

    def _model(self) -> str:
        return resolve_model(self.storage.values.get("model"), self._plugin.segmentation_model())
