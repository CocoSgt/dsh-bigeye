"""
The hand, on a Mac: clicks and keys, and the few things that have to be known before it may move. One request
per line on stdin, one answer per line on stdout, both JSON. `--dry` says what it would do and does nothing.

    {"op": "state"}                                        may it, and what is in front
    {"op": "do", "steps": [...], "on": place, "still": 0.6}   the steps, in order
    {"op": "read"}                                         the words in the top right corner, where messages pop up
    {"op": "fill", "text": "...", "sites": [...]}          into the box the person is in

A place is {"window": "bundle/number"} or {"screen": 0}; a click is at thousandths of it.
"""
import json
import sys
import threading
import time

import Quartz
from AppKit import NSRunningApplication

DRY = "--dry" in sys.argv
KEYS = {
    "return": 36, "enter": 36, "tab": 48, "space": 49, "delete": 51, "backspace": 51, "esc": 53, "escape": 53, "left": 123, "right": 124,
    "down": 125, "up": 126, "home": 115, "end": 119, "pageup": 116, "pagedown": 121, "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96,
    "f6": 97, "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111,
    **dict(zip("asdfghjklzxcvbnm", (0, 1, 2, 3, 5, 4, 38, 40, 37, 6, 7, 8, 9, 11, 45, 46))), **dict(zip("qwertyuiop", (12, 13, 14, 15, 17, 16, 32, 34, 31, 35))),
    **dict(zip("1234567890", (18, 19, 20, 21, 23, 22, 26, 28, 25, 29))), "-": 27, "=": 24, "[": 33, "]": 30, ";": 41, "'": 39, ",": 43, ".": 47, "/": 44, "\\": 42, "`": 50,
}
MODS = {
    "cmd": Quartz.kCGEventFlagMaskCommand, "command": Quartz.kCGEventFlagMaskCommand, "ctrl": Quartz.kCGEventFlagMaskControl, "control": Quartz.kCGEventFlagMaskControl,
    "alt": Quartz.kCGEventFlagMaskAlternate, "option": Quartz.kCGEventFlagMaskAlternate, "shift": Quartz.kCGEventFlagMaskShift,
}
done: list = []  # what a dry run would have done
last = 0.0  # when this hand last moved


class No(Exception):
    """Why not, in words for the person."""


def post(event, **said):
    global last
    if DRY:
        done.append(said)
    else:
        Quartz.CGEventPost(Quartz.kCGHIDEventTap, event)
    last = time.time()


# ── What is going on ──

def list_windows():
    return Quartz.CGWindowListCopyWindowInfo(Quartz.kCGWindowListOptionOnScreenOnly | Quartz.kCGWindowListExcludeDesktopElements, 0) or []


def bundle_of(pid):
    app = NSRunningApplication.runningApplicationWithProcessIdentifier_(pid)
    return (app and app.bundleIdentifier()) or ""


def front():
    """The app in front: whose window is the first ordinary one."""
    for w in list_windows():
        if w.get("kCGWindowLayer") == 0 and w.get("kCGWindowAlpha", 1) > 0:
            return bundle_of(w["kCGWindowOwnerPID"])
    return ""


def person():
    """Seconds since the person last touched the mouse or the keyboard."""
    kinds = (Quartz.kCGEventMouseMoved, Quartz.kCGEventLeftMouseDown, Quartz.kCGEventRightMouseDown, Quartz.kCGEventLeftMouseDragged, Quartz.kCGEventRightMouseDragged, Quartz.kCGEventKeyDown, Quartz.kCGEventScrollWheel)
    ago = min(Quartz.CGEventSourceSecondsSinceLastEventType(Quartz.kCGEventSourceStateHIDSystemState, k) for k in kinds)
    # That was this hand, not the person.
    return 3600.0 if last and abs((time.time() - last) - ago) < 0.15 else ago


