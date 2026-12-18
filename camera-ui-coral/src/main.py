from __future__ import annotations

import asyncio
import ctypes.util
import glob
import shutil
from collections.abc import Iterator
from typing import Any, cast

from camera_ui_ml import (
    BoxDetector,
    ModelKey,
    ModelUsage,
    detect_objects_in_image,
    normalize_box,
    rename_stored_values,
    requested_threshold,
    reset_stored_settings,
    sensor_used,
)
from camera_ui_sdk import (
    API_EVENT,
    BasePlugin,
    CameraDevice,
    Detection,
    DetectionLabel,
    DeviceStorage,
    ImageMetadata,
    JsonSchema,
    LoggerService,
    ObjectDetectionInterface,
    ObjectDetectionPluginResponse,
    PluginAPI,
    VideoFrameData,
)

from defaults import (
    DEFAULT_OBJECT_MODEL,
    DEFAULT_OPTION,
    DEFAULT_USE_EDGETPU,
    GLOBAL_OPTION,
    LEGACY_DEFAULT_OPTION,
    OBJECT_LABELS,
    OBJECT_MODELS,
    global_hint,
    resolve_model,
)
from model_manager import CoralModelManager
from sensors.object_sensor import CoralObjectSensor


def _edgetpu_status() -> str:
    nodes = sorted(glob.glob("/dev/apex_*"))
    lib = ctypes.util.find_library("edgetpu")
    if nodes and lib:
        return f"Edge TPU ready ({', '.join(nodes)})"
    if nodes:
        return f"Edge TPU present ({', '.join(nodes)}) but the libedgetpu runtime is missing"
    if lib:
        return "runtime installed, no PCIe Edge TPU visible (USB Corals are probed at model load)"
    return "no Edge TPU runtime or device found"


