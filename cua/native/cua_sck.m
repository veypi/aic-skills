// cua_sck —— ScreenCaptureKit + VideoToolbox 低延迟桌面采集与 H.264/HEVC 硬编助手。
//
// 仅源码入库；Desktop 构建链通过 `xcrun clang` 编译为 bin/cua_sck 随包分发。
// 输出协议见 cua_cast/native.go：stdout 为 [u8 type][u32 len BE][payload] 记录，
// 首帧前先发 type=3 DISPLAYS（启动时的物理显示器快照，避免运行期另起进程查屏掐断 SCStream）
// 与 type=1 CONFIG（精确 SPS codec 与编码尺寸），随后是 type=2 FRAME。
// 关键帧 Annex B 自带 VPS/SPS/PPS（HEVC）或 SPS/PPS（H.264）。
// stdin 接受换行 JSON 命令：{"cmd":"keyframe"}、{"cmd":"stop"}（EOF 同样停止）。

#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <CoreMedia/CoreMedia.h>
#import <VideoToolbox/VideoToolbox.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <AppKit/AppKit.h>

#include <mach/mach_time.h>
#include <unistd.h>

static NSLock *gWriteLock;
static dispatch_queue_t gEncodeQueue;

static int64_t monotonicMS(void) {
    static mach_timebase_info_data_t info = {0, 0};
    if (info.denom == 0) mach_timebase_info(&info);
    uint64_t ticks = mach_absolute_time();
    return (int64_t)((ticks * info.numer / info.denom) / 1000000ULL);
}

static void writeAllStdout(const uint8_t *buf, size_t len) {
    while (len > 0) {
        ssize_t n = write(STDOUT_FILENO, buf, len);
        if (n < 0) {
            if (errno == EINTR) continue;
            _exit(1);
        }
        if (n == 0) _exit(1);
        buf += (size_t)n;
        len -= (size_t)n;
    }
}

static void emitRecord(uint8_t type, NSData *payload) {
    size_t size = payload.length;
    if (size > 32U * 1024U * 1024U) return;
    NSMutableData *packet = [NSMutableData dataWithLength:5 + size];
    uint8_t *p = (uint8_t *)packet.mutableBytes;
    p[0] = type;
    p[1] = (uint8_t)((size >> 24) & 0xff);
    p[2] = (uint8_t)((size >> 16) & 0xff);
    p[3] = (uint8_t)((size >> 8) & 0xff);
    p[4] = (uint8_t)(size & 0xff);
    if (size > 0) memcpy(p + 5, payload.bytes, size);
    [gWriteLock lock];
    writeAllStdout(p, packet.length);
    [gWriteLock unlock];
}

static NSArray<NSDictionary *> *buildDisplayList(SCShareableContent *content) {
    NSMutableArray<NSDictionary *> *out = [NSMutableArray array];
    CGDirectDisplayID mainID = CGMainDisplayID();
    NSMutableDictionary<NSNumber *, NSString *> *names = [NSMutableDictionary dictionary];
    for (NSScreen *screen in [NSScreen screens]) {
        NSNumber *screenNum = screen.deviceDescription[@"NSScreenNumber"];
        if (screenNum && screen.localizedName.length) names[screenNum] = screen.localizedName;
    }
    NSInteger index = 0;
    for (SCDisplay *display in content.displays) {
        CGDirectDisplayID did = display.displayID;
        CGDisplayModeRef mode = CGDisplayCopyDisplayMode(did);
        size_t pw = mode ? (size_t)CGDisplayModeGetPixelWidth(mode) : (size_t)display.width;
        size_t ph = mode ? (size_t)CGDisplayModeGetPixelHeight(mode) : (size_t)display.height;
        if (mode) CGDisplayModeRelease(mode);
        NSString *name = names[@(did)] ?: [NSString stringWithFormat:@"Display %u", did];
        [out addObject:@{
            @"display_id": [NSString stringWithFormat:@"%u", did],
            @"name": name,
            @"width": @(pw),
            @"height": @(ph),
            @"logical_width": @(display.width),
            @"logical_height": @(display.height),
            @"index": @(index++),
            @"primary": [NSNumber numberWithBool:(did == mainID)],
        }];
    }
    return out;
}

