"""BigEye's eye: LLaVA-OneVision-2.5 answering "is this happening now?" about pictures.

A small local HTTP service the plugin starts and talks to. It never decides anything: for each watch
point it returns the probability that the model says yes; triggering, recording and scanning are the
plugin's job.

How one look works. The last few frames, a second apart, go into a model cache in the model's own video
format (``<2.0 seconds>`` + picture). Each watch point is then a short question asked on a *copy* of that
cache, and only the yes/no of its first token is read. A frame goes through the vision part once, and the
pictures are read once however many points there are. Only three frames: with a longer memory the model
answers about what it has seen, not about now (a bear long gone still counted as there).

    python engine.py --model DIR [--port 0] [--token T]

Prints one JSON line when the port is open ({"port": n}) and one per loading stage.
"""

from __future__ import annotations

import argparse
import base64
import copy
import io
import json
import os
import re
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
os.environ.setdefault("HF_HUB_OFFLINE", "1")

# How many frames (a second apart) stand before the moment asked about, so that actions can be told.
CONTEXT = 2
# Longest side the model sees, in pixels.
SIDE = 576
# The same when it has to say where something is.
FIND_SIDE = 960
MAX_SESSIONS = 4

YES = ("是", "Yes", "yes")
NO = ("否", "No", "no")


def say(**kw) -> None:
    print(json.dumps(kw, ensure_ascii=False), flush=True)


class Run:
    """What is kept of one source: its last few frames, already through the vision part."""

    def __init__(self) -> None:
        self.frames: list[tuple[float, object, object]] = []  # (t, features, patch positions)
        self.used = time.time()
        # The pictures last judged (tiny, grey) and what was said of them.
        self.held: list = []
        self.tinies: list = []  # of every frame in `frames`
        self.said: dict[str, float] = {}


    def forget(self, keep, t: float) -> None:
        """Drop the frames whose age at t does not pass."""
        kept = [i for i, f in enumerate(self.frames) if keep(t - f[0])]
        self.tinies = [self.tinies[i] for i in kept]
        self.frames = [self.frames[i] for i in kept]