class CoralPlugin(BasePlugin, ObjectDetectionInterface):
    def __init__(self, logger: LoggerService, api: PluginAPI, storage: DeviceStorage[Any]) -> None:
        super().__init__(logger, api, storage)
        self.logger.log(f"Available devices: CPU ({_edgetpu_status()})")
        self.model_manager = CoralModelManager(
            api.storagePath, logger, self._resolve_use_edgetpu, self._resolve_device
        )

        self.object_detectors: dict[str, BoxDetector] = {}
        self.model_usage = ModelUsage({"object": self.object_detectors}, self._wanted_models, logger)
        self._sensors: dict[str, dict[str, Any]] = {}

        self.api.on(API_EVENT.SHUTDOWN, self._on_shutdown)

    @property
    def storage_schema(self) -> list[JsonSchema]:
        return [
            {
                "type": "string",
                "key": "object_model",
                "group": "Models",
                "title": "Object Model",
                "description": "YOLO model for object detection. Used by every camera set to Global.",
                "enumDescriptions": {DEFAULT_OPTION: f"Uses {DEFAULT_OBJECT_MODEL}."},
                "enum": [DEFAULT_OPTION, *OBJECT_MODELS],
                "store": True,
                "defaultValue": DEFAULT_OPTION,
                "required": True,
                "onSet": self._on_object_model_change,
            },
            {
                "type": "boolean",
                "key": "use_edgetpu",
                "group": "Hardware",
                "title": "Use Edge TPU (Coral)",
                "description": (
                    "Run inference on a Coral Edge TPU when available; falls back to CPU otherwise. "
                    f"Status: {_edgetpu_status()}."
                ),
                "store": True,
                "defaultValue": DEFAULT_USE_EDGETPU,
                "onSet": self._on_edgetpu_change,
            },
            {
                "type": "string",
                "key": "device",
                "group": "Hardware",
                "title": "Edge TPU Device",
                "description": (
                    'Which Edge TPU to use when several are attached: "usb", "pci", ":0", ":1" or "usb:0". '
                    "Empty uses the first available."
                ),
                "store": True,
                "defaultValue": "",
                "onSet": self._on_edgetpu_change,
            },
            {
                "type": "string",
                "key": "active_hardware",
                "group": "Hardware",
                "title": "Active Hardware",
                "description": "Hardware currently running inference across loaded models.",
                "readonly": True,
                "store": False,
                "onGet": self._active_hardware,
            },
            {
                "type": "button",
                "key": "reset_defaults",
                "title": "Reset to Defaults",
                "description": "Reset all plugin settings to their default values",
                "color": "danger",
                "onSet": self._reset_settings,
            },
            {
                "type": "button",
                "key": "redownload_models",
                "group": "Models",
                "title": "Re-download Models",
                "description": "Clear the local model cache and download the latest models again.",
                "onSet": self._redownload_models,
            },
        ]

    async def configureCameras(self, cameras: list[CameraDevice]) -> None:
        # the first call with the plugin storage loaded, before any model loads
        await rename_stored_values(self.storage, {LEGACY_DEFAULT_OPTION: DEFAULT_OPTION})
        for camera in cameras:
            await self._add_sensors(camera)

    async def onCameraAdded(self, camera: CameraDevice) -> None:
        await self._add_sensors(camera)

    async def onCameraReleased(self, cameraId: str) -> None:
        sensors = self._sensors.pop(cameraId, {})
        for sensor in sensors.values():
            await sensor.destroy()
        await self.model_usage.release()

    async def get_object_detector(self, model_name: str, *, for_sensor: bool = False) -> BoxDetector:
        if not for_sensor:
            self.model_usage.touch("object", model_name)
        detector = self.object_detectors.get(model_name)
        if not detector:
            # the raw YOLOv9 head is decoded on the host, no in-graph NMS
            detector = BoxDetector(self.model_manager, self.logger, name="object detector", apply_nms=True)
            self.object_detectors[model_name] = detector
            try:
                await detector.initialize(model_name)
            except Exception:
                self.object_detectors.pop(model_name, None)
                raise
            detector.labels = {index: str(label) for index, label in OBJECT_LABELS.items()}
        else:
            await detector.initialize(model_name)
        return detector

    async def objectDetectionSettings(self) -> list[JsonSchema] | None:
        return [
            {
                "type": "string",
                "key": "model",
                "title": "Model",
                "description": "YOLO model for testing.",
                "enumDescriptions": global_hint(self.object_model()),
                "required": True,
                "defaultValue": GLOBAL_OPTION,
                "enum": [GLOBAL_OPTION, *OBJECT_MODELS],
                "store": False,
            },
        ]

    async def testObjectDetection(
        self, image_data: bytes, metadata: ImageMetadata, config: dict[str, Any]
    ) -> ObjectDetectionPluginResponse | None:
        model_name: str = resolve_model(config.get("model"), self.object_model())
        detector = await self.get_object_detector(model_name)
        if not detector.initialized:
            return None
        return await detect_objects_in_image(detector, image_data, metadata, requested_threshold(config))

    async def detectObjects(
        self, frame: VideoFrameData, config: dict[str, Any] | None = None
    ) -> ObjectDetectionPluginResponse | None:
        model_name = resolve_model((config or {}).get("model"), self.object_model())
        detector = await self.get_object_detector(model_name)
        if not detector.initialized:
            return None

        raw = await detector.detect_frame(frame)
        width, height = frame["width"], frame["height"]
        detections: list[Detection] = [
            {
                "label": cast(DetectionLabel, detector.labels.get(cid, "unknown")),
                "confidence": conf,
                "box": normalize_box(box, width, height),
            }
            for cid, conf, box in raw
        ]
        return {"detected": len(detections) > 0, "detections": detections}

    def object_model(self) -> str:
        return resolve_model(self.storage.values.get("object_model"), DEFAULT_OBJECT_MODEL)

    async def _add_sensors(self, camera: CameraDevice) -> None:
        sensors: dict[str, Any] = {}
        self._sensors[camera.id] = sensors

        obj = CoralObjectSensor(self, camera, self.logger)
        sensors["object"] = obj
        await camera.addSensor(obj)

    def _wanted_models(self) -> Iterator[ModelKey]:
        for sensors in self._sensors.values():
            for sensor in sensors.values():
                if sensor_used(sensor):
                    yield from sensor.wanted_models()

    def _active_hardware(self) -> str:
        backends = [
            detector.backend.device
            for detector in self.object_detectors.values()
            if detector.backend is not None
        ]
        if not backends:
            return "No models loaded yet"
        return ", ".join(dict.fromkeys(backends))

    def _resolve_use_edgetpu(self) -> bool:
        return bool(self.storage.values.get("use_edgetpu", DEFAULT_USE_EDGETPU))

    def _resolve_device(self) -> str | None:
        device = str(self.storage.values.get("device", "")).strip()
        return device or None

    async def _on_edgetpu_change(self, new_value: object, old_value: object) -> None:
        if new_value == old_value:
            return
        self.logger.log(f"Edge TPU setting changed ({old_value} -> {new_value}); reloading models")
        await self._reload_models()

    async def _on_object_model_change(self, new_model: str, old_model: str) -> None:
        if new_model == old_model:
            return
        await asyncio.gather(*(sensors["object"].reload() for sensors in self._sensors.values()))
        self.logger.log(f"Object Model changed to {new_model}")

    async def _reload_models(self) -> None:
        await self._close_all()
        self.model_manager.reset()
        await asyncio.gather(
            *(sensor.reload() for sensors in self._sensors.values() for sensor in sensors.values()),
            return_exceptions=True,
        )

    async def _reset_settings(self) -> None:
        await reset_stored_settings(self.storage)
        self.logger.log("Settings reset to defaults")

    async def _redownload_models(self, _new: object = None, _old: object = None) -> None:
        self.logger.log("Re-downloading models (clearing cache)...")
        shutil.rmtree(self.model_manager.model_path, ignore_errors=True)
        await self._reload_models()
        self.logger.success("Models re-downloaded")

    async def _close_all(self) -> None:
        await asyncio.gather(*(d.close() for d in self.object_detectors.values()))
        self.object_detectors.clear()

    async def _on_shutdown(self) -> None:
        self.model_usage.stop()
        for sensors in self._sensors.values():
            for sensor in sensors.values():
                await sensor.destroy()
        self._sensors.clear()

        await self._close_all()


def __main__() -> type[CoralPlugin]:
    return CoralPlugin
