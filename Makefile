# n8n homelab investigation agent. Run `make help`.
SHELL := /bin/bash

.PHONY: help install check lint test test-db build deploy dashboard smoke integration clean

help:
	@echo "make install      npm ci"
	@echo "make check        repository checks (syntax, whitespace, tracked files, secrets, version, dashboard)"
	@echo "make lint         ESLint (eslint.config.mjs)"
	@echo "make test         unit tests, workflow simulations, inventory checks (no DB)"
	@echo "make test-db      + SQL/dashboard tests on a throwaway Postgres (docker)"
	@echo "make dashboard    regenerate grafana/agent-dashboard.json"
	@echo "make build        validate inventory, compile it, render dist/workflows"
	@echo "make deploy       preview changes to n8n (N8N_URL, N8N_API_KEY)"
	@echo "make smoke        live smoke test against n8n (LAN)"
	@echo "make integration  build, deploy and smoke-test against a throwaway n8n + Postgres (docker; rewrites dist/)"

install:
	npm ci

check:
	bash scripts/check-repo.sh

lint:
	npx eslint .

test:
	AGENT_DB_URL= node --test "test/*.test.*js"

PG_TEST_PORT ?= 55433
test-db:
	docker run --rm -d --name hla-pg-test -e POSTGRES_PASSWORD=t -e POSTGRES_USER=agent -e POSTGRES_DB=homelab_agent -p 127.0.0.1:$(PG_TEST_PORT):5432 postgres:16-alpine >/dev/null
	@until docker exec hla-pg-test pg_isready -U agent -d homelab_agent >/dev/null 2>&1; do sleep 1; done; sleep 1
	AGENT_DB_URL=postgres://agent:t@127.0.0.1:$(PG_TEST_PORT)/homelab_agent node --test --test-concurrency=1 "test/*.test.*js"; rc=$$?; docker rm -f hla-pg-test >/dev/null; exit $$rc

dashboard:
	node scripts/dashboard.mjs

build:
	node scripts/build.mjs

deploy: build   ## dry run; make deploy APPLY=1 [ACTIVATE=1] to write
	node scripts/deploy.mjs $(if $(filter 1,$(APPLY)),--apply) $(if $(filter 1,$(ACTIVATE)),--activate)

smoke:
	node scripts/smoke.mjs

IT_COMPOSE := docker compose -f test/integration/compose.yaml
integration: build
	$(IT_COMPOSE) up -d --wait; node scripts/integration.mjs; rc=$$?; \
	[ $$rc -eq 0 ] || $(IT_COMPOSE) logs --tail 80 n8n; $(IT_COMPOSE) down -v >/dev/null 2>&1; exit $$rc

clean:
	rm -rf dist
