# Tina's phone line - learning project 4
# Usage: make <target>     e.g.  make serve   |   make test SCENARIOS=spam,family

PORT      ?= 8770
SCENARIOS ?=

# uv would otherwise complain if another project's venv is active in this shell
UV := env -u VIRTUAL_ENV uv

.PHONY: help setup serve test tunnel scratch

help: ## Show all commands
	@grep -E '^[a-z0-9-]+:.*##' $(MAKEFILE_LIST) | awk -F ':.*## ' '{printf "  make %-8s %s\n", $$1, $$2}'

setup: ## Install, create .env and data/contacts.json from the examples, fetch the local stand-in models
	$(UV) sync
	@test -f .env || (cp .env.example .env && echo "Created .env: add your SARVAM_API_KEY (and an LLM key)")
	@test -f data/contacts.json || cp data/contacts.example.json data/contacts.json
	$(UV) run python -c "from tina import services; services.prepare()"

serve: ## Start Tina: phone simulator http://localhost:8770 , your dashboard http://localhost:8770/dashboard (PUBLIC=1: on your Wi-Fi too, for the phone app)
	$(UV) run python -m tina --port $(PORT) $(if $(PUBLIC),--public,)

test: ## Scripted calls through the real server, checked (SCENARIOS=new_caller,spam,... for some)
	$(UV) run python tests/run_scenarios.py $(if $(SCENARIOS),--scenarios $(SCENARIOS),)

tunnel: ## A public https URL for a real Plivo/Exotel number (needs ngrok: brew install ngrok)
	ngrok http $(PORT)

scratch: ## The hand-written version (no Pipecat): how the plumbing works underneath
	cd from_scratch && $(UV) run python steps/step2_phone_call.py
