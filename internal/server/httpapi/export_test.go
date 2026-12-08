package httpapi

import "time"

// SetManageWait sets how long a manage call waits for the person, for a test; it returns the old value.
func SetManageWait(d time.Duration) time.Duration {
	old := manageWait
	manageWait = d
	return old
}
