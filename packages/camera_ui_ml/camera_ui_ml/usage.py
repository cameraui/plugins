from __future__ import annotations

import asyncio
import time
from collections.abc import Awaitable, Callable, Iterable, Mapping
from typing import Any

from camera_ui_sdk import LoggerService

ModelKey = tuple[str, str]

DIRECT_USE_IDLE_S = 300.0


def sensor_used(sensor: object) -> bool:
    used: bool = getattr(sensor, "isUsed", True)
    return used


def follow_use(sensor: object, on_change: Callable[[bool], object]) -> None:
    changes = getattr(sensor, "onUseChanged", None)
    if changes is not None:
        changes.subscribe(on_change)


class ModelUsage:
    def __init__(
        self,
        caches: Mapping[str, dict[str, Any]],
        wanted: Callable[[], Iterable[ModelKey]],
        logger: LoggerService,
        idle_s: float = DIRECT_USE_IDLE_S,
    ) -> None:
        self._caches = caches
        self._wanted = wanted
        self._logger = logger
        self._idle_s = idle_s
        self._requested: dict[ModelKey, float] = {}
        self._timer: asyncio.TimerHandle | None = None
        self._tasks: set[asyncio.Task[None]] = set()

    def touch(self, kind: str, name: str) -> None:
        self._requested[(kind, name)] = time.monotonic()
        if self._timer is None:
            self._timer = asyncio.get_running_loop().call_later(self._idle_s, self._on_idle)

    def spawn(self, work: Callable[[], Awaitable[None]]) -> None:
        task = asyncio.ensure_future(work())
        self._tasks.add(task)
        task.add_done_callback(self._on_done)

    async def release(self) -> None:
        now = time.monotonic()
        self._requested = {key: at for key, at in self._requested.items() if now - at < self._idle_s}
        keep = {*self._wanted(), *self._requested}
        # taken out before the first await, a model asked for meanwhile stays
        unused = [
            (name, cache.pop(name))
            for kind, cache in self._caches.items()
            for name in list(cache)
            if (kind, name) not in keep
        ]
        for name, model in unused:
            await model.close()
            self._logger.log(f"Unloaded {name}, no camera uses it")
        if self._requested and self._timer is None:
            due = min(self._requested.values()) + self._idle_s - now
            self._timer = asyncio.get_running_loop().call_later(due, self._on_idle)

    def stop(self) -> None:
        if self._timer is not None:
            self._timer.cancel()
            self._timer = None
        for task in self._tasks:
            task.cancel()

    def _on_idle(self) -> None:
        self._timer = None
        self.spawn(self.release)

    def _on_done(self, task: asyncio.Task[None]) -> None:
        self._tasks.discard(task)
        if not task.cancelled() and (error := task.exception()) is not None:
            self._logger.error(f"Loading or unloading models failed: {error}")
