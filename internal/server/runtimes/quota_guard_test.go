package runtimes_test

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// quotaForbiddenWords may not appear in a string of the code that reads the quotas: a CLI's login file, the system's
// credential store, a token, or an address to call. The figures come only from running the CLI's own command.
var quotaForbiddenWords = []string{"auth.json", "credentials", ".claude.json", "oauth", "token", "bearer", "authorization", "api_key", "apikey",
	"keychain", "find-generic-password", "secret-tool", "libsecret", "wincred", "keyring", "://", "anthropic.com", "claude.ai", "chatgpt.com", "openai.com", "googleapis", "x.ai", "grok.com"}

// quotaAllowedStrings are whole strings that hold such a word and are none: Grok's own name for a login with a key.
var quotaAllowedStrings = []string{"apiKey", "api_key"}

// quotaForbiddenImports may not be imported by it: no network of its own.
var quotaForbiddenImports = []string{"net", "net/http", "crypto/tls", "golang.org/x/net"}

// quotaForbiddenCalls may not be used by it: it opens no file.
var quotaForbiddenCalls = []string{"os.Open", "os.OpenFile", "os.ReadFile", "os.ReadDir", "os.DirFS", "os.OpenRoot", "ioutil.ReadFile"}

// The code that reads the quotas names no login file, no credential store and no address, opens no file and makes no
// request.
func TestQuotasTouchNoCredentials(t *testing.T) {
	files, err := filepath.Glob("quota*.go")
	if err != nil {
		t.Fatal(err)
	}
	files = slices.DeleteFunc(files, func(f string) bool { return strings.HasSuffix(f, "_test.go") })
	if len(files) < 2 {
		t.Fatalf("the code that reads the quotas is not in quota*.go any more: %v", files)
	}
	for _, f := range files {
		src, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for _, hit := range quotaForbidden(t, f, string(src)) {
			t.Error(hit)
		}
	}
}

// The check itself finds what it is for.
func TestQuotaGuardFinds(t *testing.T) {
	src := `package x
import "net/http"
func f() {
	os.ReadFile(home + "/.codex/auth.json")
	run("security", "find-generic-password")
	http.Get("https://api.example.com")
	_ = "apiKey"
}`
	if hits := quotaForbidden(t, "x.go", src); len(hits) != 5 {
		t.Fatalf("found %d: %v", len(hits), hits)
	}
}

func quotaForbidden(t *testing.T, name, src string) []string {
	t.Helper()
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, name, src, parser.SkipObjectResolution)
	if err != nil {
		t.Fatal(err)
	}
	var hits []string
	hit := func(n ast.Node, what string) {
		hits = append(hits, fmt.Sprintf("%s:%d: %s", name, fset.Position(n.Pos()).Line, what))
	}
	for _, imp := range file.Imports {
		if path, _ := strconv.Unquote(imp.Path.Value); slices.Contains(quotaForbiddenImports, path) {
			hit(imp, "imports "+path)
		}
	}
	ast.Inspect(file, func(n ast.Node) bool {
		switch n := n.(type) {
		case *ast.ImportSpec:
			return false
		case *ast.BasicLit:
			v, err := strconv.Unquote(n.Value)
			if n.Kind != token.STRING || err != nil || slices.Contains(quotaAllowedStrings, v) {
				return true
			}
			if slices.ContainsFunc(quotaForbiddenWords, func(w string) bool { return strings.Contains(strings.ToLower(v), w) }) {
				hit(n, "says "+n.Value)
			}
		case *ast.SelectorExpr:
			if x, ok := n.X.(*ast.Ident); ok && slices.Contains(quotaForbiddenCalls, x.Name+"."+n.Sel.Name) {
				hit(n, "uses "+x.Name+"."+n.Sel.Name)
			}
		}
		return true
	})
	return hits
}
