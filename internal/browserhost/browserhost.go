// Package browserhost is Loop Now's Chrome native messaging host: a small helper program Chrome starts for Loop Now's
// extension, which answers with the address and key of the Loop Now server on this computer, so an extension installed
// from the Chrome Web Store connects by itself (it cannot read the loop-now.json a development copy carries). The
// server copies the helper into its data folder with connection.json next to it, and registers it with the browsers
// of the current user (Install); the helper starts nothing and only reads that file.
//
// Messages (Chrome's native messaging framing: a 32-bit length in native byte order, then that much UTF-8 JSON):
//
//	extension -> helper  {type: "connection"}
//	helper -> extension  {server, key}  or  {error}
package browserhost

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
)

// HostName is the native messaging host's name, the one the extension asks Chrome for.
const HostName = "app.loop_now.browser"

// StoreExtensionID is the id of the extension in the Chrome Web Store: the store gives it on the first upload, so it
// is empty until then, and only the development build can use the helper.
const StoreExtensionID = ""

// DevExtensionID is the id Chrome gives an unpacked build of the extension (extension/dist, or the copy a server keeps
// in its data folder): the manifest's key fixes it, whatever folder it is loaded from.
const DevExtensionID = "fnfgpeofacpkiafajjiphfgmhfemeaie"

// StoreURL is the extension's page in the Chrome Web Store; "" while StoreExtensionID is not known.
func StoreURL() string {
	if StoreExtensionID == "" {
		return ""
	}
	return "https://chromewebstore.google.com/detail/" + StoreExtensionID
}

// AllowedOrigins are the extensions Chrome lets start the helper.
func AllowedOrigins() []string {
	out := []string{}
	for _, id := range []string{StoreExtensionID, DevExtensionID} {
		if id != "" {
			out = append(out, "chrome-extension://"+id+"/")
		}
	}
	return out
}

// ConnectionFile is the file next to the helper with the server's address and key; the server rewrites it on every
// start.
const ConnectionFile = "connection.json"

// Connection is what the helper answers.
type Connection struct {
	Server string `json:"server"`
	Key    string `json:"key"`
}

// maxRequest is the longest message the helper reads; the extension sends a few bytes.
const maxRequest = 64 << 10

type request struct {
	Type string `json:"type"`
}

type reply struct {
	Server string `json:"server,omitempty"`
	Key    string `json:"key,omitempty"`
	Error  string `json:"error,omitempty"`
}

// Serve answers requests from in until it closes (Chrome closes it once it has the answer). dir holds ConnectionFile.
func Serve(in io.Reader, out io.Writer, dir string) error {
	for {
		b, err := readMessage(in)
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		var req request
		if err := json.Unmarshal(b, &req); err != nil {
			if err := writeMessage(out, reply{Error: "The request is not JSON."}); err != nil {
				return err
			}
			continue
		}
		var r reply
		switch req.Type {
		case "connection":
			c, err := readConnection(dir)
			if err != nil {
				r.Error = "Loop Now has not told this helper where it is yet: start Loop Now on this computer."
			} else {
				r.Server, r.Key = c.Server, c.Key
			}
		default:
			r.Error = fmt.Sprintf("Loop Now's helper does not know the request %q; Loop Now and its extension may be different versions.", req.Type)
		}
		if err := writeMessage(out, r); err != nil {
			return err
		}
	}
}

func readConnection(dir string) (Connection, error) {
	b, err := os.ReadFile(filepath.Join(dir, ConnectionFile))
	if err != nil {
		return Connection{}, err
	}
	var c Connection
	if err := json.Unmarshal(b, &c); err != nil {
		return Connection{}, err
	}
	if c.Server == "" || c.Key == "" {
		return Connection{}, errors.New("incomplete connection")
	}
	return c, nil
}

func writeConnection(dir string, c Connection) error {
	b, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(filepath.Join(dir, ConnectionFile), append(b, '\n'), 0o600)
}

// Chrome's native messaging uses the machine's byte order; every platform Loop Now runs on is little-endian.
func readMessage(r io.Reader) ([]byte, error) {
	var n uint32
	if err := binary.Read(r, binary.LittleEndian, &n); err != nil {
		if errors.Is(err, io.ErrUnexpectedEOF) {
			return nil, io.EOF
		}
		return nil, err
	}
	if n > maxRequest {
		return nil, fmt.Errorf("a message of %d bytes is longer than %d", n, maxRequest)
	}
	b := make([]byte, n)
	if _, err := io.ReadFull(r, b); err != nil {
		return nil, err
	}
	return b, nil
}

func writeMessage(w io.Writer, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	buf := make([]byte, 4, 4+len(b))
	binary.LittleEndian.PutUint32(buf, uint32(len(b)))
	_, err = w.Write(append(buf, b...))
	return err
}

func writeFileAtomic(path string, b []byte, mode os.FileMode) error {
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, mode); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}
