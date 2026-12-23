from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path
from typing import Any, cast

from camera_ui_ml.backend import InferenceBackend
from camera_ui_ml.model_manager import BaseModelManager


class Manager(BaseModelManager):
    def model_files(self, model_name: str) -> Mapping[str, tuple[str, str]]:
        return {}

    async def build_backend(self, model_name: str, paths: Mapping[str, str]) -> InferenceBackend:
        raise NotImplementedError


def test_a_new_runtime_drops_the_caches_of_older_ones(tmp_path: Path) -> None:
    manager = Manager(str(tmp_path), cast(Any, None), "v1")
    model = tmp_path / "models" / "v1" / "some-model" / "some-model.bin"
    model.parent.mkdir(parents=True)
    model.write_bytes(b"weights")

    old = Path(manager.compile_cache_dir("runtime-1.0"))
    (old / "a.blob").write_bytes(b"x")
    new = Path(manager.compile_cache_dir("runtime-1.1"))
    (new / "b.blob").write_bytes(b"y")
    assert manager.compile_cache_dir("runtime-1.1") == str(new)

    assert not old.exists()
    assert (new / "b.blob").exists()
    assert model.exists()