class Eye:
    def __init__(self, model_dir: str, device: str | None = None) -> None:
        import torch
        from transformers import AutoModelForImageTextToText, AutoProcessor
        from transformers import dynamic_module_utils as dmu

        # The model's processor drops trust_remote_code and transformers then asks on the terminal; skip that.
        dmu.TIME_OUT_REMOTE_CODE = 0
        self.torch = torch
        self.device = device or (
            "cuda" if torch.cuda.is_available() else "mps" if torch.backends.mps.is_available() else "cpu"
        )
        dtype = torch.bfloat16
        if self.device == "cpu":
            try:
                torch.ones(2, 2, dtype=dtype) @ torch.ones(2, 2, dtype=dtype)
            except RuntimeError:
                dtype = torch.float32
        self.dtype = dtype
        self.processor = AutoProcessor.from_pretrained(model_dir, trust_remote_code=True)
        self.model = AutoModelForImageTextToText.from_pretrained(
            model_dir, trust_remote_code=True, dtype=dtype, attn_implementation="sdpa", device_map=self.device
        ).eval()
        self._faster_linear_attention()
        core = self.model.model
        self.core, self.lm, self.head = core, core.language_model, self.model.lm_head
        self.tok = self.processor.tokenizer
        self.module = sys.modules[type(core).__module__]
        self.merge = getattr(core.config.vision_config, "spatial_merge_size", 3)
        self.image_id = core.config.image_token_id
        self.yes = [self.tok.encode(x, add_special_tokens=False)[0] for x in YES]
        self.no = [self.tok.encode(x, add_special_tokens=False)[0] for x in NO]
        self.lock = threading.Lock()
        self.runs: dict[str, Run] = {}

    def _faster_linear_attention(self) -> None:
        """The pure-PyTorch linear attention walks in blocks of 64 whatever the length; 16 gives the same
        result with less work for the short inputs used here. CUDA with the fast kernels keeps those."""
        import functools

        lm = self.model.model.language_model
        for layer in getattr(lm, "layers", []):
            att = getattr(layer, "linear_attn", None)
            fn = getattr(att, "chunk_gated_delta_rule", None)
            if fn is not None and getattr(fn, "__name__", "") == "torch_chunk_gated_delta_rule":
                att.chunk_gated_delta_rule = functools.partial(fn, chunk_size=16)

    # -- pictures ---------------------------------------------------------------------------------

    def picture(self, image, side: int = SIDE):
        """A picture as (features, patch positions, how many tokens it takes)."""
        torch = self.torch
        w, h = image.size
        unit = 16 * self.merge
        scale = min(1.0, side / max(w, h))
        size = (max(unit, round(w * scale / unit) * unit), max(unit, round(h * scale / unit) * unit))
        if image.size != size:
            image = image.resize(size)
        out = self.processor.image_processor(images=[image], return_tensors="pt", do_resize=False)
        grid = out["image_grid_thw"]
        positions = self._patch_positions(grid)
        feats = self.core.get_image_features(
            out["pixel_values"].to(self.device), grid.to(self.device), patch_positions=positions.to(self.device)
        )
        feats = torch.cat(list(feats), 0).to(self.dtype)
        return feats, positions

    def _patch_positions(self, grid):
        name = self.module.__name__.rsplit(".", 1)[0] + ".video_processing_llava_onevision2_5"
        mod = sys.modules.get(name)
        if mod is None:
            mod = next(m for n, m in sys.modules.items() if n.endswith("video_processing_llava_onevision2_5"))
        pp = mod.build_patch_positions(grid, spatial_merge_size=self.merge)
        return pp.reshape(-1, 3)

    # -- the running cache ------------------------------------------------------------------------

    def _positions(self, ids: list[int], patch_positions):
        """3D positions of every token, as the model was trained with."""
        torch = self.torch
        tensor = torch.tensor([ids])
        pos, deltas = self.module._mrope_positions_from_patch_positions(
            tensor, torch.ones_like(tensor), torch.cat(patch_positions, 0), self.merge, self.image_id,
            self.core.config.video_token_id,
        )
        return pos

    def _forward(self, embeds, positions, cache):
        return self.lm(
            input_ids=None, inputs_embeds=embeds, position_ids=positions.to(self.device), past_key_values=cache,
            use_cache=True, return_dict=True,
        )

    def _embed(self, ids: list[int]):
        return self.core.get_input_embeddings()(self.torch.tensor([ids], device=self.device)).to(self.dtype)

    def _watch(self, frames, still: bool = False):
        """Read frames [(t, features, patch positions)]: (token ids, patch positions, cache)."""
        ids = self.tok.encode("<|im_start|>user\n", add_special_tokens=False)
        spans, pps = [], []
        for t, feats, pp in frames:
            # One picture by itself comes without a time, as the model was trained with.
            when = "" if still else f"<{t - frames[0][0]:.1f} seconds>"
            ids += self.tok.encode(f"{when}<|vision_start|>", add_special_tokens=False)
            spans.append((len(ids), feats))
            ids += [self.image_id] * feats.shape[0]
            ids += self.tok.encode("<|vision_end|>" if still else "<|vision_end|>\n", add_special_tokens=False)
            pps.append(pp)
        embeds = self._embed(ids)
        for at, feats in spans:
            embeds[0, at : at + feats.shape[0]] = feats
        return ids, pps, self._forward(embeds, self._positions(ids, pps), None).past_key_values

    def _ask(self, seen, question: str) -> float:
        ids, pps, cache = seen
        tail = self.tok.encode(f"{question}<|im_end|>\n<|im_start|>assistant\n", add_special_tokens=False)
        positions = self._positions(ids + tail, pps)[:, :, len(ids):]
        hidden = self._forward(self._embed(tail), positions, copy.deepcopy(cache)).last_hidden_state
        logits = self.head(hidden[:, -1:]).float()[0, -1]
        probs = self.torch.softmax(logits, -1)
        yes, no = probs[self.yes].sum().item(), probs[self.no].sum().item()
        return yes / (yes + no + 1e-9)

    def _tell(self, seen, question: str, longest: int = 40) -> str:
        """A short answer in words."""
        ids, pps, cache = seen
        cache = copy.deepcopy(cache)
        ids = ids + self.tok.encode(f"{question}<|im_end|>\n<|im_start|>assistant\n", add_special_tokens=False)
        done, out = len(seen[0]), []
        end = self.tok.convert_tokens_to_ids("<|im_end|>")
        while len(out) < longest:
            hidden = self._forward(self._embed(ids[done:]), self._positions(ids, pps)[:, :, done:], cache).last_hidden_state
            done = len(ids)
            nxt = int(self.head(hidden[:, -1:]).float()[0, -1].argmax())
            if nxt == end:
                break
            out.append(nxt)
            ids.append(nxt)
        return self.tok.decode(out)

    # -- what the plugin asks ---------------------------------------------------------------------

    def look(self, run: Run, frames, points: list[str]) -> list[float]:
        """Add frames [(t, image)] (oldest first) and answer every point about the last one."""
        with self.torch.inference_mode():
            run.used = time.time()
            # Nothing in the pictures differs from all of those the last answer was about: it still holds.
            # (A camera on an empty room costs nothing, and neither do the still parts of a recording.)
            new = [shrink(im) for _, im in frames]
            if run.held and all(p in run.said for p in points) and all(same(x, y) for x in new for y in run.held):
                if run.frames:
                    later = frames[-1][0] - run.frames[-1][0]
                    run.frames = [(t + later, f, pp) for t, f, pp in run.frames]
                return [run.said[p] for p in points]
            run.frames += [(t, *self.picture(im)) for t, im in frames]
            run.tinies = (run.tinies + new)[-len(run.frames):]
            del run.frames[: -(CONTEXT + 1)], run.tinies[: -(CONTEXT + 1)]
            if not points:
                return []
            seen = self._watch(run.frames)
            run.held = list(run.tinies)
            run.said = {p: round(self._ask(seen, question(p)), 4) for p in points}
            return [run.said[p] for p in points]

    def find(self, jpeg: bytes, thing: str) -> list[int] | None:
        """Where a thing is in a picture: left, top, right, bottom in thousandths. None when it is not there."""
        from PIL import Image

        with self.lock, self.torch.inference_mode():
            image = Image.open(io.BytesIO(jpeg)).convert("RGB")
            seen = self._watch([(0.0, *self.picture(image, FIND_SIDE))], still=True)
            # Asked for the place of something that is not there, the model names one all the same.
            if self._ask(seen, f"画面里有没有{thing}？只回答“是”或“否”。") < 0.5:
                return None
            m = re.findall(r"\d+(?:\.\d+)?", self._tell(seen, f"请给出“{thing}”在画面里的边界框坐标，格式 [x1, y1, x2, y2]。"))
            if len(m) < 4:
                return None
            box = [float(v) for v in m[:4]]
            if max(box) <= 1:
                box = [v * 1000 for v in box]
            box = [min(1000, round(v)) for v in box]
            return box if box[2] > box[0] and box[3] > box[1] else None

    def session(self, sid: str) -> Run:
        if sid not in self.runs and len(self.runs) >= MAX_SESSIONS:
            self.runs.pop(min(self.runs, key=lambda k: self.runs[k].used))
        return self.runs.setdefault(sid, Run())

    def tick(self, sid: str, t: float, jpeg: bytes, points: list[str]) -> list[float]:
        from PIL import Image

        image = Image.open(io.BytesIO(jpeg)).convert("RGB")
        with self.lock:
            run = self.session(sid)
            # After a gap (a dropped stream, a busy machine) the old pictures are no longer "just now".
            run.forget(lambda age: 0 < age <= 6, t)
            return self.look(run, [(t, image)], points)


