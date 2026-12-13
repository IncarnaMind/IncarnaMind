#!/bin/sh
set +x
set -e

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPO_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)
ENV_FILE="${INCARNAMIND_ENV_FILE:-$REPO_ROOT/.env.local}"

if [ -f "$ENV_FILE" ]; then
  set -a
  . "$ENV_FILE"
  set +a
fi

KEY_VALUE="${DEEPSEEK_API_KEY:-${NIGHTLY_DEEPSEEK_KEY:-}}"
if [ -z "$KEY_VALUE" ]; then
  echo "API key is not set (set INCARNAMIND_ENV_FILE or add .env.local in the repository root)." >&2
  exit 1
fi

export GOOSE_PROVIDER="openai"
export GOOSE_MODEL="${GOOSE_MODEL:-deepseek-flash}"
export OPENAI_HOST="${OPENAI_HOST:-https://api.deepseek.com}"
export OPENAI_BASE_PATH="${OPENAI_BASE_PATH:-v1/chat/completions}"
export OPENAI_API_KEY="$KEY_VALUE"
export GOOSE_DISABLE_KEYRING="1"

GOOSE_HOME="$REPO_ROOT/eval/results/tmp/goose-live-home"
export TMPDIR="$REPO_ROOT/eval/results/tmp"
mkdir -p "$TMPDIR" "$GOOSE_HOME/.config/goose"
cat > "$GOOSE_HOME/.config/goose/config.yaml" <<'YAML'
GOOSE_PROVIDER: openai
GOOSE_MODEL: deepseek-flash
OPENAI_HOST: https://api.deepseek.com
OPENAI_BASE_PATH: v1/chat/completions
YAML

cd "$REPO_ROOT"
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --import ./eval/ownAiLive/tsLoader.mjs eval/stress-check/liveGoose.ts --app "$REPO_ROOT" --program goose --home "$GOOSE_HOME" "$@"
