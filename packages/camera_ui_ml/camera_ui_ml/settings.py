from __future__ import annotations

from typing import Any, cast

from camera_ui_sdk import DeviceStorage, JsonSchema


async def reset_stored_settings(storage: DeviceStorage[Any]) -> None:
    for schema in storage.schemas:
        entry = cast("dict[str, Any]", schema)
        if entry.get("store") and "defaultValue" in entry:
            await storage.setValue(entry["key"], entry["defaultValue"])


async def rename_stored_values(storage: DeviceStorage[Any], renames: dict[str, str]) -> None:
    renamed = False
    for schema in storage.schemas:
        entry = cast("dict[str, Any]", schema)
        value = storage.values.get(entry["key"])
        target = renames.get(value) if isinstance(value, str) else None
        if entry.get("store") and target in entry.get("enum", []):
            storage.values[entry["key"]] = target
            renamed = True
    if renamed:
        await storage.save()


async def refresh_descriptions(storage: DeviceStorage[Any], schemas: list[JsonSchema]) -> None:
    for schema in schemas:
        entry = cast("dict[str, Any]", schema)
        current = cast("dict[str, Any] | None", storage.getSchema(entry["key"]))
        if current is not None and current.get("description") != entry.get("description"):
            await storage.changeSchema(entry["key"], entry)
