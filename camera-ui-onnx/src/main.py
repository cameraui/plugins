from __future__ import annotations

import asyncio
import os
import platform
import shutil
from collections.abc import Iterable
from typing import Any, cast

import onnxruntime as ort
from camera_ui_ml import (
    BoxDetector,
    Embedder,
    LandmarkDetector,
    PersonEmbedder,
    PlateOcr,
    Segmenter,
    decode_image,
    detect_faces_in_image,
    detect_objects_in_image,
    detect_plates_in_image,
    embed_face_images,
    embed_person_images,
    normalize_box,
    rename_stored_values,
    requested_threshold,
    reset_stored_settings,
    segment_images,
)
from camera_ui_ml.detectors.clip import ClipEncoder
from camera_ui_sdk import (
    API_EVENT,
    BasePlugin,
    CameraDevice,
    ClipDetectionInterface,
    ClipDetectionPluginResponse,
    ClipTextEmbeddingResult,
    Detection,
    DetectionLabel,
    DeviceStorage,
    FaceDetection,
    FaceDetectionInterface,
    FaceDetectionPluginResponse,
    FaceEmbeddingInterface,
    FaceEmbeddingPluginResponse,
    ImageMetadata,
    JsonSchema,
    LicensePlateDetection,
    LicensePlateDetectionInterface,
    LicensePlateDetectionPluginResponse,
    LoggerService,
    ObjectDetectionInterface,
    ObjectDetectionPluginResponse,
    PersonEmbeddingInterface,
    PersonEmbeddingPluginResponse,
    PluginAPI,
    Point,
    SegmentationImage,
    SegmentationInterface,
    SegmentationPluginResponse,
    VideoFrameData,
)

from defaults import (
    CLIP_VISION_MODELS,
    DEFAULT_CLIP_VISION,
    DEFAULT_EXECUTION_PROVIDER,
    DEFAULT_FACE_DETECTOR,
    DEFAULT_FACE_EMBEDDER,
    DEFAULT_LPD_DETECTOR,
    DEFAULT_OBJECT_MODEL,
    DEFAULT_OCR,
    DEFAULT_OPTION,
    DEFAULT_SEGMENTATION_MODEL,
    EXECUTION_PROVIDERS,
    FACE_DETECTOR_MODELS,
    FACE_EMBEDDER_MODELS,
    FACE_EMBEDDERS,
    FACE_LANDMARK_MODEL,
    FEATURE_PROVIDERS,
    GLOBAL_OPTION,
    LEGACY_DEFAULT_OPTION,
    LEGACY_EXECUTION_PROVIDERS,
    LPD_DETECTOR_MODELS,
    MODEL_FEATURES,
    OBJECT_MODELS,
    OCR_ALPHABET,
    OCR_INPUT_HEIGHT,
    OCR_INPUT_WIDTH,
    OCR_MAX_SLOTS,
    OCR_MODELS,
    OCR_PAD_CHAR,
    PERSON_EMBEDDER_HEIGHT,
    PERSON_EMBEDDER_MODEL,
    PERSON_EMBEDDER_WIDTH,
    SEGMENTATION_MODELS,
    clip_family,
    clip_score_band,
    clip_text_for,
    global_hint,
    resolve_model,
)
from gpu_memory import gpu_memory_summary
from model_manager import OnnxModelManager, ProviderList
from sensors.clip_sensor import ONNXClipSensor
from sensors.face_embedder_sensor import ONNXFaceEmbedderSensor
from sensors.face_sensor import ONNXFaceSensor
from sensors.lpd_sensor import ONNXLPDSensor
from sensors.object_sensor import ONNXObjectSensor
from sensors.person_embedder_sensor import ONNXPersonEmbedderSensor
from sensors.segmenter_sensor import ONNXSegmenterSensor


