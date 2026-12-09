from __future__ import annotations

import asyncio
from collections.abc import Mapping, Sequence
from typing import Any, cast

from camera_ui_ml.backend import InferenceBackend, Outputs
from camera_ui_ml.detectors.base import BaseDetector
from camera_ui_ml.model_manager import BaseModelManager
from camera_ui_ml.usage import ModelKey, ModelUsage, follow_use, sensor_used


class CountingBackend(InferenceBackend):
    def __init__(self) -> None:
        self.closed = False

    def input_size(self) -> tuple[int, int]:
        return (320, 320)

    def metadata(self) -> Mapping[str, str]:
        return {}

    async def infer(self, inputs: Sequence[Any]) -> Outputs:
        return []

    def close(self) -> None:
        self.closed = True


class Manager(BaseModelManager):
    def __init__(self) -> None:
        self._load_tasks = {}
        self._holders = {}
        self._build_lock = asyncio.Lock()
        self.built: list[CountingBackend] = []

    def model_files(self, model_name: str) -> Mapping[str, tuple[str, str]]:
        return {}

    async def build_backend(self, model_name: str, paths: Mapping[str, str]) -> InferenceBackend:
        backend = CountingBackend()
        self.built.append(backend)
        return backend


class Logger:
    def __init__(self) -> None:
        self.lines: list[str] = []

    def log(self, *args: Any) -> None:
        self.lines.append(" ".join(str(arg) for arg in args))

    success = log
    error = log


def detector(manager: Manager) -> BaseDetector:
    return BaseDetector(manager, cast(Any, Logger()))


def test_the_last_holder_closes_the_backend_and_a_new_load_builds_it_again() -> None:
    async def run() -> None:
        manager = Manager()
        first, second = detector(manager), detector(manager)
        await first.initialize("yolo")
        await second.initialize("yolo")
        assert len(manager.built) == 1

        await first.close()
        assert not manager.built[0].closed
        await second.close()
        await asyncio.sleep(0)
        assert manager.built[0].closed

        again = detector(manager)
        await again.initialize("yolo")
        assert len(manager.built) == 2
        assert again.backend is manager.built[1]

    asyncio.run(run())


class Model:
    def __init__(self) -> None:
        self.closed = False

    async def close(self) -> None:
        self.closed = True


def test_a_model_stays_while_a_sensor_wants_it_or_a_direct_call_asked_for_it() -> None:
    async def run() -> None:
        wanted: set[ModelKey] = {("object", "yolo-s")}
        cache = {"yolo-s": Model(), "yolo-m": Model(), "yolo-l": Model()}
        usage = ModelUsage({"object": cache}, lambda: wanted, cast(Any, Logger()), idle_s=0.05)
        usage.touch("object", "yolo-m")
        unused = cache["yolo-l"]

        await usage.release()
        assert set(cache) == {"yolo-s", "yolo-m"}
        assert unused.closed

        asked = cache["yolo-m"]
        await asyncio.sleep(0.1)
        assert set(cache) == {"yolo-s"}
        assert asked.closed
        usage.stop()

    asyncio.run(run())


class OldSdkSensor:
    pass


class Changes:
    def __init__(self) -> None:
        self.callbacks: list[Any] = []

    def subscribe(self, callback: Any) -> None:
        self.callbacks.append(callback)


class NewSdkSensor:
    def __init__(self) -> None:
        self.isUsed = False
        self.onUseChanged = Changes()


def test_a_sensor_on_an_old_server_sdk_counts_as_used() -> None:
    old = OldSdkSensor()
    follow_use(old, lambda _used: None)
    assert sensor_used(old)

    new = NewSdkSensor()
    follow_use(new, lambda _used: None)
    assert not sensor_used(new)
    assert len(new.onUseChanged.callbacks) == 1
