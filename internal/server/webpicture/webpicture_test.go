package webpicture

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"loop-now/internal/server/apperr"
)

const png = "\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"

func TestKind(t *testing.T) {
	avif := func(size byte, brands string) string {
		return "\x00\x00\x00" + string(rune(size)) + "ftyp" + brands + "\x00\x00\x00\x00meta and more"
	}
	webp, _ := base64.StdEncoding.DecodeString("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA")
	for name, c := range map[string]struct{ data, want string }{
		"png":              {png, "image/png"},
		"jpeg":             {"\xff\xd8\xff\xe0\x00\x10JFIF", "image/jpeg"},
		"gif":              {"GIF89a\x01\x00\x01\x00", "image/gif"},
		"webp":             {string(webp), "image/webp"},
		"bmp":              {"BM\x00\x00\x00\x00", "image/bmp"},
		"ico":              {"\x00\x00\x01\x00\x01\x00", "image/x-icon"},
		"avif":             {avif(32, "avif\x00\x00\x00\x00avifmif1miaf"), "image/avif"},
		"avif by a brand":  {avif(28, "mif1\x00\x00\x00\x00miafavif"), "image/avif"},
		"heic":             {avif(28, "heic\x00\x00\x00\x00mif1heic"), ""},
		"mp4":              {avif(24, "isom\x00\x00\x00\x00mp41"), ""},
		"svg":              {`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 195 41"><path/></svg>`, "image/svg+xml"},
		"svg, dressed":     {"\ufeff\n<?xml version=\"1.0\" encoding=\"ISO-8859-1\"?>\n<!-- a <b> comment -->\n<!DOCTYPE svg PUBLIC \"-//W3C//DTD SVG 1.1//EN\" \"http://www.w3.org/x.dtd\" [\n<!ENTITY ns \"http://www.w3.org/2000/svg\">\n]>\n<svg xmlns=\"&ns;\"/>", "image/svg+xml"},
		"svg, prefixed":    {`<svg:svg xmlns:svg="http://www.w3.org/2000/svg"/>`, "image/svg+xml"},
		"page with an svg": {`<!DOCTYPE html><html><body><svg xmlns="http://www.w3.org/2000/svg"/></body></html>`, ""},
		"text before svg":  {`look: <svg xmlns="http://www.w3.org/2000/svg"/>`, ""},
		"pdf":              {"%PDF-1.7", ""},
		"nothing":          {"", ""},
	} {
		if got := kind([]byte(c.data)); got != c.want {
			t.Errorf("%s: %q, want %q", name, got, c.want)
		}
	}
}

func TestOnTheWeb(t *testing.T) {
	for address, want := range map[string]bool{
		"93.184.216.34": true, "2606:2800:220:1:248:1893:25c8:1946": true,
		"198.18.0.7": true, "198.19.255.254": true, "::ffff:198.18.0.7": true, "2001:2::4c": true, // what Clash answers for any name
		"127.0.0.1": false, "127.8.9.1": false, "::1": false, "0.0.0.0": false, "::": false,
		"10.1.2.3": false, "172.16.0.1": false, "192.168.1.1": false, "fd00::1": false,
		"169.254.169.254": false, "fe80::1": false, "fe80::1%en0": false,
		"::ffff:127.0.0.1": false, "::ffff:192.168.1.1": false, "224.0.0.1": false, "255.255.255.255": false,
	} {
		if got := OnTheWeb(netip.MustParseAddr(address)); got != want {
			t.Errorf("%s: %v, want %v", address, got, want)
		}
	}
	own, err := net.InterfaceAddrs()
	if err != nil {
		t.Fatal(err)
	}
	for _, one := range own {
		if a := netip.MustParsePrefix(one.String()).Addr(); OnTheWeb(a) && !fromProxy(a) {
			t.Errorf("%s is this computer's own address", a)
		}
	}
}

// here lets the test's own site pass, which is on this computer.
var here = Fetcher{
	Allowed: func(a netip.Addr) bool { return a.Unmap() == netip.MustParseAddr("127.0.0.1") || OnTheWeb(a) },
	Proxy:   func(*http.Request) (*url.URL, error) { return nil, nil },
}

