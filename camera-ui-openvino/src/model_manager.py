from __future__ import annotations

import asyncio
import sys
from collections.abc import Callable, Mapping
from typing import Any

import openvino as ov
from camera_ui_ml import BaseModelManager, InferenceBackend
from camera_ui_sdk import LoggerService

from defaults import (
    LEGACY_RUNTIME,
    MODEL_BASE_URL,
    MODEL_LFS_URL,
    STATIC_INPUT_SHAPES,
    model_version,
)
from inference import OpenVinoBackend


class OpenVinoModelManager(BaseModelManager):
    def __init__(self, storage_path: str, logger: LoggerService, get_device: Callable[[], str]) -> None:
        super().__init__(storage_path, logger, model_version)
        self._get_device = get_device
        self._core = ov.Core()
        self._failed_devices: set[str] = set()
        try:
            cache_dir = self.compile_cache_dir(f"openvino-{ov.__version__.split('-')[0]}")
            self._core.set_property({"CACHE_DIR": cache_dir})
        except Exception as error:
            logger.log(f"Model compile cache unavailable ({error})")
        try:
            # by default Intel's driver keeps a CPU core busy polling until the GPU is done
            self._core.set_property("GPU", {"GPU_QUEUE_THROTTLE": "LOW"})
        except Exception as error:
            logger.debug(f"GPU queue throttle unavailable ({error})")

    def model_files(self, model_name: str) -> Mapping[str, tuple[str, str]]:
        xml_rel, bin_rel = self._rel_files(model_name)
        return {
            "xml": (f"{MODEL_BASE_URL}/{xml_rel}", xml_rel),
            "bin": (f"{MODEL_LFS_URL}/{bin_rel}", bin_rel),
        }

    def clip_processor_files(self) -> Mapping[str, tuple[str, str]]:
        return {
            name: (
                f"{MODEL_BASE_URL}/clip-vit-base-patch32/{name}",
                f"clip-vit-base-patch32/{name}",
            )
            for name in self.CLIP_PROCESSOR_FILENAMES
        }

    async def build_backend(self, model_name: str, paths: Mapping[str, str]) -> InferenceBackend:
        compiled, used = await asyncio.to_thread(self._compile, model_name, paths["xml"], self._get_device())
        self.logger.success(f"Loaded model: {model_name} ({used})")
        return OpenVinoBackend(compiled, asyncio.get_running_loop(), used)

    def _compile(self, model_name: str, xml_path: str, device: str) -> tuple[Any, str]:
        model = self._core.read_model(xml_path)
        # THROUGHPUT lets the GPU queue up to 128 requests and delays a single frame by ~1s (11ms with LATENCY)
        config = {"PERFORMANCE_HINT": "LATENCY"}
        if _dynamic_inputs(model):
            self._make_static(model_name, model)
        candidates = [device, "AUTO", "CPU"]
        if _dynamic_inputs(model):
            # the NPU compiler aborts the process on dynamic input shapes, keep NPU out even as an AUTO candidate
            candidates = [self._without_npu(dev) for dev in candidates]
            if candidates[0] != device:
                self.logger.log(
                    f"{model_name} has dynamic input shapes, excluding NPU: {device} -> {candidates[0]}"
                )
        tried: list[str] = []
        for dev in candidates:
            if dev in tried:
                continue
            tried.append(dev)
            result = self._compile_on(model, model_name, dev, config)
            if result is not None:
                return result
        raise RuntimeError(f"Could not compile model on any device (tried {tried})")

    def _compile_on(
        self, model: ov.Model, model_name: str, device: str, config: dict[str, str]
    ) -> tuple[Any, str] | None:
        failure: Exception | None = None
        precisions = (None, "f32") if "GPU" in device else (None,)

        if "GPU" in device or device.startswith("AUTO"):
            # the kernel compiler of Intel's Linux driver can segfault when it runs on several threads
            config = {**config, "COMPILATION_NUM_THREADS": "1"}
        # a second GPU stream serves ~50% more cameras at no latency cost, on CPU or AUTO streams cost latency
        if device.startswith("GPU"):
            config = {**config, "NUM_STREAMS": "2"}
        if device.startswith("AUTO"):
            # otherwise the CPU runs every camera until the first compile is done, and its copy stays in memory
            config = {**config, "ENABLE_STARTUP_FALLBACK": "NO"}

        for precision in precisions:
            attempt = config if precision is None else {**config, "INFERENCE_PRECISION_HINT": precision}
            try:
                compiled = self._core.compile_model(model, device, attempt)
                used = self._describe_device(compiled, device)
                if precision is not None:
                    self.logger.log(f"{device} needed {precision} for {model_name}")
                return compiled, used
            except Exception as error:
                failure = error

        self._report_compile_failure(model_name, device, failure)
        return None

    def _report_compile_failure(self, model_name: str, device: str, error: Exception | None) -> None:
        detail = str(error).strip() if error else ""
        reason = next(
            (line.strip() for line in reversed(detail.splitlines()) if line.strip()),
            "no reason given",
        )

        if device in self._failed_devices:
            self.logger.debug(f"{device} still cannot compile {model_name}: {reason}")
            return

        self._failed_devices.add(device)
        self.logger.warn(f"{device} cannot compile {model_name}, using the next device instead: {reason}")
        # the docker image covers old Intel GPUs with legacy compute libs, Windows drivers cannot be helped
        if "GPU" in device and sys.platform == "win32" and not LEGACY_RUNTIME:
            self.logger.warn("Intel GPUs up to 10th gen Core work with the OpenVino Legacy plugin instead")
        self.logger.debug(detail)

    def _make_static(self, model_name: str, model: ov.Model) -> None:
        shapes = STATIC_INPUT_SHAPES.get(model_name)
        if not shapes or len(shapes) != len(model.inputs):
            return
        try:
            model.reshape(dict(enumerate(shapes)))
        except Exception as error:
            self.logger.log(f"Could not pin {model_name} to static input shapes ({error})")

    def _without_npu(self, device: str) -> str:
        prefix, _, listing = device.partition(":")
        if listing:
            kept = [dev for dev in listing.split(",") if "NPU" not in dev]
            return f"{prefix}:{','.join(kept)}" if kept else "CPU"
        if "NPU" in device:
            return "CPU"
        if device != "AUTO":
            return device
        # bare AUTO may still pick the NPU, pin it to the remaining devices
        try:
            others = [dev for dev in self._core.available_devices if "NPU" not in dev]
        except Exception:
            return "CPU"
        others.sort(key=lambda dev: dev == "CPU")
        return f"AUTO:{','.join(others)}" if others else "CPU"

    @staticmethod
    def _describe_device(compiled: Any, requested: str) -> str:
        # selectors like AUTO hide what actually runs
        try:
            resolved = ",".join(compiled.get_property("EXECUTION_DEVICES"))
        except Exception:
            return requested
        if not resolved or resolved == requested:
            return requested
        return f"{requested} -> {resolved}"

    @staticmethod
    def _rel_files(model_name: str) -> tuple[str, str]:
        # clip families live in one folder per family: <family>/{vision,text}.{xml,bin}
        if model_name.startswith("clip-") and model_name.endswith(("-vision", "-text")):
            family, _, tower = model_name.rpartition("-")
            base = f"{family}/{tower}"
        else:
            base = f"{model_name}/{model_name}"
        return f"{base}.xml", f"{base}.bin"


def _dynamic_inputs(model: ov.Model) -> bool:
    return any(inp.get_partial_shape().is_dynamic for inp in model.inputs)
