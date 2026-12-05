"""CLI entrypoint (`python -m ridehive_ai.cli`) for jobs, model lifecycle, data, and sim."""

from __future__ import annotations

import argparse
import csv
import json
import sys
from datetime import UTC, date, datetime
from pathlib import Path

from ridehive_ai.config.settings import ConfigCache, EnvSettings
from ridehive_ai.db.connection import Database
from ridehive_ai.fare.model import FareObservation, fit_fare_config_from_observations
from ridehive_ai.forecasting.registry import ModelRegistry
from ridehive_ai.forecasting.serve import run_forecast_job, train_and_maybe_promote
from ridehive_ai.forecasting.synthetic import (
    generate_synthetic_data,
    load_scenario,
    persist_synthetic_buckets_to_db,
    purge_synthetic_run,
    save_synthetic_requests_jsonl,
)
from ridehive_ai.jobs.proactive import run_proactive_job
from ridehive_ai.matching.proposals import run_batch_matching


def import_calendar_csv(db: Database, csv_path: Path, replace_samples: bool = True) -> int:
    """Import official academic calendar CSV (kind,start_date,end_date,label)."""
    rows: list[tuple[str, date, date, str, bool]] = []
    with csv_path.open("r", encoding="utf-8") as fh:
        reader = csv.DictReader(fh)
        for row in reader:
            rows.append((
                row["kind"].strip(),
                date.fromisoformat(row["start_date"].strip()),
                date.fromisoformat(row["end_date"].strip()),
                row["label"].strip(),
                False,
            ))

    with db.connection() as conn:
        with conn.cursor() as cur:
            if replace_samples:
                cur.execute("DELETE FROM public.academic_calendar_events WHERE is_sample = true")
            cur.executemany(
                """
                INSERT INTO public.academic_calendar_events (
                  kind, start_date, end_date, label, is_sample
                ) VALUES (%s, %s, %s, %s, %s)
                """,
                rows,
            )
        conn.commit()
    return len(rows)


