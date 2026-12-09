from __future__ import annotations

from typing import TYPE_CHECKING

from camera_ui_ml import embed_faces, follow_use, model_runtime, sensor_used
from camera_ui_sdk import (
    FaceEmbedderSensor,
    FaceEmbeddingResult,
    ModelSpec,
    VideoFrameData,
)

from defaults import FACE_EMBEDDER_CROP_SIZE, FACE_LANDMARK_MODEL

if TYPE_CHECKING:
    from camera_ui_ml import ModelKey
    from camera_ui_sdk import LoggerService

    from main import OpenVinoPlugin


class OpenVinoFaceEmbedderSensor(FaceEmbedderSensor):
    def __init__(
        self, plugin: OpenVinoPlugin, logger: LoggerService, name: str = "OpenVino Face Embedder"
    ) -> None:
        super().__init__(name)
        self._plugin = plugin
        self._logger = logger

    @property
    def modelSpec(self) -> ModelSpec:
        space = self._plugin.face_embedder_space()
        return {
            # padded crop, wider than the head's input: landmarks need the context, the warp the pixels
            "input": {"width": FACE_EMBEDDER_CROP_SIZE, "height": FACE_EMBEDDER_CROP_SIZE, "format": "rgb"},
            "triggerLabels": [],
            "embeddingModel": space,
            **model_runtime(
                (self._plugin.face_landmarkers.get(FACE_LANDMARK_MODEL), "landmarks"),
                (self._plugin.face_embedders.get(space), "embed"),
            ),
        }

    async def embedFaces(self, frames: list[VideoFrameData]) -> list[FaceEmbeddingResult]:
        space = self._plugin.face_embedder_space()
        embedder = self._plugin.face_embedders.get(space)
        landmarker = self._plugin.face_landmarkers.get(FACE_LANDMARK_MODEL)

        if embedder is None or not embedder.initialized or landmarker is None or not landmarker.initialized:
            return [{"embedding": [], "embeddingModel": space} for _ in frames]

        return await embed_faces(landmarker, embedder, frames, space)

    async def destroy(self) -> None:
        pass

    def wanted_models(self) -> list[ModelKey]:
        return [("faceEmbedder", self._plugin.face_embedder_space()), ("faceLandmarker", FACE_LANDMARK_MODEL)]

    async def on_start(self) -> None:
        follow_use(self, lambda _used: self._plugin.model_usage.spawn(self.reload))
        await self.reload()

    async def reload(self) -> None:
        if sensor_used(self):
            await self._plugin.get_face_embedder(self._plugin.face_embedder_space(), for_sensor=True)
            await self._plugin.get_face_landmarker(for_sensor=True)
        self.updateModelSpec()
        await self._plugin.model_usage.release()
