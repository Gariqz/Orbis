#import <AVFoundation/AVFoundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#import <Speech/Speech.h>

#include <math.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdint.h>
#include <string.h>

typedef void (*OrbisSpeechCallback)(void *ctx, int32_t kind, const char *text_utf8, float rms);

enum {
    ORBIS_SPEECH_KIND_PARTIAL = 0,
    ORBIS_SPEECH_KIND_FINAL = 1,
    ORBIS_SPEECH_KIND_RMS = 2,
    ORBIS_SPEECH_KIND_TASK_ENDED = 3,
    ORBIS_SPEECH_KIND_ERROR = 4,
};

@interface OrbisSpeechSession : NSObject {
    pthread_mutex_t _mu;
    pthread_cond_t _drainedCond;
    BOOL _stopped;
    int32_t _inFlight;
    uint64_t _generation;
    OrbisSpeechCallback _cb;
    void *_ctx;
    BOOL _enableAec;
    AVAudioEngine *_engine;
    SFSpeechRecognizer *_recognizer;
    SFSpeechAudioBufferRecognitionRequest *_request;
    SFSpeechRecognitionTask *_task;
    dispatch_queue_t _queue;
    dispatch_source_t _rotateTimer;
    CFAbsoluteTime _lastRmsTime;
    NSString *_localeId;
    BOOL _requireOnDevice;
}

- (instancetype)initWithCallback:(OrbisSpeechCallback)cb ctx:(void *)ctx enableAec:(BOOL)enableAec;
- (BOOL)startWithLocale:(NSString *)localeId requireOnDevice:(BOOL)requireOnDevice;
- (void)switchToLocale:(NSString *)localeId requireOnDevice:(BOOL)requireOnDevice;
- (void)stopAndWait;

@end

@implementation OrbisSpeechSession

- (instancetype)initWithCallback:(OrbisSpeechCallback)cb ctx:(void *)ctx enableAec:(BOOL)enableAec {
    self = [super init];
    if (self) {
        pthread_mutex_init(&_mu, NULL);
        pthread_cond_init(&_drainedCond, NULL);
        _stopped = NO;
        _inFlight = 0;
        _generation = 0;
        _cb = cb;
        _ctx = ctx;
        _enableAec = enableAec;
        _lastRmsTime = 0.0;
        _localeId = @"en-US";
        _requireOnDevice = YES;
        _queue = dispatch_queue_create("ai.orbis.macos-speech", DISPATCH_QUEUE_SERIAL);
    }
    return self;
}

- (void)dealloc {
    pthread_cond_destroy(&_drainedCond);
    pthread_mutex_destroy(&_mu);
}

- (void)invokeCallbackKind:(int32_t)kind text:(const char *)text rms:(float)rms {
    pthread_mutex_lock(&_mu);
    if (_stopped || !_cb) {
        pthread_mutex_unlock(&_mu);
        return;
    }
    _inFlight += 1;
    OrbisSpeechCallback cb = _cb;
    void *ctx = _ctx;
    pthread_mutex_unlock(&_mu);

    cb(ctx, kind, text ? text : "", rms);

    pthread_mutex_lock(&_mu);
    _inFlight -= 1;
    if (_inFlight == 0) {
        pthread_cond_broadcast(&_drainedCond);
    }
    pthread_mutex_unlock(&_mu);
}

- (void)scheduleRotateTimerForGeneration:(uint64_t)gen {
    dispatch_source_t timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, _queue);
    if (!timer) {
        return;
    }
    dispatch_time_t fireTime = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(50ULL * NSEC_PER_SEC));
    dispatch_source_set_timer(timer, fireTime, DISPATCH_TIME_FOREVER, (uint64_t)(1ULL * NSEC_PER_SEC));
    __weak OrbisSpeechSession *weakSelf = self;
    dispatch_source_set_event_handler(timer, ^{
        @autoreleasepool {
            @try {
                OrbisSpeechSession *strongSelf = weakSelf;
                if (!strongSelf) {
                    return;
                }
                [strongSelf rotateIfGenerationMatches:gen];
            } @catch (NSException *ex) {
                (void)ex;
            }
        }
    });
    _rotateTimer = timer;
    dispatch_resume(timer);
}