static NSString *h264CodecString(CMFormatDescriptionRef format) {
    const uint8_t *ptr = NULL;
    size_t sz = 0;
    if (CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, 0, &ptr, &sz, NULL, NULL) == noErr && sz >= 4 && ptr) {
        return [NSString stringWithFormat:@"avc1.%02X%02X%02X", ptr[1], ptr[2], ptr[3]];
    }
    return @"avc1.640028";
}

static NSString *hevcCodecString(CMFormatDescriptionRef format) {
    size_t count = 0;
    CMVideoFormatDescriptionGetHEVCParameterSetAtIndex(format, 0, NULL, NULL, &count, NULL);
    for (size_t i = 0; i < count && i < 8; i++) {
        const uint8_t *ptr = NULL;
        size_t sz = 0;
        if (CMVideoFormatDescriptionGetHEVCParameterSetAtIndex(format, i, &ptr, &sz, NULL, NULL) != noErr || !ptr || sz < 16) continue;
        if (((ptr[0] >> 1) & 0x3f) != 33) continue;
        // 去除 emulation prevention（00 00 03 → 00 00）后定位 PTL profile / level。
        uint8_t clean[64];
        size_t n = 0;
        for (size_t k = 2; k < sz && n < sizeof(clean); k++) {
            if (k >= 4 && ptr[k] == 3 && ptr[k - 1] == 0 && ptr[k - 2] == 0) continue;
            clean[n++] = ptr[k];
        }
        // clean[0] = sps_video_parameter_set_id/max_sub_layers 等字节；PTL 从 clean[1] 开始。
        if (n > 12) {
            int profileIDC = clean[1] & 0x1f;
            int tier = (clean[1] >> 5) & 1;
            int levelIDC = clean[12]; // PTL 第 12 字节（profile 1 + compat 4 + constraint 6 之后）
            return [NSString stringWithFormat:@"hev1.%d.6.%s%d.B0", profileIDC, tier ? "H" : "L", levelIDC];
        }
    }
    return @"hev1.1.6.L120.B0";
}

@interface SCKCapturer : NSObject <SCStreamOutput, SCStreamDelegate>
@property(nonatomic, strong) SCStream *stream;
@property(nonatomic, assign) VTCompressionSessionRef session;
@property(nonatomic, assign) BOOL hevc;
@property(nonatomic, assign) int fps;
@property(nonatomic, assign) int maxDim;
@property(nonatomic, assign) int bitrateBPS;
@property(nonatomic, assign) int width;
@property(nonatomic, assign) int height;
@property(nonatomic, assign) int sourceWidth;
@property(nonatomic, assign) int sourceHeight;
@property(nonatomic, assign) int64_t startMS;
@property(nonatomic, assign) CVPixelBufferRef lastPixelBuffer;
@property(nonatomic, assign) int64_t lastIdleMS;
@property(nonatomic, assign) int64_t lastPtsMS;
@property(nonatomic, assign) BOOL forceKeyframe;
@property(nonatomic, copy) NSString *lastCodec;
@property(nonatomic, copy) NSString *displayIDArg;
@property(nonatomic, assign) NSInteger displayIndex;
@end

