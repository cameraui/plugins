from __future__ import annotations

import asyncio
import time
from typing import TYPE_CHECKING, Any

import numpy as np
from camera_ui_sdk import LoggerService, VideoFrameData
from transformers import CLIPProcessor

from ..backend import InferenceBackend, NDArray
from ..model_manager import BaseModelManager
from ..parsing import l2_normalize
from ..pipeline import run_prepare
from ..preprocess import frame_to_rgb, to_pil

if TYPE_CHECKING:
    from camera_ui_sdk import LoadedModel


class ClipEncoder:
    def __init__(
        self,
        manager: BaseModelManager,
        logger: LoggerService,
        *,
        embedding_model: str = "clip-vit-base-patch32",
    ) -> None:
        self.manager = manager
        self.logger = logger
        self.embedding_model = embedding_model

        self.vision: InferenceBackend | None = None
        self.text: InferenceBackend | None = None
        self.processor: Any = None

        self.initialized = False
        self.closed = False
        self.vision_model: str | None = None
        self.text_model: str | None = None
        self.load_ms = 0
        self._init_task: asyncio.Task[None] | None = None

    async def initialize(self, vision_model: str, text_model: str) -> None:
        if self.initialized:
            return
        if self._init_task is None:
            self._init_task = asyncio.create_task(self._do_initialize(vision_model, text_model))
        await self._init_task

    async def close(self) -> None:
        self.closed = True
        if self._init_task is not None:
            self._init_task.cancel()
            self._init_task = None
        self.initialized = False
        self._drop_backends()
        self.processor = None

    async def embed_image(self, image: NDArray) -> list[float]:
        if not self._ready():
            return []
        assert self.vision is not None

        pil = to_pil(image)
        pixel_values = await run_prepare(lambda: self._vision_input(pil))
        outputs = await self.vision.infer([pixel_values])
        return [float(value) for value in l2_normalize(outputs[0])]

    async def embed_text(self, text: str) -> list[float]:
        if not self._ready():
            return []
        assert self.text is not None

        input_ids, attention_mask = await run_prepare(lambda: self._text_input(text))
        outputs = await self.text.infer([input_ids, attention_mask])
        return [float(value) for value in l2_normalize(outputs[0])]

    async def embed_frame(self, width: int, height: int, data: bytes) -> list[float]:
        return await self.embed_image(frame_to_rgb(data, width, height))

    async def embed_frames(self, frames: list[VideoFrameData]) -> list[list[float]]:
        if not self._ready():
            return [[] for _ in frames]
        return [await self.embed_frame(frame["width"], frame["height"], frame["data"]) for frame in frames]

    def loaded_models(self, _role: str | None = None) -> list[LoadedModel]:
        if not self._ready():
            return []

        entries: list[LoadedModel] = []
        for backend, name, role in (
            (self.vision, self.vision_model, "vision"),
            (self.text, self.text_model, "text"),
        ):
            if backend is None or not name:
                continue
            entry: LoadedModel = {"name": name, "role": role}
            if backend.device and backend.device != "unknown":
                entry["device"] = backend.device
            if backend.precision:
                entry["precision"] = backend.precision
            if self.load_ms:
                entry["loadMs"] = self.load_ms
            entries.append(entry)
        return entries

    def _ready(self) -> bool:
        return (
            self.initialized
            and self.vision is not None
            and self.text is not None
            and self.processor is not None
        )

    async def _do_initialize(self, vision_model: str, text_model: str) -> None:
        try:
            self.logger.log(f"Loading CLIP: {vision_model} + {text_model}...")
            started = time.monotonic()
            self.vision = await self.manager.ensure_backend(vision_model)
            self.vision_model = vision_model
            self.text = await self.manager.ensure_backend(text_model)
            self.text_model = text_model
            processor_dir = await self.manager.ensure_clip_processor()
            if processor_dir is None:
                raise RuntimeError("CLIP processor files are not bundled (clip_processor_files is empty)")
            self.processor = await asyncio.to_thread(CLIPProcessor.from_pretrained, processor_dir)
            if self.closed:
                self._drop_backends()
                return
            self.load_ms = round((time.monotonic() - started) * 1000)
            self.initialized = True
            self.logger.success(f"Loaded CLIP: {vision_model} + {text_model}")
        except Exception as error:
            self._drop_backends()
            self.logger.error(f"Failed to initialize CLIP encoder: {error}")
            raise
        finally:
            self._init_task = None

    def _drop_backends(self) -> None:
        if self.vision is not None and self.vision_model is not None:
            self.vision = None
            self.manager.release_backend(self.vision_model)
        if self.text is not None and self.text_model is not None:
            self.text = None
            self.manager.release_backend(self.text_model)

    def _vision_input(self, pil: Any) -> NDArray:
        inputs = self.processor(images=pil, return_tensors="np", padding="max_length", truncation=True)
        return np.asarray(inputs["pixel_values"], dtype=np.float32)

    def _text_input(self, text: str) -> tuple[NDArray, NDArray]:
        inputs = self.processor(text=text, return_tensors="np", padding="max_length", truncation=True)
        return (
            np.asarray(inputs["input_ids"], dtype=np.int64),
            np.asarray(inputs["attention_mask"], dtype=np.int64),
        )
