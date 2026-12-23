from __future__ import annotations

import asyncio
from collections.abc import Mapping, Sequence
from concurrent.futures import Executor
from typing import Any

import numpy as np
from camera_ui_ml import InferenceBackend, InputSpec, NDArray, Outputs, to_tensor

from decode import decode_yolov9_sep


class TfliteBackend(InferenceBackend):
    def __init__(self, interpreter: Any, executor: Executor, device: str = "unknown") -> None:
        self._interpreter = interpreter
        self._executor = executor
        self._device = device

        input_detail = interpreter.get_input_details()[0]
        self._input_index = int(input_detail["index"])
        self._input_scale, self._input_zero_point = input_detail["quantization"]
        _, height, width, _ = (int(d) for d in input_detail["shape"])
        self._input_size = (width, height)

        self._output_details = interpreter.get_output_details()

    @property
    def input_size(self) -> tuple[int, int]:
        return self._input_size

    def metadata(self) -> Mapping[str, str]:
        return {}  # tflite carries no class names, the plugin hardcodes them

    @property
    def runtime(self) -> str:
        return "tflite"

    @property
    def device(self) -> str:
        return self._device

    async def infer(self, inputs: Sequence[Any]) -> Outputs:
        return await asyncio.get_event_loop().run_in_executor(self._executor, self._run, list(inputs))

    def close(self) -> None:
        pass

    def _run(self, inputs: list[Any]) -> Outputs:
        self._interpreter.set_tensor(self._input_index, inputs[0])
        self._interpreter.invoke()
        return [np.asarray(self._interpreter.get_tensor(o["index"])) for o in self._output_details]


class CoralBackend(TfliteBackend):
    @property
    def runtime(self) -> str:
        return "tflite (edgetpu)"

    def adapt(self, image: NDArray, spec: InputSpec) -> Sequence[Any]:
        # Coral wants NHWC int8 whatever the caller asked for, requantized from 0..255
        local = InputSpec(spec.width, spec.height, layout="nhwc", normalize="none", dtype="uint8")
        pixels = to_tensor(image, local).astype(np.float32)
        quantized = np.round(pixels / 255.0 / self._input_scale + self._input_zero_point)
        return [np.clip(quantized, -128, 127).astype(np.int8)]

    def _run(self, inputs: list[Any]) -> Outputs:
        dequantized: list[NDArray] = []
        for output, raw in zip(self._output_details, super()._run(inputs), strict=True):
            scale, zero_point = output["quantization"]
            dequantized.append((raw.astype(np.float32) - zero_point) * scale)
        return decode_yolov9_sep(dequantized, self._input_size[0])
