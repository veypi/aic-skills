#include "native_input.h"

#include <ApplicationServices/ApplicationServices.h>
#include <CoreFoundation/CoreFoundation.h>
#include <CoreGraphics/CoreGraphics.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

// macOS virtual keycodes referenced by the key table.
#define K_LCTRL 0x3B
#define K_RCTRL 0x3E
#define K_LSHIFT 0x38
#define K_RSHIFT 0x3C
#define K_LOPT 0x3A
#define K_ROPT 0x3D
#define K_LCMD 0x37
#define K_RCMD 0x36
#define K_FN 0x3F

static uint8_t g_keysDown[128];
static int g_mouseMask = 0; // bit (1 << cgButton) for cgButton 0..2
static double g_lastClickTime = 0;
static int g_lastClickButton = -1;
static CGPoint g_lastClickPoint = {0, 0};
static CGPoint g_lastPoint = {0, 0};
static int g_hasLastPoint = 0;
static double g_wheelAccX = 0, g_wheelAccY = 0;
static int g_lastWheelPixel = 1;
static CGEventFlags g_classFlags[128];
static int g_classInit = 0;

typedef struct {
    const char *name;
    int keycode;
} KeyEntry;

// Browser event.code names plus common legacy names.
static const KeyEntry kKeyTable[] = {
    {"KeyA",0x00},{"KeyS",0x01},{"KeyD",0x02},{"KeyF",0x03},{"KeyH",0x04},
    {"KeyG",0x05},{"KeyZ",0x06},{"KeyX",0x07},{"KeyC",0x08},{"KeyV",0x09},
    {"IntlBackslash",0x0A},{"KeyB",0x0B},{"KeyQ",0x0C},{"KeyW",0x0D},{"KeyE",0x0E},
    {"KeyR",0x0F},{"KeyY",0x10},{"KeyT",0x11},{"Digit1",0x12},{"Digit2",0x13},
    {"Digit3",0x14},{"Digit4",0x15},{"Digit6",0x16},{"Digit5",0x17},{"Equal",0x18},
    {"Digit9",0x19},{"Digit7",0x1A},{"Minus",0x1B},{"Digit8",0x1C},{"Digit0",0x1D},
    {"BracketRight",0x1E},{"KeyO",0x1F},{"KeyU",0x20},{"BracketLeft",0x21},{"KeyI",0x22},
    {"KeyP",0x23},{"Enter",0x24},{"KeyL",0x25},{"KeyJ",0x26},{"Quote",0x27},
    {"KeyK",0x28},{"Semicolon",0x29},{"Backslash",0x2A},{"Comma",0x2B},{"Slash",0x2C},
    {"KeyN",0x2D},{"KeyM",0x2E},{"Period",0x2F},{"Tab",0x30},{"Space",0x31},
    {"Backquote",0x32},{"Backspace",0x33},{"Escape",0x35},{"MetaRight",0x36},
    {"MetaLeft",0x37},{"ShiftLeft",0x38},{"CapsLock",0x39},{"AltLeft",0x3A},
    {"ControlLeft",0x3B},{"ShiftRight",0x3C},{"AltRight",0x3D},{"ControlRight",0x3E},
    {"Fn",0x3F},{"F17",0x40},{"NumpadDecimal",0x41},{"NumpadMultiply",0x43},
    {"NumpadAdd",0x45},{"NumLock",0x47},{"AudioVolumeUp",0x48},{"AudioVolumeDown",0x49},
    {"AudioVolumeMute",0x4A},{"NumpadDivide",0x4B},{"NumpadEnter",0x4C},{"NumpadSubtract",0x4E},
    {"F18",0x4F},{"F19",0x50},{"NumpadEqual",0x51},{"Numpad0",0x52},{"Numpad1",0x53},
    {"Numpad2",0x54},{"Numpad3",0x55},{"Numpad4",0x56},{"Numpad5",0x57},{"Numpad6",0x58},
    {"Numpad7",0x59},{"F20",0x5A},{"Numpad8",0x5B},{"Numpad9",0x5C},{"IntlYen",0x5D},
    {"IntlRo",0x5E},{"NumpadComma",0x5F},{"F5",0x60},{"F6",0x61},{"F7",0x62},
    {"F3",0x63},{"F8",0x64},{"F9",0x65},{"F11",0x67},{"F13",0x69},
    {"F16",0x6A},{"F14",0x6B},{"F10",0x6D},{"ContextMenu",0x6E},{"F12",0x6F},
    {"F15",0x71},{"Insert",0x72},{"Help",0x72},{"Home",0x73},{"PageUp",0x74},
    {"Delete",0x75},{"F4",0x76},{"End",0x77},{"F2",0x78},{"PageDown",0x79},
    {"F1",0x7A},{"ArrowLeft",0x7B},{"ArrowRight",0x7C},{"ArrowDown",0x7D},{"ArrowUp",0x7E},
    {NULL, 0}
};

