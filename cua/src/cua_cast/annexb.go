package main

import (
	"bytes"
	"fmt"
)

type accessUnit struct {
	data []byte
	idr  bool
	sps  []byte
}

// annexBDecoder incrementally splits an Annex-B byte stream into access units.
// h264_metadata=aud=insert makes AUD the authoritative boundary. A new IDR after
// a VCL NAL is also accepted as a boundary so a stream missing an occasional AUD
// can recover without merging two keyframes.
type annexBDecoder struct {
	hevc     bool
	buf      []byte
	current  []byte
	hasVCL   bool
	hasAUD   bool
	idr      bool
	sps      []byte
	metadata []byte
}

func (d *annexBDecoder) Write(p []byte, emit func(accessUnit) error) error {
	d.buf = append(d.buf, p...)
	for {
		start, prefix := findStartCode(d.buf)
		if start < 0 {
			// Preserve a partial start code at the end of the read buffer.
			keep := 0
			for n := 1; n <= 3 && n <= len(d.buf); n++ {
				if isStartCodePrefix(d.buf[len(d.buf)-n:]) {
					keep = n
				}
			}
			if keep > 0 {
				copy(d.buf, d.buf[len(d.buf)-keep:])
				d.buf = d.buf[:keep]
			} else {
				d.buf = d.buf[:0]
			}
			return nil
		}
		if start > 0 {
			d.buf = d.buf[start:]
		}
		next, _ := findStartCode(d.buf[prefix:])
		if next < 0 {
			return nil
		}
		next += prefix
		nal := append([]byte(nil), d.buf[prefix:next]...)
		d.buf = d.buf[next:]
		if err := d.consume(nal, emit); err != nil {
			return err
		}
	}
}

func (d *annexBDecoder) Flush(emit func(accessUnit) error) error {
	start, prefix := findStartCode(d.buf)
	if start >= 0 {
		d.buf = d.buf[start:]
		nal := append([]byte(nil), d.buf[prefix:]...)
		d.buf = nil
		if len(nal) > 0 {
			if err := d.consume(nal, emit); err != nil {
				return err
			}
		}
	}
	d.buf = nil
	if d.hasVCL {
		au := d.takeAU()
		if err := emit(au); err != nil {
			return err
		}
	}
	d.current = nil
	d.metadata = nil
	d.hasVCL, d.hasAUD, d.idr = false, false, false
	d.sps = nil
	return nil
}

func (d *annexBDecoder) consume(nal []byte, emit func(accessUnit) error) error {
	if len(nal) == 0 {
		return nil
	}
	typ := 0
	if d.hevc {
		typ = int((nal[0] >> 1) & 0x3f)
	} else {
		typ = int(nal[0] & 31)
	}
	audType, spsType := 9, 7
	if d.hevc {
		audType, spsType = 35, 33
	}
	isVCL, isIDR, firstSlice := classifySliceNAL(nal, typ, d.hevc)
	if typ == audType {
		if d.hasVCL {
			au := d.takeAU()
			if err := emit(au); err != nil {
				return err
			}
		} else {
			d.metadata = append(d.metadata, d.current...)
			d.current = nil
		}
		d.hasAUD = true
		d.appendNAL(nal)
		return nil
	}
	// 无 AUD 的流（典型 HEVC 硬编输出）按 first_slice_segment_in_pic_flag 切分；
	// 同时保留无 AUD 时新 IDR 的防御性切分。
	if d.hasVCL && ((isVCL && firstSlice && !d.hasAUD) || (isIDR && !d.idr)) {
		au := d.takeAU()
		if err := emit(au); err != nil {
			return err
		}
	}
	if isVCL {
		d.hasVCL = true
	}
	if isIDR {
		d.idr = true
	}
	if typ == spsType {
		d.sps = append([]byte(nil), nal...)
	}
	d.appendNAL(nal)
	return nil
}

func classifySliceNAL(nal []byte, typ int, hevc bool) (isVCL, isIDR, firstSlice bool) {
	if hevc {
		isVCL = typ >= 0 && typ <= 31
		isIDR = typ == 19 || typ == 20
		firstSlice = isVCL && len(nal) > 2 && nal[2]&0x80 != 0
		return
	}
	isVCL = typ >= 1 && typ <= 5
	isIDR = typ == 5
	// H264 slice header 首字段 first_mb_in_slice 为 ue(v)，首宏块 0 编码为首位 '1'。
	firstSlice = isVCL && len(nal) > 1 && nal[1]&0x80 != 0
	return
}

func (d *annexBDecoder) appendNAL(nal []byte) {
	d.current = append(d.current, 0, 0, 0, 1)
	d.current = append(d.current, nal...)
}

func (d *annexBDecoder) takeAU() accessUnit {
	au := accessUnit{data: d.current, idr: d.idr, sps: d.sps}
	d.current = append([]byte(nil), d.metadata...)
	d.metadata = nil
	d.hasVCL, d.hasAUD, d.idr = false, false, false
	d.sps = nil
	return au
}

func findStartCode(buf []byte) (index, prefix int) {
	if i := bytes.Index(buf, []byte{0, 0, 1}); i >= 0 {
		if i > 0 && buf[i-1] == 0 {
			return i - 1, 4
		}
		return i, 3
	}
	return -1, 0
}

func isStartCodePrefix(buf []byte) bool {
	for _, b := range buf {
		if b != 0 {
			return false
		}
	}
	return len(buf) >= 1 && len(buf) <= 3
}

func nalUnits(au []byte) ([][]byte, error) {
	var units [][]byte
	for len(au) > 0 {
		start, prefix := findStartCode(au)
		if start < 0 {
			return nil, fmt.Errorf("Annex-B access unit contains no start code")
		}
		au = au[start+prefix:]
		next, _ := findStartCode(au)
		var nal []byte
		if next < 0 {
			nal = au
			au = nil
		} else {
			nal = au[:next]
			au = au[next:]
		}
		if len(nal) > 0 {
			units = append(units, nal)
		}
	}
	return units, nil
}