static void handleEncodedSample(SCKCapturer *self, CMSampleBufferRef sampleBuffer, OSStatus status, VTEncodeInfoFlags infoFlags) {
    if (status != noErr || sampleBuffer == NULL || !CMSampleBufferDataIsReady(sampleBuffer)) return;
    if ((infoFlags & kVTEncodeInfo_FrameDropped) != 0) return;
    CMFormatDescriptionRef format = CMSampleBufferGetFormatDescription(sampleBuffer);
    if (!format) return;
    CMVideoDimensions dims = CMVideoFormatDescriptionGetDimensions(format);

    NSMutableData *au = [NSMutableData data];
    CFArrayRef attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, false);
    BOOL keyframe = true;
    if (attachments && CFArrayGetCount(attachments) > 0) {
        CFDictionaryRef dict = (CFDictionaryRef)CFArrayGetValueAtIndex(attachments, 0);
        CFBooleanRef notSync = (CFBooleanRef)CFDictionaryGetValue(dict, kCMSampleAttachmentKey_NotSync);
        if (notSync) keyframe = !CFBooleanGetValue(notSync);
    }
    int nalHeaderLen = 4;
    if (keyframe) {
        for (size_t i = 0; ; i++) {
            const uint8_t *ptr = NULL;
            size_t sz = 0;
            size_t count = 0;
            OSStatus psErr = self.hevc
                ? CMVideoFormatDescriptionGetHEVCParameterSetAtIndex(format, i, &ptr, &sz, &count, &nalHeaderLen)
                : CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, i, &ptr, &sz, &count, &nalHeaderLen);
            if (psErr != noErr || i >= count) break;
            const uint8_t startCode[4] = {0, 0, 0, 1};
            [au appendBytes:startCode length:4];
            [au appendBytes:ptr length:sz];
        }
    }

    CMBlockBufferRef block = CMSampleBufferGetDataBuffer(sampleBuffer);
    if (!block) return;
    size_t total = CMBlockBufferGetDataLength(block);
    uint8_t *raw = (uint8_t *)malloc(total);
    if (!raw) return;
    if (CMBlockBufferCopyDataBytes(block, 0, total, raw) != kCMBlockBufferNoErr) {
        free(raw);
        return;
    }
    size_t offset = 0;
    int lenBytes = nalHeaderLen > 0 && nalHeaderLen <= 4 ? nalHeaderLen : 4;
    while (offset + (size_t)lenBytes <= total) {
        uint32_t nalLen = 0;
        for (int k = 0; k < lenBytes; k++) nalLen = (nalLen << 8) | raw[offset + (int)k];
        offset += (size_t)lenBytes;
        if (nalLen == 0 || offset + nalLen > total) break;
        const uint8_t startCode[4] = {0, 0, 0, 1};
        [au appendBytes:startCode length:4];
        [au appendBytes:raw + offset length:nalLen];
        offset += nalLen;
    }
    free(raw);
    if (au.length == 0) return;

    NSString *codec = self.hevc ? hevcCodecString(format) : h264CodecString(format);
    if (!self.lastCodec || ![self.lastCodec isEqualToString:codec] || self.width != dims.width || self.height != dims.height) {
        self.lastCodec = codec;
        self.width = dims.width;
        self.height = dims.height;
        NSDictionary *body = @{
            @"codec": codec,
            @"width": @(dims.width),
            @"height": @(dims.height),
            @"source_width": @(self.sourceWidth > 0 ? self.sourceWidth : dims.width),
            @"source_height": @(self.sourceHeight > 0 ? self.sourceHeight : dims.height),
            @"fps": @(self.fps),
        };
        NSData *json = [NSJSONSerialization dataWithJSONObject:body options:0 error:nil];
        if (json) emitRecord(1, json);
    }

    int64_t nowMS = monotonicMS() - self.startMS;
    int64_t pts = nowMS;
    if (self.lastPtsMS > 0 && pts <= self.lastPtsMS) pts = self.lastPtsMS + 1;
    if (pts > 0xffffffffLL) pts = 0xffffffffLL;
    self.lastPtsMS = pts;
    self.lastIdleMS = monotonicMS();

    uint8_t fh[9];
    fh[0] = keyframe ? 1 : 0;
    fh[1] = (uint8_t)((dims.width >> 8) & 0xff);
    fh[2] = (uint8_t)(dims.width & 0xff);
    fh[3] = (uint8_t)((dims.height >> 8) & 0xff);
    fh[4] = (uint8_t)(dims.height & 0xff);
    fh[5] = (uint8_t)((pts >> 24) & 0xff);
    fh[6] = (uint8_t)((pts >> 16) & 0xff);
    fh[7] = (uint8_t)((pts >> 8) & 0xff);
    fh[8] = (uint8_t)(pts & 0xff);
    NSMutableData *frameData = [NSMutableData dataWithBytes:fh length:9];
    [frameData appendData:au];
    emitRecord(2, frameData);
}

static void VTOutputCallback(
    void *refCon, void *frameRefCon, OSStatus status, VTEncodeInfoFlags infoFlags, CMSampleBufferRef sampleBuffer) {
    (void)frameRefCon;
    if (!sampleBuffer) return;
    CFRetain(sampleBuffer);
    SCKCapturer *self = (__bridge SCKCapturer *)refCon;
    dispatch_async(gEncodeQueue, ^{
        handleEncodedSample(self, sampleBuffer, status, infoFlags);
        CFRelease(sampleBuffer);
    });
}

@implementation SCKCapturer

