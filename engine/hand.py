"""
The hand, on a Mac: clicks and keys, and the few things that have to be known before it may move. One request
per line on stdin, one answer per line on stdout, both JSON. `--dry` says what it would do and does nothing.

    {"op": "state"}                                        may it, and what is in front
    {"op": "do", "steps": [...], "on": place, "still": 0.6}   the steps, in order
    {"op": "read"}                                         the words in the top right corner, where messages pop up
    {"op": "fill", "text": "...", "sites": [...]}          into the box the person is in

A place is {"window": "bundle/number"} or {"screen": 0}; a click is at thousandths of it. All of it is handed to
that app alone, where it is: the pointer does not move, nothing comes to the front, and the person goes on with
whatever they are doing.
"""
import json
import sys
import threading
import time

import ApplicationServices as AX
import Quartz
from AppKit import NSEvent, NSRunningApplication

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


def post(event, pid=None, **said):
    global last
    if DRY:
        done.append(said)
    elif pid:
        Quartz.CGEventPostToPid(pid, event)
        return
    else:
        Quartz.CGEventPost(Quartz.kCGHIDEventTap, event)
    last = time.time()


# ── What is going on ──

def list_windows():
    return Quartz.CGWindowListCopyWindowInfo(Quartz.kCGWindowListOptionOnScreenOnly | Quartz.kCGWindowListExcludeDesktopElements, 0) or []


def bundle_of(pid):
    app = NSRunningApplication.runningApplicationWithProcessIdentifier_(pid)
    return (app and app.bundleIdentifier()) or ""


def front_pid():
    """The app in front: whose window is the first ordinary one."""
    for w in list_windows():
        if w.get("kCGWindowLayer") == 0 and w.get("kCGWindowAlpha", 1) > 0:
            return w["kCGWindowOwnerPID"]
    return 0


def front():
    return bundle_of(front_pid())


def person():
    """Seconds since the person last touched the mouse or the keyboard."""
    kinds = (Quartz.kCGEventMouseMoved, Quartz.kCGEventLeftMouseDown, Quartz.kCGEventRightMouseDown, Quartz.kCGEventLeftMouseDragged, Quartz.kCGEventRightMouseDragged, Quartz.kCGEventKeyDown, Quartz.kCGEventScrollWheel)
    ago = min(Quartz.CGEventSourceSecondsSinceLastEventType(Quartz.kCGEventSourceStateHIDSystemState, k) for k in kinds)
    # That was this hand, not the person.
    return 3600.0 if last and abs((time.time() - last) - ago) < 0.15 else ago


def window_of(place):
    """The window a place is."""
    bundle, _, number = place["window"].rpartition("/")
    mine = [w for w in list_windows() if w.get("kCGWindowLayer") == 0 and bundle_of(w["kCGWindowOwnerPID"]) == bundle]
    w = next((w for w in mine if str(w["kCGWindowNumber"]) == number), None)
    if w is None and mine:
        w = max(mine, key=lambda w: w["kCGWindowBounds"]["Width"] * w["kCGWindowBounds"]["Height"])
    if w is None:
        raise No("那个窗口不在屏幕上")
    return w


def target(place, at):
    """What a point of a place is in: the window, and where on the screen."""
    if "window" in place:
        w = window_of(place)
        b = w["kCGWindowBounds"]
        return w, b["X"] + b["Width"] * at[0] / 1000, b["Y"] + b["Height"] * at[1] / 1000
    _, ids, n = Quartz.CGGetActiveDisplayList(16, None, None)
    if place.get("screen", 0) >= n:
        raise No("那块屏幕不在了")
    s = Quartz.CGDisplayBounds(ids[place.get("screen", 0)])
    x, y = s.origin.x + s.size.width * at[0] / 1000, s.origin.y + s.size.height * at[1] / 1000
    for w in list_windows():  # the one on top there
        b = w["kCGWindowBounds"]
        if w.get("kCGWindowLayer") == 0 and w.get("kCGWindowAlpha", 1) > 0 and b["X"] <= x < b["X"] + b["Width"] and b["Y"] <= y < b["Y"] + b["Height"]:
            # This app's own windows are not in the picture.
            if not bundle_of(w["kCGWindowOwnerPID"]).startswith("com.deepseek."):
                return w, x, y
    raise No("那里没有窗口")


# ── Doing ──

PRESSED = ("AXButton", "AXCheckBox", "AXRadioButton", "AXLink", "AXMenuButton", "AXPopUpButton", "AXDisclosureTriangle", "AXTabButton")


