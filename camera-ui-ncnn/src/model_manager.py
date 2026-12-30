from __future__ import annotations

import asyncio
import os
from collections.abc import Callable, Mapping
from typing import Any

# openmp reads it once while ncnn loads, by default its threads keep spinning between two frames
os.environ.setdefault("OMP_WAIT_POLICY", "PASSIVE")

import ncnn
from camera_ui_ml import BaseModelManager, InferenceBackend
from camera_ui_sdk import LoggerService

from defaults import (
    CLIP_VISION_MODELS,
    DEFAULT_CLIP_VISION,
    FACE_DETECTOR_MODELS,
    FACE_LANDMARK_INPUT_SIZE,
    FACE_LANDMARK_MODEL,
    LPD_DETECTOR_MODELS,
    MODEL_BASE_URL,
    MODEL_LFS_URL,
    OBJECT_MODELS,
    SEGMENTATION_MODELS,
    clip_family,
    model_version,
)
from inference import NcnnBackend, NcnnClipTextBackend, NcnnClipVisionBackend
from vulkan import gpu_count

# pnnx-converted .param files carry no input dims
_BOX_INPUT_SIZES = {
    **OBJECT_MODELS,
    **FACE_DETECTOR_MODELS,
    FACE_LANDMARK_MODEL: FACE_LANDMARK_INPUT_SIZE,
    **LPD_DETECTOR_MODELS,
    **SEGMENTATION_MODELS,
    **CLIP_VISION_MODELS,
}


class NcnnModelManager(BaseModelManager):
    def __init__(
        self,
        storage_path: str,
        logger: LoggerService,
        get_use_vulkan: Callable[[], bool],
        get_vulkan_device: Callable[[], int | None],
    ) -> None:
        super().__init__(storage_path, logger, model_version)
        self._get_use_vulkan = get_use_vulkan
        self._get_vulkan_device = get_vulkan_device

    def model_files(self, model_name: str) -> Mapping[str, tuple[str, str]]:
        rel = _rel_path(model_name)
        param_rel = f"{rel}.ncnn.param"
        bin_rel = f"{rel}.ncnn.bin"
        return {
            "param": (f"{MODEL_BASE_URL}/{param_rel}", param_rel),
            "bin": (f"{MODEL_LFS_URL}/{bin_rel}", bin_rel),
        }

    def clip_processor_files(self) -> Mapping[str, tuple[str, str]]:
        family = clip_family(DEFAULT_CLIP_VISION)
        return {
            name: (f"{MODEL_BASE_URL}/{family}/{name}", f"{family}/{name}")
            for name in self.CLIP_PROCESSOR_FILENAMES
        }

    async def build_backend(self, model_name: str, paths: Mapping[str, str]) -> InferenceBackend:
        clip = _is_clip(model_name)
        # with vulkan the clip vectors come out wrong on intel gpus, and about 10x slower than on the cpu
        use_vulkan = self._get_use_vulkan() and gpu_count() > 0 and not clip
        vulkan_device = self._get_vulkan_device() if use_vulkan else None
        net = await asyncio.to_thread(
            self._build, paths["param"], paths["bin"], use_vulkan, vulkan_device, not clip
        )
        size = _box_input_size(model_name)
        device = (
            f"Vulkan (GPU {vulkan_device})"
            if use_vulkan and vulkan_device is not None
            else "Vulkan (GPU)"
            if use_vulkan
            else "CPU"
        )
        self.logger.success(f"Loaded model: {model_name} ({device})")
        if not clip:
            return NcnnBackend(net, size, device)
        if model_name.endswith("-text"):
            return NcnnClipTextBackend(net, size, device)
        return NcnnClipVisionBackend(net, size, device)

    @staticmethod
    def _build(
        param_path: str, bin_path: str, use_vulkan: bool, vulkan_device: int | None, fp16_arithmetic: bool
    ) -> Any:
        net = ncnn.Net()
        net.opt.use_vulkan_compute = use_vulkan
        # clip vectors drift too far from the other backends in fp16
        net.opt.use_fp16_arithmetic = fp16_arithmetic
        # ms, macos ignores OMP_WAIT_POLICY
        net.opt.openmp_blocktime = 1
        if use_vulkan and vulkan_device is not None:
            net.set_vulkan_device(vulkan_device)
        net.load_param(param_path)
        net.load_model(bin_path)
        return net


def _box_input_size(model_name: str) -> tuple[int, int]:
    # embedders and OCR are not in the registry, (0, 0) is harmless for them
    px = _BOX_INPUT_SIZES.get(model_name, 0)
    return (px, px)


def _is_clip(model_name: str) -> bool:
    return model_name.startswith("clip-") and model_name.endswith(("-vision", "-text"))


def _rel_path(model_name: str) -> str:
    if _is_clip(model_name):
        family, _, tower = model_name.rpartition("-")
        return f"{family}/{tower}"
    return f"{model_name}/{model_name}"