def fit_fares_from_db(db: Database, update_db: bool = True) -> dict[str, object]:
    """Fit fare_config parameters from public.fare_observations."""
    with db.connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT route_distance_m, route_duration_s, actual_fare_paise "
                "FROM public.fare_observations"
            )
            obs = [
                FareObservation(
                    route_distance_m=float(r["route_distance_m"]),
                    route_duration_s=float(r["route_duration_s"]),
                    actual_fare_paise=int(r["actual_fare_paise"]),
                )
                for r in cur.fetchall()
            ]
        fitted = fit_fare_config_from_observations(obs)
        if update_db:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE public.fare_config
                    SET base_paise = %s,
                        per_km_paise = %s,
                        per_minute_paise = %s,
                        minimum_paise = %s,
                        is_placeholder = false,
                        notes = %s,
                        updated_at = now()
                    WHERE name = 'default'
                    """,
                    (
                        fitted.base_paise,
                        fitted.per_km_paise,
                        fitted.per_minute_paise,
                        fitted.minimum_paise,
                        fitted.notes,
                    ),
                )
            conn.commit()
    return fitted.model_dump()


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="ridehive-ai")
    sub = parser.add_subparsers(dest="command", required=True)

    p_gen = sub.add_parser("generate-synthetic", help="Generate SYNTHETIC demand & requests")
    p_gen.add_argument("--scenario", default="sim/scenarios/campus_default.yaml")
    p_gen.add_argument("--seed", type=int, default=42)
    p_gen.add_argument("--requests-out", default="sim/output/synthetic_requests.jsonl")
    p_gen.add_argument("--persist-db", action="store_true")

    p_purge = sub.add_parser("purge-synthetic", help="Purge SYNTHETIC rows from ml tables")
    p_purge.add_argument("--run-id", default=None)

    p_train = sub.add_parser("train", help="Train LightGBM Poisson forecaster and backtest")
    p_train.add_argument("--auto-promote", action="store_true")

    p_promote = sub.add_parser("promote", help="Promote candidate model version to active")
    p_promote.add_argument("version_id")

    p_rollback = sub.add_parser("rollback", help="Roll back active model version")
    p_rollback.add_argument("--to-version-id", default=None)

    sub.add_parser("list-models", help="List registered model versions")

    p_fc = sub.add_parser("run-forecast", help="Run 72h forecast job")
    p_fc.add_argument("--run-key", default=None)

    sub.add_parser("run-proactive", help="Run proactive suggested pool formation")

    p_match = sub.add_parser("run-matching", help="Run batch matching job")
    p_match.add_argument("--run-key", default=None)

    p_sim = sub.add_parser("simulate", help="Run simulation evaluation harness")
    p_sim.add_argument("--scenario", default="sim/scenarios/campus_default.yaml")
    p_sim.add_argument("--seeds", type=int, default=20)
    p_sim.add_argument("--days", type=int, default=21)

    p_cal = sub.add_parser("import-calendar", help="Import official academic calendar CSV")
    p_cal.add_argument("--csv", required=True)

    p_fares = sub.add_parser("fit-fares", help="Fit fare_config from fare_observations")
    p_fares.add_argument("--dry-run", action="store_true")

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    env = EnvSettings()
    db = Database(env.database_url)
    cfg_cache = ConfigCache(ttl_seconds=env.config_cache_ttl_seconds)

    if args.command == "generate-synthetic":
        print("=== SYNTHETIC DATA GENERATOR (NOT REAL USAGE DATA) ===")
        scenario = load_scenario(args.scenario)
        res = generate_synthetic_data(scenario, seed=args.seed)
        save_synthetic_requests_jsonl(res.requests, args.requests_out)
        out: dict[str, object] = {
            "source": "SYNTHETIC",
            "seed": res.seed,
            "buckets": len(res.buckets),
            "requests": len(res.requests),
            "sha256": res.content_sha256,
            "requests_out": args.requests_out,
        }
        if args.persist_db:
            run_id = persist_synthetic_buckets_to_db(db, res)
            out["synthetic_run_id"] = run_id
        print(json.dumps(out, indent=2))
        return 0

    if args.command == "purge-synthetic":
        deleted = purge_synthetic_run(db, args.run_id)
        print(json.dumps({"purged_synthetic_rows": deleted, "run_id": args.run_id}))
        return 0

    if args.command == "train":
        res_train = train_and_maybe_promote(db, env, cfg_cache, auto_promote=args.auto_promote)
        print(json.dumps(res_train, indent=2, default=str))
        return 0

    if args.command == "promote":
        ModelRegistry(db, env).promote(args.version_id)
        print(json.dumps({"promoted": args.version_id}))
        return 0

    if args.command == "rollback":
        target = ModelRegistry(db, env).rollback(args.to_version_id)
        print(json.dumps({"rolled_back_to": target}))
        return 0

    if args.command == "list-models":
        print(json.dumps(ModelRegistry(db, env).list_versions(), indent=2, default=str))
        return 0

    if args.command == "run-forecast":
        rk = args.run_key or f"cli-forecast-{datetime.now(UTC).strftime('%Y%m%d%H%M%S')}"
        print(json.dumps(run_forecast_job(db, env, cfg_cache, run_key=rk), indent=2, default=str))
        return 0

    if args.command == "run-proactive":
        print(json.dumps(run_proactive_job(db, env, cfg_cache), indent=2, default=str))
        return 0

    if args.command == "run-matching":
        rk = args.run_key or f"cli-match-{datetime.now(UTC).strftime('%Y%m%d%H%M%S')}"
        print(json.dumps(run_batch_matching(db, env, cfg_cache, run_key=rk), indent=2, default=str))
        return 0

    if args.command == "simulate":
        from sim.run import run_simulation_suite

        summary = run_simulation_suite(
            scenario_path=Path(args.scenario),
            n_seeds=args.seeds,
            days=args.days,
        )
        print(json.dumps(summary, indent=2, default=str))
        return 0

    if args.command == "import-calendar":
        count = import_calendar_csv(db, Path(args.csv))
        print(json.dumps({"imported_calendar_events": count}))
        return 0

    if args.command == "fit-fares":
        print(json.dumps(fit_fares_from_db(db, update_db=not args.dry_run), indent=2))
        return 0

    return 1


app = main

if __name__ == "__main__":
    sys.exit(main())
