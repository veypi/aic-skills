package main

import "fmt"

// parseHEVCSPS 解析 HEVC SPS NAL（2 字节头 + RBSP），返回 WebCodecs codec 字符串
// 与裁剪后的编码尺寸。codec 形如 hev1.1.6.L120.B0（level_idc 按惯例写十进制数）。
func parseHEVCSPS(nal []byte) (h264SPS, error) {
	if len(nal) < 14 || (nal[0]>>1)&0x3f != 33 {
		return h264SPS{}, fmt.Errorf("invalid HEVC SPS NAL")
	}
	r := &bitReader{data: removeEmulationPrevention(nal[2:])}
	if _, err := r.u(4); err != nil { // sps_video_parameter_set_id
		return h264SPS{}, err
	}
	maxSubLayersMinus1, err := r.u(3)
	if err != nil {
		return h264SPS{}, err
	}
	if _, err := r.u(1); err != nil { // sps_temporal_id_nesting_flag
		return h264SPS{}, err
	}
	profileByte, err := r.u(8)
	if err != nil {
		return h264SPS{}, err
	}
	profileIDC := profileByte & 0x1f
	tierFlag := (profileByte >> 5) & 1
	if _, err := r.u(32); err != nil { // general_profile_compatibility_flags
		return h264SPS{}, err
	}
	if _, err := r.u(48); err != nil { // general constraint indicator flags
		return h264SPS{}, err
	}
	levelIDC, err := r.u(8)
	if err != nil {
		return h264SPS{}, err
	}

	var profilePresent, levelPresent [8]bool
	for i := uint64(0); i < maxSubLayersMinus1; i++ {
		p, err := r.u(1)
		if err != nil {
			return h264SPS{}, err
		}
		l, err := r.u(1)
		if err != nil {
			return h264SPS{}, err
		}
		profilePresent[i] = p != 0
		levelPresent[i] = l != 0
	}
	if maxSubLayersMinus1 > 0 {
		for i := maxSubLayersMinus1; i < 8; i++ {
			if _, err := r.u(2); err != nil {
				return h264SPS{}, err
			}
		}
		for i := uint64(0); i < maxSubLayersMinus1; i++ {
			if profilePresent[i] {
				for b := 0; b < 11; b++ {
					if _, err := r.u(8); err != nil {
						return h264SPS{}, err
					}
				}
			}
			if levelPresent[i] {
				if _, err := r.u(8); err != nil {
					return h264SPS{}, err
				}
			}
		}
	}

	// sps_seq_parameter_set_id
	if _, err := r.ue(); err != nil {
		return h264SPS{}, err
	}
	// H.265 SPS 顺序：seq_parameter_set_id → chroma_format → width/height →
	// conformance_window（后续 bit_depth / pic_order_cnt / ordering_info 无需读取）。
	chromaFormat, err := r.ue()
	if err != nil || chromaFormat > 3 {
		return h264SPS{}, fmt.Errorf("invalid HEVC chroma_format_idc %d", chromaFormat)
	}
	separateColourPlane := uint64(0)
	if chromaFormat == 3 {
		if separateColourPlane, err = r.u(1); err != nil {
			return h264SPS{}, err
		}
	}
	widthLuma, err := r.ue()
	if err != nil {
		return h264SPS{}, err
	}
	heightLuma, err := r.ue()
	if err != nil {
		return h264SPS{}, err
	}
	conformanceWindow, err := r.u(1)
	if err != nil {
		return h264SPS{}, err
	}
	var crop [4]uint64
	if conformanceWindow != 0 {
		for i := range crop {
			if crop[i], err = r.ue(); err != nil {
				return h264SPS{}, err
			}
		}
	}
	subWidth, subHeight := 1, 1
	if separateColourPlane == 0 {
		switch chromaFormat {
		case 1:
			subWidth, subHeight = 2, 2
		case 2:
			subWidth, subHeight = 2, 1
		}
	}
	width := int64(widthLuma) - int64(crop[0]+crop[1])*int64(subWidth)
	height := int64(heightLuma) - int64(crop[2]+crop[3])*int64(subHeight)
	if width <= 0 || height <= 0 || width > 65535 || height > 65535 {
		return h264SPS{}, fmt.Errorf("invalid HEVC SPS dimensions %dx%d", width, height)
	}
	tier := "L"
	if tierFlag != 0 {
		tier = "H"
	}
	// ISO 14496-15 hev1 Main profile 兼容性位标准简写 6；level_idc 以十进制书写
	// （例如 level 3.1 的 level_idc=93 → L93，level 4.0 的 120 → L120）。
	return h264SPS{
		codec:  fmt.Sprintf("hev1.%d.6.%s%d.B0", profileIDC, tier, levelIDC),
		width:  int(width),
		height: int(height),
	}, nil
}
