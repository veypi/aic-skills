//go:build !darwin || !cgo

package main

func newNativeInput() nativeInputBackend {
	return nil
}
