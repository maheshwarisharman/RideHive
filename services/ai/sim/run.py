"""Simulation runner entrypoint (implemented in M9)."""

from __future__ import annotations

from pathlib import Path
from typing import Any


def run_simulation_suite(
    scenario_path: Path, n_seeds: int = 20, days: int = 21
) -> dict[str, Any]:
    raise NotImplementedError("Simulation suite implemented in M9")
