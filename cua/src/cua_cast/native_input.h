#ifndef CUA_NATIVE_INPUT_H
#define CUA_NATIVE_INPUT_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Direct CoreGraphics HID event injection (TailRemote-style, no AX tree, no MCP hop).
// All entry points are non-variadic and synchronous; caller serializes with a mutex.

int cua_native_input_trusted(void);

// Convert frame/source pixel coords to global display points for a display.
// display_id == 0 means CGMainDisplayID(). Returns 1 on success, 0 if display missing.
int cua_display_point(uint32_t display_id, int source_w, int source_h,
                      double x, double y, double *out_gx, double *out_gy);

// kind: 0=move (posts Dragged type if a button is held), 1=down, 2=up.
// button: 0=left, 1=right, 2=middle/other. click_count: 0 = auto click-count, >0 explicit.
void cua_mouse(int kind, double gx, double gy, int button, int click_count, uint64_t mods);

// Pixel or line two-axis scroll; dx/dy in browser wheel sign (positive dy = scroll down).
void cua_scroll(double dx, double dy, int is_pixel, uint64_t mods);

int cua_keycode_for(const char *code, const char *key);
void cua_key(int keycode, int down, int autorepeat, uint64_t mods);
void cua_text(const char *utf8);
void cua_release_all(void);

#ifdef __cplusplus
}
#endif
#endif