- (void)rotateIfGenerationMatches:(uint64_t)gen {
    pthread_mutex_lock(&_mu);
    if (_stopped || _generation != gen) {
        pthread_mutex_unlock(&_mu);
        return;
    }
    NSString *localeId = _localeId ?: @"en-US";
    BOOL requireOnDevice = _requireOnDevice;
    pthread_mutex_unlock(&_mu);

    [self startTaskWithLocale:localeId requireOnDevice:requireOnDevice];
}

- (BOOL)startTaskWithLocale:(NSString *)localeId requireOnDevice:(BOOL)requireOnDevice {
    SFSpeechAudioBufferRecognitionRequest *oldReq = nil;
    SFSpeechRecognitionTask *oldTask = nil;
    dispatch_source_t oldTimer = nil;

    NSString *resolvedLocale = (localeId.length > 0) ? localeId : @"en-US";
    NSLocale *nsLocale = [NSLocale localeWithLocaleIdentifier:resolvedLocale];
    SFSpeechRecognizer *rec = [[SFSpeechRecognizer alloc] initWithLocale:nsLocale];
    if (!rec) {
        return NO;
    }

    SFSpeechAudioBufferRecognitionRequest *req = [[SFSpeechAudioBufferRecognitionRequest alloc] init];
    req.shouldReportPartialResults = YES;
    req.contextualStrings = @[ @"Orbis", @"Hey Orbis", @"Halo Orbis", @"Hai Orbis" ];
    if (@available(macOS 10.15, *)) {
        if (requireOnDevice && rec.supportsOnDeviceRecognition) {
            req.requiresOnDeviceRecognition = YES;
        }
    }

    pthread_mutex_lock(&_mu);
    if (_stopped) {
        pthread_mutex_unlock(&_mu);
        return NO;
    }
    _generation += 1;
    uint64_t gen = _generation;

    oldReq = _request;
    oldTask = _task;
    oldTimer = _rotateTimer;
    _rotateTimer = nil;
    _localeId = [resolvedLocale copy];
    _requireOnDevice = requireOnDevice;
    _recognizer = rec;
    _request = req;

    __weak OrbisSpeechSession *weakSelf = self;
    SFSpeechRecognitionTask *newTask =
        [rec recognitionTaskWithRequest:req
                          resultHandler:^(SFSpeechRecognitionResult *_Nullable result,
                                          NSError *_Nullable error) {
                              @autoreleasepool {
                                  @try {
                                      OrbisSpeechSession *strongSelf = weakSelf;
                                      if (!strongSelf) {
                                          return;
                                      }
                                      [strongSelf handleResult:result error:error generation:gen];
                                  } @catch (NSException *ex) {
                                      (void)ex;
                                  }
                              }
                          }];
    _task = newTask;
    [self scheduleRotateTimerForGeneration:gen];
    pthread_mutex_unlock(&_mu);

    if (oldTimer) {
        dispatch_source_cancel(oldTimer);
    }
    if (oldReq) {
        [oldReq endAudio];
    }
    if (oldTask) {
        [oldTask cancel];
    }

    return newTask != nil;
}