def rect(place):
    """Where a place is on the screen: (left, top, width, height)."""
    if "screen" in place:
        _, ids, n = Quartz.CGGetActiveDisplayList(16, None, None)
        if place["screen"] >= n:
            raise No("那块屏幕不在了")
        b = Quartz.CGDisplayBounds(ids[place["screen"]])
        return b.origin.x, b.origin.y, b.size.width, b.size.height
    bundle, _, number = place["window"].rpartition("/")
    mine = [w for w in list_windows() if w.get("kCGWindowLayer") == 0 and bundle_of(w["kCGWindowOwnerPID"]) == bundle]
    w = next((w for w in mine if str(w["kCGWindowNumber"]) == number), None)
    if w is None and mine:
        w = max(mine, key=lambda w: w["kCGWindowBounds"]["Width"] * w["kCGWindowBounds"]["Height"])
    if w is None:
        raise No("那个窗口不在屏幕上")
    b = w["kCGWindowBounds"]
    return b["X"], b["Y"], b["Width"], b["Height"]


# ── Moving ──

def click(x, y, button, times):
    right = button == "right"
    down, up = (Quartz.kCGEventRightMouseDown, Quartz.kCGEventRightMouseUp) if right else (Quartz.kCGEventLeftMouseDown, Quartz.kCGEventLeftMouseUp)
    which = Quartz.kCGMouseButtonRight if right else Quartz.kCGMouseButtonLeft
    post(Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventMouseMoved, (x, y), 0), move=[round(x), round(y)])
    time.sleep(0.04)
    for n in range(1, times + 1):
        for kind in (down, up):
            e = Quartz.CGEventCreateMouseEvent(None, kind, (x, y), which)
            Quartz.CGEventSetIntegerValueField(e, Quartz.kCGMouseEventClickState, n)
            post(e, **({"click": [round(x), round(y)], "button": button} if kind == up else {"press": button}))
            time.sleep(0.04)


def key(keys):
    """One key, or a combination: "space", "cmd+shift+4"."""
    *mods, name = [k.strip().lower() for k in keys.replace("++", "+=").split("+")]
    if name not in KEYS or any(m not in MODS for m in mods):
        raise No(f"不认识这个键：{keys}")
    flags = 0
    for m in mods:
        flags |= MODS[m]
    for is_down in (True, False):
        e = Quartz.CGEventCreateKeyboardEvent(None, KEYS[name], is_down)
        Quartz.CGEventSetFlags(e, flags)
        post(e, **({"key": keys} if is_down else {}))
        time.sleep(0.03)


def write(text):
    for at in range(0, len(text), 16):
        for is_down in (True, False):
            e = Quartz.CGEventCreateKeyboardEvent(None, 0, is_down)
            Quartz.CGEventKeyboardSetUnicodeString(e, len(text[at : at + 16]), text[at : at + 16])
            post(e, **({"type": text[at : at + 16]} if is_down else {}))
        time.sleep(0.02)


def allowed():
    return DRY or bool(Quartz.CGPreflightPostEventAccess())


def do(q):
    if not allowed():
        Quartz.CGRequestPostEventAccess()  # the system asks the person
        raise No("先在系统设置的「辅助功能」里允许 DSH")
    place, steps = q.get("on") or {}, q["steps"]
    for n, s in enumerate(steps):
        # Before every step: the person may have taken over, or gone to something else.
        if place.get("window") and not DRY and front() != place["window"].rpartition("/")[0]:
            raise No("那个窗口没在最前面")
        if s["do"] != "wait" and person() < q.get("still", 0.6):
            raise No("你正在用鼠标或键盘")
        if s["do"] == "click":
            left, top, width, height = rect(place)
            x, y = left + width * s["at"][0] / 1000, top + height * s["at"][1] / 1000
            if not any(b.origin.x <= x < b.origin.x + b.size.width - 3 and b.origin.y <= y < b.origin.y + b.size.height for b in map(Quartz.CGDisplayBounds, Quartz.CGGetActiveDisplayList(16, None, None)[1])):
                raise No("那个窗口收在屏幕边上，点不到")
            click(x, y, s.get("button", "left"), s.get("times", 1))
        elif s["do"] == "key":
            key(s["keys"])
        elif s["do"] == "type":
            write(s["text"])
        elif s["do"] == "wait":
            time.sleep(min(30, float(s["seconds"])))
    return {"done": list(done)} if DRY else {}