static int is_modifier_key(int kc) {
    return kc >= 0x36 && kc <= 0x3F;
}

static CGEventFlags modifier_key_flags(int kc) {
    switch (kc) {
        case K_LCTRL: return kCGEventFlagMaskControl | 0x00000001;
        case K_RCTRL: return kCGEventFlagMaskControl | 0x00002000;
        case K_LSHIFT: return kCGEventFlagMaskShift | 0x00000002;
        case K_RSHIFT: return kCGEventFlagMaskShift | 0x00000004;
        case K_LOPT: return kCGEventFlagMaskAlternate | 0x00000020;
        case K_ROPT: return kCGEventFlagMaskAlternate | 0x00000040;
        case K_LCMD: return kCGEventFlagMaskCommand | 0x00000008;
        case K_RCMD: return kCGEventFlagMaskCommand | 0x00000010;
        case K_FN: return kCGEventFlagMaskSecondaryFn;
        default: return 0;
    }
}

// mods bits: 1=shift, 2=ctrl, 4=option/alt, 8=cmd, 16=fn, 32=capslock.
static CGEventFlags compute_flags(uint64_t mods) {
    CGEventFlags f = 0;
    if (mods & 1) f |= kCGEventFlagMaskShift;
    if (mods & 2) f |= kCGEventFlagMaskControl;
    if (mods & 4) f |= kCGEventFlagMaskAlternate;
    if (mods & 8) f |= kCGEventFlagMaskCommand;
    if (mods & 16) f |= kCGEventFlagMaskSecondaryFn;
    if (mods & 32) f |= kCGEventFlagMaskAlphaShift;
    for (int kc = 0; kc < 128; kc++) {
        if (kc != 0x39 && g_keysDown[kc] && is_modifier_key(kc)) {
            f |= modifier_key_flags(kc);
        }
    }
    return f;
}

static void ensure_class_flags(void) {
    if (g_classInit) return;
    g_classInit = 1;
    CGEventSourceRef src = CGEventSourceCreate(kCGEventSourceStatePrivate);
    for (int kc = 0; kc < 128; kc++) {
        if (is_modifier_key(kc)) continue;
        CGEventRef ev = CGEventCreateKeyboardEvent(src, (CGKeyCode)kc, true);
        if (ev) {
            g_classFlags[kc] = CGEventGetFlags(ev) & (kCGEventFlagMaskNumericPad | kCGEventFlagMaskHelp);
            CFRelease(ev);
        }
    }
    if (src) CFRelease(src);
}

int cua_native_input_trusted(void) {
    return AXIsProcessTrusted() ? 1 : 0;
}

int cua_display_point(uint32_t display_id, int source_w, int source_h,
                      double x, double y, double *out_gx, double *out_gy) {
    CGDirectDisplayID did = display_id ? (CGDirectDisplayID)display_id : CGMainDisplayID();
    CGRect b = CGDisplayBounds(did);
    if (b.size.width <= 0 || b.size.height <= 0) return 0;
    if (source_w <= 0 || source_h <= 0) {
        CGDisplayModeRef mode = CGDisplayCopyDisplayMode(did);
        source_w = mode ? (int)CGDisplayModeGetPixelWidth(mode) : (int)b.size.width;
        source_h = mode ? (int)CGDisplayModeGetPixelHeight(mode) : (int)b.size.height;
        if (mode) CGDisplayModeRelease(mode);
    }
    if (source_w <= 0 || source_h <= 0) return 0;
    double px = (x / source_w) * b.size.width;
    double py = (y / source_h) * b.size.height;
    if (px < 0) px = 0;
    if (py < 0) py = 0;
    if (px > b.size.width - 1) px = b.size.width - 1;
    if (py > b.size.height - 1) py = b.size.height - 1;
    *out_gx = b.origin.x + px;
    *out_gy = b.origin.y + py;
    return 1;
}

