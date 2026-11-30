#!/usr/bin/env bash
# Which parts of the repository a change touches, so CI runs only the jobs that check them (.github/workflows/ci.yml).
# Prints one line per job for $GITHUB_OUTPUT: server=, importer=, web=, plugins=, mobile=, each true or false. When it
# cannot decide it prints true for all of them: when in doubt, everything runs.
#
#   scripts/ci/changed-parts.sh diff <base> <head>   the files changed from base to head (git diff); a commit missing
#                                                    from a shallow checkout is fetched from origin first
#   scripts/ci/changed-parts.sh all                  everything (push to main)
#   scripts/ci/changed-parts.sh < paths              the changed paths, one per line (tests, dry runs)
#
# A path belongs to these parts (a path may belong to several; the jobs check what is written next to them):
#
#   path                                       parts                why
#   .github/workflows/**, scripts/ci/**        everything           they decide what CI runs
#   *.go anywhere                              server, importer     go vet/test, check-english and the runtime-id
#                                                                   guard read every .go file
#   go.mod, go.sum, cmd/**, internal/**,       server, importer     Go packages and what they embed or read in
#   auth-helper/**                                                  tests (migrations, testdata, templates); the
#                                                                   importer tests build on most of internal/server
#   api/**                                     server, importer,    contract tests and check-english (Go); api:check
#                                              web                  and contract tests (console)
#   web/**                                     web
#   desktop/**                                 web                  the console's check:text checks desktop's
#                                                                   comments and test strings; nothing else does
#   plugins/**                                 plugins, web         the console's check:text checks plugins too
#   mobile/**                                  mobile               self-contained: no shared types or files
#   scripts/release/**                         none                 their test (pr-notes-test.sh) always runs
#   *.md, LICENSE, images, docs/**, changes/** none                 documents; nothing in CI reads them except the
#   (outside the folders above)                                     pull request notes check, which always runs
#   anything else                              everything           unknown: root build files, deploy/, a quoted
#                                                                   path (git quotes unusual names), a new folder
#
# An empty list of paths, a commit that cannot be found and a failing git diff mean everything.
set -euo pipefail

parts=(server importer web plugins mobile)

usage() {
	sed -n '2,9p' "$0" >&2
	exit 2
}

# emit NAMES...: print every part, true when it is among NAMES.
emit() {
	local p n on
	for p in "${parts[@]}"; do
		on=false
		for n in "$@"; do
			if [ "$n" = "$p" ]; then
				on=true
			fi
		done
		echo "$p=$on"
	done
}

everything() {
	echo "changed-parts: everything runs: $*" >&2
	emit "${parts[@]}"
	exit 0
}

# classify PATH: print the parts of one path (space-separated, possibly none), or "all".
classify() {
	case "$1" in
	.github/workflows/* | scripts/ci/* | \"*) echo all ;;
	*.go) case "$1" in desktop/*) echo server importer web ;; *) echo server importer ;; esac ;;
	go.mod | go.sum | cmd/* | internal/* | auth-helper/*) echo server importer ;;
	api/*) echo server importer web ;;
	web/* | desktop/*) echo web ;;
	plugins/*) echo plugins web ;;
	mobile/*) echo mobile ;;
	scripts/release/*) echo ;;
	*.md | LICENSE | docs/* | changes/* | *.png | *.jpg | *.jpeg | *.gif | *.svg | *.webp) echo ;;
	*) echo all ;;
	esac
}

# from_paths: read paths on standard input and print the parts they touch.
from_paths() {
	local path got hit=() count=0
	while IFS= read -r path || [ -n "$path" ]; do
		[ -n "$path" ] || continue
		count=$((count + 1))
		got="$(classify "$path")"
		if [ "$got" = all ]; then
			everything "$path is not in a part that can be checked alone"
		fi
		# shellcheck disable=SC2206 # the parts are single words
		hit+=($got)
	done
	if [ "$count" -eq 0 ]; then
		everything "no changed paths (an empty diff may mean the wrong commits were compared)"
	fi
	echo "changed-parts: $count changed path(s); parts: ${hit[*]:-none}" >&2
	emit ${hit[@]+"${hit[@]}"}
}

# have REV: the commit is in this checkout; when it is not (a shallow checkout), fetch it from origin.
have() {
	git cat-file -e "$1^{commit}" 2>/dev/null && return 0
	git fetch --quiet --no-tags --depth=1 origin "$1" >/dev/null 2>&1 || return 1
	git cat-file -e "$1^{commit}" 2>/dev/null
}

case "${1:-}" in
diff)
	[ $# -eq 3 ] || usage
	have "$2" || everything "commit $2 not found"
	have "$3" || everything "commit $3 not found"
	# --no-renames: a moved file counts in the part it left as well as the one it joined.
	if ! changed="$(git -c core.quotePath=false diff --no-ext-diff --no-renames --name-only "$2" "$3")"; then
		everything "git diff $2 $3 failed"
	fi
	printf '%s\n' "$changed" | from_paths
	;;
all)
	[ $# -eq 1 ] || usage
	everything "asked for everything"
	;;
"")
	from_paths
	;;
*)
	usage
	;;
esac
