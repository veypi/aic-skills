//go:build !darwin && !windows

package main

func newPowerKeeper(enabled bool) powerKeeper {
	return noopPowerKeeper{}
}
