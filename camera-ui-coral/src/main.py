from __future__ import annotations

import asyncio
import ctypes.util
import glob
import shutil
from collections.abc import Iterable, Iterator
from typing import Any, cast

from camera_ui_ml import (
    BoxDetector,
    ModelKey,
    ModelUsage,
    PlateOcr,
    Segmenter,
    detect_faces_in_image,
    detect_objects_in_image,
    detect_plates_in_image,
    normalize_box,
    rename_stored_values,
    requested_threshold,
    reset_stored_settings,
    segment_images,
    sensor_used,
)
from camera_ui_sdk import (
    API_EVENT,
    BasePlugin,
    CameraDevice,
    Detection,
    DetectionLabel,
    DeviceStorage,
    FaceDetection,
    FaceDetectionInterface,
    FaceDetectionPluginResponse,
    ImageMetadata,
    JsonSchema,
    LicensePlateDetection,
    LicensePlateDetectionInterface,
    LicensePlateDetectionPluginResponse,
    LoggerService,
    ObjectDetectionInterface,
    ObjectDetectionPluginResponse,
    PluginAPI,
    SegmentationImage,
    SegmentationInterface,
    SegmentationPluginResponse,
    VideoFrameData,
)

from defaults import (
    DEFAULT_FACE_DETECTOR,
    DEFAULT_LPD_DETECTOR,
    DEFAULT_OBJECT_MODEL,
    DEFAULT_OCR,
    DEFAULT_OPTION,
    DEFAULT_SEGMENTATION_MODEL,
    DEFAULT_USE_EDGETPU,
    FACE_DETECTOR_MODELS,
    GLOBAL_OPTION,
    LEGACY_DEFAULT_OPTION,
    LPD_DETECTOR_MODELS,
    OBJECT_LABELS,
    OBJECT_MODELS,
    OCR_ALPHABET,
    OCR_INPUT_HEIGHT,
    OCR_INPUT_WIDTH,
    OCR_MAX_SLOTS,
    OCR_MODELS,
    OCR_PAD_CHAR,
    SEGMENTATION_MODELS,
    global_hint,
    resolve_model,
)
from model_manager import CoralModelManager
from sensors.face_sensor import CoralFaceSensor
from sensors.lpd_sensor import CoralLPDSensor
from sensors.object_sensor import CoralObjectSensor
from sensors.segmenter_sensor import CoralSegmenterSensor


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


