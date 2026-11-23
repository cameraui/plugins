from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import TYPE_CHECKING, Any
from urllib.parse import urlencode

from camera_ui_sdk import CameraDevice, DoorbellTrigger, MotionSensor, ObjectSensor

from sensor import DOORBELL_MODELS, DOORBELL_RANG, camera_controls, object_detections

if TYPE_CHECKING:
    from wyzeapy.services.camera_service import Camera as WyzeCamera
    from wyzeapy.services.camera_service import CameraService

    from sensor import WyzeControl


class WyzeStreaming:
    def __init__(self, wyze_camera: Callable[[], WyzeCamera], camera_device: CameraDevice) -> None:
        self._wyze_camera = wyze_camera
        self._camera_device = camera_device

    async def streamUrl(self, source_id: str) -> str:
        source = self._camera_device.getSourceById(source_id)
        camera = self._wyze_camera()
        # device_params follow the account, so a new IP from the router is picked up
        params = {
            "uid": camera.device_params.get("p2p_id", ""),
            "enr": getattr(camera, "enr", camera.raw_dict.get("enr", "")),
            "mac": camera.mac,
            "model": camera.product_model,
            "dtls": "true" if camera.device_params.get("dtls", 0) == 1 else "false",
            "subtype": "sd" if source and source.role == "low-resolution" else "hd",
        }
        return f"wyze://{camera.device_params.get('ip', '')}?{urlencode(params)}"


class Camera:
    def __init__(
        self,
        wyze_camera: WyzeCamera,
        camera_service: CameraService,
        camera_device: CameraDevice,
    ) -> None:
        self.wyze_camera = wyze_camera
        self._camera_service = camera_service
        self._camera_device = camera_device
        self._sensor_ids: list[str] = []
        self._motion: MotionSensor[Any] | None = None
        self._objects: ObjectSensor[Any] | None = None
        self._doorbell: DoorbellTrigger[Any] | None = None
        self._controls: list[WyzeControl] = []
        self._last_event_ts = 0
        self._loop: asyncio.AbstractEventLoop | None = None

    async def initialize(self) -> None:
        await self._camera_device.implement(WyzeStreaming(lambda: self.wyze_camera, self._camera_device))
        await self._attach()

    async def bind(self, wyze_camera: WyzeCamera, camera_service: CameraService) -> None:
        await self.unbind()
        self.wyze_camera = wyze_camera
        self._camera_service = camera_service
        await self._attach()

    async def unbind(self) -> None:
        await self.release()
        for sensor_id in self._sensor_ids:
            await self._camera_device.removeSensor(sensor_id)
        self._sensor_ids = []
        self._motion = self._objects = self._doorbell = None
        self._controls = []
        await self._camera_device.disconnect()

    async def release(self) -> None:
        self._loop = None
        await self._camera_service.deregister_for_updates(self.wyze_camera)

    async def _attach(self) -> None:
        camera = self.wyze_camera
        logger = self._camera_device.logger
        # wyzeapy dates a new camera object to now, events before that are old
        self._last_event_ts = camera.last_event_ts
        self._motion = MotionSensor("Wyze Motion")
        self._objects = ObjectSensor("Wyze Objects")
        self._doorbell = DoorbellTrigger("Wyze Doorbell") if camera.product_model in DOORBELL_MODELS else None
        self._controls = camera_controls(self._camera_service, camera, logger)
        for sensor in [self._motion, self._objects, self._doorbell, *self._controls]:
            if sensor:
                await self._camera_device.addSensor(sensor)
                self._sensor_ids.append(sensor.id)
        await self._camera_device.connect()
        self._loop = asyncio.get_running_loop()
        await self._camera_service.register_for_updates(camera, self._on_camera_update)

    def _on_camera_update(self, camera: WyzeCamera) -> None:
        # called from wyzeapy's updater thread, hop back to the asyncio loop
        loop = self._loop
        if loop and loop.is_running():
            asyncio.run_coroutine_threadsafe(self._apply(camera), loop)

    async def _apply(self, camera: WyzeCamera) -> None:
        if camera is not self.wyze_camera:
            return
        self._report_event(camera)
        for control in self._controls:
            await control.sync(camera)

    def _report_event(self, camera: WyzeCamera) -> None:
        motion = False
        detections = []
        if camera.last_event_ts > self._last_event_ts:
            self._last_event_ts = camera.last_event_ts
            event = camera.last_event
            if str(getattr(event, "event_value", "")) == DOORBELL_RANG:
                if self._doorbell:
                    self._doorbell.trigger()
            else:
                motion = True
                detections = object_detections(event)
        if self._motion:
            self._motion.reportDetections(motion)
        if self._objects:
            self._objects.reportDetections(bool(detections), detections or None)
