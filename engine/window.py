"""
One app's window on a Mac, as pictures (ScreenCaptureKit): it is seen also where something covers it. Or a whole
screen, without the windows of the app this runs in.

    python window.py list                  what there is to watch, as JSON
    python window.py thumbs ID FILE ...    one picture of each, JPEG
    python window.py stream ID             its size as JSON on stderr, then raw BGRA pictures on stdout, FPS a second
    python window.py screen N              the same of a screen
    python window.py allow                 may windows be moved? Asks the person, the first time

A minimised window has no picture. If it may, this keeps it at the edge of the screen instead, a sliver of it
showing, and puts it back in the end, or when the person goes to that app. What has become of the window is said
on stderr: {"window": "shown" | "tucked" | "hidden"}.

ID is "bundle/number". When that window is gone, the app's largest one is taken (so it is found again after the
app was restarted). Exit code 3: no such window. 4: not allowed to record the screen.
"""
import json
import os
import signal
import subprocess
import sys
import threading
import time

import ApplicationServices as AX
import numpy as np
import objc
import Quartz
import ScreenCaptureKit as SC
from AppKit import NSRunningApplication
from CoreMedia import CMSampleBufferGetImageBuffer, CMTimeMake
from Foundation import NSObject

FPS = 15
WIDEST = 1600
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


def own():
    """The app this runs in, by its bundle: its windows are never looked at."""
    pid = os.getppid()
    for _ in range(12):
        if pid <= 1:
            break
        app = NSRunningApplication.runningApplicationWithProcessIdentifier_(pid)
        bundle = (app and app.bundleIdentifier()) or ""
        if bundle.startswith("com.deepseek."):
            return bundle.split(".helper")[0]
        pid = int(subprocess.run(["ps", "-o", "ppid=", "-p", str(pid)], capture_output=True, text=True).stdout.strip() or 0)
    return ""


def windows():
    mine = own()
    content, _ = wait(lambda then: SC.SCShareableContent.getShareableContentExcludingDesktopWindows_onScreenWindowsOnly_completionHandler_(True, False, then))
    out = []
    for w in content.windows() if content else []:
        app, size = w.owningApplication(), w.frame().size
        if not app or not app.bundleIdentifier() or app.bundleIdentifier() in (*SYSTEM, mine) or w.windowLayer() != 0 or size.width < 200 or size.height < 150:
            continue
        # One that is not on the screen now (another space, minimised) only counts when it has a name.
        if not w.isOnScreen() and not w.title():
            continue
        out.append(w)
    return sorted(out, key=lambda w: (not w.isOnScreen(), -w.frame().size.width * w.frame().size.height))


def listed():
    """What somebody may mean: what is on the screen; and of an app with nothing on it, its largest (minimised, most likely)."""
    out, apps = [], {}
    for w in windows():
        app = w.owningApplication().bundleIdentifier()
        n = apps.get(app, 0)
        if n >= (3 if w.isOnScreen() else 1):
            continue
        apps[app] = n + 1
        out.append(w)
    return out[:30]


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
    return f, settings(f, w.frame().size.width, w.frame().size.height, widest)


def settings(f, width, height, widest):
    width, height = width * f.pointPixelScale(), height * f.pointPixelScale()
    k = min(1, widest / width)
    c = SC.SCStreamConfiguration.alloc().init()
    c.setWidth_(max(2, round(width * k / 2) * 2))
    c.setHeight_(max(2, round(height * k / 2) * 2))
    c.setScalesToFit_(True)
    c.setPixelFormat_(Quartz.kCVPixelFormatType_32BGRA)
    c.setShowsCursor_(True)
    return c


def thumb(w, file):
    f, c = fitted(w, 480)
    image, error = wait(lambda then: SC.SCScreenshotManager.captureImageWithFilter_configuration_completionHandler_(f, c, then))
    if image is None:
        return
    url = Quartz.CFURLCreateFromFileSystemRepresentation(None, file.encode(), len(file.encode()), False)
    to = Quartz.CGImageDestinationCreateWithURL(url, "public.jpeg", 1, None)
    Quartz.CGImageDestinationAddImage(to, image, {Quartz.kCGImageDestinationLossyCompressionQuality: 0.75})
    Quartz.CGImageDestinationFinalize(to)


# ── Where the window is, and keeping it in sight ──