static CGEventType mouse_type_for(int kind, int *cg_button) {
    int b = *cg_button;
    if (b < 0 || b > 2) b = 0;
    if (kind == 1) {
        return b == 0 ? kCGEventLeftMouseDown : (b == 1 ? kCGEventRightMouseDown : kCGEventOtherMouseDown);
    }
    if (kind == 2) {
        return b == 0 ? kCGEventLeftMouseUp : (b == 1 ? kCGEventRightMouseUp : kCGEventOtherMouseUp);
    }
    // move: pick drag type from currently held buttons.
    int held = g_mouseMask;
    int hb = -1;
    if (held & 1) hb = 0;
    else if (held & 2) hb = 1;
    else if (held & 4) hb = 2;
    if (hb < 0) {
        *cg_button = 0;
        return kCGEventMouseMoved;
    }
    *cg_button = hb;
    return hb == 0 ? kCGEventLeftMouseDragged : (hb == 1 ? kCGEventRightMouseDragged : kCGEventOtherMouseDragged);
}

static void post_mouse_at(int kind, CGPoint pt, int button, int click_count, uint64_t mods) {
    int b = button;
    int cb = b;
    CGEventType type = mouse_type_for(kind, &cb);
    CGEventRef ev = CGEventCreateMouseEvent(NULL, type, pt, (CGMouseButton)cb);
    if (!ev) return;
    if (cb >= 2 || b >= 2) CGEventSetIntegerValueField(ev, kCGMouseEventButtonNumber, 2);
    if (kind == 1 || kind == 2) {
        int cc = click_count > 0 ? click_count : 1;
        CGEventSetIntegerValueField(ev, kCGMouseEventClickState, cc);
    }
    if (kind == 0 && g_hasLastPoint) {
        CGEventSetIntegerValueField(ev, kCGMouseEventDeltaX, (int64_t)llround(pt.x - g_lastPoint.x));
        CGEventSetIntegerValueField(ev, kCGMouseEventDeltaY, (int64_t)llround(pt.y - g_lastPoint.y));
    }
    CGEventSetFlags(ev, compute_flags(mods));
    CGEventPost(kCGHIDEventTap, ev);
    CFRelease(ev);
    g_lastPoint = pt;
    g_hasLastPoint = 1;
}

void cua_mouse(int kind, double gx, double gy, int button, int click_count, uint64_t mods) {
    CGPoint pt = CGPointMake(gx, gy);
    int b = (button >= 0 && button <= 2) ? button : 0;
    if (kind == 1) {
        double now = CFAbsoluteTimeGetCurrent();
        static int s_seqCount = 1;
        int cc = click_count;
        if (click_count > 0) {
            s_seqCount = cc;
        } else {
            if (b == g_lastClickButton && (now - g_lastClickTime) < 0.48 &&
                hypot(gx - g_lastClickPoint.x, gy - g_lastClickPoint.y) < 5.0) {
                s_seqCount = s_seqCount + 1;
            } else {
                s_seqCount = 1;
            }
            cc = s_seqCount;
        }
        g_lastClickButton = b;
        g_lastClickTime = now;
        g_lastClickPoint = pt;
        g_mouseMask |= (1 << b);
        post_mouse_at(1, pt, b, cc, mods);
        return;
    }
    if (kind == 2) {
        g_mouseMask &= ~(1 << b);
        post_mouse_at(2, pt, b, click_count > 0 ? click_count : 1, mods);
        return;
    }
    post_mouse_at(0, pt, b, 0, mods);
}

static int32_t step_wheel(double *acc, double delta) {
    if (!isfinite(delta) || delta == 0) return 0;
    const double eps = 1e-5;
    if ((*acc > 0 && delta < 0) || (*acc < 0 && delta > 0)) *acc = 0;
    double v = *acc + delta;
    if (v > 2147483647.0) v = 2147483647.0;
    if (v < -2147483648.0) v = -2147483648.0;
    double whole = trunc(v + (v >= 0 ? eps : -eps));
    int32_t step = (int32_t)whole;
    if (step != 0) {
        *acc -= (double)step;
        if (fabs(*acc) < eps) *acc = 0;
    }
    return step;
}

void cua_scroll(double dx, double dy, int is_pixel, uint64_t mods) {
    if (g_lastWheelPixel != is_pixel) {
        g_wheelAccX = 0;
        g_wheelAccY = 0;
        g_lastWheelPixel = is_pixel;
    }
    int32_t w1 = step_wheel(&g_wheelAccY, -dy);
    int32_t w2 = step_wheel(&g_wheelAccX, -dx);
    if (w1 == 0 && w2 == 0) return;
    CGEventRef ev = CGEventCreateScrollWheelEvent(NULL,
        is_pixel ? kCGScrollEventUnitPixel : kCGScrollEventUnitLine, 2, w1, w2);
    if (!ev) return;
    if (g_hasLastPoint) CGEventSetLocation(ev, g_lastPoint);
    CGEventSetFlags(ev, compute_flags(mods));
    CGEventPost(kCGHIDEventTap, ev);
    CFRelease(ev);
}