- (BOOL)setupEncoderForWidth:(int)w height:(int)h {
    self.width = 0;
    self.height = 0;
    self.lastCodec = nil;
    if (self.session) {
        VTCompressionSessionInvalidate(self.session);
        CFRelease(self.session);
        self.session = NULL;
    }
    VTCompressionSessionRef session = NULL;
    OSStatus status = VTCompressionSessionCreate(
        kCFAllocatorDefault, w, h,
        self.hevc ? kCMVideoCodecType_HEVC : kCMVideoCodecType_H264,
        NULL, NULL, NULL, VTOutputCallback, (__bridge void *)self, &session);
    self.session = session;
    if (status != noErr || !self.session) {
        fprintf(stderr, "VTCompressionSessionCreate failed: %d\n", status);
        return NO;
    }
    VTSessionSetProperty(self.session, kVTCompressionPropertyKey_RealTime, kCFBooleanTrue);
    VTSessionSetProperty(self.session, kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse);
    VTSessionSetProperty(self.session, kVTCompressionPropertyKey_ProfileLevel,
        self.hevc ? kVTProfileLevel_HEVC_Main_AutoLevel : kVTProfileLevel_H264_High_AutoLevel);
    VTSessionSetProperty(self.session, kVTCompressionPropertyKey_MaxKeyFrameInterval, (__bridge CFNumberRef)@(self.fps));
    VTSessionSetProperty(self.session, kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, (__bridge CFNumberRef)@2.0);
    VTSessionSetProperty(self.session, kVTCompressionPropertyKey_AverageBitRate, (__bridge CFNumberRef)@(self.bitrateBPS));
    VTCompressionSessionPrepareToEncodeFrames(self.session);
    return YES;
}

- (void)encodePixelBuffer:(CVPixelBufferRef)pixelBuffer {
    if (!pixelBuffer || !self.session) return;
    int64_t relMS = monotonicMS() - self.startMS;
    if (self.lastPtsMS > 0 && relMS <= self.lastPtsMS) relMS = self.lastPtsMS + 1;
    CMTime presentationTime = CMTimeMake(relMS, 1000);
    NSDictionary *props = self.forceKeyframe
        ? @{ (__bridge NSString *)kVTEncodeFrameOptionKey_ForceKeyFrame : @YES }
        : nil;
    self.forceKeyframe = NO;
    VTCompressionSessionEncodeFrame(self.session, pixelBuffer, presentationTime, kCMTimeInvalid,
        (__bridge CFDictionaryRef)props, NULL, NULL);
}

