#!/usr/bin/env bash
# macOS signing material for release.yml: a Developer ID Application certificate for codesign and an App Store Connect
# API key for notarytool. The values come from the repository's secrets through the environment of the step that runs
# a command; nothing here prints them.
#
#   scripts/release/macos-signing.sh enabled     signing is on when CSC_LINK, CSC_KEY_PASSWORD, APPLE_API_KEY_P8,
#                                                APPLE_API_KEY_ID and APPLE_API_ISSUER are all set, off when none is
#                                                (forks, local runs: ad-hoc signing as before); fails when only some are.
#                                                Writes enabled=true|false to $GITHUB_OUTPUT. LOOP_NOW_NOTARIZE=false
#                                                (release.yml's notarize input, trial builds) only changes what it says:
#                                                signed, not notarized, as a warning on GitHub Actions.
#   scripts/release/macos-signing.sh keychain    imports CSC_LINK (a base64 .p12 with the identity and Apple's
#                                                Developer ID intermediate; password CSC_KEY_PASSWORD) into a new
#                                                temporary keychain with a random password, and writes
#                                                LOOP_NOW_CODESIGN_IDENTITY (the identity's SHA-1) and CSC_KEYCHAIN
#                                                (the keychain file) to $GITHUB_ENV.
#   scripts/release/macos-signing.sh notary-key  writes APPLE_API_KEY_P8 to a temporary file only this user can read,
#                                                and writes APPLE_API_KEY (its path; electron-builder and notarytool
#                                                read it), APPLE_API_KEY_ID and APPLE_API_ISSUER to $GITHUB_ENV.
#   scripts/release/macos-signing.sh cleanup     deletes that keychain and key file; safe to run when they do not exist.
#
# Outside GitHub Actions the lines meant for $GITHUB_OUTPUT and $GITHUB_ENV go to standard output.
set -euo pipefail

fail() { echo "macos-signing: $*" >&2; exit 1; }
out() { printf '%s\n' "$1" >>"${GITHUB_OUTPUT:-/dev/stdout}"; }
env_line() { printf '%s=%s\n' "$1" "$2" >>"${GITHUB_ENV:-/dev/stdout}"; }
scratch() { mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/loop-now-signing.XXXXXX"; }

names=(CSC_LINK CSC_KEY_PASSWORD APPLE_API_KEY_P8 APPLE_API_KEY_ID APPLE_API_ISSUER)

case "${1:-}" in
enabled)
	set_names=() unset_names=()
	for name in "${names[@]}"; do
		if [ -n "${!name:-}" ]; then set_names+=("$name"); else unset_names+=("$name"); fi
	done
	case "${LOOP_NOW_NOTARIZE:-}" in
	"" | true | false) ;;
	*) fail "LOOP_NOW_NOTARIZE must be true or false, not '$LOOP_NOW_NOTARIZE'." ;;
	esac
	if [ "${#unset_names[@]}" = 0 ]; then
		if [ "${LOOP_NOW_NOTARIZE:-}" = false ]; then
			note="Signing with the Developer ID certificate but NOT notarizing (notarize: false): a trial build; Gatekeeper refuses a downloaded copy."
			if [ "${GITHUB_ACTIONS:-}" = true ]; then echo "::warning title=Not notarized::$note" >&2; else echo "$note" >&2; fi
		else
			echo "Signing and notarizing with the Developer ID certificate." >&2
		fi
		out enabled=true
	elif [ "${#set_names[@]}" = 0 ]; then
		echo "No signing secrets: the macOS app is ad-hoc signed and not notarized." >&2
		out enabled=false
	else
		fail "only some signing secrets are set; missing: ${unset_names[*]}. Set all of ${names[*]}, or none."
	fi
	;;