func expectCode(t *testing.T, what, code string, err error) {
	t.Helper()
	if e, ok := apperr.As(err); !ok || e.Code != code || e.Status != 422 && e.Status != 413 {
		t.Errorf("%s: %v, want %s with 422 or 413", what, err, code)
	}
}

func TestGet(t *testing.T) {
	var asked atomic.Int32
	mux := http.NewServeMux()
	mux.HandleFunc("/logo", func(w http.ResponseWriter, r *http.Request) {
		if agent := r.Header.Get("User-Agent"); !strings.HasPrefix(agent, "Loop-Now/") || r.Header.Get("Accept") != "image/*" {
			t.Errorf("asked as %q for %q", agent, r.Header.Get("Accept"))
		}
		w.Header().Set("Content-Type", "text/plain") // The bytes decide.
		fmt.Fprint(w, png)
	})
	mux.HandleFunc("/page", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		fmt.Fprint(w, "<!DOCTYPE html><title>A page</title>")
	})
	mux.HandleFunc("/pdf", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, "%PDF-1.7") })
	mux.HandleFunc("/empty", func(http.ResponseWriter, *http.Request) {})
	mux.HandleFunc("/forbidden", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(403); fmt.Fprint(w, png) })
	mux.HandleFunc("/large", func(w http.ResponseWriter, r *http.Request) {
		size := MaxBytes
		if r.URL.RawQuery != "" {
			size++
		}
		if r.URL.RawQuery == "announced" {
			w.Header().Set("Content-Length", fmt.Sprint(size))
		}
		fmt.Fprint(w, png)
		_, _ = w.Write(make([]byte, size-len(png)))
	})
	mux.HandleFunc("/cut", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Length", "1000")
		fmt.Fprint(w, png)
	})
	mux.HandleFunc("/step/{n}", func(w http.ResponseWriter, r *http.Request) {
		if r.PathValue("n") == "0" {
			fmt.Fprint(w, png)
			return
		}
		http.Redirect(w, r, "/step/"+string(r.PathValue("n")[0]-1), http.StatusFound)
	})
	mux.HandleFunc("/to", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, r.URL.Query().Get("address"), http.StatusFound)
	})
	mux.HandleFunc("/private", func(http.ResponseWriter, *http.Request) { asked.Add(1) })
	site := httptest.NewServer(mux)
	defer site.Close()
	ctx := context.Background()
	get := func(address string) (string, []byte, error) { return here.Get(ctx, address) }

	for path, size := range map[string]int{"/logo": len(png), "/large": MaxBytes, "/step/5": len(png)} {
		if mime, data, err := get(site.URL + path); err != nil || mime != "image/png" || len(data) != size {
			t.Errorf("%s: %s, %d bytes, %v", path, mime, len(data), err)
		}
	}
	_, port, _ := net.SplitHostPort(site.Listener.Addr().String())
	for path, code := range map[string]string{
		"/page": apperr.CodeNotAPicture, "/pdf": apperr.CodeNotAPicture, "/empty": apperr.CodeNotAPicture,
		"/forbidden": apperr.CodePictureRefused, "/nothing": apperr.CodePictureRefused, "/step/6": apperr.CodePictureRefused,
		"/large?announced": apperr.CodePayloadTooLarge, "/large?more": apperr.CodePayloadTooLarge,
		"/cut":                             apperr.CodePictureUnreachable,
		"/to?address=http://192.168.1.1/a": apperr.CodePictureAddressNotAllowed,
		"/to?address=http://[::1]:" + port + "/private":     apperr.CodePictureAddressNotAllowed,
		"/to?address=http://localhost:" + port + "/private": apperr.CodePictureAddressNotAllowed,
	} {
		_, _, err := get(site.URL + path)
		expectCode(t, path, code, err)
	}

	// With what a person gets, this computer is not asked at all, however its address is written.
	plain := Fetcher{Proxy: here.Proxy}
	for _, host := range []string{"127.0.0.1", "127.0.0.1.", "127.1", "2130706433", "0x7f000001", "0177.0.0.1", "[::1]", "[::ffff:127.0.0.1]", "localhost", "LOCALHOST.", "a.localhost", "0.0.0.0"} {
		_, _, err := plain.Get(ctx, "http://"+host+":"+port+"/private")
		expectCode(t, host, apperr.CodePictureAddressNotAllowed, err)
	}
	if n := asked.Load(); n != 0 {
		t.Errorf("this computer was asked %d times", n)
	}

	for _, address := range []string{"", "  ", "logo.png", "/logo.png", "a whale", "file:///etc/passwd", "ftp://example.com/a.png", "data:image/png;base64,AAAA", "http://", "https:///a.png", "http://例え.jp/a.png", // check-english: zh (a name that is not ASCII)
		"https://example.com/" + strings.Repeat("a", 2048)} {
		_, _, err := get(address)
		expectCode(t, address, apperr.CodeValidationFailed, err)
	}
}