- (void)startAsync {
    self.startMS = monotonicMS();
    __weak SCKCapturer *weakSelf = self;
    [SCShareableContent getShareableContentWithCompletionHandler:^(SCShareableContent *content, NSError *error) {
        dispatch_async(dispatch_get_main_queue(), ^{
            SCKCapturer *strongSelf = weakSelf;
            if (!strongSelf) return;
            if (!content) {
                fprintf(stderr, "SCShareableContent failed: %s\n",
                    error ? [[error localizedDescription] UTF8String] : "unknown error (grant Screen Recording permission)");
                _exit(3);
            }
            SCDisplay *chosen = nil;
            CGDirectDisplayID mainID = CGMainDisplayID();
            for (SCDisplay *d in content.displays) {
                if (strongSelf.displayIDArg.length && ![strongSelf.displayIDArg isEqualToString:@"primary"]) {
                    if ([[NSString stringWithFormat:@"%u", d.displayID] isEqualToString:strongSelf.displayIDArg]) {
                        chosen = d;
                        break;
                    }
                } else if (d.displayID == mainID) {
                    chosen = d;
                    break;
                }
            }
            if (!chosen && strongSelf.displayIDArg.length == 0 && strongSelf.displayIndex >= 0 && (NSUInteger)strongSelf.displayIndex < content.displays.count) {
                chosen = content.displays[(NSUInteger)strongSelf.displayIndex];
            }
            if (!chosen && content.displays.count) chosen = content.displays[0];
            if (!chosen) {
                fprintf(stderr, "no capturable display found\n");
                _exit(3);
            }

            CGDirectDisplayID did = chosen.displayID;
            CGDisplayModeRef mode = CGDisplayCopyDisplayMode(did);
            int srcW = mode ? (int)CGDisplayModeGetPixelWidth(mode) : 0;
            int srcH = mode ? (int)CGDisplayModeGetPixelHeight(mode) : 0;
            if (mode) CGDisplayModeRelease(mode);
            if (srcW <= 0 || srcH <= 0) {
                srcW = chosen.width;
                srcH = chosen.height;
            }
            // 在 SCStream 启动前顺手输出显示器快照（type=3），运行期不再调用 getShareableContent。
            NSArray *displaySnapshot = buildDisplayList(content);
            NSData *displayJson = [NSJSONSerialization dataWithJSONObject:displaySnapshot options:0 error:nil];
            if (displayJson) emitRecord(3, displayJson);

            strongSelf.sourceWidth = srcW;
            strongSelf.sourceHeight = srcH;
            int maxDim = strongSelf.maxDim > 0 ? strongSelf.maxDim : 1920;
            double scale = MIN(1.0, (double)maxDim / (double)MAX(srcW, srcH));
            int w = ((int)(srcW * scale)) & ~1;
            int h = ((int)(srcH * scale)) & ~1;
            if (w < 2) w = 2;
            if (h < 2) h = 2;

            if (![strongSelf setupEncoderForWidth:w height:h]) _exit(4);

            SCStreamConfiguration *config = [[SCStreamConfiguration alloc] init];
            config.width = w;
            config.height = h;
            config.minimumFrameInterval = CMTimeMake(1, strongSelf.fps > 0 ? strongSelf.fps : 30);
            config.showsCursor = YES;
            config.pixelFormat = kCVPixelFormatType_32BGRA;
            config.queueDepth = 4;

            SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:chosen excludingWindows:@[]];
            NSError *addErr = nil;
            strongSelf.stream = [[SCStream alloc] initWithFilter:filter configuration:config delegate:strongSelf];
            [strongSelf.stream addStreamOutput:strongSelf type:SCStreamOutputTypeScreen sampleHandlerQueue:gEncodeQueue error:&addErr];
            [strongSelf.stream startCaptureWithCompletionHandler:^(NSError *startErr) {
                if (startErr) {
                    fprintf(stderr, "SCStream startCapture failed: %s\n", [[startErr localizedDescription] UTF8String]);
                    _exit(5);
                }
            }];
        });
    }];
}

- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)sampleBuffer ofType:(SCStreamOutputType)type {
    (void)stream;
    if (type != SCStreamOutputTypeScreen || !sampleBuffer || !CMSampleBufferIsValid(sampleBuffer)) return;
    CFArrayRef attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, false);
    if (!attachments || CFArrayGetCount(attachments) == 0) return;
    CFDictionaryRef dict = (CFDictionaryRef)CFArrayGetValueAtIndex(attachments, 0);
    CFNumberRef statusNum = (CFNumberRef)CFDictionaryGetValue(dict, (__bridge const void *)SCStreamFrameInfoStatus);
    NSInteger statusValue = 0;
    if (statusNum) CFNumberGetValue(statusNum, kCFNumberNSIntegerType, &statusValue);
    SCFrameStatus frameStatus = (SCFrameStatus)statusValue;

    if (frameStatus == SCFrameStatusComplete || frameStatus == SCFrameStatusStarted) {
        CVPixelBufferRef pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer);
        if (!pixelBuffer) return;
        if (self.lastPixelBuffer) CFRelease(self.lastPixelBuffer);
        self.lastPixelBuffer = (CVPixelBufferRef)CFRetain(pixelBuffer);
        [self encodePixelBuffer:pixelBuffer];
        return;
    }
    if (frameStatus == SCFrameStatusIdle) {
        int64_t now = monotonicMS();
        if (self.forceKeyframe && self.lastPixelBuffer) {
            [self encodePixelBuffer:self.lastPixelBuffer];
        } else if (self.lastPixelBuffer && now - self.lastIdleMS >= 500) {
            [self encodePixelBuffer:self.lastPixelBuffer];
        }
    }
}

- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
    (void)stream;
    fprintf(stderr, "SCStream stopped: %s (domain=%s code=%ld)\n",
        [[error localizedDescription] UTF8String], [[error domain] UTF8String], (long)[error code]);
    _exit(6);
}

- (void)requestKeyframeNow {
    self.forceKeyframe = YES;
    if (self.lastPixelBuffer) {
        [self encodePixelBuffer:self.lastPixelBuffer];
    }
}

