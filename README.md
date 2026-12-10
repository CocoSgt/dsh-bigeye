<p align="center"><img src="docs/logo.png" width="120" alt="BigEye"></p>

# BigEye

English | [中文](README.zh-CN.md)

A DeepSeek Harness plugin that watches for you. Say what to look for; the moment it happens, the minutes before and after are saved. Or drop in a video and get the moments you want without playing it.

Everything is watched on your own computer and nothing is uploaded. It uses the open model [LLaVA-OneVision-2.5-4B](https://huggingface.co/lmms-lab-encoder/LLaVA-OneVision-2.5-4B-Instruct).

## Install

In DSH, open **Plugins → Install third-party plugin** and enter `dsh-bigeye`. Needs DSH 0.2.2 or later. The interface is in Chinese for now.

## Use

1. Click **BigEye** in the sidebar, then the one button there (一键准备). Nothing has to be installed beforehand: it fetches its own Python, packages, ffmpeg and the model, about 12 GB, once. A copy of the model you already have is used as it is.
2. **Live**: one app's window (Mac), the whole screen, a camera, a stream pushed from OBS, or the address of a live room or RTSP camera. Write what to look for, such as “someone walks up to the door”. Each time it happens, 1 minute before and after is saved to `Movies/BigEye` (0 seconds to 1 hour, in the settings). It can also ring, or say it aloud.
   - Going **back** only leaves the page: it goes on watching. **Pause** is a rest. After **End**, all of it can still be looked back at on the timeline.
   - A window that is covered is seen all the same. A minimised one is kept at the edge of the screen, a sliver of it showing (this needs the Accessibility permission), and put back in the end.
3. **Files**: drop a video in and write what to look for. It lists what it finds as it goes; click one and only that is played.
4. **Acting on it** (Mac): tell DSH “when … happens, click it for me”. It is done in that app, in the background: your pointer does not move and no window comes to the front. Only what was seen and done is kept, no film. Once it has worked it is remembered. The person has to turn this on in BigEye's settings first. It does not get past human verification and does not pay for anything; most online games forbid automation and may ban you for it.

Each thing to look for can be set to sensitive, normal or strict, and the list changes at once. Describe what can be **seen**: “someone in red” works better than “someone suspicious”.

The agent can use it too: `bigeye_status`, `bigeye_watch`, `bigeye_scan`, `bigeye_points`, `bigeye_find`, `bigeye_action`, `bigeye_cut`, `bigeye_stop`.

## Needs

- A Mac with Apple silicon, or Linux / Windows (an NVIDIA card is best). Version 0.1 has only been tried on a Mac.
- OBS, web live streams and local files have been tried. App windows, the screen, cameras and acting have been tried little; please open an issue if they fail.
- 16 GB of memory, better 24 GB: the model takes about 11 GB while watching and leaves after 10 idle minutes.

## Speed (MacBook Air M5)

- Live: one look takes 0.5–0.7 s for one thing to look for, once a second. More things, or a hot machine, make it one look every second or two.
- Files: a 21-minute recording is looked through once in 74 s. Stretches where nothing changes cost nothing.

Anything shorter than a second can be missed: it looks at one picture a second, together with the two before it.

## Development

```bash
pnpm install && pnpm build
pnpm typecheck && pnpm test     # watch.test.ts really records for 30 s with ffmpeg
```

- `engine/engine.py`: the model. Answers each question with how likely “yes” is; decides nothing.
- `src/watch.ts`: live. One ffmpeg records 2-second pieces in a ring and hands out pictures; a hit joins the pieces around it.
- `src/scan.ts`: files. Looks far apart first, halves its way to the second where the answer changes, then fills in.
- `src/setup.ts`: the one-click setup. The model is pinned to one revision, because it comes with code that runs.

## License

[PolyForm Noncommercial 1.0.0](LICENSE.md): free for noncommercial use. The model is published by LMMs-Lab under Apache 2.0.

Only watch what you have the right to film or view.
