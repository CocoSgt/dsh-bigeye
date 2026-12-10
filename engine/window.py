"""
One app's window on a Mac, as pictures (ScreenCaptureKit): it is seen also where something covers it.

    python window.py list                  what there is to watch, as JSON
    python window.py thumb ID FILE         one picture of it, JPEG
    python window.py stream ID             its size as JSON on stderr, then raw BGRA pictures on stdout, FPS a second

ID is "bundle/number". When that window is gone, the app's largest one is taken (so it is found again after the
app was restarted). Exit code 3: no such window. 4: not allowed to record the screen.
"""
import json
import sys
import threading
import time

import numpy as np
import objc
import Quartz
import ScreenCaptureKit as SC
from CoreMedia import CMSampleBufferGetImageBuffer, CMTimeMake
from Foundation import NSObject

FPS = 15
WIDEST = 1280
# Parts of macOS that own windows nobody means.
SYSTEM = ("com.apple.dock", "com.apple.WindowManager", "com.apple.controlcenter", "com.apple.notificationcenterui", "com.apple.systemuiserver", "com.apple.wallpaper", "com.apple.Spotlight", "com.apple.loginwindow", "com.apple.TextInputMenuAgent", "com.apple.screencaptureui")


def wait(start, seconds=10):
    """Run something that answers through a completion handler."""
    got, done = [], threading.Event()
    def then(*a):  # what it returns is not for anybody: it has to be nothing
        got.extend(a)
        done.set()

    start(then)
    if not done.wait(seconds):
        raise SystemExit("the system did not answer")
    return got


def windows():
    content, _ = wait(lambda then: SC.SCShareableContent.getShareableContentExcludingDesktopWindows_onScreenWindowsOnly_completionHandler_(True, False, then))
    out = []
    for w in content.windows() if content else []:
        app, size = w.owningApplication(), w.frame().size
        if not app or not app.bundleIdentifier() or app.bundleIdentifier() in SYSTEM or w.windowLayer() != 0 or size.width < 200 or size.height < 150:
            continue
        # One that is not on the screen now (another space, minimised) only counts when it has a name.
        if not w.isOnScreen() and not w.title():
            continue
        out.append(w)
    return sorted(out, key=lambda w: (not w.isOnScreen(), -w.frame().size.width * w.frame().size.height))


def find(wanted):
    bundle, _, number = wanted.rpartition("/")
    mine = [w for w in windows() if w.owningApplication().bundleIdentifier() == bundle]
    w = next((w for w in mine if str(w.windowID()) == number), None) or (mine[0] if mine else None)
    if not w:
        print("window is gone", file=sys.stderr)
        sys.exit(3)
    return w


def fitted(w, widest):
    """Its content, and the size to take it at: even numbers, no wider than asked."""
    f = SC.SCContentFilter.alloc().initWithDesktopIndependentWindow_(w)
    width, height = w.frame().size.width * f.pointPixelScale(), w.frame().size.height * f.pointPixelScale()
    k = min(1, widest / width)
    c = SC.SCStreamConfiguration.alloc().init()
    c.setWidth_(max(2, round(width * k / 2) * 2))
    c.setHeight_(max(2, round(height * k / 2) * 2))
    c.setScalesToFit_(True)
    c.setPixelFormat_(Quartz.kCVPixelFormatType_32BGRA)
    c.setShowsCursor_(True)
    return f, c


def thumb(wanted, file):
    f, c = fitted(find(wanted), 480)
    image, error = wait(lambda then: SC.SCScreenshotManager.captureImageWithFilter_configuration_completionHandler_(f, c, then))
    if image is None:
        raise SystemExit(str(error))
    url = Quartz.CFURLCreateFromFileSystemRepresentation(None, file.encode(), len(file.encode()), False)
    to = Quartz.CGImageDestinationCreateWithURL(url, "public.jpeg", 1, None)
    Quartz.CGImageDestinationAddImage(to, image, {Quartz.kCGImageDestinationLossyCompressionQuality: 0.75})
    Quartz.CGImageDestinationFinalize(to)


class Eye(NSObject, protocols=[objc.protocolNamed("SCStreamOutput"), objc.protocolNamed("SCStreamDelegate")]):
    picture = None
    over = None

    def stream_didOutputSampleBuffer_ofType_(self, _stream, sample, _type):
        buf = CMSampleBufferGetImageBuffer(sample)
        if buf is None:
            return  # nothing moved
        Quartz.CVPixelBufferLockBaseAddress(buf, Quartz.kCVPixelBufferLock_ReadOnly)
        try:
            w, h, row = Quartz.CVPixelBufferGetWidth(buf), Quartz.CVPixelBufferGetHeight(buf), Quartz.CVPixelBufferGetBytesPerRow(buf)
            a = np.frombuffer(Quartz.CVPixelBufferGetBaseAddress(buf).as_buffer(row * h), np.uint8).reshape(h, row)
            self.picture = a[:, : w * 4].tobytes()
        finally:
            Quartz.CVPixelBufferUnlockBaseAddress(buf, Quartz.kCVPixelBufferLock_ReadOnly)

    def stream_didStopWithError_(self, _stream, error):
        self.over = str(error)


def stream(wanted):
    f, c = fitted(find(wanted), WIDEST)
    c.setMinimumFrameInterval_(CMTimeMake(1, FPS))
    eye = Eye.alloc().init()
    s = SC.SCStream.alloc().initWithFilter_configuration_delegate_(f, c, eye)
    s.addStreamOutput_type_sampleHandlerQueue_error_(eye, SC.SCStreamOutputTypeScreen, None, None)
    error, = wait(s.startCaptureWithCompletionHandler_)
    if error is not None:
        raise SystemExit(str(error))
    print(json.dumps({"width": c.width(), "height": c.height(), "fps": FPS}), file=sys.stderr, flush=True)
    # A picture comes only when something moves: hand on the newest at a steady pace.
    at = time.monotonic()
    while eye.over is None:
        if eye.picture:
            try:
                sys.stdout.buffer.write(eye.picture)
                sys.stdout.buffer.flush()
            except BrokenPipeError:
                break
        at = max(at + 1 / FPS, time.monotonic() - 1)
        time.sleep(max(0, at - time.monotonic()))
    if eye.over:
        print(f"window is gone: {eye.over}", file=sys.stderr, flush=True)
        sys.exit(3)


if __name__ == "__main__":
    from AppKit import NSApplication, NSApplicationActivationPolicyProhibited

    # Pictures of windows need the window server, which a bare program is not yet talking to. (Nothing in the Dock.)
    NSApplication.sharedApplication().setActivationPolicy_(NSApplicationActivationPolicyProhibited)
    what, rest = sys.argv[1], sys.argv[2:]
    allowed = bool(Quartz.CGPreflightScreenCaptureAccess())
    if what == "list":
        if not allowed and "--ask" in rest:
            Quartz.CGRequestScreenCaptureAccess()  # the system asks the person, once
        print(json.dumps({"allowed": allowed, "windows": [{
            "id": f"{w.owningApplication().bundleIdentifier()}/{w.windowID()}", "app": w.owningApplication().applicationName(),
            "title": w.title() or "", "width": int(w.frame().size.width), "height": int(w.frame().size.height),
        } for w in windows()][:40] if allowed else []}, ensure_ascii=False))
        sys.exit(0)
    if not allowed:
        print("not allowed to record the screen", file=sys.stderr)
        sys.exit(4)
    thumb(*rest) if what == "thumb" else stream(*rest)
