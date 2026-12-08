package httpapi

import "testing"

// A project's local directory is matched in the URL's form of a path on every system: on Windows a drive or UNC path
// written with "/" and in any letter case.
func TestInDirectoryOnEverySystem(t *testing.T) {
	for _, c := range []struct {
		dir, url string
		windows  bool
		rel      string
		ok       bool
	}{
		{"/Users/me/Loop Now/hello-world", "Users/me/Loop Now/hello-world/index.html", false, "index.html", true},
		{"/Users/me/Loop Now/hello-world/", "Users/me/Loop Now/hello-world/a/b.html", false, "a/b.html", true},
		{"/Users/me/Loop Now/hello-world", "Users/me/Loop Now/hello-world2/index.html", false, "", false},
		{"/Users/me/Loop Now/hello-world", "users/me/Loop Now/hello-world/index.html", false, "", false},
		{"/Users/me/Loop Now/hello-world", "Users/me/Loop Now/hello-world", false, "", false},
		{"/", "etc/hosts", false, "etc/hosts", true},
		{`C:\Users\me\Loop Now\hello-world`, "C:/Users/me/Loop Now/hello-world/index.html", true, "index.html", true},
		{`C:\Users\me\Loop Now\hello-world`, "c:/users/ME/loop now/HELLO-WORLD/site/a.html", true, "site/a.html", true},
		{`C:\Users\me\Loop Now\hello-world`, `C:\Users\me\Loop Now\hello-world\index.html`, true, "index.html", true},
		{`C:\Users\me\Loop Now\hello-world`, "D:/Users/me/Loop Now/hello-world/index.html", true, "", false},
		{`\\server\share\site`, "server/share/site/index.html", true, "index.html", true},
		{`\\server\share\site`, "server/share/site2/index.html", true, "", false},
	} {
		rel, ok := inDirectory(c.dir, urlPath(c.url, c.windows), c.windows)
		if rel != c.rel || ok != c.ok {
			t.Errorf("%q in %q (windows %v): %q %v, want %q %v", c.url, c.dir, c.windows, rel, ok, c.rel, c.ok)
		}
	}
}
