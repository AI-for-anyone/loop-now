// Package webpicture gets a picture from an address on the web. The console cuts avatars out of such pictures and may
// not read them itself, as they belong to another site.
//
// Whoever may use the console may not look around in the network of this computer with it (a paired phone may be refused
// the terminal): addresses of this computer and its local network are not asked, at no step of a redirect.
package webpicture

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strings"
	"syscall"
	"time"

	"loop-now/internal/buildinfo"
	"loop-now/internal/server/apperr"
)

const (
	// MaxBytes is the size of the largest picture.
	MaxBytes     = 10 << 20
	maxAddress   = 2048
	maxRedirects = 5
	timeout      = 15 * time.Second
	// lookupTimeout is for asking where a name leads before the request: a name server that is silent must not use up
	// the time a proxy could have answered in.
	lookupTimeout = 3 * time.Second
)

// Fetcher gets pictures; the zero value works.
type Fetcher struct {
	// Allowed reports whether an address may be asked; nil: OnTheWeb. Tests let this computer's own pass.
	Allowed func(netip.Addr) bool
	// Timeout is for the whole request; 0: 15 seconds.
	Timeout time.Duration
	// Proxy is as in http.Transport; nil: the one the environment names.
	Proxy func(*http.Request) (*url.URL, error)
}

// Every error here answers 422 or 413, none 502 or 504: Cloudflare replaces those with a page of its own on the way
// through the tunnel to a phone, and the console could not tell what went wrong.
func failed(code, message string) error {
	return &apperr.Error{Status: http.StatusUnprocessableEntity, Code: code, Message: message}
}

var (
	errNotAllowed = failed(apperr.CodePictureAddressNotAllowed, "The address leads to this computer or its local network.")
	errRedirects  = failed(apperr.CodePictureRefused, "The site redirects without end.")
	errTooLarge   = apperr.TooLarge("The picture is larger than 10 MiB.")
)

// Get returns the picture at an address, with its type as its bytes say.
func (f Fetcher) Get(ctx context.Context, address string) (mimeType string, data []byte, err error) {
	address = strings.TrimSpace(address)
	if address == "" || len(address) > maxAddress {
		return "", nil, apperr.Invalid("url", "Must be 1 to 2048 characters.")
	}
	u, err := url.Parse(address)
	if err != nil || u.Scheme != "http" && u.Scheme != "https" || u.Hostname() == "" || !ascii(u.Host) {
		return "", nil, apperr.Invalid("url", "Must be an http or https address, with the site's name in ASCII as a browser sends it.")
	}
	if f.Allowed == nil {
		f.Allowed = OnTheWeb
	}
	if f.Timeout == 0 {
		f.Timeout = timeout
	}
	if f.Proxy == nil {
		f.Proxy = http.ProxyFromEnvironment
	}
	limited, cancel := context.WithTimeout(ctx, f.Timeout)
	defer cancel()
	data, err = f.get(limited, u)
	if err != nil {
		return "", nil, f.explain(ctx, limited, err)
	}
	if mimeType = kind(data); mimeType == "" {
		found := http.DetectContentType(data)
		if strings.HasPrefix(found, "text/html") {
			return "", nil, failed(apperr.CodeNotAPicture, "The address is a web page's, not a picture's.")
		}
		return "", nil, failed(apperr.CodeNotAPicture, "What is at the address is not a picture that can be used here ("+found+").")
	}
	return mimeType, data, nil
}

func ascii(s string) bool {
	return !strings.ContainsFunc(s, func(r rune) bool { return r > 0x7e || r <= ' ' })
}

func (f Fetcher) get(ctx context.Context, u *url.URL) ([]byte, error) {
	step := newSteps(f)
	defer step.close()
	client := &http.Client{Transport: step, CheckRedirect: func(_ *http.Request, via []*http.Request) error {
		if len(via) > maxRedirects {
			return errRedirects
		}
		return nil
	}}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, err
	}
	// Wikipedia, for one, refuses requests that do not say who asks.
	req.Header.Set("User-Agent", "Loop-Now/"+buildinfo.Version()+" (+https://loop-now.app)")
	req.Header.Set("Accept", "image/*")
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, failed(apperr.CodePictureRefused, fmt.Sprintf("The site answered %d.", resp.StatusCode))
	}
	if resp.ContentLength > MaxBytes {
		return nil, errTooLarge
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, MaxBytes+1))
	if err != nil {
		return nil, err
	}
	if len(data) > MaxBytes {
		return nil, errTooLarge
	}
	return data, nil
}

