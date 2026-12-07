package terminal

import (
	"context"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"
)

// LoginShell is the shell a terminal runs: $SHELL when it names an executable file by an absolute path, else
// /bin/zsh on macOS and /bin/bash elsewhere, else /bin/sh.
func LoginShell() string {
	if sh := os.Getenv("SHELL"); filepath.IsAbs(sh) && executable(sh) {
		return sh
	}
	def := "/bin/bash"
	if runtime.GOOS == "darwin" {
		def = "/bin/zsh"
	}
	if executable(def) {
		return def
	}
	return "/bin/sh"
}

func executable(path string) bool {
	fi, err := os.Stat(path)
	return err == nil && fi.Mode().IsRegular() && fi.Mode().Perm()&0o111 != 0
}

// currentUser is the home folder and name of the user the server runs as.
func currentUser() (home, name string) {
	if u, err := user.Current(); err == nil {
		home, name = u.HomeDir, u.Username
	}
	if home == "" {
		home, _ = os.UserHomeDir()
	}
	if name == "" {
		name = os.Getenv("USER")
	}
	return home, name
}

// defaultPath is the PATH a terminal starts with; the login shell adds the rest from the system's and the person's
// profile (on macOS /etc/zprofile runs path_helper).
func defaultPath() string {
	if runtime.GOOS == "darwin" {
		return "/usr/bin:/bin:/usr/sbin:/sbin"
	}
	return "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
}

// shellEnv is a terminal's whole environment, built from scratch: nothing of the server's own environment (keys,
// tokens, Loop Now's settings) reaches the shell except the locale.
func shellEnv(home, user, shell string, locale []string) []string {
	env := []string{
		"HOME=" + home,
		"USER=" + user,
		"LOGNAME=" + user,
		"SHELL=" + shell,
		"PATH=" + defaultPath(),
		"TERM=xterm-256color",
		"COLORTERM=truecolor",
	}
	return append(env, locale...)
}

var localeValue = regexp.MustCompile(`^[A-Za-z0-9_.@-]{1,64}$`)

var (
	localeOnce sync.Once
	localeEnv  []string
)

// Locale is the person's locale for a terminal: LANG and LC_* from the server's environment when it has them,
// else on macOS the system's language and region (AppleLocale) when the system has that UTF-8 locale, else
// LANG=en_US.UTF-8. Read once.
func Locale() []string {
	localeOnce.Do(func() { localeEnv = localeFrom(os.Environ(), appleLocale) })
	return localeEnv
}

func localeFrom(environ []string, apple func() string) []string {
	var out []string
	hasLang := false
	for _, kv := range environ {
		k, v, ok := strings.Cut(kv, "=")
		if !ok || (k != "LANG" && !strings.HasPrefix(k, "LC_")) || !localeValue.MatchString(v) {
			continue
		}
		out = append(out, kv)
		hasLang = hasLang || k == "LANG" || k == "LC_ALL"
	}
	if hasLang {
		return out
	}
	lang := "en_US.UTF-8"
	if l := apple(); l != "" {
		lang = l
	}
	return append(out, "LANG="+lang)
}

var appleLocaleValue = regexp.MustCompile(`^[a-z]{2,3}_[A-Z]{2}$`)

// appleLocale is macOS's AppleLocale as a UTF-8 locale this system has (such as zh_CN.UTF-8); empty otherwise.
func appleLocale() string {
	if runtime.GOOS != "darwin" {
		return ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "/usr/bin/defaults", "read", "-g", "AppleLocale").Output()
	if err != nil {
		return ""
	}
	l, _, _ := strings.Cut(strings.TrimSpace(string(out)), "@")
	if !appleLocaleValue.MatchString(l) {
		return ""
	}
	if _, err := os.Stat(filepath.Join("/usr/share/locale", l+".UTF-8")); err != nil {
		return ""
	}
	return l + ".UTF-8"
}