class ONNXPlugin(
    BasePlugin,
    ObjectDetectionInterface,
    FaceDetectionInterface,
    FaceEmbeddingInterface,
    PersonEmbeddingInterface,
    SegmentationInterface,
    LicensePlateDetectionInterface,
    ClipDetectionInterface,
):
    def __init__(self, logger: LoggerService, api: PluginAPI, storage: DeviceStorage[Any]) -> None:
        super().__init__(logger, api, storage)
        self.logger.log(f"Available providers: {', '.join(ort.get_available_providers())}")
        self.model_manager = OnnxModelManager(api.storagePath, logger, self._resolve_provider_lists)

        self.object_detectors: dict[str, BoxDetector] = {}
        self.face_detectors: dict[str, BoxDetector] = {}
        self.face_embedders: dict[str, Embedder] = {}
        self.person_embedders: dict[str, PersonEmbedder] = {}
        self.segmenters: dict[str, Segmenter] = {}
        self.face_landmarkers: dict[str, LandmarkDetector] = {}
        self.plate_detectors: dict[str, BoxDetector] = {}
        self.ocr_models: dict[str, PlateOcr] = {}
        self.clip_encoders: dict[str, ClipEncoder] = {}

        self._sensors: dict[str, dict[str, Any]] = {}
        self._warned_provider: str | None = None

        self.api.on(API_EVENT.FINISH_LAUNCHING, self._on_start)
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
                "type": "string",
                "key": "clip_vision_model",
                "group": "Models",
                "title": "CLIP Vision Model",
                "description": f"CLIP model for semantic-search embeddings (Default: {DEFAULT_CLIP_VISION}), shared by every camera. Changing it requires reindexing the recordings.",
                "enum": [DEFAULT_OPTION, *CLIP_VISION_MODELS],
                "store": True,
                "defaultValue": DEFAULT_OPTION,
                "required": True,
                "onSet": self._on_clip_model_change,
            },
            {
                "type": "string",
                "key": "face_embedder_model",
                "group": "Models",
                "title": "Face Embedding Model",
                "description": f"Model that turns a face into a vector (Default: {DEFAULT_FACE_EMBEDDER}), shared by every camera. Changing it means the enrolled faces are embedded again.",
                "enum": [DEFAULT_OPTION, *FACE_EMBEDDER_MODELS],
                "store": True,
                "defaultValue": DEFAULT_OPTION,
                "required": True,
                "onSet": self._on_face_embedder_change,
            },
            self._feature_setting(
                "face_recognition",
                "faceEmbedder",
                "Face Recognition",
                "Load the face recognition and face landmark models. Faces are still detected when off.",
            ),
            self._feature_setting(
                "license_plates",
                "lpd",
                "License Plates",
                "Load the plate detector and plate reading (OCR) models.",
            ),
            self._feature_setting(
                "person_reid",
                "personEmbedder",
                "Person Re-ID",
                "Load the person re-identification model, used to find people by their clothing.",
            ),
            self._feature_setting(
                "segmentation",
                "segmenter",
                "Segmentation",
                "Load the segmentation model, used to outline what you click in the player.",
            ),
            self._feature_setting(
                "clip",
                "clip",
                "CLIP Semantic Search",
                "Load the CLIP vision and text models for semantic search. The largest models in this plugin.",
            ),
            {
                "type": "string",
                "key": "execution_provider",
                "group": "Hardware",
                "title": "Execution Provider",
                "description": (
                    "Hardware backend for inference. 'Auto' selects CUDA on Linux/Windows "
                    "(x86_64), CPU otherwise. 'TensorRT' uses the NVIDIA TensorRT provider "
                    "(slower first run while it builds/caches an engine). Always falls back to CPU. "
                    f"Available on this system: {', '.join(ort.get_available_providers())}."
                ),
                "enum": EXECUTION_PROVIDERS,
                "store": True,
                "defaultValue": DEFAULT_EXECUTION_PROVIDER,
                "required": True,
                "onSet": self._on_provider_change,
            },
            self._feature_provider_setting("object", "object", "Object Detection"),
            self._feature_provider_setting("face", "face", "Face Detection"),
            self._feature_provider_setting("face_recognition", "faceEmbedder", "Face Recognition"),
            self._feature_provider_setting("license_plates", "lpd", "License Plates"),
            self._feature_provider_setting("person_reid", "personEmbedder", "Person Re-ID"),
            self._feature_provider_setting("segmentation", "segmenter", "Segmentation"),
            self._feature_provider_setting("clip", "clip", "CLIP Semantic Search"),
            {
                "type": "number",
                "key": "gpu_mem_limit",
                "group": "Hardware",
                "title": "GPU Memory Limit (MB)",
                "description": (
                    "Caps the CUDA memory arena of each model session, not the plugin's total: every "
                    "model, and every device in CUDA Device IDs, gets its own arena up to this size. "
                    "A model that needs more fails to run instead of starving other GPU users. "
                    "Empty means no limit."
                ),
                "minimum": 0,
                "store": True,
                "onSet": self._on_provider_change,
            },
            {
                "type": "string",
                "key": "device_ids",
                "group": "Hardware",
                "title": "CUDA Device IDs",
                "description": (
                    'GPU index(es) for CUDA, comma-separated for multi-GPU (e.g. "0" or "0,1"). '
                    "Each device gets its own inference session so detection runs in parallel across GPUs."
                ),
                "store": True,
                "defaultValue": "0",
                "onSet": self._on_provider_change,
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
                "type": "string",
                "key": "gpu_memory",
                "group": "Hardware",
                "title": "GPU Memory",
                "description": "GPU memory this plugin uses, and what is free on each GPU (from nvidia-smi).",
                "readonly": True,
                "store": False,
                "onGet": self._gpu_memory,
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
        await rename_stored_values(
            self.storage, {LEGACY_DEFAULT_OPTION: DEFAULT_OPTION, **LEGACY_EXECUTION_PROVIDERS}
        )
        for camera in cameras:
            await self._add_sensors(camera)

    async def onCameraAdded(self, camera: CameraDevice) -> None:
        await self._add_sensors(camera)

    async def onCameraReleased(self, cameraId: str) -> None:
        sensors = self._sensors.pop(cameraId, {})
        for sensor in sensors.values():
            await sensor.destroy()

    async def get_object_detector(self, model_name: str) -> BoxDetector:
        detector = self.object_detectors.get(model_name)
        if not detector:
            detector = BoxDetector(self.model_manager, self.logger, name="object detector", multiclass=True)
            self.object_detectors[model_name] = detector
            try:
                await detector.initialize(model_name)
            except Exception:
                self.object_detectors.pop(model_name, None)
                raise
        else:
            await detector.initialize(model_name)
        return detector

    async def get_face_detector(self, model_name: str) -> BoxDetector:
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

    async def get_face_embedder(self, space: str) -> Embedder:
        spec = FACE_EMBEDDERS.get(space, FACE_EMBEDDERS[DEFAULT_FACE_EMBEDDER])
        embedder = self.face_embedders.get(space)
        if not embedder:
            embedder = Embedder(
                self.model_manager,
                self.logger,
                size=spec.size,
                normalize=spec.normalize,
                aligned=spec.aligned,
            )
            if not self.feature_enabled("face_recognition"):
                return embedder
            self.face_embedders[space] = embedder
            try:
                await embedder.initialize(spec.model)
            except Exception:
                self.face_embedders.pop(space, None)
                raise
        else:
            await embedder.initialize(spec.model)
        return embedder

    async def get_face_landmarker(self) -> LandmarkDetector:
        landmarker = self.face_landmarkers.get(FACE_LANDMARK_MODEL)
        if not landmarker:
            landmarker = LandmarkDetector(self.model_manager, self.logger)
            if not self.feature_enabled("face_recognition"):
                return landmarker
            self.face_landmarkers[FACE_LANDMARK_MODEL] = landmarker
            try:
                await landmarker.initialize(FACE_LANDMARK_MODEL)
            except Exception:
                self.face_landmarkers.pop(FACE_LANDMARK_MODEL, None)
                raise
        else:
            await landmarker.initialize(FACE_LANDMARK_MODEL)
        return landmarker

    async def get_person_embedder(self) -> PersonEmbedder:
        embedder = self.person_embedders.get(PERSON_EMBEDDER_MODEL)
        if not embedder:
            embedder = PersonEmbedder(
                self.model_manager,
                self.logger,
                width=PERSON_EMBEDDER_WIDTH,
                height=PERSON_EMBEDDER_HEIGHT,
            )
            if not self.feature_enabled("person_reid"):
                return embedder
            self.person_embedders[PERSON_EMBEDDER_MODEL] = embedder
            try:
                await embedder.initialize(PERSON_EMBEDDER_MODEL)
            except Exception:
                self.person_embedders.pop(PERSON_EMBEDDER_MODEL, None)
                raise
        else:
            await embedder.initialize(PERSON_EMBEDDER_MODEL)
        return embedder

    async def get_segmenter(self, model_name: str) -> Segmenter:
        segmenter = self.segmenters.get(model_name)
        if not segmenter:
            segmenter = Segmenter(self.model_manager, self.logger)
            if not self.feature_enabled("segmentation"):
                return segmenter
            self.segmenters[model_name] = segmenter
            try:
                await segmenter.initialize(model_name)
            except Exception:
                self.segmenters.pop(model_name, None)
                raise
        else:
            await segmenter.initialize(model_name)
        return segmenter

    async def get_plate_detector(self, model_name: str) -> BoxDetector:
        detector = self.plate_detectors.get(model_name)
        if not detector:
            detector = BoxDetector(
                self.model_manager,
                self.logger,
                name="plate detector",
                parse="end2end",
                threshold=0.25,
            )
            if not self.feature_enabled("license_plates"):
                return detector
            self.plate_detectors[model_name] = detector
            try:
                await detector.initialize(model_name)
            except Exception:
                self.plate_detectors.pop(model_name, None)
                raise
        else:
            await detector.initialize(model_name)
        return detector

    async def get_ocr(self, model_name: str) -> PlateOcr:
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
            if not self.feature_enabled("license_plates"):
                return ocr
            self.ocr_models[model_name] = ocr
            try:
                await ocr.initialize(model_name)
            except Exception:
                self.ocr_models.pop(model_name, None)
                raise
        else:
            await ocr.initialize(model_name)
        return ocr

    async def get_clip_encoder(self, model_name: str) -> ClipEncoder:
        encoder = self.clip_encoders.get(model_name)
        if not encoder:
            encoder = ClipEncoder(self.model_manager, self.logger, embedding_model=clip_family(model_name))
            if not self.feature_enabled("clip"):
                return encoder
            self.clip_encoders[model_name] = encoder
            try:
                await encoder.initialize(model_name, clip_text_for(model_name))
            except Exception:
                self.clip_encoders.pop(model_name, None)
                raise
        else:
            await encoder.initialize(model_name, clip_text_for(model_name))
        return encoder

    async def objectDetectionSettings(self) -> list[JsonSchema] | None:
        return [
            {
                "type": "string",
                "key": "model",
                "title": "Model",
                "description": f"YOLO model for testing. {global_hint(self.object_model())}",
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
                "description": f"Face detection model for testing. {global_hint(self.face_detector_model())}",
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
                "description": f"YOLOv9 model for plate detection testing. {global_hint(self.plate_detector_model())}",
                "required": True,
                "defaultValue": GLOBAL_OPTION,
                "enum": [GLOBAL_OPTION, *LPD_DETECTOR_MODELS],
                "store": False,
            },
            {
                "type": "string",
                "key": "ocr_model",
                "title": "OCR Model",
                "description": f"CCT model for plate text recognition testing. {global_hint(self.ocr_model())}",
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

    async def clipSettings(self) -> list[JsonSchema] | None:
        return [
            {
                "type": "string",
                "key": "vision_model",
                "title": "Vision Model",
                "description": f"CLIP vision model for testing. {global_hint(self.clip_model())}",
                "required": True,
                "defaultValue": GLOBAL_OPTION,
                "enum": [GLOBAL_OPTION, *CLIP_VISION_MODELS],
                "store": False,
            },
        ]

    async def testClipEmbedding(
        self, image_data: bytes, metadata: ImageMetadata, config: dict[str, Any]
    ) -> ClipDetectionPluginResponse | None:
        model_name: str = resolve_model(config.get("vision_model"), self.clip_model())
        encoder = await self.get_clip_encoder(model_name)
        if not encoder.initialized:
            return None

        embedding = await encoder.embed_image(decode_image(image_data))
        if not embedding:
            return None

        return {
            "embeddings": [
                {
                    "label": "image",
                    "box": {"x": 0, "y": 0, "width": 1, "height": 1},
                    "embedding": embedding,
                }
            ],
            "embeddingModel": encoder.embedding_model,
            "scoreBand": clip_score_band(encoder.embedding_model),
        }

    async def detectClipEmbedding(
        self, frame: VideoFrameData, config: dict[str, Any] | None = None
    ) -> ClipDetectionPluginResponse | None:
        model_name = resolve_model((config or {}).get("vision_model"), self.clip_model())
        encoder = await self.get_clip_encoder(model_name)
        if not encoder.initialized:
            return None

        embedding = await encoder.embed_frame(frame["width"], frame["height"], bytes(frame["data"]))
        if not embedding:
            return None

        return {
            "embeddings": [
                {
                    "label": "image",
                    "box": {"x": 0, "y": 0, "width": 1, "height": 1},
                    "embedding": embedding,
                }
            ],
            "embeddingModel": encoder.embedding_model,
            "scoreBand": clip_score_band(encoder.embedding_model),
        }

    async def getTextEmbedding(self, text: str) -> ClipTextEmbeddingResult:
        encoder = await self.get_clip_encoder(self.clip_model())
        if not encoder.initialized:
            return {"embedding": [], "embeddingModel": "", "scoreBand": []}

        embedding = await encoder.embed_text(text)
        return {
            "embedding": embedding,
            "embeddingModel": encoder.embedding_model,
            "scoreBand": clip_score_band(encoder.embedding_model),
        }

    async def embedImages(
        self, images: list[bytes], config: dict[str, Any] | None = None
    ) -> list[ClipDetectionPluginResponse | None]:
        model_name = resolve_model((config or {}).get("vision_model"), self.clip_model())
        encoder = await self.get_clip_encoder(model_name)
        if not encoder.initialized:
            return [None for _ in images]

        results: list[ClipDetectionPluginResponse | None] = []
        for image_data in images:
            try:
                embedding = await encoder.embed_image(decode_image(image_data))
            except Exception:
                embedding = []
            if not embedding:
                results.append(None)
                continue
            results.append(
                {
                    "embeddings": [
                        {
                            "label": "image",
                            "box": {"x": 0, "y": 0, "width": 1, "height": 1},
                            "embedding": embedding,
                        }
                    ],
                    "embeddingModel": encoder.embedding_model,
                    "scoreBand": clip_score_band(encoder.embedding_model),
                }
            )
        return results

    async def getTextEmbeddings(self, text: str) -> list[ClipTextEmbeddingResult]:
        # the plugin serves exactly one configured space
        names = [self.clip_model()]

        results: list[ClipTextEmbeddingResult] = []
        seen: set[str] = set()
        for name in names:
            encoder = await self.get_clip_encoder(name)
            if not encoder.initialized or encoder.embedding_model in seen:
                continue
            embedding = await encoder.embed_text(text)
            if not embedding:
                continue
            seen.add(encoder.embedding_model)
            results.append(
                {
                    "embedding": embedding,
                    "embeddingModel": encoder.embedding_model,
                    "scoreBand": clip_score_band(encoder.embedding_model),
                }
            )
        return results

    def face_embedder_space(self) -> str:
        return resolve_model(self.storage.values.get("face_embedder_model"), DEFAULT_FACE_EMBEDDER)

    async def _on_face_embedder_change(self, new_model: str, _old_model: str) -> None:
        if new_model == _old_model:
            return
        resolved = resolve_model(new_model, DEFAULT_FACE_EMBEDDER)
        await self.get_face_embedder(resolved)
        await self.get_face_landmarker()
        for sensors in self._sensors.values():
            if (embedder := sensors.get("faceEmbedder")) is not None:
                embedder.updateModelSpec()
        self.logger.log(f"Face embedding model changed to {resolved}")

    async def faceEmbeddingSettings(self) -> list[JsonSchema] | None:
        return [
            {
                "type": "string",
                "key": "embedder_model",
                "title": "Recognition Model",
                "description": f"Face recognition model for testing. {global_hint(self.face_embedder_space())}",
                "required": True,
                "defaultValue": GLOBAL_OPTION,
                "enum": [GLOBAL_OPTION, *FACE_EMBEDDER_MODELS],
                "store": False,
            },
        ]

    async def embedFaceImages(
        self,
        images: list[bytes],
        config: dict[str, Any] | None = None,
        landmarks: list[list[Point] | None] | None = None,
    ) -> list[FaceEmbeddingPluginResponse | None]:
        space = resolve_model((config or {}).get("embedder_model"), self.face_embedder_space())
        embedder = await self.get_face_embedder(space)
        landmarker = await self.get_face_landmarker()
        if not embedder.initialized or not landmarker.initialized:
            return [None for _ in images]

        # empty vector: no usable face, the caller drops it; None: the plugin could not run
        results = await embed_face_images(landmarker, embedder, images, space, landmarks)
        return [result for result in results]

    async def embedPersonImages(
        self, images: list[bytes], config: dict[str, Any] | None = None
    ) -> list[PersonEmbeddingPluginResponse | None]:
        embedder = await self.get_person_embedder()
        if not embedder.initialized:
            return [None for _ in images]

        results = await embed_person_images(embedder, images, PERSON_EMBEDDER_MODEL)
        return [result for result in results]

    async def segmentationSettings(self) -> list[JsonSchema] | None:
        return [
            {
                "type": "string",
                "key": "model",
                "title": "Model",
                "description": f"Segmentation model for testing. {global_hint(self.segmentation_model())}",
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

    def clip_model(self) -> str:
        return resolve_model(self.storage.values.get("clip_vision_model"), DEFAULT_CLIP_VISION)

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

    async def _on_clip_model_change(self, new_model: str, _old_model: str) -> None:
        if new_model == _old_model:
            return
        resolved = resolve_model(new_model, DEFAULT_CLIP_VISION)
        await self.get_clip_encoder(resolved)
        for sensors in self._sensors.values():
            if (clip := sensors.get("clip")) is not None:
                clip.updateModelSpec()
        self.logger.log(f"CLIP vision model changed to {resolved}")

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
            "description": f"{description} (Default: {default_model}). Used by every camera set to Global.",
            "enum": [DEFAULT_OPTION, *models],
            "store": True,
            "defaultValue": DEFAULT_OPTION,
            "required": True,
            "onSet": on_set,
        }

    def feature_enabled(self, feature: str) -> bool:
        return self.storage.values.get(f"enable_{feature}") is not False

    def _feature_setting(self, feature: str, sensor: str, title: str, description: str) -> JsonSchema:
        async def on_set(enabled: bool, was_enabled: bool) -> None:
            if enabled == was_enabled:
                return
            sensors = [cam[sensor] for cam in self._sensors.values()]
            if enabled:
                await asyncio.gather(*(s.on_start() for s in sensors), return_exceptions=True)
            else:
                await self._unload_feature(feature)
                for s in sensors:
                    s.updateModelSpec()
            self.logger.log(f"{title} {'enabled' if enabled else 'disabled'}")

        return {
            "type": "boolean",
            "key": f"enable_{feature}",
            "group": "Features",
            "title": title,
            "description": f"{description} Turn off to keep its models out of memory on every camera.",
            "store": True,
            "defaultValue": True,
            "onSet": on_set,
        }

    def _feature_provider_setting(self, feature: str, sensor: str, title: str) -> JsonSchema:
        async def on_set(new_value: str, old_value: str) -> None:
            if new_value == old_value:
                return
            self._warned_provider = None
            # only this feature's models reload, the sensors load them again on every camera
            await self._unload_feature(feature)
            sensors = [cam[sensor] for cam in self._sensors.values()]
            await asyncio.gather(*(s.on_start() for s in sensors), return_exceptions=True)
            self.logger.log(f"{title} execution provider changed ({old_value} -> {new_value})")

        return {
            "type": "string",
            "key": f"provider_{feature}",
            "group": "Hardware",
            "title": f"{title} Provider",
            "description": f"Execution provider for the {title} models. Global uses the Execution Provider setting.",
            "enum": FEATURE_PROVIDERS,
            "store": True,
            "defaultValue": GLOBAL_OPTION,
            "required": True,
            "onSet": on_set,
        }

    async def _unload_feature(self, feature: str) -> None:
        by_feature: dict[str, list[dict[str, Any]]] = {
            "object": [self.object_detectors],
            "face": [self.face_detectors],
            "face_recognition": [self.face_embedders, self.face_landmarkers],
            "license_plates": [self.plate_detectors, self.ocr_models],
            "person_reid": [self.person_embedders],
            "segmentation": [self.segmenters],
            "clip": [self.clip_encoders],
        }
        registries = by_feature[feature]
        models = [model for registry in registries for model in registry.values()]
        for registry in registries:
            registry.clear()
        await asyncio.gather(*(model.close() for model in models))
        # the manager caches every backend it built, the closed ones must not be handed out again
        self.model_manager.reset()

    async def _add_sensors(self, camera: CameraDevice) -> None:
        sensors: dict[str, Any] = {}

        obj = ONNXObjectSensor(self, camera, self.logger)
        await camera.addSensor(obj)
        sensors["object"] = obj

        face = ONNXFaceSensor(self, camera, self.logger)
        await camera.addSensor(face)
        sensors["face"] = face

        lpd = ONNXLPDSensor(self, camera, self.logger)
        await camera.addSensor(lpd)
        sensors["lpd"] = lpd

        embedder = ONNXFaceEmbedderSensor(self, self.logger)
        await camera.addSensor(embedder)
        sensors["faceEmbedder"] = embedder

        person = ONNXPersonEmbedderSensor(self, self.logger)
        await camera.addSensor(person)
        sensors["personEmbedder"] = person

        segmenter = ONNXSegmenterSensor(self, self.logger)
        await camera.addSensor(segmenter)
        sensors["segmenter"] = segmenter

        clip = ONNXClipSensor(self, self.logger)
        await camera.addSensor(clip)
        sensors["clip"] = clip

        self._sensors[camera.id] = sensors

    def _active_hardware(self) -> str:
        backends = [
            detector.backend.device
            for detector in (
                *self.object_detectors.values(),
                *self.face_detectors.values(),
                *self.plate_detectors.values(),
                *self.face_embedders.values(),
                *self.person_embedders.values(),
                *self.segmenters.values(),
                *self.face_landmarkers.values(),
                *self.ocr_models.values(),
            )
            if detector.backend is not None
        ]
        backends += [enc.vision.device for enc in self.clip_encoders.values() if enc.vision is not None]
        if not backends:
            return "No models loaded yet"
        return ", ".join(dict.fromkeys(backends))

    async def _gpu_memory(self) -> str:
        return await gpu_memory_summary()

    def _device_ids(self) -> list[int]:
        raw = str(self.storage.values.get("device_ids", "0"))
        ids = [int(part.strip()) for part in raw.split(",") if part.strip().isdigit()]
        return ids or [0]

    def _cuda_options(self, device_id: int) -> dict[str, Any]:
        options: dict[str, Any] = {
            "device_id": device_id,
            "cudnn_conv_algo_search": "HEURISTIC",
            "cudnn_conv_use_max_workspace": "1",
            # one session per model, power-of-two arena growth wastes GPU memory
            "arena_extend_strategy": "kSameAsRequested",
        }
        limit_mb = self.storage.values.get("gpu_mem_limit")
        if isinstance(limit_mb, int | float) and not isinstance(limit_mb, bool) and limit_mb > 0:
            options["gpu_mem_limit"] = int(limit_mb * 1024 * 1024)
        return options

    def _provider_pref(self, model_name: str) -> str:
        pref = self.storage.values.get(f"provider_{MODEL_FEATURES.get(model_name)}")
        if pref in FEATURE_PROVIDERS and pref != GLOBAL_OPTION:
            return str(pref)
        return str(self.storage.values.get("execution_provider", DEFAULT_EXECUTION_PROVIDER))

    def _resolve_provider_lists(self, model_name: str = "") -> list[ProviderList]:
        pref = self._provider_pref(model_name)
        system = platform.system()
        machine = platform.machine()
        available: set[str] = set(ort.get_available_providers())

        x86 = machine in ("x86_64", "AMD64")
        use_cuda = pref == "CUDA" or (pref == "Auto" and system in ("Linux", "Windows") and x86)

        if pref == "TensorRT" and "TensorrtExecutionProvider" in available:
            cache_dir = os.path.join(self.api.storagePath, "trt-engine-cache")
            os.makedirs(cache_dir, exist_ok=True)
            return [
                [
                    (
                        "TensorrtExecutionProvider",
                        {
                            "device_id": device_id,
                            "trt_engine_cache_enable": True,
                            "trt_engine_cache_path": cache_dir,
                            "trt_timing_cache_enable": True,
                            "trt_timing_cache_path": cache_dir,
                            "trt_fp16_enable": True,
                        },
                    ),
                    ("CUDAExecutionProvider", self._cuda_options(device_id)),
                    "CPUExecutionProvider",
                ]
                for device_id in self._device_ids()
            ]
        if use_cuda and "CUDAExecutionProvider" in available:
            return [
                [
                    ("CUDAExecutionProvider", self._cuda_options(device_id)),
                    "CPUExecutionProvider",
                ]
                for device_id in self._device_ids()
            ]

        wanted = (
            "TensorrtExecutionProvider"
            if pref == "TensorRT"
            else "CUDAExecutionProvider"
            if use_cuda
            else None
        )
        if wanted and wanted not in available:
            self._warn_missing_provider(wanted)

        return [["CPUExecutionProvider"]]

    def _warn_missing_provider(self, provider: str) -> None:
        if self._warned_provider == provider:
            return

        self._warned_provider = provider
        self.logger.warn(
            f"{provider} is not in this onnxruntime build, inference runs on the CPU. "
            f"Available: {', '.join(ort.get_available_providers())}"
        )

    async def _on_provider_change(self, new_value: object, old_value: object) -> None:
        if new_value == old_value:
            return
        self.logger.log(f"Execution provider setting changed ({old_value} -> {new_value}); reloading models")
        self._warned_provider = None
        await self._reload_models()

    async def _reload_models(self) -> None:
        obj = list(self.object_detectors)
        fdet = list(self.face_detectors)
        femb = list(self.face_embedders)
        lmk = list(self.face_landmarkers)
        pemb = list(self.person_embedders)
        seg = list(self.segmenters)
        pdet = list(self.plate_detectors)
        ocr = list(self.ocr_models)
        clip = list(self.clip_encoders)

        await self._close_all()
        self.model_manager.reset()

        await asyncio.gather(
            *(self.get_object_detector(n) for n in obj),
            *(self.get_face_detector(n) for n in fdet),
            *(self.get_face_embedder(n) for n in femb),
            *(self.get_face_landmarker() for _ in lmk),
            *(self.get_person_embedder() for _ in pemb),
            *(self.get_segmenter(n) for n in seg),
            *(self.get_plate_detector(n) for n in pdet),
            *(self.get_ocr(n) for n in ocr),
            *(self.get_clip_encoder(n) for n in clip),
            return_exceptions=True,
        )

        for sensors in self._sensors.values():
            for sensor in sensors.values():
                sensor.updateModelSpec()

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
            *(e.close() for e in self.face_embedders.values()),
            *(m.close() for m in self.face_landmarkers.values()),
            *(e.close() for e in self.person_embedders.values()),
            *(s.close() for s in self.segmenters.values()),
            *(e.close() for e in self.clip_encoders.values()),
            *(o.close() for o in self.ocr_models.values()),
        )
        self.object_detectors.clear()
        self.face_detectors.clear()
        self.face_embedders.clear()
        self.face_landmarkers.clear()
        self.person_embedders.clear()
        self.segmenters.clear()
        self.plate_detectors.clear()
        self.ocr_models.clear()
        self.clip_encoders.clear()

    async def _on_start(self) -> None:
        asyncio.create_task(self._preload_clip())

    async def _preload_clip(self) -> None:
        try:
            await self.get_clip_encoder(self.clip_model())
            self.logger.log("CLIP models preloaded")
        except Exception as e:
            self.logger.error(f"Failed to preload CLIP models: {e}")

    async def _on_shutdown(self) -> None:
        for sensors in self._sensors.values():
            for sensor in sensors.values():
                await sensor.destroy()
        self._sensors.clear()

        await self._close_all()


def __main__() -> type[ONNXPlugin]:
    return ONNXPlugin
