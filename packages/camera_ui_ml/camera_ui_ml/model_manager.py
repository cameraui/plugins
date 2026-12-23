from __future__ import annotations

import asyncio
import os
import shutil
from abc import ABC, abstractmethod
from collections.abc import Mapping

import aiohttp
from camera_ui_sdk import LoggerService

from .backend import InferenceBackend

_CHUNK = 1024 * 1024


def _write_backup_ignore(models_root: str) -> None:
    os.makedirs(models_root, exist_ok=True)
    marker = os.path.join(models_root, ".backupignore")
    if not os.path.isfile(marker):
        open(marker, "a").close()


class BaseModelManager(ABC):
    CLIP_PROCESSOR_FILENAMES = (
        "preprocessor_config.json",
        "tokenizer_config.json",
        "vocab.json",
        "merges.txt",
        "special_tokens_map.json",
        "tokenizer.json",
    )

    def __init__(self, storage_path: str, logger: LoggerService, version: str) -> None:
        self.logger = logger
        self.model_path = os.path.join(storage_path, "models", version)
        self._load_tasks: dict[str, asyncio.Task[InferenceBackend]] = {}
        self._holders: dict[str, int] = {}
        self._build_lock = asyncio.Lock()
        _write_backup_ignore(os.path.join(storage_path, "models"))

    async def ensure_backend(self, model_name: str) -> InferenceBackend:
        task = self._load_tasks.get(model_name)
        if task is None:
            task = asyncio.create_task(self._load(model_name))
            self._load_tasks[model_name] = task
        self._holders[model_name] = self._holders.get(model_name, 0) + 1
        try:
            return await task
        except BaseException:
            self.release_backend(model_name)
            raise

    def release_backend(self, model_name: str) -> None:
        holders = self._holders.get(model_name, 0) - 1
        if holders > 0:
            self._holders[model_name] = holders
            return
        self._holders.pop(model_name, None)
        task = self._load_tasks.pop(model_name, None)
        if task is not None:
            # a load still running is closed once it is built
            task.add_done_callback(_close_loaded)

    def reset(self) -> None:
        self._load_tasks.clear()
        self._holders.clear()

    def compile_cache_dir(self, runtime_tag: str) -> str:
        # runtime_tag must carry the runtime version, compiled artifacts rarely survive an upgrade
        root = os.path.join(self.model_path, ".compile-cache")
        path = os.path.join(root, runtime_tag)
        os.makedirs(path, exist_ok=True)
        for entry in os.scandir(root):
            if entry.name != runtime_tag:
                shutil.rmtree(entry.path, ignore_errors=True)
        return path

    def clip_processor_files(self) -> Mapping[str, tuple[str, str]]:
        # CLIP plugins override this: key → (url, path relative to model_path)
        return {}

    async def ensure_clip_processor(self) -> str | None:
        files = self.clip_processor_files()
        if not files:
            return None
        for url, rel in files.values():
            await self._download(url, rel)
        first_rel = next(iter(files.values()))[1]
        return os.path.dirname(os.path.join(self.model_path, first_rel))

    @abstractmethod
    def model_files(self, model_name: str) -> Mapping[str, tuple[str, str]]: ...

    @abstractmethod
    async def build_backend(self, model_name: str, paths: Mapping[str, str]) -> InferenceBackend: ...

    async def _load(self, model_name: str) -> InferenceBackend:
        files = self.model_files(model_name)
        for url, rel in files.values():
            await self._download(url, rel)

        paths = {key: os.path.join(self.model_path, rel) for key, (_url, rel) in files.items()}
        async with self._build_lock:
            return await self.build_backend(model_name, paths)

    async def _download(self, url: str, rel: str) -> None:
        full_path = os.path.join(self.model_path, rel)
        if os.path.isfile(full_path):
            return

        os.makedirs(os.path.dirname(full_path), exist_ok=True)
        tmp_path = full_path + ".tmp"
        name = os.path.basename(rel)
        self.logger.log(f"Downloading {name}...")

        async with aiohttp.ClientSession() as session, session.get(url) as response:
            if response.status < 200 or response.status >= 300:
                raise RuntimeError(f"Error downloading {url}: {response.status}")

            total = int(response.headers.get("content-length", 0))
            downloaded = 0
            last_step = 0

            with open(tmp_path, "wb") as handle:
                async for chunk in response.content.iter_chunked(_CHUNK):
                    if not chunk:
                        continue
                    downloaded += len(chunk)
                    handle.write(chunk)
                    if total > _CHUNK:
                        percent = min(100, downloaded * 100 // total)
                        if percent >= last_step + 25:
                            last_step = (percent // 25) * 25
                            self.logger.log(f"Downloading {name}... {last_step}%")

        os.rename(tmp_path, full_path)
        self.logger.log(f"Downloaded {name} ({downloaded / _CHUNK:.1f} MB)")


def _close_loaded(task: asyncio.Task[InferenceBackend]) -> None:
    if not task.cancelled() and task.exception() is None:
        task.result().close()