// explain turns what went wrong into an error for the console. ctx is the console's request, limited the one with our
// time limit.
func (f Fetcher) explain(ctx, limited context.Context, err error) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if known, ok := apperr.As(err); ok {
		return known
	}
	if limited.Err() != nil {
		return failed(apperr.CodePictureUnreachable, fmt.Sprintf("No answer within %s.", f.Timeout))
	}
	// Without the address, which the person has in front of them.
	if e, ok := errors.AsType[*url.Error](err); ok {
		err = e.Err
	}
	return failed(apperr.CodePictureUnreachable, "The site cannot be reached: "+err.Error())
}

// steps makes the request of each step: the first one and those after a redirect.
type steps struct {
	f               Fetcher
	direct, proxied *http.Transport
}

func newSteps(f Fetcher) *steps {
	s := &steps{f: f, direct: http.DefaultTransport.(*http.Transport).Clone(), proxied: http.DefaultTransport.(*http.Transport).Clone()}
	// The address that is really dialed decides: a name may lead elsewhere by the time it is looked up again. A proxy is
	// dialed without this, as it is usually on this computer.
	s.direct.Proxy = nil
	s.direct.DialContext = (&net.Dialer{Control: func(_, address string, _ syscall.RawConn) error {
		to, err := netip.ParseAddrPort(address)
		if err != nil {
			return err
		}
		if !f.Allowed(to.Addr()) {
			return errNotAllowed
		}
		return nil
	}}).DialContext
	s.proxied.Proxy = f.Proxy
	return s
}

func (s *steps) close() {
	s.direct.CloseIdleConnections()
	s.proxied.CloseIdleConnections()
}

// RoundTrip implements http.RoundTripper.
func (s *steps) RoundTrip(r *http.Request) (*http.Response, error) {
	if err := s.f.check(r.Context(), r.URL); err != nil {
		return nil, err
	}
	proxy, err := s.f.Proxy(r)
	if err != nil {
		return nil, err
	}
	if proxy != nil {
		return s.proxied.RoundTrip(r)
	}
	return s.direct.RoundTrip(r)
}

// check refuses an address that leads to this computer or its local network, as far as can be told before the request.
func (f Fetcher) check(ctx context.Context, u *url.URL) error {
	name := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	if a, err := netip.ParseAddr(name); err == nil {
		if !f.Allowed(a) {
			return errNotAllowed
		}
		return nil
	}
	// The last part of a site's name never starts with a digit: this is another way to write a number (127.1,
	// 0x7f000001), which a proxy may understand.
	last := name[strings.LastIndexByte(name, '.')+1:]
	if last == "" || last[0] >= '0' && last[0] <= '9' || last == "localhost" || !ascii(name) {
		return errNotAllowed
	}
	ctx, cancel := context.WithTimeout(ctx, lookupTimeout)
	defer cancel()
	found, err := net.DefaultResolver.LookupNetIP(ctx, "ip", name)
	if err != nil {
		return nil // A proxy may know it; and without one the dialing fails, or finds out.
	}
	for _, a := range found {
		if f.Allowed(a) {
			return nil
		}
	}
	return errNotAllowed
}

// proxyNames are the addresses that proxies such as Clash give every name of the web. They are kept for tests of network
// devices (RFC 2544, RFC 5180), so they are nobody's.
var proxyNames = []netip.Prefix{netip.MustParsePrefix("198.18.0.0/15"), netip.MustParsePrefix("2001:2::/48")}

func fromProxy(a netip.Addr) bool {
	return slices.ContainsFunc(proxyNames, func(p netip.Prefix) bool { return p.Contains(a) })
}

// OnTheWeb reports whether an address is neither this computer's nor in its local network.
func OnTheWeb(a netip.Addr) bool {
	a = a.Unmap().WithZone("")
	if fromProxy(a) {
		return true
	}
	if !a.IsGlobalUnicast() || a.IsPrivate() {
		return false
	}
	// This computer may have an address of the web, and with IPv6 so do the others in its network.
	own, err := net.InterfaceAddrs()
	if err != nil {
		return true
	}
	for _, one := range own {
		p, err := netip.ParsePrefix(one.String())
		if err == nil && (p.Addr().Unmap() == a || a.Is6() && p.Bits() >= 64 && p.Contains(a)) {
			return false
		}
	}
	return true
}
