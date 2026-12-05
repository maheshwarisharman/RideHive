"""Model artifact storage (Supabase Storage private bucket / local fallback) and DB registry."""

from __future__ import annotations

import hashlib
import tempfile
from pathlib import Path
from typing import Any

import httpx
import joblib
from psycopg.types.json import Jsonb

from ridehive_ai.config.settings import EnvSettings
from ridehive_ai.db.connection import Database
from ridehive_ai.forecasting.model import LightGBMPoissonForecaster
from ridehive_ai.logging_config import get_logger

logger = get_logger(__name__)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


class ModelRegistry:
    """Manage ml.model_versions and artifact storage with SHA-256 verification."""

    def __init__(self, db: Database, env: EnvSettings) -> None:
        self.db = db
        self.env = env
        self.local_dir = Path(env.local_model_dir)
        self.local_dir.mkdir(parents=True, exist_ok=True)

    def _use_supabase_storage(self) -> bool:
        return bool(self.env.supabase_url and self.env.supabase_service_role_key)

    def _upload_artifact(self, local_path: Path, remote_name: str) -> str:
        if not self._use_supabase_storage():
            return str(local_path.resolve())

        url = (
            f"{self.env.supabase_url.rstrip('/')}/storage/v1/object/"
            f"{self.env.model_storage_bucket}/{remote_name}"
        )
        headers = {
            "Authorization": f"Bearer {self.env.supabase_service_role_key}",
            "apikey": self.env.supabase_service_role_key,
            "Content-Type": "application/octet-stream",
            "x-upsert": "true",
        }
        with local_path.open("rb") as fh:
            resp = httpx.post(url, headers=headers, content=fh.read(), timeout=30.0)
            resp.raise_for_status()
        return f"supabase://{self.env.model_storage_bucket}/{remote_name}"

    def _download_artifact(self, artifact_path: str) -> Path:
        if not artifact_path.startswith("supabase://"):
            return Path(artifact_path)

        _, rest = artifact_path.split("supabase://", 1)
        bucket, key = rest.split("/", 1)
        url = f"{self.env.supabase_url.rstrip('/')}/storage/v1/object/{bucket}/{key}"
        headers = {
            "Authorization": f"Bearer {self.env.supabase_service_role_key}",
            "apikey": self.env.supabase_service_role_key,
        }
        resp = httpx.get(url, headers=headers, timeout=30.0)
        resp.raise_for_status()
        tmp = Path(tempfile.gettempdir()) / Path(key).name
        tmp.write_bytes(resp.content)
        return tmp

    def register_candidate(
        self,
        forecaster: LightGBMPoissonForecaster,
        algorithm: str,
        data_composition: dict[str, Any],
        metrics: dict[str, Any],
        notes: str = "",
    ) -> str:
        """Serialize model, store artifact, and insert candidate row in ml.model_versions."""
        tmp_path = self.local_dir / f"candidate_{algorithm}.joblib"
        joblib.dump(forecaster, tmp_path)
        digest = sha256_file(tmp_path)
        final_local = self.local_dir / f"{algorithm}_{digest[:12]}.joblib"
        tmp_path.replace(final_local)
        stored_path = self._upload_artifact(final_local, final_local.name)

        with self.db.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO ml.model_versions (
                      algorithm, feature_list, hyperparameters, data_composition,
                      metrics, artifact_path, artifact_sha256, status, notes
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, 'candidate', %s)
                    RETURNING id::text AS id
                    """,
                    (
                        algorithm,
                        Jsonb(forecaster.feature_list),
                        Jsonb(forecaster.hyperparameters),
                        Jsonb(data_composition),
                        Jsonb(metrics),
                        stored_path,
                        digest,
                        notes,
                    ),
                )
                row = cur.fetchone()
                version_id = str(row["id"]) if row else ""
            conn.commit()
        return version_id

    def promote(self, version_id: str) -> None:
        """Retire current active model and promote version_id to active."""
        with self.db.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE ml.model_versions SET status = 'retired' WHERE status = 'active'"
                )
                cur.execute(
                    "UPDATE ml.model_versions SET status = 'active', promoted_at = now() "
                    "WHERE id = %s::uuid RETURNING id::text AS id",
                    (version_id,),
                )
                if cur.fetchone() is None:
                    raise ValueError(f"Model version {version_id} not found")
            conn.commit()

    def rollback(self, to_version_id: str | None = None) -> str:
        """Roll back active model to specified version or most recent retired version."""
        with self.db.connection() as conn:
            with conn.cursor() as cur:
                if to_version_id is None:
                    cur.execute(
                        "SELECT id::text AS id FROM ml.model_versions "
                        "WHERE status = 'retired' "
                        "ORDER BY promoted_at DESC NULLS LAST, created_at DESC LIMIT 1"
                    )
                    row = cur.fetchone()
                    if row is None:
                        raise ValueError("No retired model version available for rollback")
                    to_version_id = str(row["id"])

                cur.execute(
                    "UPDATE ml.model_versions SET status = 'retired' WHERE status = 'active'"
                )
                cur.execute(
                    "UPDATE ml.model_versions SET status = 'active', promoted_at = now() "
                    "WHERE id = %s::uuid RETURNING id::text AS id",
                    (to_version_id,),
                )
                if cur.fetchone() is None:
                    raise ValueError(f"Rollback target {to_version_id} not found")
            conn.commit()
        return to_version_id

    def list_versions(self, limit: int = 20) -> list[dict[str, Any]]:
        with self.db.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT id::text AS id, created_at, algorithm, data_composition,
                           metrics, artifact_sha256, status, promoted_at, notes
                    FROM ml.model_versions
                    ORDER BY created_at DESC
                    LIMIT %s
                    """,
                    (limit,),
                )
                return list(cur.fetchall())

    def load_active_model(self) -> tuple[dict[str, Any], LightGBMPoissonForecaster] | None:
        """Load active model metadata + verified artifact, or None on missing/corrupt."""
        with self.db.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT id::text AS id, algorithm, data_composition, metrics,
                           artifact_path, artifact_sha256, status, promoted_at
                    FROM ml.model_versions
                    WHERE status = 'active'
                    LIMIT 1
                    """
                )
                row = cur.fetchone()
        if row is None or not row.get("artifact_path"):
            return None

        try:
            local_path = self._download_artifact(str(row["artifact_path"]))
            actual_sha = sha256_file(local_path)
            expected_sha = str(row["artifact_sha256"])
            if actual_sha != expected_sha:
                logger.error(
                    "model_artifact_sha256_mismatch",
                    version_id=row["id"],
                    expected=expected_sha,
                    actual=actual_sha,
                )
                return None
            model = joblib.load(local_path)
            if not isinstance(model, LightGBMPoissonForecaster):
                return None
            return dict(row), model
        except Exception as exc:
            logger.error("model_artifact_load_failed", version_id=row["id"], error=str(exc))
            return None