class CoralPlugin(
    BasePlugin,
    ObjectDetectionInterface,
    FaceDetectionInterface,
    SegmentationInterface,
    LicensePlateDetectionInterface,
):
    def __init__(self, logger: LoggerService, api: PluginAPI, storage: DeviceStorage[Any]) -> None:
        super().__init__(logger, api, storage)
        self.logger.log(f"Available devices: CPU ({_edgetpu_status()})")
        self.model_manager = CoralModelManager(
            api.storagePath, logger, self._resolve_use_edgetpu, self._resolve_device
        )

        self.object_detectors: dict[str, BoxDetector] = {}
        self.face_detectors: dict[str, BoxDetector] = {}
        self.segmenters: dict[str, Segmenter] = {}
        self.plate_detectors: dict[str, BoxDetector] = {}
        self.ocr_models: dict[str, PlateOcr] = {}
        self.model_usage = ModelUsage(
            {
                "object": self.object_detectors,
                "face": self.face_detectors,
                "segmenter": self.segmenters,
                "plate": self.plate_detectors,
                "ocr": self.ocr_models,
            },
            self._wanted_models,
            logger,
        )
        self._sensors: dict[str, dict[str, Any]] = {}

        self.api.on(API_EVENT.SHUTDOWN, self._on_shutdown)

    @property
    def storage_schema(self) -> list[JsonSchema]:
        return [
            self._global_model_setting(
                "object_model",
                "Object Model",
                "YOLO model for object detection",
                OBJECT_MODELS,
                DEFAULT_OBJECT_MODEL,
                "object",
            ),
            self._global_model_setting(
                "face_detector_model",
                "Face Detector Model",
                "Face detection model",
                FACE_DETECTOR_MODELS,
                DEFAULT_FACE_DETECTOR,
                "face",
            ),
            self._global_model_setting(
                "plate_detector_model",
                "Plate Detector Model",
                "YOLOv9 model for plate detection",
                LPD_DETECTOR_MODELS,
                DEFAULT_LPD_DETECTOR,
                "lpd",
            ),
            self._global_model_setting(
                "ocr_model",
                "OCR Model",
                "CCT model for plate text recognition",
                OCR_MODELS,
                DEFAULT_OCR,
                "lpd",
            ),
            self._global_model_setting(
                "segmentation_model",
                "Segmentation Model",
                "Model that outlines people, vehicles and animals",
                SEGMENTATION_MODELS,
                DEFAULT_SEGMENTATION_MODEL,
                "segmenter",
            ),
            {
                "type": "boolean",
                "key": "use_edgetpu",
                "group": "Hardware",
                "title": "Use Edge TPU (Coral)",
                "description": (
                    "Run inference on a Coral Edge TPU when available; falls back to CPU otherwise. "
                    "Reading plate text always runs on the CPU. "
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

    async def get_face_detector(self, model_name: str, *, for_sensor: bool = False) -> BoxDetector:
        if not for_sensor:
            self.model_usage.touch("face", model_name)
        detector = self.face_detectors.get(model_name)
        if not detector:
            detector = BoxDetector(self.model_manager, self.logger, name="face detector")
            self.face_detectors[model_name] = detector
            try:
                await detector.initialize(model_name)
            except Exception:
                self.face_detectors.pop(model_name, None)
                raise
        else:
            await detector.initialize(model_name)
        return detector

    async def get_segmenter(self, model_name: str, *, for_sensor: bool = False) -> Segmenter:
        if not for_sensor:
            self.model_usage.touch("segmenter", model_name)
        segmenter = self.segmenters.get(model_name)
        if not segmenter:
            segmenter = Segmenter(self.model_manager, self.logger)
            self.segmenters[model_name] = segmenter
            try:
                await segmenter.initialize(model_name)
            except Exception:
                self.segmenters.pop(model_name, None)
                raise
        else:
            await segmenter.initialize(model_name)
        return segmenter

    async def get_plate_detector(self, model_name: str, *, for_sensor: bool = False) -> BoxDetector:
        if not for_sensor:
            self.model_usage.touch("plate", model_name)
        detector = self.plate_detectors.get(model_name)
        if not detector:
            # the plate graph ends at the raw YOLOv9 head, no in-graph NMS
            detector = BoxDetector(
                self.model_manager,
                self.logger,
                name="plate detector",
                parse="yolov9",
                threshold=0.25,
                apply_nms=True,
            )
            self.plate_detectors[model_name] = detector
            try:
                await detector.initialize(model_name)
            except Exception:
                self.plate_detectors.pop(model_name, None)
                raise
        else:
            await detector.initialize(model_name)
        return detector

    async def get_ocr(self, model_name: str, *, for_sensor: bool = False) -> PlateOcr:
        if not for_sensor:
            self.model_usage.touch("ocr", model_name)
        ocr = self.ocr_models.get(model_name)
        if not ocr:
            ocr = PlateOcr(
                self.model_manager,
                self.logger,
                width=OCR_INPUT_WIDTH,
                height=OCR_INPUT_HEIGHT,
                slots=OCR_MAX_SLOTS,
                alphabet=OCR_ALPHABET,
                pad_char=OCR_PAD_CHAR,
            )
            self.ocr_models[model_name] = ocr
            try:
                await ocr.initialize(model_name)
            except Exception:
                self.ocr_models.pop(model_name, None)
                raise
        else:
            await ocr.initialize(model_name)
        return ocr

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

    async def faceDetectionSettings(self) -> list[JsonSchema] | None:
        return [
            {
                "type": "string",
                "key": "detector_model",
                "title": "Detector Model",
                "description": "Face detection model for testing.",
                "enumDescriptions": global_hint(self.face_detector_model()),
                "required": True,
                "defaultValue": GLOBAL_OPTION,
                "enum": [GLOBAL_OPTION, *FACE_DETECTOR_MODELS],
                "store": False,
            },
        ]

    async def testFaceDetection(
        self, image_data: bytes, metadata: ImageMetadata, config: dict[str, Any]
    ) -> FaceDetectionPluginResponse | None:
        detector_name: str = resolve_model(config.get("detector_model"), self.face_detector_model())

        detector = await self.get_face_detector(detector_name)
        if not detector.initialized:
            return None
        return await detect_faces_in_image(detector, image_data, metadata, requested_threshold(config))

    async def detectFaces(
        self, frame: VideoFrameData, config: dict[str, Any] | None = None
    ) -> FaceDetectionPluginResponse | None:
        cfg = config or {}
        detector_name = resolve_model(cfg.get("detector_model"), self.face_detector_model())

        detector = await self.get_face_detector(detector_name)
        if not detector.initialized:
            return None

        raw = await detector.detect_frame(frame)
        if not raw:
            return {"detected": False, "detections": []}

        width, height = frame["width"], frame["height"]

        detections: list[FaceDetection] = []
        for _cid, conf, box in raw:
            detections.append(
                {
                    "label": "person",
                    "attribute": "face",
                    "confidence": conf,
                    "box": normalize_box(box, width, height),
                }
            )

        return {"detected": len(detections) > 0, "detections": detections}

    async def licensePlateDetectionSettings(self) -> list[JsonSchema] | None:
        return [
            {
                "type": "string",
                "key": "detector_model",
                "title": "Detector Model",
                "description": "YOLOv9 model for plate detection testing.",
                "enumDescriptions": global_hint(self.plate_detector_model()),
                "required": True,
                "defaultValue": GLOBAL_OPTION,
                "enum": [GLOBAL_OPTION, *LPD_DETECTOR_MODELS],
                "store": False,
            },
            {
                "type": "string",
                "key": "ocr_model",
                "title": "OCR Model",
                "description": "CCT model for plate text recognition testing.",
                "enumDescriptions": global_hint(self.ocr_model()),
                "required": True,
                "defaultValue": GLOBAL_OPTION,
                "enum": [GLOBAL_OPTION, *OCR_MODELS],
                "store": False,
            },
        ]

    async def testLicensePlateDetection(
        self, image_data: bytes, metadata: ImageMetadata, config: dict[str, Any]
    ) -> LicensePlateDetectionPluginResponse | None:
        detector_name: str = resolve_model(config.get("detector_model"), self.plate_detector_model())
        ocr_name: str = resolve_model(config.get("ocr_model"), self.ocr_model())

        detector = await self.get_plate_detector(detector_name)
        ocr = await self.get_ocr(ocr_name)
        if not detector.initialized or not ocr.initialized:
            return None
        return await detect_plates_in_image(detector, ocr, image_data, requested_threshold(config))

    async def detectLicensePlates(
        self, frame: VideoFrameData, config: dict[str, Any] | None = None
    ) -> LicensePlateDetectionPluginResponse | None:
        cfg = config or {}
        detector_name = resolve_model(cfg.get("detector_model"), self.plate_detector_model())
        ocr_name = resolve_model(cfg.get("ocr_model"), self.ocr_model())

        detector = await self.get_plate_detector(detector_name)
        ocr = await self.get_ocr(ocr_name)
        if not detector.initialized or not ocr.initialized:
            return None

        raw = await detector.detect_frame(frame)
        if not raw:
            return {"detected": False, "detections": []}

        width, height = frame["width"], frame["height"]
        rgb_bytes = bytes(frame["data"])

        detections: list[LicensePlateDetection] = []
        for _cid, conf, box in raw:
            ocr_result = await ocr.recognize_from_crop(rgb_bytes, width, height, box)
            if ocr_result and ocr_result.text:
                detections.append(
                    {
                        "label": "vehicle",
                        "attribute": "license_plate",
                        "confidence": conf,
                        "plateText": ocr_result.text,
                        "box": normalize_box(box, width, height),
                    }
                )

        return {"detected": len(detections) > 0, "detections": detections}

    async def segmentationSettings(self) -> list[JsonSchema] | None:
        return [
            {
                "type": "string",
                "key": "model",
                "title": "Model",
                "description": "Segmentation model for testing.",
                "enumDescriptions": global_hint(self.segmentation_model()),
                "required": True,
                "defaultValue": GLOBAL_OPTION,
                "enum": [GLOBAL_OPTION, *SEGMENTATION_MODELS],
                "store": False,
            },
        ]

    async def segmentImages(
        self, images: list[SegmentationImage], config: dict[str, Any] | None = None
    ) -> list[SegmentationPluginResponse | None]:
        model_name = resolve_model((config or {}).get("model"), self.segmentation_model())
        segmenter = await self.get_segmenter(model_name)
        if not segmenter.initialized:
            return [None for _ in images]

        results = await segment_images(segmenter, images)
        return [result for result in results]

    def object_model(self) -> str:
        return resolve_model(self.storage.values.get("object_model"), DEFAULT_OBJECT_MODEL)

    def face_detector_model(self) -> str:
        return resolve_model(self.storage.values.get("face_detector_model"), DEFAULT_FACE_DETECTOR)

    def plate_detector_model(self) -> str:
        return resolve_model(self.storage.values.get("plate_detector_model"), DEFAULT_LPD_DETECTOR)

    def ocr_model(self) -> str:
        return resolve_model(self.storage.values.get("ocr_model"), DEFAULT_OCR)

    def segmentation_model(self) -> str:
        return resolve_model(self.storage.values.get("segmentation_model"), DEFAULT_SEGMENTATION_MODEL)

    def _global_model_setting(
        self,
        key: str,
        title: str,
        description: str,
        models: Iterable[str],
        default_model: str,
        sensor: str,
    ) -> JsonSchema:
        async def on_set(new_model: str, old_model: str) -> None:
            if new_model == old_model:
                return
            await asyncio.gather(*(sensors[sensor].reload() for sensors in self._sensors.values()))
            self.logger.log(f"{title} changed to {new_model}")

        return {
            "type": "string",
            "key": key,
            "group": "Models",
            "title": title,
            "description": f"{description}. Used by every camera set to Global.",
            "enumDescriptions": {DEFAULT_OPTION: f"Uses {default_model}."},
            "enum": [DEFAULT_OPTION, *models],
            "store": True,
            "defaultValue": DEFAULT_OPTION,
            "required": True,
            "onSet": on_set,
        }

    async def _add_sensors(self, camera: CameraDevice) -> None:
        sensors: dict[str, Any] = {}
        self._sensors[camera.id] = sensors

        obj = CoralObjectSensor(self, camera, self.logger)
        sensors["object"] = obj
        await camera.addSensor(obj)

        face = CoralFaceSensor(self, camera, self.logger)
        sensors["face"] = face
        await camera.addSensor(face)

        lpd = CoralLPDSensor(self, camera, self.logger)
        sensors["lpd"] = lpd
        await camera.addSensor(lpd)

        segmenter = CoralSegmenterSensor(self, self.logger)
        sensors["segmenter"] = segmenter
        await camera.addSensor(segmenter)

    def _wanted_models(self) -> Iterator[ModelKey]:
        for sensors in self._sensors.values():
            for sensor in sensors.values():
                if sensor_used(sensor):
                    yield from sensor.wanted_models()

    def _active_hardware(self) -> str:
        backends = [
            detector.backend.device
            for detector in (
                *self.object_detectors.values(),
                *self.face_detectors.values(),
                *self.plate_detectors.values(),
                *self.segmenters.values(),
                *self.ocr_models.values(),
            )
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
        await asyncio.gather(
            *(d.close() for d in self.object_detectors.values()),
            *(d.close() for d in self.face_detectors.values()),
            *(d.close() for d in self.plate_detectors.values()),
            *(s.close() for s in self.segmenters.values()),
            *(o.close() for o in self.ocr_models.values()),
        )
        self.object_detectors.clear()
        self.face_detectors.clear()
        self.plate_detectors.clear()
        self.segmenters.clear()
        self.ocr_models.clear()

    async def _on_shutdown(self) -> None:
        self.model_usage.stop()
        for sensors in self._sensors.values():
            for sensor in sensors.values():
                await sensor.destroy()
        self._sensors.clear()

        await self._close_all()


def __main__() -> type[CoralPlugin]:
    return CoralPlugin
