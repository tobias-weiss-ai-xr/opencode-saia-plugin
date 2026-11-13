#!/usr/bin/env bash
# check-model-drift.sh — diff the live SAIA catalog against the committed facts.
#
# SAIA adds and retires models without notice (e.g. the 2026-10-08 wave retired
# four models overnight). This script is the tripwire: run it (cron, pre-release,
# or via the saia-model-maintenance skill) to detect drift BEFORE users hit 404s.
#
# Usage:
#   SAIA_API_KEY=... ./scripts/check-model-drift.sh
#   SAIA_MODELS_JSON=/tmp/saia_models.json ./scripts/check-model-drift.sh   # offline (cached API response)
#
# Exit codes: 0 = in sync · 1 = drift detected · 2 = could not check

set -euo pipefail

# jq sorts by byte order; GNU comm must compare with the same collation.
export LC_ALL=C

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_DIR="$(dirname "$SCRIPT_DIR")"
FACTS_FILE="${SAIA_FACTS_FILE:-$PLUGIN_DIR/data/saia-models.json}"
# jq expression extracting the model ids from the facts file (zot nests them).
FACT_IDS_JQ="${SAIA_FACTS_IDS_JQ:-.models | map(.id) | sort[]}"
API_BASE="https://chat-ai.academiccloud.de/v1"

# --- output helpers (same style as sync-saia-models.sh) ---
print_info()  { echo -e "\033[0;32m[INFO]\033[0m $1"; }
print_warn()  { echo -e "\033[0;33m[WARN]\033[0m $1"; }
print_error() { echo -e "\033[0;31m[ERROR]\033[0m $1"; }

command -v jq >/dev/null || { print_error "jq is required"; exit 2; }
[[ -f "$FACTS_FILE" ]] || { print_error "facts file not found: $FACTS_FILE (run scripts/sync-saia-models.sh once)"; exit 2; }

# --- get the live catalog ---
if [[ -n "${SAIA_MODELS_JSON:-}" && -f "$SAIA_MODELS_JSON" ]]; then
    print_info "Using cached API response: $SAIA_MODELS_JSON"
    LIVE_JSON="$(cat "$SAIA_MODELS_JSON")"
else
    if [[ -z "${SAIA_API_KEY:-}" ]]; then
        print_error "SAIA_API_KEY not set (or set SAIA_MODELS_JSON to a cached /v1/models response)"
        exit 2
    fi
    LIVE_JSON="$(curl -sf "$API_BASE/models" -H "Authorization: Bearer $SAIA_API_KEY")" \
        || { print_error "live API request failed"; exit 2; }
fi

# --- ids: live vs committed facts ---
# ready_and_text: only models a chat session can actually use (skip embeddings etc.)
LIVE_IDS="$(echo "$LIVE_JSON" | jq -r '[.data[] | select((.input // ["text"]) | index("text"))] | map(.id) | sort[]' | sort)"
FACT_IDS="$(jq -r "$FACT_IDS_JQ" "$FACTS_FILE" | sort)"

NEW_MODELS="$(comm -23 <(echo "$LIVE_IDS") <(echo "$FACT_IDS"))"
RETIRED_MODELS="$(comm -13 <(echo "$LIVE_IDS") <(echo "$FACT_IDS"))"

# --- status flips (e.g. ready -> maintenance) ---
STATUS_CHANGES="$(jq -nr --argjson live "$LIVE_JSON" --slurpfile facts "$FACTS_FILE" '
    ($facts[0].models // []) as $models
    | [ $live.data[] as $m
        | first($models[] | select(.id == $m.id))
        | select(. != null)
        | select((.status // "ready") != "ready" and (($m.status // "ready") == "ready"))
        | .id ] | unique | .[]')"

DRIFT=0

if [[ -n "$NEW_MODELS" ]]; then
    DRIFT=1
    print_warn "Models in the live API but NOT in data/saia-models.json:"
    while IFS= read -r id; do
        [[ -n "$id" ]] && echo "    + $id"
    done <<< "$NEW_MODELS"
    cat <<'NEXT'

    To absorb new models (see the saia-model-maintenance skill):
      1. Research vendor facts: context window, reasoning API surface.
      2. Docs listed it?       -> nothing to curate, collector picks it up.
         Docs lag?             -> add prefix entry to scripts/context-facts.json
                                  and scripts/reasoning-models.json (with sources!).
      3. Add taste rows: output limit in sync script MAX_TOKENS/TASTE,
         cost estimate in the cost tables.
      4. node scripts/collect-saia-model-info.mjs --out data/saia-models.json
         (gaps must come back EMPTY)
      5. Run the sync script, regenerate shipped configs, update README/skills.
NEXT
fi

if [[ -n "$RETIRED_MODELS" ]]; then
    DRIFT=1
    print_warn "Models in data/saia-models.json but GONE from the live API:"
    while IFS= read -r id; do
        [[ -n "$id" ]] && echo "    - $id"
    done <<< "$RETIRED_MODELS"
    cat <<'NEXT'

    To absorb retired models (see the saia-model-maintenance skill):
      1. Purge them from taste tables (MAX_TOKENS/TASTE, cost tables, aliases
         pointing at them) — aliases pointing at retired models 500 for users.
      2. Re-point aliases at live equivalents first.
      3. node scripts/collect-saia-model-info.mjs --out data/saia-models.json
      4. Run the sync script, regenerate shipped configs, update README/skills.
NEXT
fi

if [[ -n "$STATUS_CHANGES" ]]; then
    DRIFT=1
    print_warn "Models back to ready in the API but recorded with another status:"
    while IFS= read -r id; do
        [[ -n "$id" ]] && echo "    ! $id"
    done <<< "$STATUS_CHANGES"
fi

# --- facts staleness ---
GEN_AT="$(jq -r '.generated_at // empty | sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601' "$FACTS_FILE")"
FACTS_AGE_DAYS=0
if [[ -n "$GEN_AT" ]]; then
    FACTS_AGE_DAYS=$(( ( $(date +%s) - GEN_AT ) / 86400 ))
fi
if [[ $FACTS_AGE_DAYS -gt 30 ]]; then
    DRIFT=1
    print_warn "data/saia-models.json is $FACTS_AGE_DAYS days old — re-run the collector even if ids match (docs facts drift too)."
fi

if [[ $DRIFT -eq 0 ]]; then
    LIVE_COUNT="$(echo "$LIVE_IDS" | grep -c . || true)"
    print_info "In sync: all $LIVE_COUNT live text models are catalogued, none retired. (facts age: ${FACTS_AGE_DAYS}d)"
fi

exit $DRIFT
