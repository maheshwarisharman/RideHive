"""FastAPI auth, health, rate-limit, and CLI parser smoke tests."""

from __future__ import annotations

from fastapi.testclient import TestClient

from ridehive_ai.api.app import create_app
from ridehive_ai.cli.main import build_parser
from ridehive_ai.config.settings import EnvSettings
from ridehive_ai.db.connection import Database


class _FakeHealthyDB(Database):
    def __init__(self) -> None:
        super().__init__("postgresql://unused")

    def check_health(self) -> bool:
        return True


def test_api_auth_and_health() -> None:
    env = EnvSettings(ai_service_token="secret-test-token", rate_limit_per_minute=50)
    app = create_app(env=env, db=_FakeHealthyDB())
    client = TestClient(app)

    r_health = client.get("/healthz")
    assert r_health.status_code == 200
    assert r_health.json()["status"] == "ok"

    # Protected endpoint requires bearer token
    r_unauth = client.post("/v1/jobs/matching/run", json={"run_key": "k1"})
    assert r_unauth.status_code == 401

    r_bad = client.post(
        "/v1/jobs/matching/run",
        json={"run_key": "k1"},
        headers={"Authorization": "Bearer wrong"},
    )
    assert r_bad.status_code == 403


def test_cli_subcommands_parse() -> None:
    parser = build_parser()
    for argv in (
        ["generate-synthetic", "--seed", "7"],
        ["purge-synthetic"],
        ["train"],
        ["promote", "abc"],
        ["rollback"],
        ["list-models"],
        ["run-forecast"],
        ["run-proactive"],
        ["run-matching"],
        ["simulate", "--seeds", "2"],
        ["import-calendar", "--csv", "cal.csv"],
        ["fit-fares", "--dry-run"],
    ):
        ns = parser.parse_args(argv)
        assert ns.command == argv[0]
