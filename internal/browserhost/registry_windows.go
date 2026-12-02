package browserhost

import winreg "golang.org/x/sys/windows/registry"

// systemRegistry is HKEY_CURRENT_USER.
type systemRegistry struct{}

func (systemRegistry) set(key, value string) error {
	k, _, err := winreg.CreateKey(winreg.CURRENT_USER, key, winreg.SET_VALUE)
	if err != nil {
		return err
	}
	defer k.Close()
	return k.SetStringValue("", value)
}

func (systemRegistry) get(key string) (string, error) {
	k, err := winreg.OpenKey(winreg.CURRENT_USER, key, winreg.QUERY_VALUE)
	if err != nil {
		return "", err
	}
	defer k.Close()
	v, _, err := k.GetStringValue("")
	return v, err
}

func (systemRegistry) remove(key string) error {
	return winreg.DeleteKey(winreg.CURRENT_USER, key)
}
