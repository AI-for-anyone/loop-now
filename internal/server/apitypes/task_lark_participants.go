package apitypes

import (
	"encoding/json"

	"loop-now/internal/server/taskmodel"
)

// ConsoleTaskDetail is used only for the console GET. Keeping the projection
// outside taskmodel.Detail prevents storage, task SSE and Agent responses from
// implicitly acquiring console-only management metadata. Nil means that this
// backend has not supplied the capability; a supported empty list is &[]{}.
type ConsoleTaskDetail struct {
	taskmodel.Detail
	LarkSwitchParticipants *[]taskmodel.LarkSwitchParticipant `json:"larkSwitchParticipants,omitempty"`
}

// UnmarshalJSON decodes the task with taskmodel.Detail's own rules and then the participants: the UnmarshalJSON
// promoted from the embedded Detail alone would leave them out.
func (d *ConsoleTaskDetail) UnmarshalJSON(b []byte) error {
	if err := d.Detail.UnmarshalJSON(b); err != nil {
		return err
	}
	var extra struct {
		LarkSwitchParticipants *[]taskmodel.LarkSwitchParticipant `json:"larkSwitchParticipants"`
	}
	if err := json.Unmarshal(b, &extra); err != nil {
		return err
	}
	d.LarkSwitchParticipants = extra.LarkSwitchParticipants
	return nil
}