try:
    objc.loadBundleFunctions(objc.loadBundle("HIServices", {}, "/System/Library/Frameworks/ApplicationServices.framework/Frameworks/HIServices.framework", scan_classes=False), globals(), [("_AXUIElementGetWindow", b"i^{__AXUIElement=}o^I")])
except Exception:  # noqa: BLE001 - then windows are known by where they are
    _AXUIElementGetWindow = None


def attr(el, name):
    err, v = AX.AXUIElementCopyAttributeValue(el, name, None)
    return v if err == 0 else None


def told(state):
    print(json.dumps({"window": state}), file=sys.stderr, flush=True)


class Keeper:
    """Follows one window. Minimised (or its app hidden), it is brought back, at the edge of the screen."""

    def __init__(self, number, pid):
        self.number, self.pid = number, pid
        self.state = None
        self.was = None  # how it was before it was tucked: (x, y), "minimised" or "hidden"
        self.away = False  # the person has been in another app since

    def entry(self):
        return next((w for w in Quartz.CGWindowListCopyWindowInfo(Quartz.kCGWindowListOptionAll, 0) or [] if w["kCGWindowNumber"] == self.number), None)

    def element(self):
        """The window, as something that can be moved."""
        e = self.entry()
        if not e:
            return None
        b = e["kCGWindowBounds"]
        near = None
        for w in attr(AX.AXUIElementCreateApplication(self.pid), "AXWindows") or []:
            if _AXUIElementGetWindow:
                err, n = _AXUIElementGetWindow(w, None)
                if err == 0 and n == self.number:
                    return w
            at = self.point(w)
            if at and abs(at[0] - b["X"]) < 2 and abs(at[1] - b["Y"]) < 2:
                near = w
        return near

    @staticmethod
    def front():
        """Whose window is on top."""
        seen = Quartz.CGWindowListCopyWindowInfo(Quartz.kCGWindowListOptionOnScreenOnly | Quartz.kCGWindowListExcludeDesktopElements, 0) or []
        return next((w["kCGWindowOwnerPID"] for w in seen if w.get("kCGWindowLayer") == 0 and w.get("kCGWindowAlpha", 1) > 0), 0)

    @staticmethod
    def point(w):
        v = attr(w, "AXPosition")
        if v is None:
            return None
        ok, p = AX.AXValueGetValue(v, AX.kAXValueCGPointType, None)
        return (p.x, p.y) if ok else None

    @staticmethod
    def move(w, x, y):
        AX.AXUIElementSetAttributeValue(w, "AXPosition", AX.AXValueCreate(AX.kAXValueCGPointType, Quartz.CGPoint(x, y)))

    def look(self):
        """Called a few times a second. What has become of the window?"""
        e = self.entry()
        if not e:
            return
        showing = bool(e.get("kCGWindowIsOnscreen"))
        here = self.front() == self.pid
        state = "shown"
        if showing and self.was:
            state = "tucked"
            if not here:
                self.away = True
            elif self.away:  # the person has come to it
                self.back(False)
                state = "shown"
        elif not showing:
            state = self.state or "shown"  # another space: it can be seen all the same
            w = self.element() if AX.AXIsProcessTrusted() else None
            how = None if w is None else "hidden" if attr(AX.AXUIElementCreateApplication(self.pid), "AXHidden") else "minimised" if attr(w, "AXMinimized") else None
            if how:
                state = "tucked" if self.tuck(w, how) else "hidden"
            elif not AX.AXIsProcessTrusted():
                state = "hidden"
        if state != self.state:
            self.state = state
            told(state)

    def tuck(self, w, how):
        at = self.was[0] if self.was else self.point(w)
        if not at:
            return False
        screens = [Quartz.CGDisplayBounds(i) for i in Quartz.CGGetActiveDisplayList(16, None, None)[1]]
        # The right end of everything: from there it does not reach into another screen.
        s = max(screens, key=lambda b: b.origin.x + b.size.width)
        y = min(max(at[1], s.origin.y + 40), s.origin.y + s.size.height - 120)
        stay = self.front()  # who is in front stays in front
        self.was, self.away = (at, how), False
        # Away first, so that it does not flash up where it was.
        self.move(w, s.origin.x + s.size.width - 2, y)
        if how == "hidden":
            AX.AXUIElementSetAttributeValue(AX.AXUIElementCreateApplication(self.pid), "AXHidden", False)
        else:
            AX.AXUIElementSetAttributeValue(w, "AXMinimized", False)
        for _ in range(10):
            time.sleep(0.1)
            e = self.entry()
            if e and e.get("kCGWindowIsOnscreen"):
                break
        self.move(w, s.origin.x + s.size.width - 2, y)
        if stay and stay != self.pid:
            AX.AXUIElementSetAttributeValue(AX.AXUIElementCreateApplication(stay), "AXFrontmost", True)
        return bool(self.entry() and self.entry().get("kCGWindowIsOnscreen"))

    def back(self, over=True):
        """Where it was; and, when it is all over, minimised again."""
        if not self.was:
            return
        (x, y), how = self.was
        self.was = None
        w = self.element()
        if w is None:
            return
        if over and how == "hidden":
            AX.AXUIElementSetAttributeValue(AX.AXUIElementCreateApplication(self.pid), "AXHidden", True)
        elif over:
            AX.AXUIElementSetAttributeValue(w, "AXMinimized", True)
            time.sleep(0.6)
        self.move(w, x, y)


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