static int ascii_keycode(char c) {
    if (c >= 'a' && c <= 'z') {
        static const int map[26] = {0,11,8,2,14,3,5,4,34,38,40,37,46,45,31,35,12,15,1,17,32,9,13,7,16,6};
        return map[c - 'a'];
    }
    if (c >= 'A' && c <= 'Z') return ascii_keycode((char)(c - 'A' + 'a'));
    if (c >= '1' && c <= '9') return 0x12 + (c - '1');
    switch (c) {
        case '0': return 0x1D;
        case '-': return 0x1B;
        case '=': return 0x18;
        case '[': return 0x21;
        case ']': return 0x1E;
        case '\\': return 0x2A;
        case ';': return 0x29;
        case '\'': return 0x27;
        case ',': return 0x2B;
        case '.': return 0x2F;
        case '/': return 0x2C;
        case '`': return 0x32;
        case ' ': return 0x31;
        case '\n': case '\r': return 0x24;
        case '\t': return 0x30;
        default: return -1;
    }
}

int cua_keycode_for(const char *code, const char *key) {
    if (code && code[0]) {
        for (int i = 0; kKeyTable[i].name; i++) {
            if (strcmp(code, kKeyTable[i].name) == 0) return kKeyTable[i].keycode;
        }
        // Numpad codes like Numpad0..Numpad9 handled by table above.
    }
    if (!key || !key[0]) return -1;
    char lower[64];
    size_t n = strlen(key);
    if (n < sizeof(lower)) {
        for (size_t i = 0; i <= n; i++) {
            char ch = key[i];
            if (ch >= 'A' && ch <= 'Z') ch = (char)(ch - 'A' + 'a');
            lower[i] = ch;
        }
        struct { const char *name; int kc; } named[] = {
            {"return",0x24},{"enter",0x24},{"esc",0x35},{"escape",0x35},
            {"backspace",0x33},{"del",0x75},{"delete",0x75},{"forward_delete",0x75},
            {"tab",0x30},{"space",0x31},{"spacebar",0x31},{"up",0x7E},{"arrowup",0x7E},
            {"down",0x7D},{"arrowdown",0x7D},{"left",0x7B},{"arrowleft",0x7B},
            {"right",0x7C},{"arrowright",0x7C},{"home",0x73},{"end",0x77},
            {"pageup",0x74},{"page_up",0x74},{"pagedown",0x79},{"page_down",0x79},
            {"cmd",0x37},{"command",0x37},{"meta",0x37},{"ctrl",0x3B},{"control",0x3B},
            {"alt",0x3A},{"option",0x3A},{"shift",0x38},{"capslock",0x39},{"fn",0x3F},
            {NULL,0}
        };
        for (int i = 0; named[i].name; i++) {
            if (strcmp(lower, named[i].name) == 0) return named[i].kc;
        }
        if (lower[0] == 'f' && lower[1] >= '1' && lower[1] <= '9' && (lower[2] == 0 || (lower[2] == '0' && lower[1] <= '2'))) {
            int fn = atoi(lower + 1);
            if (fn >= 1 && fn <= 20) {
                static const int fmap[20] = {0x7A,0x78,0x63,0x76,0x60,0x61,0x62,0x64,0x65,0x6D,0x67,0x6F,0x69,0x6B,0x71,0x6A,0x40,0x4F,0x50,0x5A};
                return fmap[fn - 1];
            }
        }
        if (n == 1) {
            int kc = ascii_keycode(key[0]);
            if (kc >= 0) return kc;
        }
    }
    // Single character passed in key (any encoding): map known ASCII above.
    return -1;
}

