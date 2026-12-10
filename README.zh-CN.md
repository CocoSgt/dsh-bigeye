<p align="center"><img src="docs/logo.png" width="120" alt="BigEye"></p>

# BigEye

[English](README.md) | 中文

DeepSeek Harness 插件。告诉它要盯什么，画面里一发生，就录下前后一段；拖进一段视频，不用播放，直接找出那些片段。

画面只在本机看，不上传。用的是开源模型 [LLaVA-OneVision-2.5-4B](https://huggingface.co/lmms-lab-encoder/LLaVA-OneVision-2.5-4B-Instruct)。

## 安装

在 DSH 里打开 **插件 → 安装第三方插件**，填 `dsh-bigeye`。需要 DSH 0.2.2 或更新。

## 用

1. 侧栏点「BigEye」→「一键准备」。电脑上什么都不用先装，约 12 GB，只有这一次；已经有的模型会直接用。
2. **盯直播**：选摄像头、屏幕、OBS 推流，或粘贴直播间 / RTSP 摄像头的地址。写上要盯的事，比如「有人走到门口」。发生时自动录下前后各 1 分钟（右上角可调 0 秒到 10 分钟），存到 `影片/BigEye`。
3. **找片段**：把视频拖进来。先粗看一遍，再细看，右边边看边出结果，点一下跳到那一秒。↑ ↓ 换片段，空格播放。

每件事可以调「灵敏 / 适中 / 严格」，调完立刻生效，不用重看。写法上，说**看得见的情况**最准：「有穿红衣服的人」比「有可疑的人」好。

Agent 也能用：`bigeye_status`、`bigeye_watch`、`bigeye_scan`、`bigeye_points`、`bigeye_cut`、`bigeye_stop`。

## 要求

- Apple 芯片的 Mac，或 Linux / Windows（最好有 NVIDIA 显卡）。0.1 版只在 Mac 上实测过，Linux 和 Windows 还没有。
- 输入源实测过 OBS 推流、网页直播和本地文件；摄像头和屏幕还没实测，遇到问题请提 issue。
- 内存至少 16 GB，建议 24 GB 以上：看的时候模型占约 11 GB，10 分钟不用自动退出。

## 快慢（MacBook Air M5）

- 盯直播：1 件事每次约 0.5–0.7 秒，每秒看一次；件数多或机器发烫时会慢到一两秒一次。
- 找片段：21 分钟的录像，粗看一遍 74 秒。画面没变化的地方不花时间。

短于 1 秒的动作可能漏掉：它每秒看一张，连着前两张一起判断。

## 开发

```bash
pnpm install && pnpm build      # 改完构建；测试 DSH 里会自动重载
pnpm typecheck && pnpm test     # watch.test.ts 会用 ffmpeg 真录 30 秒
```

- `engine/engine.py`：模型进程。每件事回答一个「是」的概率，不做决定。
- `src/watch.ts`：直播。ffmpeg 一边循环录 2 秒一段的小片，一边给出画面；触发后把前后的小片拼起来。
- `src/scan.ts`：文件。先隔一段看一次，答案变了的地方二分到秒，再逐步加密。
- `src/setup.ts`：一键准备。模型锁定在一个确定的版本，因为它自带会运行的代码。

## 许可

[PolyForm Noncommercial 1.0.0](LICENSE.md)：非商业用途免费。模型由 LMMs-Lab 以 Apache 2.0 发布。

请只盯你有权拍摄或观看的画面。
