package drawingactions

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"

	"github.com/google/uuid"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/apperr"
	"loop-now/internal/server/drawinghelper"
	"loop-now/internal/server/drawings"
	"loop-now/internal/server/folders"
	"loop-now/internal/server/store"
)

const (
	// A picture for a model: twice the size of the drawing, so small texts can be read, and not larger than the models
	// look at (they make a larger one smaller, and count its pixels).
	seenScale, seenSide = 2, 1568
	// savedScale is for a picture that is used elsewhere.
	savedScale = 2
	// picturesDir is the folder in a project's context folder that save_picture writes to.
	picturesDir = "pictures"
)

// picture makes a picture of what a drawing holds.
func (s *Service) picture(ctx context.Context, content drawings.Content, o drawinghelper.PictureOptions) (drawinghelper.Picture, error) {
	files := map[string]json.RawMessage{}
	for _, raw := range content.Elements {
		if !bytes.Contains(raw, []byte(`"fileId"`)) {
			continue
		}
		var e struct {
			FileID string `json:"fileId"`
		}
		if json.Unmarshal(raw, &e) != nil || e.FileID == "" || files[e.FileID] != nil {
			continue
		}
		f, err := s.Drawings.File(ctx, content.Drawing.ID, e.FileID)
		if apperr.Is(err, apperr.CodeNotFound) {
			continue // drawn as a grey box
		}
		if err != nil {
			return drawinghelper.Picture{}, err
		}
		if files[f.ID], err = json.Marshal(map[string]any{"id": f.ID, "mimeType": f.MimeType, "dataURL": "data:" + f.MimeType + ";base64," + base64.StdEncoding.EncodeToString(f.Data)}); err != nil {
			return drawinghelper.Picture{}, err
		}
	}
	return s.Program.Picture(ctx, content.Elements, content.AppState, files, o)
}

// SVG returns a drawing as a picture and the revision of what it shows.
func (s *Service) SVG(ctx context.Context, drawing uuid.UUID, dark bool) ([]byte, int64, error) {
	content, err := s.Drawings.Open(ctx, drawing)
	if err != nil {
		return nil, 0, err
	}
	p, err := s.picture(ctx, content, drawinghelper.PictureOptions{Dark: dark})
	return p.Data, content.Revision, err
}

// image is get_image. The picture is kept with the tool call in the run record.
func (c *call) image(ctx context.Context, d drawings.Drawing) (apitypes.DrawingActionResult, error) {
	content, err := c.Drawings.Open(ctx, d.ID)
	if err != nil {
		return apitypes.DrawingActionResult{}, err
	}
	if len(content.Elements) == 0 {
		return said(fmt.Sprintf("\"%s\" is empty.", d.Name)), nil
	}
	p, err := c.picture(ctx, content, drawinghelper.PictureOptions{PNG: true, IDs: c.in.IDs, Scale: seenScale, MaxSize: seenSide})
	if err != nil {
		return apitypes.DrawingActionResult{}, err
	}
	if id := c.toolCall(); id != "" && c.reply.RunID != uuid.Nil && len(p.Data) <= store.MaxToolImage {
		if _, err := c.Store.SaveToolImage(context.WithoutCancel(ctx), c.reply.RunID, id, "image/png", int(p.Width), int(p.Height), p.Data); err != nil && c.Log != nil {
			c.Log.Warn("could not keep the picture of a drawing in the run record", "drawingId", d.ID, "run", c.reply.RunID, "err", err)
		}
	}
	out := said(fmt.Sprintf("\"%s\" as it is now:", d.Name), missing(p.Missing))
	out.Content = append(out.Content, apitypes.DrawingActionContent{Type: "image", Data: base64.StdEncoding.EncodeToString(p.Data), MimeType: "image/png"})
	return out, nil
}

// rename is rename_drawing.
func (c *call) rename(ctx context.Context, d drawings.Drawing) (apitypes.DrawingActionResult, error) {
	next, err := c.Drawings.Rename(ctx, d.ID, c.in.Name)
	if err != nil {
		return apitypes.DrawingActionResult{}, err
	}
	c.is(next)
	return said(fmt.Sprintf("The drawing \"%s\" is called \"%s\" now.", d.Name, next.Name), "To show it in your reply, on a line of its own: "+shown(next)), nil
}

// save is save_picture.
func (c *call) save(ctx context.Context, d drawings.Drawing) (apitypes.DrawingActionResult, error) {
	content, err := c.Drawings.Open(ctx, d.ID)
	if err != nil {
		return apitypes.DrawingActionResult{}, err
	}
	if len(content.Elements) == 0 {
		return apitypes.DrawingActionResult{}, refusal(fmt.Sprintf("\"%s\" is empty, so there is no picture to save.", d.Name))
	}
	format := c.in.Format
	if format == "" {
		format = "png"
	}
	p, err := c.picture(ctx, content, drawinghelper.PictureOptions{PNG: format == "png", Dark: c.in.Dark, Transparent: c.in.Transparent, Scale: savedScale})
	if err != nil {
		return apitypes.DrawingActionResult{}, err
	}
	folder := folders.ContextFolder(c.ContextDir, &c.project)
	name, err := writePicture(folder, d.Name, format, p.Data)
	if err != nil {
		if c.Log != nil {
			c.Log.Warn("could not save the picture of a drawing", "drawingId", d.ID, "err", err)
		}
		var at *fs.PathError
		if errors.As(err, &at) {
			err = at.Err
		}
		return apitypes.DrawingActionResult{}, refusal(fmt.Sprintf("The picture could not be saved in %s: %v.", filepath.Join(folder, picturesDir), err))
	}
	return said(fmt.Sprintf("Saved %s, %v × %v pixels.", filepath.Join(folder, picturesDir, name), p.Width, p.Height), missing(p.Missing)), nil
}

// writePicture writes a file into the folder of pictures in a project's context folder and returns its name, which gets a
// number when there is one of that name. A link in the place of that folder is not followed: it leads elsewhere.
func writePicture(folder, name, format string, data []byte) (string, error) {
	if err := os.MkdirAll(folder, 0o700); err != nil {
		return "", err
	}
	root, err := os.OpenRoot(folder)
	if err != nil {
		return "", err
	}
	defer root.Close()
	if err := root.Mkdir(picturesDir, 0o755); err != nil && !errors.Is(err, fs.ErrExist) {
		return "", err
	}
	if info, err := root.Lstat(picturesDir); err != nil {
		return "", err
	} else if !info.IsDir() {
		return "", errors.New("it is not a folder")
	}
	for n := 1; ; n++ {
		file := name + "." + format
		if n > 1 {
			file = fmt.Sprintf("%s %d.%s", name, n, format)
		}
		f, err := root.OpenFile(filepath.Join(picturesDir, file), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
		if errors.Is(err, fs.ErrExist) {
			continue
		}
		if err != nil {
			return "", err
		}
		_, err = f.Write(data)
		if err = errors.Join(err, f.Close()); err != nil {
			_ = root.Remove(filepath.Join(picturesDir, file))
			return "", err
		}
		return file, nil
	}
}
