"""The parts of the engine that do not need the model: when an answer may stand for the next picture.

    python test/engine_test.py      (with numpy and pillow)
"""
import sys
from contextlib import nullcontext
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent / "engine"))
sys.dont_write_bytecode = True
import engine as E  # noqa: E402
from PIL import Image, ImageDraw  # noqa: E402

looks = []


class FakeTorch:
    inference_mode = staticmethod(nullcontext)


eye = E.Eye.__new__(E.Eye)
eye.torch = FakeTorch
eye.picture = lambda im: (im, None)
eye._watch = lambda frames: (looks.append([f[0] for f in frames]), frames)[1]
eye._ask = lambda seen, q: 0.9 if any(im.info.get("bear") for _, im, _ in seen) else 0.05


def picture(bear: bool):
    im = Image.new("RGB", (576, 324), (60, 70, 60))
    if bear:
        ImageDraw.Draw(im).rectangle((300, 200, 340, 225), fill=(10, 10, 10))
        im.info["bear"] = True
    return im


run, said = E.Run(), []
for t, bear in enumerate([0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0]):
    run.forget(lambda age: 0 < age <= 6, t)
    said.append(eye.look(run, [(float(t), picture(bool(bear)))], ["动物"])[0])
print(said, len(looks))
assert said[5:7] == [0.9, 0.9], "seen at once"
assert said[7] == said[8] == 0.9, "still among the last three pictures"
assert said[9:] == [0.05] * 4, "and gone once it is not (the answer with it in must not stand)"
assert len(looks) < len(said), "a picture that does not change is not looked at again"
assert len(run.frames) == len(run.tinies) == 3
assert run.frames[-1][0] == 12.0, "time goes on all the same"
print("ok")