- (void)handleResult:(SFSpeechRecognitionResult *)result
               error:(NSError *)error
          generation:(uint64_t)gen {
    pthread_mutex_lock(&_mu);
    BOOL stale = _stopped || (_generation != gen);
    pthread_mutex_unlock(&_mu);
    if (stale) {
        return;
    }

    BOOL emittedFinal = NO;
    if (result) {
        NSString *text = result.bestTranscription.formattedString ?: @"";
        const char *utf8 = text.UTF8String ?: "";
        if (result.isFinal) {
            emittedFinal = YES;
            [self invokeCallbackKind:ORBIS_SPEECH_KIND_FINAL text:utf8 rms:0.0f];
        } else {
            [self invokeCallbackKind:ORBIS_SPEECH_KIND_PARTIAL text:utf8 rms:0.0f];
        }
    }

    if (error) {
        NSString *desc = error.localizedDescription ?: @"Speech recognition error";
        NSString *lower = [desc lowercaseString];
        BOOL benignNoSpeech = (error.code == 1110 || error.code == 203 || error.code == 216) ||
                              [lower containsString:@"no speech"] ||
                              [lower containsString:@"canceled"] ||
                              [lower containsString:@"cancelled"];
        if (benignNoSpeech) {
            [self invokeCallbackKind:ORBIS_SPEECH_KIND_TASK_ENDED text:"" rms:0.0f];
        } else {
            [self invokeCallbackKind:ORBIS_SPEECH_KIND_ERROR
                                text:(desc.UTF8String ?: "Speech recognition error")
                                 rms:0.0f];
        }
        return;
    }

    if (emittedFinal) {
        [self invokeCallbackKind:ORBIS_SPEECH_KIND_TASK_ENDED text:"" rms:0.0f];
    }
}

- (void)handleAudioBuffer:(AVAudioPCMBuffer *)buffer {
    if (!buffer || buffer.frameLength == 0) {
        return;
    }

    pthread_mutex_lock(&_mu);
    if (_stopped) {
        pthread_mutex_unlock(&_mu);
        return;
    }
    SFSpeechAudioBufferRecognitionRequest *req = _request;
    CFAbsoluteTime now = CFAbsoluteTimeGetCurrent();
    BOOL shouldEmitRms = (now - _lastRmsTime) >= 0.066;
    if (shouldEmitRms) {
        _lastRmsTime = now;
    }
    pthread_mutex_unlock(&_mu);

    if (req) {
        [req appendAudioPCMBuffer:buffer];
    }

    if (shouldEmitRms) {
        float rms = 0.0f;
        AVAudioFrameCount n = buffer.frameLength;
        if (buffer.floatChannelData && buffer.floatChannelData[0]) {
            const float *samples = buffer.floatChannelData[0];
            double sumSq = 0.0;
            for (AVAudioFrameCount i = 0; i < n; i++) {
                double v = (double)samples[i];
                sumSq += v * v;
            }
            rms = (float)sqrt(sumSq / (double)n);
        } else if (buffer.int16ChannelData && buffer.int16ChannelData[0]) {
            const int16_t *samples = buffer.int16ChannelData[0];
            double sumSq = 0.0;
            for (AVAudioFrameCount i = 0; i < n; i++) {
                double v = (double)samples[i] / 32768.0;
                sumSq += v * v;
            }
            rms = (float)sqrt(sumSq / (double)n);
        } else if (buffer.int32ChannelData && buffer.int32ChannelData[0]) {
            const int32_t *samples = buffer.int32ChannelData[0];
            double sumSq = 0.0;
            for (AVAudioFrameCount i = 0; i < n; i++) {
                double v = (double)samples[i] / 2147483648.0;
                sumSq += v * v;
            }
            rms = (float)sqrt(sumSq / (double)n);
        }
        [self invokeCallbackKind:ORBIS_SPEECH_KIND_RMS text:"" rms:rms];
    }
}

