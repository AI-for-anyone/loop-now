#!/usr/bin/env bash
# Which parts of the repository a change touches, so CI runs only the jobs that check them (.github/workflows/ci.yml).
# Prints one line per job for $GITHUB_OUTPUT: server=, importer=, web=, plugins=, drawing=, mobile=, extension=, site=, each
# true or false. When it cannot decide it prints true for all of them: when in doubt, everything runs.
#
#   scripts/ci/changed-parts.sh diff <base> <head>   the files changed from base to head (git diff); a commit missing
#                                                    from a shallow checkout is fetched from origin first
#   scripts/ci/changed-parts.sh all                  everything (push to main)
#   scripts/ci/changed-parts.sh < paths              the changed paths, one per line (tests, dry runs)
#
# The table of which paths belong to which parts, with the reasons, is in .github/workflows/ci.yml above the changes
# job; classify below implements it, and scripts/ci/changed-parts-test.sh checks every row. An empty list of paths, a
# commit that cannot be found and a failing git diff mean everything.
set -euo pipefail

parts=(server importer web plugins drawing mobile extension site)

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

# classify PATH: print the parts of one path (space-separated, possibly none), or "all". A .go file counts for the
# server part and for the folder it is in.
classify() {
	local out=""
	case "$1" in
	.github/workflows/* | scripts/ci/* | \"*)
		echo all
		return
		;;
	*.go) out="server importer" ;;
	esac
	case "$1" in
	internal/server/drawinghelper/* | internal/server/drawingactions/*) out="$out server importer drawing" ;;
	go.mod | go.sum | cmd/* | internal/* | auth-helper/*) out="$out server importer" ;;
	api/*) out="$out server importer web" ;;
	# The website's docs build also builds the demo console from web/ (loop-now.app/demo), and its home page uses the
	# console's fonts.
	web/*) out="$out web site" ;;
	desktop/*) out="$out web" ;;
	plugins/*) out="$out plugins web" ;;
	drawing-helper/*) out="$out drawing web" ;;
	mobile/*) out="$out mobile" ;;
	extension/*) out="$out extension web" ;;
	site/* | docs/*) out="$out site" ;;
	scripts/release/* | *.go) ;;
	*.md | LICENSE | changes/* | *.png | *.jpg | *.jpeg | *.gif | *.svg | *.webp) ;;
	*)
		echo all
		return
		;;
	esac
	echo "$out"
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
	got="$(emit ${hit[@]+"${hit[@]}"})"
	echo "changed-parts: $count changed path(s); jobs to run: $(printf '%s\n' "$got" | awk -F= '$2 == "true" { printf "%s%s", sep, $1; sep = ", " } END { if (sep == "") printf "none (only the checks that always run)" }')" >&2
	printf '%s\n' "$got"
}

# have REV: the commit is in this checkout; when it is not (a shallow checkout), fetch it from origin. Only a shallow
# checkout fetches one commit deep: a full clone (a dry run on a developer's machine) must stay full.
have() {
	local depth=()
	git cat-file -e "$1^{commit}" 2>/dev/null && return 0
	if [ "$(git rev-parse --is-shallow-repository 2>/dev/null)" = true ]; then
		depth=(--depth=1)
	fi
	git fetch --quiet --no-tags ${depth[@]+"${depth[@]}"} origin "$1" >/dev/null 2>&1 || return 1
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