# ── A code that has come in ──

def read():
    import ScreenCaptureKit as SC
    import Vision

    def wait(start):
        got, ready = [], threading.Event()

        def then(*a):
            got.extend(a)
            ready.set()

        start(then)
        return got if ready.wait(8) else [None, None]

    if not Quartz.CGPreflightScreenCaptureAccess():
        raise No("先在系统设置里允许屏幕录制")
    content, _ = wait(lambda then: SC.SCShareableContent.getShareableContentExcludingDesktopWindows_onScreenWindowsOnly_completionHandler_(True, True, then))
    screen = content.displays()[0]
    f = SC.SCContentFilter.alloc().initWithDisplay_excludingWindows_(screen, [])
    c = SC.SCStreamConfiguration.alloc().init()
    w, h = min(480, screen.width()), min(340, screen.height())
    c.setSourceRect_(((screen.width() - w, 0), (w, h)))
    c.setWidth_(int(w * 2))
    c.setHeight_(int(h * 2))
    image, _ = wait(lambda then: SC.SCScreenshotManager.captureImageWithFilter_configuration_completionHandler_(f, c, then))
    if image is None:
        return {"lines": []}
    ask = Vision.VNRecognizeTextRequest.alloc().init()
    ask.setRecognitionLanguages_(["zh-Hans", "en-US"])
    Vision.VNImageRequestHandler.alloc().initWithCGImage_options_(image, None).performRequests_error_([ask], None)
    return {"lines": [str(r.topCandidates_(1)[0].string()) for r in ask.results() or []]}


def fill(q):
    """Into the box the person is in, if it is an empty one on a page they said may have it."""
    import ApplicationServices as AX
    from urllib.parse import urlparse

    def get(el, name):
        err, v = AX.AXUIElementCopyAttributeValue(el, name, None)
        return v if err == 0 else None

    if not allowed():
        raise No("先在系统设置的「辅助功能」里允许 DSH")
    if person() > 60:
        raise No("你不在电脑前")
    box = get(AX.AXUIElementCreateSystemWide(), "AXFocusedUIElement")
    if box is None or get(box, "AXRole") not in ("AXTextField", "AXTextArea") or get(box, "AXSubrole") == "AXSecureTextField" or get(box, "AXValue"):
        raise No("先点一下要填的框")
    el, host = box, ""
    for _ in range(60):
        if get(el, "AXRole") == "AXWebArea":
            host = urlparse(str(get(el, "AXURL") or "")).hostname or ""
            # The page itself, not something put into it from elsewhere: go on to the outermost.
        el = get(el, "AXParent")
        if el is None:
            break
    if not any(host == s or host.endswith("." + s) for s in q["sites"]):
        return {"host": host, "filled": False}
    write(q["text"])
    return {"host": host, "filled": True}


def main():
    ops = {
        "state": lambda q: {"allowed": allowed(), "front": front(), "person": round(person(), 2)},
        "do": do, "read": lambda q: read(), "fill": fill,
    }
    for line in sys.stdin:
        q = json.loads(line)
        done.clear()
        try:
            out = {"ok": True, **ops[q["op"]](q)}
        except No as why:
            out = {"ok": False, "why": str(why)}
        except Exception as err:  # noqa: BLE001 - one bad request must not end the hand
            out = {"ok": False, "why": f"{type(err).__name__}: {err}"}
        print(json.dumps({"id": q.get("id"), **out}, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
