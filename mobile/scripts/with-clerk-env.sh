#!/usr/bin/env bash
# Loads EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY from ~/.config/loop-now/clerk.env without printing keys,
# then executes the given command.
set -euo pipefail

CLERK_ENV_FILE="${LOOP_NOW_CLERK_ENV:-$HOME/.config/loop-now/clerk.env}"

if [[ -z "${EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY:-}" && -f "$CLERK_ENV_FILE" ]]; then
  while IFS='=' read -r raw_key raw_val || [[ -n "$raw_key" ]]; do
    key="${raw_key#"${raw_key%%[![:space:]]*}"}"
    key="${key#export }"
    key="${key#"${key%%[![:space:]]*}"}"
    key="${key%"${key##*[![:space:]]}"}"
    [[ -z "$key" || "$key" == \#* ]] && continue
    if [[ "$key" == "CLERK_PUBLISHABLE_KEY" || "$key" == "EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY" ]]; then
      val="${raw_val%$'\r'}"
      val="${val#\"}"
      val="${val%\"}"
      val="${val#\'}"
      val="${val%\'}"
      if [[ -n "$val" ]]; then
        export EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY="$val"
        break
      fi
    fi
  done < "$CLERK_ENV_FILE"
fi

if [[ -z "${EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY:-}" ]]; then
  echo "error: EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY is not set and could not be read from $CLERK_ENV_FILE" >&2
  exit 1
fi

DEFAULT_GOOGLE_SERVICES_FILE="$HOME/.config/loop-now/firebase/google-services.json"
if [[ -z "${GOOGLE_SERVICES_JSON:-}" && -f "$DEFAULT_GOOGLE_SERVICES_FILE" ]]; then
  export GOOGLE_SERVICES_JSON="$DEFAULT_GOOGLE_SERVICES_FILE"
fi

exec "$@"