void cua_key(int keycode, int down, int autorepeat, uint64_t mods) {
    if (keycode < 0 || keycode >= 128) return;
    ensure_class_flags();
    int kc = keycode;
    if (kc != 0x39) g_keysDown[kc] = down ? 1 : 0;
    CGEventSourceRef src = CGEventSourceCreate(kCGEventSourceStatePrivate);
    CGEventRef ev = CGEventCreateKeyboardEvent(src, (CGKeyCode)kc, down ? true : false);
    if (src) CFRelease(src);
    if (!ev) return;
    CGEventFlags f = compute_flags(mods);
    if (is_modifier_key(kc)) {
        CGEventSetType(ev, kCGEventFlagsChanged);
        if (!down) f = compute_flags(mods); // already excludes released key
    } else {
        f |= g_classFlags[kc];
    }
    CGEventSetFlags(ev, f);
    if (autorepeat) CGEventSetIntegerValueField(ev, kCGKeyboardEventAutorepeat, 1);
    CGEventPost(kCGHIDEventTap, ev);
    CFRelease(ev);
}

// US-layout ASCII text stroke (used for paste / ASCII text strings).
static void post_ascii_stroke(char ch) {
    int shifted = 0;
    int kc = -1;
    if (ch >= 'a' && ch <= 'z') kc = ascii_keycode(ch);
    else if (ch >= 'A' && ch <= 'Z') { kc = ascii_keycode(ch); shifted = 1; }
    else {
        static const char *unshifted = "1234567890-=[]\\;',./`";
        static const char *shiftedCh = "!@#$%^&*()_+{}|:\"<>?~";
        const char *hit = strchr(shiftedCh, ch);
        if (hit) {
            kc = ascii_keycode(unshifted[hit - shiftedCh]);
            shifted = 1;
        } else {
            kc = ascii_keycode(ch);
        }
    }
    if (kc < 0) return;
    uint64_t m = shifted ? 1 : 0;
    for (int down = 1; down >= 0; down--) {
        CGEventRef ev = CGEventCreateKeyboardEvent(NULL, (CGKeyCode)kc, down ? true : false);
        if (!ev) continue;
        CGEventSetFlags(ev, compute_flags(m));
        CGEventPost(kCGHIDEventTap, ev);
        CFRelease(ev);
    }
}

void cua_text(const char *utf8) {
    if (!utf8 || !utf8[0]) return;
    CFStringRef str = CFStringCreateWithCString(kCFAllocatorDefault, utf8, kCFStringEncodingUTF8);
    if (!str) return;
    CFIndex len = CFStringGetLength(str);
    if (len > 0) {
        UniChar *buf = (UniChar *)malloc(sizeof(UniChar) * (size_t)len);
        if (buf) {
            CFStringGetCharacters(str, CFRangeMake(0, len), buf);
            for (CFIndex i = 0; i < len; i++) {
                UniChar u = buf[i];
                // ASCII fast path via US layout stroke.
                if (u < 0x80) {
                    post_ascii_stroke((char)u);
                    continue;
                }
                // Surrogate pair -> single keyboard event pair with 2 UTF16 units.
                int count = 1;
                if (u >= 0xD800 && u <= 0xDBFF && i + 1 < len && buf[i + 1] >= 0xDC00 && buf[i + 1] <= 0xDFFF) {
                    count = 2;
                    i++;
                }
                for (int down = 1; down >= 0; down--) {
                    CGEventRef ev = CGEventCreateKeyboardEvent(NULL, (CGKeyCode)0, down ? true : false);
                    if (!ev) continue;
                    CGEventKeyboardSetUnicodeString(ev, count, count == 2 ? (const UniChar[]){u, buf[i]} : &u);
                    CGEventSetFlags(ev, compute_flags(0));
                    CGEventPost(kCGHIDEventTap, ev);
                    CFRelease(ev);
                }
            }
            free(buf);
        }
    }
    CFRelease(str);
}

void cua_release_all(void) {
    ensure_class_flags();
    for (int kc = 0; kc < 128; kc++) {
        if (!g_keysDown[kc]) continue;
        g_keysDown[kc] = 0;
        CGEventRef ev = CGEventCreateKeyboardEvent(NULL, (CGKeyCode)kc, false);
        if (!ev) continue;
        if (is_modifier_key(kc)) CGEventSetType(ev, kCGEventFlagsChanged);
        else CGEventSetFlags(ev, compute_flags(0) | g_classFlags[kc]);
        if (is_modifier_key(kc)) CGEventSetFlags(ev, compute_flags(0));
        CGEventPost(kCGHIDEventTap, ev);
        CFRelease(ev);
    }
    CGPoint pt = g_lastPoint;
    for (int b = 0; b <= 2; b++) {
        if (g_mouseMask & (1 << b)) {
            post_mouse_at(2, pt, b, 1, 0);
        }
    }
    g_mouseMask = 0;
}
