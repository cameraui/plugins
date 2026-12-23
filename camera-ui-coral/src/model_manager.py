from __future__ import annotations

import asyncio
from collections.abc import Callable, Mapping
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import numpy as np
from camera_ui_ml import BaseModelManager, InferenceBackend
from camera_ui_sdk import LoggerService

from defaults import MODEL_LFS_URL, OCR_MODELS, model_version
from inference import CoralBackend, TfliteBackend

_EDGETPU_LIB = "libedgetpu.so.1"


class CoralModelManager(BaseModelManager):
    def __init__(
        self,
        storage_path: str,
        logger: LoggerService,
        get_use_edgetpu: Callable[[], bool],
        get_device: Callable[[], str | None],
    ) -> None:
        super().__init__(storage_path, logger, model_version)
        self._get_use_edgetpu = get_use_edgetpu
        self._get_device = get_device
        # every model shares the one Edge TPU, so they also share its thread
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="coral-infer")
        self._ocr_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="coral-ocr")

    def model_files(self, model_name: str) -> Mapping[str, tuple[str, str]]:
        cpu_rel = f"{model_name}/{model_name}.tflite"
        if model_name in OCR_MODELS:
            return {"cpu": (f"{MODEL_LFS_URL}/{cpu_rel}", cpu_rel)}
        edgetpu_rel = f"{model_name}/{model_name}_edgetpu.tflite"
        return {
            "cpu": (f"{MODEL_LFS_URL}/{cpu_rel}", cpu_rel),
            "edgetpu": (f"{MODEL_LFS_URL}/{edgetpu_rel}", edgetpu_rel),
        }

    async def build_backend(self, model_name: str, paths: Mapping[str, str]) -> InferenceBackend:
        if model_name in OCR_MODELS:
            interpreter = await asyncio.to_thread(self._build_cpu, paths["cpu"])
            self.logger.success(f"Loaded model: {model_name} (CPU)")
            return TfliteBackend(interpreter, self._ocr_executor, "CPU")

        use_edgetpu = self._get_use_edgetpu()
        interpreter, device = await asyncio.to_thread(
            self._build, paths["cpu"], paths["edgetpu"], use_edgetpu, self._get_device()
        )
        self.logger.success(f"Loaded model: {model_name} ({device})")
        return CoralBackend(interpreter, self._executor, device)

    def _build(
        self, cpu_path: str, edgetpu_path: str, use_edgetpu: bool, device: str | None
    ) -> tuple[Any, str]:
        from ai_edge_litert.interpreter import Interpreter, load_delegate

        if use_edgetpu:
            try:
                delegate = load_delegate(_EDGETPU_LIB, {"device": device} if device else None)
                interpreter = Interpreter(model_path=edgetpu_path, experimental_delegates=[delegate])
                interpreter.allocate_tensors()
                self._warmup(interpreter)
                return interpreter, f"Edge TPU (Coral, {device})" if device else "Edge TPU (Coral)"
            except Exception as error:
                self.logger.warn(f"Edge TPU unavailable ({error}); falling back to CPU")

        return self._build_cpu(cpu_path), "CPU"

    @staticmethod
    def _build_cpu(path: str) -> Any:
        from ai_edge_litert.interpreter import Interpreter

        interpreter = Interpreter(model_path=path)
        interpreter.allocate_tensors()
        return interpreter

    @staticmethod
    def _warmup(interpreter: Any) -> None:
        for detail in interpreter.get_input_details():
            interpreter.set_tensor(detail["index"], np.zeros(detail["shape"], dtype=detail["dtype"]))
        interpreter.invoke()