- (BOOL)startWithLocale:(NSString *)localeId requireOnDevice:(BOOL)requireOnDevice {
    AVAudioEngine *engine = [[AVAudioEngine alloc] init];
    if (!engine) {
        return NO;
    }

    AVAudioInputNode *inputNode = engine.inputNode;
    if (!inputNode) {
        return NO;
    }

    if (_enableAec) {
        if (@available(macOS 10.15, *)) {
            @try {
                NSError *vpErr = nil;
                [inputNode setVoiceProcessingEnabled:YES error:&vpErr];
                (void)vpErr;
            } @catch (NSException *ignored) {
                (void)ignored;
            }
        }
    }

    AVAudioFormat *format = [inputNode outputFormatForBus:0];
    if (!format || format.sampleRate <= 0.0 || format.channelCount == 0) {
        return NO;
    }

    if (![self startTaskWithLocale:localeId requireOnDevice:requireOnDevice]) {
        return NO;
    }

    pthread_mutex_lock(&_mu);
    if (_stopped) {
        pthread_mutex_unlock(&_mu);
        return NO;
    }
    _engine = engine;
    pthread_mutex_unlock(&_mu);

    __weak OrbisSpeechSession *weakSelf = self;
    [inputNode installTapOnBus:0
                    bufferSize:1024
                        format:format
                         block:^(AVAudioPCMBuffer *_Nonnull buffer, AVAudioTime *_Nonnull when) {
                             (void)when;
                             @autoreleasepool {
                                 @try {
                                     OrbisSpeechSession *strongSelf = weakSelf;
                                     if (!strongSelf) {
                                         return;
                                     }
                                     [strongSelf handleAudioBuffer:buffer];
                                 } @catch (NSException *ex) {
                                     (void)ex;
                                 }
                             }
                         }];

    [engine prepare];
    NSError *startErr = nil;
    if (![engine startAndReturnError:&startErr]) {
        return NO;
    }

    return YES;
}

- (void)switchToLocale:(NSString *)localeId requireOnDevice:(BOOL)requireOnDevice {
    [self startTaskWithLocale:localeId requireOnDevice:requireOnDevice];
}

- (void)stopAndWait {
    pthread_mutex_lock(&_mu);
    if (_stopped) {
        while (_inFlight > 0) {
            pthread_cond_wait(&_drainedCond, &_mu);
        }
        pthread_mutex_unlock(&_mu);
        return;
    }
    _stopped = YES;
    _generation += 1;

    AVAudioEngine *engine = _engine;
    SFSpeechAudioBufferRecognitionRequest *req = _request;
    SFSpeechRecognitionTask *task = _task;
    dispatch_source_t timer = _rotateTimer;

    _engine = nil;
    _request = nil;
    _task = nil;
    _recognizer = nil;
    _rotateTimer = nil;
    pthread_mutex_unlock(&_mu);

    if (timer) {
        dispatch_source_cancel(timer);
    }
    if (engine) {
        @try {
            [engine.inputNode removeTapOnBus:0];
        } @catch (NSException *ignored) {
            (void)ignored;
        }
        @try {
            [engine stop];
        } @catch (NSException *ignored) {
            (void)ignored;
        }
    }
    if (req) {
        [req endAudio];
    }
    if (task) {
        [task cancel];
    }

    pthread_mutex_lock(&_mu);
    while (_inFlight > 0) {
        pthread_cond_wait(&_drainedCond, &_mu);
    }
    _cb = NULL;
    _ctx = NULL;
    pthread_mutex_unlock(&_mu);
}

@end

