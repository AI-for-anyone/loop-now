#!/usr/bin/env bash
# Tests for scripts/ci/changed-parts.sh: path lists for each row of its table, edge cases (a file in two parts, an
# empty list, a path in no part, a quoted path), and the git modes in scratch repositories (renames, deletions, a base
# that has to be fetched as in a merge group, a base that cannot be found). Nothing goes to the network. Bash 3.2
# (macOS) and Linux.
#
#   scripts/ci/changed-parts-test.sh
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
script="$here/changed-parts.sh"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
failures=0
all='server importer web plugins drawing mobile extension site'

fail() {
	echo "FAIL: $*" >&2
	failures=$((failures + 1))
}

g() {
	git -c user.name=test -c user.email=test@example.com -c commit.gpgsign=false -c init.defaultBranch=main "$@"
}

# parts OUTPUT: the names whose value is true in the script's KEY=VALUE output, in output order, space-separated.
parts() {
	printf '%s\n' "$1" | awk -F= '$2 == "true" { printf "%s%s", sep, $1; sep = " " }'
}

# check NAME WANT OUTPUT: OUTPUT must name every part (each exactly once, true or false) and set exactly WANT to true.
check() {
	local name="$1" want="$2" out="$3" keys
	keys="$(printf '%s\n' "$out" | awk -F= 'NF == 2 && ($2 == "true" || $2 == "false") { printf "%s%s", sep, $1; sep = " " }')"
	if [ "$keys" != "$all" ]; then
		fail "$name: output must set each of [$all] to true or false, got: $out"
		return
	fi
	if [ "$(parts "$out")" != "$want" ]; then
		fail "$name: want [$want], got [$(parts "$out")]"
	fi
}

# paths NAME WANT PATH...: the script fed the paths on standard input sets exactly WANT to true.
paths() {
	local name="$1" want="$2" out
	shift 2
	if ! out="$(printf '%s\n' "$@" | "$script" 2>/dev/null)"; then
		fail "$name: the script failed"
		return
	fi
	check "$name" "$want" "$out"
}

# Docs only: nothing but the checks that always run.
paths "root documents" "" README.md README.zh-CN.md AGENTS.md AGENTS.zh-CN.md MAIN.md CHANGELOG.md CHANGELOG.zh-CN.md LICENSE
paths "old change notes" "" changes/some-change.md
paths "pull request template" "" .github/pull_request_template.md
paths "markdown outside the parts" "" scripts/lark-user-variant/README.md
paths "images outside the parts" "" assets/logo.svg photo.jpg anim.gif pic.jpeg pic.webp
paths "release scripts (their test always runs)" "" scripts/release/build.sh scripts/release/collect-pr-notes.sh scripts/release/pr-notes-test.sh

# One part each.
paths "mobile app" "mobile" mobile/src/screens/AppShell.tsx mobile/package.json mobile/README.md
paths "console (the website builds its demo from it)" "web site" web/src/main.tsx web/package-lock.json web/README.md
paths "desktop (checked by the console's check:text)" "web" desktop/src/main.ts desktop/package.json
paths "plugins (also checked by the console's check:text)" "web plugins" plugins/host/src/main.ts plugins/official/x/README.md plugins/SPEC.md
paths "drawing program (also checked by the console's check:text)" "web drawing" drawing-helper/src/main.ts drawing-helper/package-lock.json drawing-helper/test/drawings/flow.excalidraw drawing-helper/test/editor/flow.png
paths "Chrome extension (also checked by the console's check:text)" "web extension" extension/src/background.ts extension/package.json extension/static/manifest.json extension/README.md
paths "website Worker" "site" site/src/index.ts site/wrangler.jsonc site/package-lock.json site/test/router.test.ts
paths "docs site (the website's pages)" "site" docs/index.md docs/guide/start.md docs/zh/guide/start.md docs/package.json docs/.vitepress/config.ts docs/public/home/og-en.png docs/install.md
paths "console fonts (the website's home page uses them too)" "web site" web/src/styles/fonts.css web/src/assets/fonts/inter.woff2

# Go and everything the Go tests read.
paths "Go code" "server importer" internal/server/app/app.go cmd/loopctl/main.go
paths "Go module files" "server importer" go.mod
paths "Go module sums" "server importer" go.sum
paths "non-Go files inside internal" "server importer" internal/loopctl/guide/skill.md.tmpl internal/server/store/schema/migrations/0001_init.sql internal/loopctl/output/testdata/list.md
paths "the server's side of the drawing program (tested with the real one)" "server importer drawing" internal/server/drawinghelper/process.go
paths "the Agents' drawing tools (tested with the real one)" "server importer drawing" internal/server/drawingactions/change.go
paths "importer" "server importer" internal/server/pgimport/pgschema/migrations/0001.sql
paths "auth helper" "server importer" auth-helper/google_auth.py
paths "English check" "server importer" scripts/check-english/main.go
paths "Go file in another folder" "server importer" scripts/lark-user-variant/launcher/main.go
paths "Go file in desktop" "server importer web" desktop/test/fakeserver/main.go
paths "Go file in plugins" "server importer web plugins" plugins/tools/gen.go
paths "Go file in the drawing program" "server importer web drawing" drawing-helper/tools/gen.go
paths "Go file in mobile" "server importer mobile" mobile/tools/gen.go
paths "Go file in extension" "server importer web extension" extension/tools/gen.go
paths "Go file in docs" "server importer site" docs/example/main.go

