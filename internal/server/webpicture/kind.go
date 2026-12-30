package webpicture

import (
	"bytes"
	"encoding/xml"
	"io"
	"net/http"
	"strings"
)

// kind says which picture the bytes are, "" when they are none that a browser shows. It does not say that they are a
// whole one.
func kind(data []byte) string {
	switch found := http.DetectContentType(data); found {
	case "image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp", "image/x-icon":
		return found
	}
	switch {
	case isAVIF(data):
		return "image/avif"
	case isSVG(data):
		return "image/svg+xml"
	}
	return ""
}

// isAVIF looks for the brands of AVIF in the box a file of this family starts with: its size, "ftyp", the main brand, a
// version, and the other brands, four bytes each.
func isAVIF(data []byte) bool {
	if len(data) < 16 || string(data[4:8]) != "ftyp" {
		return false
	}
	size := int(data[2])<<8 | int(data[3])
	if data[0] != 0 || data[1] != 0 || size > len(data) {
		return false
	}
	for at := 8; at+4 <= size; at += 4 {
		if brand := string(data[at : at+4]); at != 12 && (brand == "avif" || brand == "avis") {
			return true
		}
	}
	return false
}

// isSVG reports whether the first element is <svg>. What comes before it may be long: an XML declaration, comments, and
// a DOCTYPE with declarations of its own.
func isSVG(data []byte) bool {
	d := xml.NewDecoder(bytes.NewReader(data))
	d.Strict = false
	d.CharsetReader = func(_ string, in io.Reader) (io.Reader, error) { return in, nil }
	for {
		switch token, err := d.RawToken(); token := token.(type) {
		case xml.StartElement:
			return token.Name.Local == "svg"
		case xml.CharData:
			if strings.TrimSpace(strings.TrimPrefix(string(token), "\ufeff")) != "" {
				return false
			}
		default:
			if err != nil {
				return false
			}
		}
	}
}
