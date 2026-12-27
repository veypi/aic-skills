package main

import (
	"encoding/hex"
	"testing"
)

// 样本来自本机 ffmpeg testsrc2=1280x720 hevc_videotoolbox 的 SPS NAL。
func TestParseHEVCSPSFromVideoToolbox(t *testing.T) {
	raw, err := hex.DecodeString("420101016000000300b0000003000003005da00280802d16206ee45914bff2e7f13fac05a810101004")
	if err != nil {
		t.Fatal(err)
	}
	sps, err := parseHEVCSPS(raw)
	if err != nil {
		t.Fatal(err)
	}
	if sps.width != 1280 || sps.height != 720 {
		t.Fatalf("HEVC SPS dimensions = %dx%d, want 1280x720", sps.width, sps.height)
	}
	if sps.codec != "hev1.1.6.L93.B0" {
		t.Fatalf("HEVC codec string = %q, want hev1.1.6.L93.B0", sps.codec)
	}
}

func TestAnnexBHEVCWithoutAUDSplitsOnFirstSliceAndIDR(t *testing.T) {
	// NAL 头 2 字节：type<<1（19=IDR_W_RADL → 0x26），slice 首字节 0x80 表示 first_slice_segment_in_pic_flag=1。
	spsNal, _ := hex.DecodeString("420101016000000300b0000003000003005da00280802d16206ee45914bff2e7f13fac05a810101004")
	decoder := &annexBDecoder{hevc: true}
	var units []accessUnit
	emit := func(au accessUnit) error { units = append(units, au); return nil }
	stream := annexB(
		[]byte{0x40, 0x01, 0x0c}, // VPS type 32
		spsNal,
		[]byte{0x26, 0x01, 0x80, 0xaa}, // IDR first slice
		[]byte{0x02, 0x01, 0x80, 0xbb}, // P slice first slice → 切出前一个 IDR AU
		[]byte{0x02, 0x01, 0x10, 0xcc}, // 同一 P 帧的非首 slice（首 bit=0）→ 不切分
	)
	if err := decoder.Write(stream, emit); err != nil {
		t.Fatal(err)
	}
	if err := decoder.Flush(emit); err != nil {
		t.Fatal(err)
	}
	if len(units) != 2 || !units[0].idr || units[1].idr {
		t.Fatalf("HEVC units = %#v", units)
	}
	if units[0].sps == nil {
		t.Fatal("HEVC SPS not attached to keyframe AU")
	}
}