def press(pid, x, y):
    """What is there is a button, or the like: press it."""
    err, el = AX.AXUIElementCopyElementAtPosition(AX.AXUIElementCreateApplication(pid), x, y, None)
    if err != 0 or el is None:
        return False
    err, role = AX.AXUIElementCopyAttributeValue(el, "AXRole", None)
    return err == 0 and role in PRESSED and AX.AXUIElementPerformAction(el, "AXPress") == 0


def mouse(w, kind, x, y, nth):
    """1 left down, 2 left up, 3 right down, 4 right up, 5 moved: for this window, wherever it is."""
    pid, number, b = w["kCGWindowOwnerPID"], w["kCGWindowNumber"], w["kCGWindowBounds"]
    e = NSEvent.mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure_(
        kind, (x - b["X"], b["Y"] + b["Height"] - y), 0, time.clock_gettime(time.CLOCK_UPTIME_RAW), number, None, nth, 0 if kind == 5 else nth, 1.0).CGEvent()
    Quartz.CGEventSetLocation(e, (x, y))
    # Whose it is: without all of these it goes nowhere.
    for field in (Quartz.kCGMouseEventWindowUnderMousePointer, Quartz.kCGMouseEventWindowUnderMousePointerThatCanHandleThisEvent, 51, 58):
        Quartz.CGEventSetIntegerValueField(e, field, number)
    Quartz.CGEventSetIntegerValueField(e, Quartz.kCGEventTargetUnixProcessID, pid)
    post(e, pid)
    time.sleep(0.04)


def awake(w, yes):
    """Let the app think it is (no longer) the one in front: a left click in one that is not is only taken as coming to it."""
    e = NSEvent.otherEventWithType_location_modifierFlags_timestamp_windowNumber_context_subtype_data1_data2_(
        13, (0, 0), 0, time.clock_gettime(time.CLOCK_UPTIME_RAW), w["kCGWindowNumber"], None, 1 if yes else 2, 0, 0)
    post(e.CGEvent(), w["kCGWindowOwnerPID"])
    time.sleep(0.08)


def click(w, x, y, button, times):
    pid, b = w["kCGWindowOwnerPID"], w["kCGWindowBounds"]
    right = button == "right"
    if DRY:
        done.append({"click": [round(x), round(y)], "button": button, "window": w["kCGWindowNumber"]})
        return
    if not right and times == 1 and press(pid, x, y):
        return
    behind = not right and front_pid() != pid
    if behind:
        awake(w, True)
        # In its title bar, where that does nothing: from then on its clicks count.
        top = b["X"] + b["Width"] / 2, b["Y"] + 4
        mouse(w, 1, *top, 1)
        mouse(w, 2, *top, 1)
    mouse(w, 5, x, y, 0)
    for n in range(1, times + 1):
        for kind in (3, 4) if right else (1, 2):
            mouse(w, kind, x, y, n)
    if behind:
        awake(w, False)


def key(keys, pid=None):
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
        post(e, pid, **({"key": keys} if is_down else {}))
        time.sleep(0.03)


def write(text, pid=None):
    for at in range(0, len(text), 16):
        for is_down in (True, False):
            e = Quartz.CGEventCreateKeyboardEvent(None, 0, is_down)
            Quartz.CGEventKeyboardSetUnicodeString(e, len(text[at : at + 16]), text[at : at + 16])
            post(e, pid, **({"type": text[at : at + 16]} if is_down else {}))
        time.sleep(0.02)


def allowed():
    return DRY or bool(Quartz.CGPreflightPostEventAccess())


def do(q):
    if not allowed():
        Quartz.CGRequestPostEventAccess()  # the system asks the person
        raise No("先在系统设置的「辅助功能」里允许 DSH")
    place, steps = q.get("on") or {}, q["steps"]
    for s in steps:
        if s["do"] == "wait":
            time.sleep(min(30, float(s["seconds"])))
        elif s["do"] == "click":
            click(*target(place, s["at"]), s.get("button", "left"), s.get("times", 1))
        else:
            # Keys go to the app that is watched; to whatever is in front when it is a whole screen. Only there can
            # they get among what the person is typing.
            pid = window_of(place)["kCGWindowOwnerPID"] if "window" in place else None
            if (pid is None or front_pid() == pid) and person() < q.get("still", 0.6) and not DRY:
                raise No("你正在用鼠标或键盘")
            key(s["keys"], pid) if s["do"] == "key" else write(s["text"], pid)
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
