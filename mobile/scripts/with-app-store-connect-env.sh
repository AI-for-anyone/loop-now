#!/usr/bin/env bash
# Loads the App Store Connect API key settings (key ID, issuer ID, optional key path) from
# ~/.config/loop-now/apple/app-store-connect.env, then executes the given command.
# Only those settings are read; the key file itself stays where it is and is passed to Apple's tools by path.
set -euo pipefail

ASC_ENV_FILE="${LOOP_NOW_ASC_ENV:-$HOME/.config/loop-now/apple/app-store-connect.env}"

if [[ -f "$ASC_ENV_FILE" ]]; then
  while IFS='=' read -r raw_key raw_val || [[ -n "$raw_key" ]]; do
    key="${raw_key#"${raw_key%%[![:space:]]*}"}"
    key="${key#export }"
    key="${key#"${key%%[![:space:]]*}"}"
    key="${key%"${key##*[![:space:]]}"}"
    [[ -z "$key" || "$key" == \#* ]] && continue
    case "$key" in
      ASC_KEY_ID | ASC_ISSUER_ID | ASC_KEY_PATH | ASC_BUNDLE_ID | ASC_INTERNAL_GROUP) ;;
      *) continue ;;
    esac
    # Settings already in the environment win over the file.
    [[ -n "${!key:-}" ]] && continue
    val="${raw_val%$'\r'}"
    val="${val#\"}"
    val="${val%\"}"
    val="${val#\'}"
    val="${val%\'}"
    [[ -n "$val" ]] && export "$key=$val"
  done < "$ASC_ENV_FILE"
fi

if [[ -z "${ASC_KEY_ID:-}" || -z "${ASC_ISSUER_ID:-}" ]]; then
  echo "error: ASC_KEY_ID and ASC_ISSUER_ID are not set and could not be read from $ASC_ENV_FILE" >&2
  exit 1
fi

exec "$@"
