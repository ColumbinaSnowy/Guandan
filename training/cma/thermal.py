"""温度保护：和 training/evolve/thermal.ts 一样的规则。

- CPU：读 LibreHardwareMonitor 的网页服务（要以管理员身份运行，并打开 Options → Remote Web Server，默认端口 8085）。
- GPU：nvidia-smi。
- CPU 超过 85°C 或 GPU 超过 80°C 暂停；两个都降到 75°C / 70°C 以下才继续。
  （原来 CPU 是 90°C，但只在每批开始前查一次，满载时一批没打完就冲到 95°C；以不伤电脑为主，改低并配合小批、少线程。）
- 读不到 CPU 温度时当作过热（宁可停下也不盲跑），除非明确关掉。
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
import time
import urllib.request
from dataclasses import dataclass

LHM_URL = "http://127.0.0.1:8085/data.json"


@dataclass
class Limits:
    cpu_pause: float = 85
    gpu_pause: float = 80
    cpu_resume: float = 75
    gpu_resume: float = 70


def _cpu_from_tree(node: dict, in_temps: bool = False, found: list | None = None) -> list:
    found = [] if found is None else found
    text = node.get("Text", "")
    temps = in_temps or text == "Temperatures"
    if temps and re.fullmatch(r"CPU Package|Core Max|Core \(Tctl/Tdie\)", text):
        m = re.search(r"(-?\d+(?:[.,]\d+)?)\s*°C", node.get("Value", ""))
        if m:
            found.append(float(m.group(1).replace(",", ".")))
    for child in node.get("Children", []):
        _cpu_from_tree(child, temps, found)
    return found


def read_cpu(url: str = LHM_URL) -> float | None:
    try:
        with urllib.request.urlopen(url, timeout=3) as res:
            found = _cpu_from_tree(json.loads(res.read().decode("utf-8")))
        return max(found) if found else None
    except Exception:
        return None


def read_gpu() -> float | None:
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=temperature.gpu", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=15,
        ).stdout
        temps = [float(x) for x in out.split() if x.strip().replace(".", "", 1).isdigit()]
        return max(temps) if temps else None
    except Exception:
        return None


def keep_awake() -> None:
    """训练期间不让 Windows 自动睡眠（睡眠后 LibreHardwareMonitor 常常就关了，训练会因为读不到温度而停下）。
    进程退出后自动恢复，不改系统设置。"""
    if sys.platform == "win32":
        import ctypes

        ES_CONTINUOUS, ES_SYSTEM_REQUIRED = 0x80000000, 0x00000001
        ctypes.windll.kernel32.SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)


def fmt(t: float | None) -> str:
    return "—" if t is None else f"{t:.0f}°C"


class ThermalGuard:
    def __init__(self, log, limits: Limits = Limits(), require_cpu: bool = True, url: str = LHM_URL, interval: float = 10):
        self.log, self.limits, self.require_cpu, self.url, self.interval = log, limits, require_cpu, url, interval
        self.pauses = 0
        self.paused_seconds = 0.0
        self.cpu: float | None = None
        self.gpu: float | None = None

    def read(self) -> tuple[float | None, float | None]:
        self.cpu, self.gpu = read_cpu(self.url), read_gpu()
        return self.cpu, self.gpu

    def _hot(self) -> bool:
        lim = self.limits
        if self.cpu is None and self.require_cpu:
            return True
        return (self.cpu is not None and self.cpu > lim.cpu_pause) or (self.gpu is not None and self.gpu > lim.gpu_pause)

    def _cool(self) -> bool:
        lim = self.limits
        if self.cpu is None and self.require_cpu:
            return False
        return (self.cpu is None or self.cpu < lim.cpu_resume) and (self.gpu is None or self.gpu < lim.gpu_resume)

    def wait_cool(self) -> None:
        """每批任务开始前调用：过热就等，降温后返回"""
        self.read()
        if not self._hot():
            return
        self.pauses += 1
        started = time.time()
        if self.cpu is None and self.require_cpu:
            self.log("读不到 CPU 温度（LibreHardwareMonitor 没开或网页服务没打开），暂停，等能读到再继续")
        else:
            self.log(f"过热暂停：CPU {fmt(self.cpu)}，GPU {fmt(self.gpu)}（上限 CPU {self.limits.cpu_pause:.0f}°C、GPU {self.limits.gpu_pause:.0f}°C）")
        while True:
            time.sleep(self.interval)
            self.read()
            if self._cool():
                break
        self.paused_seconds += time.time() - started
        self.log(f"已降温，继续：CPU {fmt(self.cpu)}，GPU {fmt(self.gpu)}")
