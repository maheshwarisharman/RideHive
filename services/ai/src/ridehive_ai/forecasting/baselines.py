"""Baseline demand forecasting models (always computed alongside ML model)."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import numpy.typing as npt
import pandas as pd


@dataclass
class SeasonalNaiveBaseline:
    """Baseline (a): predicts same weekday & bucket from 1 week earlier (lag_1w)."""

    global_mean: float = 0.25

    def fit(self, df: pd.DataFrame, target_col: str = "count") -> SeasonalNaiveBaseline:
        if len(df) > 0:
            self.global_mean = float(np.maximum(1e-4, df[target_col].mean()))
        return self

    def predict(self, df: pd.DataFrame) -> npt.NDArray[np.float64]:
        if "lag_1w" in df.columns:
            preds = df["lag_1w"].fillna(self.global_mean).to_numpy(dtype=np.float64)
        else:
            preds = np.full(len(df), self.global_mean, dtype=np.float64)
        return np.asarray(np.maximum(1e-4, preds), dtype=np.float64)


@dataclass
class HistoricalMeanBaseline:
    """Baseline (b): empirical mean by (hotspot, direction, weekday, bucket_of_day)."""

    group_means: dict[tuple[str, str, int, int], float] | None = None
    fallback_means: dict[tuple[str, str, int], float] | None = None
    global_mean: float = 0.25

    def fit(
        self,
        df: pd.DataFrame,
        target_col: str = "count",
        weight_col: str | None = "sample_weight",
    ) -> HistoricalMeanBaseline:
        if len(df) == 0:
            self.group_means = {}
            self.fallback_means = {}
            return self

        work = df.copy()
        w = (
            work[weight_col].to_numpy(dtype=np.float64)
            if weight_col and weight_col in work.columns
            else np.ones(len(work), dtype=np.float64)
        )
        work["_w"] = w
        work["_wy"] = work[target_col].to_numpy(dtype=np.float64) * w

        self.global_mean = float(max(1e-4, work["_wy"].sum() / max(1e-9, work["_w"].sum())))

        g4 = work.groupby(["hotspot_name", "direction", "weekday", "bucket_of_day"], observed=True)[
            ["_wy", "_w"]
        ].sum()
        self.group_means = {
            (str(k[0]), str(k[1]), int(k[2]), int(k[3])): float(
                max(1e-4, row["_wy"] / max(1e-9, row["_w"]))
            )
            for k, row in g4.iterrows()
        }

        g3 = work.groupby(["hotspot_name", "direction", "bucket_of_day"], observed=True)[
            ["_wy", "_w"]
        ].sum()
        self.fallback_means = {
            (str(k[0]), str(k[1]), int(k[2])): float(
                max(1e-4, row["_wy"] / max(1e-9, row["_w"]))
            )
            for k, row in g3.iterrows()
        }
        return self

    def predict(self, df: pd.DataFrame) -> npt.NDArray[np.float64]:
        g4 = self.group_means or {}
        g3 = self.fallback_means or {}
        out = np.empty(len(df), dtype=np.float64)
        for i, row in enumerate(df.itertuples(index=False)):
            key4 = (
                str(row.hotspot_name),
                str(row.direction),
                int(row.weekday),
                int(row.bucket_of_day),
            )
            val = g4.get(key4)
            if val is None:
                key3 = (str(row.hotspot_name), str(row.direction), int(row.bucket_of_day))
                val = g3.get(key3, self.global_mean)
            out[i] = max(1e-4, float(val))
        return out