- (void)stopCleanly {
    if (self.stream) {
        [self.stream stopCaptureWithCompletionHandler:nil];
    }
    if (self.session) {
        VTCompressionSessionCompleteFrames(self.session, kCMTimeInvalid);
        VTCompressionSessionInvalidate(self.session);
        CFRelease(self.session);
        self.session = NULL;
    }
    if (self.lastPixelBuffer) {
        CFRelease(self.lastPixelBuffer);
        self.lastPixelBuffer = NULL;
    }
}

@end

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        gWriteLock = [[NSLock alloc] init];
        gEncodeQueue = dispatch_queue_create("ai.ivec.cua_sck.encode", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INTERACTIVE, 0));
        NSString *displayID = @"primary";
        NSInteger displayIndex = 0;
        int fps = 30, maxDim = 1920, bitrateBPS = 4000000;
        NSString *codec = @"h264";

        for (int i = 1; i < argc; i++) {
            NSString *arg = [NSString stringWithUTF8String:argv[i]];
            if ([arg isEqualToString:@"--list-displays"]) {
                // 在后台线程等信号量，主线程跑 RunLoop，避免回调若在主队列执行时自锁。
                dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
                    __block SCShareableContent *content = nil;
                    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
                    [SCShareableContent getShareableContentWithCompletionHandler:^(SCShareableContent *result, NSError *err) {
                        (void)err;
                        content = result;
                        dispatch_semaphore_signal(sem);
                    }];
                    dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 8 * NSEC_PER_SEC));
                    if (!content) _exit(3);
                    NSArray *list = buildDisplayList(content);
                    NSData *data = [NSJSONSerialization dataWithJSONObject:list options:0 error:nil];
                    if (data) writeAllStdout(data.bytes, data.length);
                    _exit(0);
                });
                [[NSRunLoop mainRunLoop] run];
                return 0;
            }
            if (i + 1 >= argc) break;
            NSString *value = [NSString stringWithUTF8String:argv[++i]];
            if ([arg isEqualToString:@"--display-id"]) displayID = value;
            else if ([arg isEqualToString:@"--display-index"]) displayIndex = [value integerValue];
            else if ([arg isEqualToString:@"--fps"]) fps = MAX(1, [value intValue]);
            else if ([arg isEqualToString:@"--max-dim"]) maxDim = MAX(64, [value intValue]);
            else if ([arg isEqualToString:@"--bitrate-bps"]) bitrateBPS = MAX(10000, [value intValue]);
            else if ([arg isEqualToString:@"--codec"]) codec = value;
        }

        SCKCapturer *capturer = [[SCKCapturer alloc] init];
        capturer.fps = fps;
        capturer.maxDim = maxDim;
        capturer.bitrateBPS = bitrateBPS;
        capturer.hevc = [codec isEqualToString:@"hevc"];
        capturer.displayIDArg = displayID;
        capturer.displayIndex = displayIndex;
        [capturer startAsync];

        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            NSMutableData *pending = [NSMutableData data];
            uint8_t buf[1024];
            while (true) {
                ssize_t n = read(STDIN_FILENO, buf, sizeof(buf));
                if (n < 0) {
                    if (errno == EINTR) continue;
                    exit(0);
                }
                if (n == 0) {
                    dispatch_async(gEncodeQueue, ^{
                        [capturer stopCleanly];
                        _exit(0);
                    });
                    return;
                }
                [pending appendBytes:buf length:(NSUInteger)n];
                NSRange range;
                while ((range = [pending rangeOfData:[NSData dataWithBytes:"\n" length:1] options:0 range:NSMakeRange(0, pending.length)]).location != NSNotFound) {
                    NSData *line = [pending subdataWithRange:NSMakeRange(0, range.location)];
                    [pending replaceBytesInRange:NSMakeRange(0, range.location + 1) withBytes:NULL length:0];
                    NSDictionary *cmd = [NSJSONSerialization JSONObjectWithData:line options:0 error:nil];
                    NSString *name = [cmd isKindOfClass:[NSDictionary class]] ? cmd[@"cmd"] : nil;
                    if ([name isEqualToString:@"keyframe"]) {
                        dispatch_async(gEncodeQueue, ^{ [capturer requestKeyframeNow]; });
                    } else if ([name isEqualToString:@"stop"]) {
                        dispatch_async(gEncodeQueue, ^{
                            [capturer stopCleanly];
                            _exit(0);
                        });
                        return;
                    }
                }
            }
        });

        [[NSRunLoop mainRunLoop] run];
    }
    return 0;
}