def screen(n):
    """All of a screen but this app's own windows."""
    content, _ = wait(lambda then: SC.SCShareableContent.getShareableContentExcludingDesktopWindows_onScreenWindowsOnly_completionHandler_(False, True, then))
    ids = list(Quartz.CGGetActiveDisplayList(16, None, None)[1])
    d = next((d for d in content.displays() if n < len(ids) and d.displayID() == ids[n]), None) or content.displays()[0]
    mine = own()
    f = SC.SCContentFilter.alloc().initWithDisplay_excludingApplications_exceptingWindows_(d, [a for a in content.applications() if mine and a.bundleIdentifier() == mine], [])
    size = d.frame().size
    return f, settings(f, size.width, size.height, WIDEST)


def stream(f, c, keeper=None):
    c.setMinimumFrameInterval_(CMTimeMake(1, FPS))
    eye = Eye.alloc().init()
    s = SC.SCStream.alloc().initWithFilter_configuration_delegate_(f, c, eye)
    s.addStreamOutput_type_sampleHandlerQueue_error_(eye, SC.SCStreamOutputTypeScreen, None, None)
    error, = wait(s.startCaptureWithCompletionHandler_)
    if error is not None:
        raise SystemExit(str(error))
    print(json.dumps({"width": c.width(), "height": c.height(), "fps": FPS}), file=sys.stderr, flush=True)
    # A picture comes only when something moves: hand on the newest at a steady pace.
    at, n = time.monotonic(), 0
    while eye.over is None:
        n += 1
        if keeper and n % 5 == 0:
            keeper.look()
        # Nothing to be seen: an old picture would be taken for what is there now.
        if eye.picture and not (keeper and keeper.state == "hidden"):
            try:
                sys.stdout.buffer.write(eye.picture)
                sys.stdout.buffer.flush()
            except BrokenPipeError:
                break
        at = max(at + 1 / FPS, time.monotonic() - 1)
        time.sleep(max(0, at - time.monotonic()))
    if keeper:
        keeper.back()
    if eye.over:
        print(f"window is gone: {eye.over}", file=sys.stderr, flush=True)
        sys.exit(3)
    os._exit(0)  # nothing left to say it to


def window(wanted):
    w = find(wanted)
    k = Keeper(w.windowID(), w.owningApplication().processID())

    def end(*_):
        k.back()
        os._exit(0)

    signal.signal(signal.SIGTERM, end)
    signal.signal(signal.SIGINT, end)
    try:
        k.look()
        stream(*fitted(w, WIDEST), k)
    finally:
        k.back()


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
            "title": w.title() or "", "width": int(w.frame().size.width), "height": int(w.frame().size.height), "minimised": not w.isOnScreen(),
        } for w in listed()] if allowed else []}, ensure_ascii=False))
        sys.exit(0)
    if what == "allow":
        print(json.dumps({"allowed": bool(AX.AXIsProcessTrustedWithOptions({AX.kAXTrustedCheckOptionPrompt: True}))}))
        sys.exit(0)
    if not allowed:
        print("not allowed to record the screen", file=sys.stderr)
        sys.exit(4)
    if what == "thumbs":
        there = {f"{w.owningApplication().bundleIdentifier()}/{w.windowID()}": w for w in windows()}
        for wanted, file in zip(rest[::2], rest[1::2]):
            if wanted in there:
                thumb(there[wanted], file)
    elif what == "screen":
        stream(*screen(int(rest[0])))
    else:
        window(*rest)