int32_t orbis_macos_mic_status(void) {
    @autoreleasepool {
        @try {
            AVAuthorizationStatus st =
                [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
            return (int32_t)st;
        } @catch (NSException *ex) {
            (void)ex;
            return -1;
        }
    }
}

int32_t orbis_macos_request_mic(void) {
    @autoreleasepool {
        @try {
            AVAuthorizationStatus current =
                [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
            if (current != AVAuthorizationStatusNotDetermined) {
                return (int32_t)current;
            }
            dispatch_semaphore_t sem = dispatch_semaphore_create(0);
            [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio
                                     completionHandler:^(BOOL granted) {
                                         (void)granted;
                                         dispatch_semaphore_signal(sem);
                                     }];
            dispatch_semaphore_wait(
                sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(20ULL * NSEC_PER_SEC)));
            return (int32_t)[AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
        } @catch (NSException *ex) {
            (void)ex;
            return -1;
        }
    }
}

int32_t orbis_macos_speech_status(void) {
    @autoreleasepool {
        @try {
            SFSpeechRecognizerAuthorizationStatus st = [SFSpeechRecognizer authorizationStatus];
            return (int32_t)st;
        } @catch (NSException *ex) {
            (void)ex;
            return -1;
        }
    }
}

int32_t orbis_macos_request_speech(void) {
    @autoreleasepool {
        @try {
            SFSpeechRecognizerAuthorizationStatus current =
                [SFSpeechRecognizer authorizationStatus];
            if (current != SFSpeechRecognizerAuthorizationStatusNotDetermined) {
                return (int32_t)current;
            }
            dispatch_semaphore_t sem = dispatch_semaphore_create(0);
            [SFSpeechRecognizer requestAuthorization:^(SFSpeechRecognizerAuthorizationStatus status) {
                (void)status;
                dispatch_semaphore_signal(sem);
            }];
            dispatch_semaphore_wait(
                sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(20ULL * NSEC_PER_SEC)));
            return (int32_t)[SFSpeechRecognizer authorizationStatus];
        } @catch (NSException *ex) {
            (void)ex;
            return -1;
        }
    }
}

bool orbis_macos_supports_on_device_en(void) {
    @autoreleasepool {
        @try {
            NSLocale *en = [NSLocale localeWithLocaleIdentifier:@"en-US"];
            SFSpeechRecognizer *rec = [[SFSpeechRecognizer alloc] initWithLocale:en];
            if (!rec) {
                return false;
            }
            if (@available(macOS 10.15, *)) {
                return rec.supportsOnDeviceRecognition ? true : false;
            }
            return false;
        } @catch (NSException *ex) {
            (void)ex;
            return false;
        }
    }
}

bool orbis_macos_is_screen_locked(void) {
    @autoreleasepool {
        @try {
            CFDictionaryRef dict = CGSessionCopyCurrentDictionary();
            if (!dict) {
                return false;
            }
            NSDictionary *nsDict = CFBridgingRelease(dict);
            id val = nsDict[@"CGSSessionScreenIsLocked"];
            if ([val respondsToSelector:@selector(boolValue)]) {
                return [val boolValue] ? true : false;
            }
            return false;
        } @catch (NSException *ex) {
            (void)ex;
            return false;
        }
    }
}

void *orbis_macos_speech_start(
    const char *locale_utf8,
    bool require_on_device,
    bool enable_aec,
    OrbisSpeechCallback cb,
    void *ctx
) {
    @autoreleasepool {
        @try {
            if (!cb) {
                return NULL;
            }
            NSString *localeStr = @"en-US";
            if (locale_utf8 && locale_utf8[0] != '\0') {
                NSString *decoded = [NSString stringWithUTF8String:locale_utf8];
                if (decoded.length > 0) {
                    localeStr = decoded;
                }
            }
            OrbisSpeechSession *session =
                [[OrbisSpeechSession alloc] initWithCallback:cb
                                                         ctx:ctx
                                                   enableAec:(enable_aec ? YES : NO)];
            if (![session startWithLocale:localeStr
                          requireOnDevice:(require_on_device ? YES : NO)]) {
                [session stopAndWait];
                return NULL;
            }
            return (void *)CFBridgingRetain(session);
        } @catch (NSException *ex) {
            (void)ex;
            return NULL;
        }
    }
}

void orbis_macos_speech_switch_mode(
    void *handle,
    const char *locale_utf8,
    bool require_on_device
) {
    @autoreleasepool {
        @try {
            if (!handle) {
                return;
            }
            OrbisSpeechSession *session = (__bridge OrbisSpeechSession *)handle;
            NSString *localeStr = @"en-US";
            if (locale_utf8 && locale_utf8[0] != '\0') {
                NSString *decoded = [NSString stringWithUTF8String:locale_utf8];
                if (decoded.length > 0) {
                    localeStr = decoded;
                }
            }
            [session switchToLocale:localeStr
                    requireOnDevice:(require_on_device ? YES : NO)];
        } @catch (NSException *ex) {
            (void)ex;
        }
    }
}

void orbis_macos_speech_stop(void *handle) {
    @autoreleasepool {
        @try {
            if (!handle) {
                return;
            }
            OrbisSpeechSession *session = (OrbisSpeechSession *)CFBridgingRelease(handle);
            [session stopAndWait];
        } @catch (NSException *ex) {
            (void)ex;
        }
    }
}
