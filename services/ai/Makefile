.PHONY: venv install lint typecheck test check run-api

PYTHON ?= python3.11
VENV := .venv
BIN := $(VENV)/bin

venv:
	uv venv $(VENV) --python $(PYTHON)

install: venv
	uv pip install --python $(BIN)/python -e ".[dev]"

lint:
	$(BIN)/ruff check src sim tests

typecheck:
	$(BIN)/mypy src sim

test:
	$(BIN)/pytest -q

check: lint typecheck test

run-api:
	$(BIN)/uvicorn ridehive_ai.api.app:create_app --factory --host 0.0.0.0 --port 8000 --reload
