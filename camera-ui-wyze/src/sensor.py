from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import TYPE_CHECKING

from camera_ui_sdk import GarageControl, GarageState, LightControl, SirenControl, SwitchControl

if TYPE_CHECKING:
    from camera_ui_sdk import BoundingBox, LoggerService, ObjectDetectionLabel, TrackedDetection
    from wyzeapy.services.camera_service import Camera as WyzeCamera
    from wyzeapy.services.camera_service import CameraService
    from wyzeapy.types import Event

DOORBELL_MODELS = {"WYZEDB3", "HL_DB2", "GW_BE1", "AN_RDB1"}
DOORBELL_RANG = "10"
NO_POWER_SWITCH = {"GW_BE1"}
NO_MOTION_SWITCH = {"GW_BE1", "GW_GC1", "GW_GC2"}
NO_SIREN = {"WYZECP1_JEF", "WYZEC1-JZ", "GW_BE1"}
LIGHT_MODELS = {"HL_BC", "LD_CFP", "HL_CFL2", "AN_RSCW"}
GARAGE_DONGLE = "HL_CGDC"
AI_LABELS: dict[int, ObjectDetectionLabel] = {101: "person", 102: "vehicle", 103: "animal"}
FULL_FRAME: BoundingBox = {"x": 0, "y": 0, "width": 1, "height": 1}

Command = Callable[[], Awaitable[None]]


class WyzeSwitch(SwitchControl):
    def __init__(
        self,
        name: str,
        logger: LoggerService,
        read: Callable[[WyzeCamera], bool | None],
        turn_on: Command,
        turn_off: Command,
    ) -> None:
        super().__init__(name)
        self._logger = logger
        self._read = read
        self._turn_on = turn_on
        self._turn_off = turn_off

    async def setOn(self) -> None:
        if await run(self._logger, f"turn on {self.name}", self._turn_on):
            await super().setOn()

    async def setOff(self) -> None:
        if await run(self._logger, f"turn off {self.name}", self._turn_off):
            await super().setOff()

    async def sync(self, camera: WyzeCamera) -> None:
        value = self._read(camera)
        if value is True:
            await super().setOn()
        elif value is False:
            await super().setOff()


class WyzeSiren(SirenControl):
    def __init__(self, service: CameraService, camera: WyzeCamera, logger: LoggerService) -> None:
        super().__init__("Wyze Siren")
        self._service = service
        self._camera = camera
        self._logger = logger

    async def setActive(self) -> None:
        if await run(self._logger, "turn on the siren", lambda: self._service.siren_on(self._camera)):
            await super().setActive()

    async def setInactive(self) -> None:
        if await run(self._logger, "turn off the siren", lambda: self._service.siren_off(self._camera)):
            await super().setInactive()

    async def sync(self, camera: WyzeCamera) -> None:
        if camera.siren:
            await super().setActive()
        else:
            await super().setInactive()


class WyzeLight(LightControl):
    def __init__(self, service: CameraService, camera: WyzeCamera, logger: LoggerService) -> None:
        super().__init__("Wyze Light")
        self._service = service
        self._camera = camera
        self._logger = logger

    async def setOn(self) -> None:
        if await run(self._logger, "turn on the light", lambda: self._service.floodlight_on(self._camera)):
            await super().setOn()

    async def setOff(self) -> None:
        if await run(self._logger, "turn off the light", lambda: self._service.floodlight_off(self._camera)):
            await super().setOff()

    async def sync(self, camera: WyzeCamera) -> None:
        if camera.floodlight:
            await super().setOn()
        else:
            await super().setOff()


class WyzeGarage(GarageControl):
    def __init__(self, service: CameraService, camera: WyzeCamera, logger: LoggerService) -> None:
        super().__init__("Wyze Garage")
        self._service = service
        self._camera = camera
        self._logger = logger

    async def setTargetState(self, value: GarageState) -> None:
        # the opener only toggles, a trigger for the state the door is in would move it back
        if value not in (GarageState.Open, GarageState.Closed) or value == self.currentState:
            return
        if await run(
            self._logger, "move the garage door", lambda: self._service.garage_door_open(self._camera)
        ):
            await super().setTargetState(value)

    async def sync(self, camera: WyzeCamera) -> None:
        await super().setTargetState(GarageState.Open if camera.garage else GarageState.Closed)


WyzeControl = WyzeSwitch | WyzeSiren | WyzeLight | WyzeGarage


def camera_controls(service: CameraService, camera: WyzeCamera, logger: LoggerService) -> list[WyzeControl]:
    model = camera.product_model
    dongle = camera.device_params.get("dongle_product_model")
    controls: list[WyzeControl] = []
    if model not in NO_POWER_SWITCH:
        controls.append(
            WyzeSwitch(
                "Wyze Power",
                logger,
                lambda c: c.on,
                lambda: service.turn_on(camera),
                lambda: service.turn_off(camera),
            )
        )
    if model not in NO_MOTION_SWITCH:
        controls.append(
            WyzeSwitch(
                "Wyze Motion Detection",
                logger,
                lambda c: getattr(c, "motion", None),
                lambda: service.turn_on_motion_detection(camera),
                lambda: service.turn_off_motion_detection(camera),
            )
        )
    if model not in NO_SIREN:
        controls.append(WyzeSiren(service, camera, logger))
    if has_light(model, dongle):
        controls.append(WyzeLight(service, camera, logger))
    if dongle == GARAGE_DONGLE:
        controls.append(WyzeGarage(service, camera, logger))
    return controls


def has_light(model: str, dongle: str | None) -> bool:
    if model in LIGHT_MODELS:
        return True
    if dongle == "HL_CFL":
        return model == "WYZE_CAKP2JFUS"
    return dongle == "HL_CAM3SS" and model in ("WYZE_CAKP2JFUS", "HL_CAM4")


def object_detections(event: Event | None) -> list[TrackedDetection]:
    tags = getattr(event, "tag_list", None) or []
    labels = dict.fromkeys(AI_LABELS[tag] for tag in tags if tag in AI_LABELS)
    return [{"label": label, "confidence": 1.0, "box": FULL_FRAME} for label in labels]


async def run(logger: LoggerService, action: str, command: Command) -> bool:
    try:
        await command()
        return True
    except Exception as error:
        logger.warn(f"Could not {action}: {error}")
        return False
