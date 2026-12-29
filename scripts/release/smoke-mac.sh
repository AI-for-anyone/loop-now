#!/usr/bin/env bash
# Has the macOS arm64 server that a run of release.yml built started once on an arm64 Mac, and waits for the answer: starts
# .github/workflows/smoke-mac.yml, again and again while GitHub has no Mac for it. Runs in release.yml's job smoke-mac, on Linux.
#
#   scripts/release/smoke-mac.sh <server artifact>
#
# Exit 0: the server started on a Mac. Exit 1: it did not start (never tried again), or no Mac came in 20 rounds (about 5 hours).
# Needs gh with a token that may start workflows (GH_TOKEN), GITHUB_REPOSITORY, GITHUB_RUN_ID and GITHUB_REF_NAME.
set -euo pipefail

server="$1"
api="repos/$GITHUB_REPOSITORY/actions"

# Starts a round and prints its run id.
start() {
	for attempt in 1 2 3; do
		# On an error gh prints GitHub's answer, not a run id.
		if started="$(gh api -X POST "$api/workflows/smoke-mac.yml/dispatches" -f ref="$GITHUB_REF_NAME" -F return_run_details=true \
			-f "inputs[run]=$GITHUB_RUN_ID" -f "inputs[server]=$server" --jq .workflow_run_id)"; then
			echo "$started"
			return
		fi
		[ "$attempt" = 3 ] || sleep 30
	done
	echo "::error::smoke-mac.yml could not be started." >&2
	return 1
}

# One word for each Mac of the round. none: the server was not tried, mostly because GitHub had no Mac and cancelled the job. Once the
# step that starts the server has begun, everything but a success counts as failed, a job that ran out of time too.
macs='.jobs[] | if .conclusion == "success" then "passed" elif .conclusion == null then "pending"
	elif any(.steps[]; .name == "start the server" and .conclusion != "skipped") then "failed" else "none" end'

for round in $(seq 1 20); do
	run="$(start)"
	echo "Round $round: https://github.com/$GITHUB_REPOSITORY/actions/runs/$run"
	while sleep 10; do
		state="$(gh api "$api/runs/$run/jobs" --jq "$macs")" || continue
		case "$state" in
		*failed*)
			echo "::error::The macOS arm64 server did not start on an arm64 Mac, see https://github.com/$GITHUB_REPOSITORY/actions/runs/$run"
			exit 1
			;;
		*passed*)
			echo "The macOS arm64 server started on an arm64 Mac."
			# The other Mac is not needed any more.
			gh api -X POST "$api/runs/$run/cancel" >/dev/null 2>&1 || true
			exit 0
			;;
		*pending* | "") ;;
		*) break ;;
		esac
	done
	echo "No Mac came for it: asking again."
done
echo "::error::GitHub had no arm64 Mac in $round rounds, so the macOS arm64 server was not started once. Later: gh run rerun $GITHUB_RUN_ID --failed"
exit 1
