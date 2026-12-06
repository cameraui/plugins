from __future__ import annotations

import asyncio
import os

UNAVAILABLE = "Unavailable"


async def gpu_memory_summary() -> str:
    try:
        gpus = await _nvidia_smi("--query-gpu=index,memory.free,memory.total")
        apps = await _nvidia_smi("--query-compute-apps=pid,used_memory")
        if not gpus:
            return UNAVAILABLE
        pid = str(os.getpid())
        own = [int(used) for app_pid, used in apps if app_pid == pid]
        devices = [f"GPU {index}: {free} of {total} MiB free" for index, free, total in gpus]
    except Exception:
        return UNAVAILABLE
    # in a container nvidia-smi often lists no processes, it cannot see our PID namespace
    plugin = f"This plugin: {sum(own)} MiB" if own else "This plugin: not visible to nvidia-smi"
    return " · ".join([plugin, *devices])


async def _nvidia_smi(query: str) -> list[list[str]]:
    proc = await asyncio.create_subprocess_exec(
        "nvidia-smi",
        query,
        "--format=csv,noheader,nounits",
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
    )
    try:
        out, _ = await asyncio.wait_for(proc.communicate(), timeout=3)
    except TimeoutError:
        proc.kill()
        await proc.wait()
        raise
    if proc.returncode != 0:
        raise RuntimeError(f"nvidia-smi exited with {proc.returncode}")
    return [[cell.strip() for cell in line.split(",")] for line in out.decode().splitlines() if line.strip()]