def shrink(image):
    import numpy as np

    return np.asarray(image.convert("L").resize((64, 36), 4), dtype="float32")


def same(a, b) -> bool:
    """No part of the picture differs by more than noise does."""
    return float(abs(a - b).max()) < 7.0


def question(point: str) -> str:
    return f"这是一段监控画面，最后一帧是现在。现在画面里是否出现这种情况：{point}？只回答“是”或“否”。"


class Film:
    """A video file, read at any second. One reader per file, kept open."""

    def __init__(self, path: str) -> None:
        import cv2

        self.cv2, self.path = cv2, path
        self.cap = cv2.VideoCapture(path)
        if not self.cap.isOpened():
            raise ValueError("这个视频打不开")
        self.fps = self.cap.get(cv2.CAP_PROP_FPS) or 25.0
        self.count = int(self.cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        self.size = (int(self.cap.get(cv2.CAP_PROP_FRAME_WIDTH)), int(self.cap.get(cv2.CAP_PROP_FRAME_HEIGHT)))
        self.duration = self.count / self.fps if self.count > 0 else 0.0
        self.at = -1  # index of the next frame the reader would give

    def frame(self, t: float):
        """The picture at t seconds (RGB array), or None past the end."""
        index = max(0, int(round(t * self.fps)))
        if self.count:
            index = min(index, self.count - 1)
        ahead = index - self.at
        # A little ahead: walking there is quicker (and surer) than seeking.
        if not 0 <= ahead <= self.fps * 1.5:
            self.cap.set(self.cv2.CAP_PROP_POS_FRAMES, index)
            self.at = index
        while self.at < index:
            if not self.cap.grab():
                return None
            self.at += 1
        ok, bgr = self.cap.read()
        self.at += 1
        if not ok:
            return None
        h, w = bgr.shape[:2]
        scale = min(1.0, SIDE / max(w, h))
        if scale < 1:
            bgr = self.cv2.resize(bgr, (round(w * scale), round(h * scale)), interpolation=self.cv2.INTER_AREA)
        return bgr[:, :, ::-1]


class Scanner:
    """Looks at chosen seconds of a file. Seconds given in order share the model's cache."""

    def __init__(self, eye: Eye) -> None:
        self.eye, self.films, self.runs, self.last = eye, {}, {}, {}

    def film(self, path: str) -> Film:
        if path not in self.films:
            if len(self.films) > 3:
                self.films.pop(next(iter(self.films)))
            self.films[path] = Film(path)
        return self.films[path]

    def look(self, path: str, t: float, points: list[str]) -> list[float] | None:
        from PIL import Image

        with self.eye.lock:
            film = self.film(path)
            run = self.runs.setdefault(path, Run())
            run.forget(lambda age: 0 < age <= CONTEXT + 0.6, t)
            have = [f[0] for f in run.frames]
            times = [x for x in (t - k for k in range(CONTEXT, -1, -1)) if x >= 0 and all(abs(x - h) > 0.4 for h in have)]
            frames = []
            for x in times:
                rgb = film.frame(x)
                if rgb is not None:
                    frames.append((x, Image.fromarray(rgb)))
            if not frames:
                return None
            return self.eye.look(run, frames, points)


def serve(eye_box: dict, port: int, token: str) -> None:
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *a):  # quiet
            pass

        def reply(self, status: int, body: dict) -> None:
            data = json.dumps(body, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            self.reply(200, {k: eye_box.get(k) for k in ("stage", "device", "error")})

        def do_POST(self):
            body = self.rfile.read(int(self.headers.get("content-length") or 0))
            if token and self.headers.get("x-token") != token:
                return self.reply(403, {"error": "token"})
            eye: Eye | None = eye_box.get("eye")
            if eye is None:
                return self.reply(503, {"error": eye_box.get("error") or "loading", "stage": eye_box.get("stage")})
            try:
                q = json.loads(body or b"{}")
                started = time.time()
                points = [str(p) for p in q.get("points", [])]
                if self.path == "/tick":
                    scores = eye.tick(str(q["session"]), float(q["t"]), base64.b64decode(q["jpeg"]), points)
                elif self.path == "/file":
                    film = eye_box["scanner"].film(q["path"])
                    return self.reply(200, {"duration": film.duration, "fps": film.fps, "size": film.size})
                elif self.path == "/look":
                    scores = eye_box["scanner"].look(q["path"], float(q["t"]), points)
                elif self.path == "/find":
                    return self.reply(200, {"box": eye.find(base64.b64decode(q["jpeg"]), str(q["thing"]))})
                elif self.path == "/forget":
                    with eye.lock:
                        eye.runs.pop(str(q.get("session")), None)
                        eye_box["scanner"].runs.pop(q.get("path"), None)
                        eye_box["scanner"].films.pop(q.get("path"), None)
                    return self.reply(200, {})
                else:
                    return self.reply(404, {"error": "no such route"})
                self.reply(200, {"scores": scores, "ms": round((time.time() - started) * 1000)})
            except Exception as err:  # noqa: BLE001 - one bad picture must not end the service
                self.reply(400, {"error": f"{type(err).__name__}: {err}"})

    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.daemon_threads = True
    say(port=server.server_address[1])
    threading.Thread(target=server.serve_forever, daemon=True).start()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True)
    ap.add_argument("--port", type=int, default=0)
    ap.add_argument("--token", default="")
    ap.add_argument("--device", default=None)
    a = ap.parse_args()
    box: dict = {"stage": "loading"}
    serve(box, a.port, a.token)
    try:
        started = time.time()
        eye = Eye(a.model, a.device)
        box.update(eye=eye, scanner=Scanner(eye), device=eye.device, stage="ready")
        say(ready=True, device=eye.device, seconds=round(time.time() - started, 1))
    except Exception as err:  # noqa: BLE001
        box.update(stage="failed", error=f"{type(err).__name__}: {err}")
        say(error=box["error"])
        sys.exit(1)
    # The plugin holds our stdin open; when it goes away, so do we.
    try:
        while sys.stdin.read(1024):
            pass
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