# A file in two parts: the API contracts are read by Go tests and by the console (api:check, contract tests).
paths "API contract" "server importer web" api/openapi.yaml
paths "API folder" "server importer web" api/plugin-host-protocol.md api/sleep_contract_test.go

# Several parts in one change.
paths "mobile and console" "web mobile site" mobile/src/App.tsx web/src/App.tsx
paths "docs and console" "web site" README.md web/src/App.tsx
paths "website and console" "web site" docs/guide/start.md web/src/App.tsx

# Everything.
paths "CI workflow" "$all" .github/workflows/ci.yml
paths "another workflow" "$all" .github/workflows/pages.yml
paths "CI scripts" "$all" scripts/ci/changed-parts.sh
paths "a path in no part" "$all" docker-compose.yml
paths "deploy files" "$all" deploy/Dockerfile.web
paths "root dot files" "$all" .gitignore
paths "an unknown path among known ones" "$all" web/src/App.tsx something-new/file.txt
paths "a quoted path (git quotes unusual names)" "$all" '"web/src/a\"b.ts"'
paths "an empty list (nothing to decide from)" "$all"
paths "blank lines only" "$all" "" ""

# Mode all.
if out="$("$script" all 2>/dev/null)"; then
	check "mode all" "$all" "$out"
else
	fail "mode all: the script failed"
fi

# A wrong call fails with the usage, so a mistake in the workflow is seen (the jobs then run everything).
if "$script" bogus >/dev/null 2>&1; then
	fail "an unknown mode should fail"
fi

# Git modes, in a scratch repository: diff BASE HEAD.
repo="$scratch/repo"
mkdir -p "$repo"
(
	cd "$repo"
	g init -q
	mkdir -p web/src plugins/host mobile/src
	echo a >web/src/a.ts
	echo p >plugins/host/p.ts
	echo r >README.md
	g add -A
	g commit -qm base
)
base="$(git -C "$repo" rev-parse HEAD)"

# diffparts NAME WANT BASE HEAD: the script in mode diff, run in the scratch repository, sets exactly WANT to true.
diffparts() {
	local name="$1" want="$2" out
	if ! out="$(cd "$repo" && "$script" diff "$3" "$4" 2>/dev/null)"; then
		fail "$name: the script failed"
		return
	fi
	check "$name" "$want" "$out"
}

(
	cd "$repo"
	g mv web/src/a.ts mobile/src/a.ts
	g commit -qm rename
)
diffparts "a rename counts both the old and the new path" "web mobile site" "$base" HEAD

(
	cd "$repo"
	g rm -q plugins/host/p.ts
	g commit -qm delete
)
diffparts "a deletion counts" "web plugins" HEAD^1 HEAD

(
	cd "$repo"
	echo more >>README.md
	g commit -qam docs
)
diffparts "a docs-only commit" "" HEAD^1 HEAD
diffparts "the same commit twice (an empty diff)" "$all" HEAD HEAD
diffparts "a base that does not exist" "$all" 0123456789abcdef0123456789abcdef01234567 HEAD
diffparts "a head that does not exist" "$all" HEAD 0123456789abcdef0123456789abcdef01234567

# A merge group: the checkout is shallow and the base (main before the group) is not in it; the script fetches it from
# origin. The group here holds two changes on top of the base, one to the console and one to the mobile app.
origin="$scratch/origin"
g clone -q "$repo" "$origin"
(
	cd "$origin"
	group_base="$(git rev-parse HEAD)"
	mkdir -p web/src
	echo w >>web/src/new.ts
	g add -A
	g commit -qm "first change in the group"
	echo m >>mobile/src/a.ts
	g commit -qam "second change in the group"
	echo "$group_base" >"$scratch/group-base"
)
shallow="$scratch/shallow"
g clone -q --depth=1 "file://$origin" "$shallow"
group_base="$(cat "$scratch/group-base")"
if git -C "$shallow" cat-file -e "$group_base^{commit}" 2>/dev/null; then
	fail "merge group setup: the base should be missing from the shallow clone"
fi
if out="$(cd "$shallow" && "$script" diff "$group_base" HEAD 2>/dev/null)"; then
	check "a merge group whose base must be fetched" "web mobile site" "$out"
else
	fail "a merge group whose base must be fetched: the script failed"
fi

# A dry run in a full clone fetches a missing commit without making the clone shallow.
full="$scratch/full"
g clone -q "file://$origin" "$full"
(
	cd "$origin"
	echo n >>plugins-notes.md
	g add -A
	g commit -qm "a change not yet in the full clone"
	git rev-parse HEAD >"$scratch/newer"
)
newer="$(cat "$scratch/newer")"
if out="$(cd "$full" && "$script" diff HEAD "$newer" 2>/dev/null)"; then
	check "a full clone fetches a missing commit" "" "$out"
else
	fail "a full clone fetches a missing commit: the script failed"
fi
if [ "$(git -C "$full" rev-parse --is-shallow-repository)" != false ]; then
	fail "a full clone must stay full after the script fetched a commit"
fi

if [ "$failures" -gt 0 ]; then
	echo "$failures failure(s)" >&2
	exit 1
fi
echo "changed-parts: all tests passed."