keychain)
	[ -n "${CSC_LINK:-}" ] && [ -n "${CSC_KEY_PASSWORD:-}" ] || fail "CSC_LINK and CSC_KEY_PASSWORD must be set."
	dir="$(scratch)"
	keychain="$dir/signing.keychain-db"
	password="$(openssl rand -hex 24)"
	[ "${GITHUB_ACTIONS:-}" != true ] || echo "::add-mask::$password"
	security create-keychain -p "$password" "$keychain"
	security set-keychain-settings -lut 21600 "$keychain"
	security unlock-keychain -p "$password" "$keychain"
	(umask 077 && printf '%s' "$CSC_LINK" | tr -d ' \r\n' | base64 --decode >"$dir/certificate.p12")
	# -x: the private key cannot be exported from the keychain again.
	security import "$dir/certificate.p12" -k "$keychain" -f pkcs12 -P "$CSC_KEY_PASSWORD" -x -T /usr/bin/codesign >/dev/null
	rm -f "$dir/certificate.p12"
	# Let codesign use the key without a confirmation dialog.
	security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" >/dev/null
	# codesign builds the certificate chain from the keychains in the search list, so this one joins it.
	existing=()
	while IFS= read -r line; do
		line="${line#"${line%%[![:space:]]*}"}"
		existing+=("${line//\"/}")
	done < <(security list-keychains -d user)
	security list-keychains -d user -s "$keychain" ${existing[@]+"${existing[@]}"}
	identity="$(security find-identity -v -p codesigning "$keychain" | awk '/"Developer ID Application: /{print $2; exit}')"
	if [ -z "$identity" ]; then
		security find-identity -p codesigning "$keychain" | sed -E 's/"[^"]*"/"…"/' >&2
		fail "the certificate in CSC_LINK gives no valid Developer ID Application identity (is Apple's Developer ID intermediate in the .p12?)."
	fi
	echo "Developer ID Application identity $identity in $keychain" >&2
	env_line LOOP_NOW_CODESIGN_IDENTITY "$identity"
	env_line CSC_KEYCHAIN "$keychain"
	;;
notary-key)
	[ -n "${APPLE_API_KEY_P8:-}" ] && [ -n "${APPLE_API_KEY_ID:-}" ] && [ -n "${APPLE_API_ISSUER:-}" ] ||
		fail "APPLE_API_KEY_P8, APPLE_API_KEY_ID and APPLE_API_ISSUER must be set."
	dir="$(scratch)"
	key="$dir/AuthKey_$APPLE_API_KEY_ID.p8"
	(umask 077 && printf '%s\n' "$APPLE_API_KEY_P8" >"$key")
	env_line APPLE_API_KEY "$key"
	env_line APPLE_API_KEY_ID "$APPLE_API_KEY_ID"
	env_line APPLE_API_ISSUER "$APPLE_API_ISSUER"
	;;
cleanup)
	# Only the folders the commands above create: a CSC_KEYCHAIN or APPLE_API_KEY set by hand is left alone. On GitHub Actions
	# every such folder in RUNNER_TEMP goes too, in case a command stopped before writing $GITHUB_ENV.
	dirs=()
	case "${CSC_KEYCHAIN:-}" in */loop-now-signing.*/signing.keychain-db) dirs+=("$(dirname "$CSC_KEYCHAIN")") ;; esac
	case "${APPLE_API_KEY:-}" in */loop-now-signing.*/AuthKey_*.p8) dirs+=("$(dirname "$APPLE_API_KEY")") ;; esac
	if [ -n "${RUNNER_TEMP:-}" ]; then
		for dir in "$RUNNER_TEMP"/loop-now-signing.*; do [ ! -d "$dir" ] || dirs+=("$dir"); done
	fi
	for dir in ${dirs[@]+"${dirs[@]}"}; do
		[ ! -e "$dir/signing.keychain-db" ] || security delete-keychain "$dir/signing.keychain-db" || true
		rm -rf "$dir"
	done
	;;
*)
	sed -n '2,20p' "$0" >&2
	exit 2
	;;
esac