func TestGetWithoutAnswer(t *testing.T) {
	stop := make(chan struct{})
	silent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/half" {
			fmt.Fprint(w, png)
			w.(http.Flusher).Flush()
		}
		<-stop
	}))
	defer silent.Close()
	defer close(stop)
	quick := here
	quick.Timeout = 100 * time.Millisecond
	for _, path := range []string{"/", "/half"} {
		_, _, err := quick.Get(context.Background(), silent.URL+path)
		expectCode(t, path, apperr.CodePictureUnreachable, err)
		if err == nil || !strings.Contains(err.Error(), "No answer within 100ms.") {
			t.Errorf("%s: %v", path, err)
		}
	}
	// The console went away: no error of the site.
	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(50*time.Millisecond, cancel)
	if _, _, err := here.Get(ctx, silent.URL); !errors.Is(err, context.Canceled) {
		t.Errorf("canceled: %v", err)
	}

	closed := httptest.NewServer(http.NotFoundHandler())
	closed.Close()
	_, _, err := here.Get(context.Background(), closed.URL)
	expectCode(t, "nobody listens", apperr.CodePictureUnreachable, err)
	_, _, err = here.Get(context.Background(), "http://no-such-site.invalid/a.png")
	expectCode(t, "no such name", apperr.CodePictureUnreachable, err)
}

// The proxy of the environment is usually on this computer, which does not make the picture's address one of this
// computer. It may know names that cannot be looked up here, but it is not asked for the local network either.
func TestGetThroughAProxy(t *testing.T) {
	var asked atomic.Value
	asked.Store("")
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked.Store(r.URL.String())
		fmt.Fprint(w, png)
	}))
	defer proxy.Close()
	at, _ := url.Parse(proxy.URL)
	f := Fetcher{Proxy: http.ProxyURL(at)}
	const address = "http://no-such-site.invalid/a.png"
	if mime, _, err := f.Get(context.Background(), address); err != nil || mime != "image/png" || asked.Load() != address {
		t.Errorf("%s %v, asked for %q", mime, err, asked.Load())
	}
	asked.Store("")
	for _, host := range []string{"192.168.1.1", "127.1", "localhost", "printer.localhost"} {
		_, _, err := f.Get(context.Background(), "http://"+host+"/")
		expectCode(t, host, apperr.CodePictureAddressNotAllowed, err)
	}
	if asked.Load() != "" {
		t.Errorf("the proxy was asked for %q", asked.Load())
	}
}

// A name may lead elsewhere by the time it is dialed: the address that is dialed decides.
func TestDialedAddressDecides(t *testing.T) {
	site := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Error("asked") }))
	defer site.Close()
	var looked atomic.Bool
	f := here
	f.Allowed = func(netip.Addr) bool { return !looked.Swap(true) } // Fine when looked up, not when dialed.
	_, _, err := f.Get(context.Background(), site.URL)
	expectCode(t, "dialed", apperr.CodePictureAddressNotAllowed, err)
}
