/** Where pictures come from: cameras, the screen, network cameras, live pages, OBS, files. */
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { networkInterfaces } from 'node:os'
import { output, run } from './proc.ts'

/** camera/screen: value is the device. window: one app's window (bundle/number). url: any address. push: OBS sends here. replay: a file played as if live. */
export type Kind = 'camera' | 'screen' | 'window' | 'url' | 'push' | 'replay'
export interface Source { kind: Kind; value: string; title: string }

export interface Device { id: string; name: string; kind: 'camera' | 'screen' }

/** How ffmpeg opens a source. */
export interface Input {
  args: string[]
  /** Which of the inputs carries the sound, when there is any. */
  audio?: string
  /** The picture is H.264 already and can be kept as it comes. */
  copy: boolean
  title?: string
  /** A recorded video, not something live. */
  vod?: boolean
  /** What gives the pictures, through a pipe (a window). */
  feed?: ChildProcess
}

const QUEUE = ['-thread_queue_size', '1024']
/**
 * Live video on the web comes a few seconds at a time. Read it at about the speed it plays (a little faster, so
 * as not to fall behind): taken as it comes, all but the last picture of each batch would go by unseen.
 */
const WEB = ['-readrate', '1.05', '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5']

export async function devices(ffmpeg: string): Promise<Device[]> {
  if (process.platform === 'darwin') {
    const text = await output(ffmpeg, ['-hide_banner', '-f', 'avfoundation', '-list_devices', 'true', '-i', ''], { any: true, timeout: 8000 })
    const out: Device[] = []
    for (const line of text.split('\n')) {
      if (/audio devices:/i.test(line)) break
      const m = /\]\s+\[(\d+)\]\s+(.+?)\s*$/.exec(line)
      if (!m) continue
      const screen = /^Capture screen (\d+)$/.exec(m[2]!)
      // "a:b" separates picture and sound, so a name with a colon is opened by its number.
      out.push(screen ? { id: m[2]!, name: `屏幕${Number(screen[1]) ? ` ${Number(screen[1]) + 1}` : ''}`, kind: 'screen' } : { id: m[2]!.includes(':') ? m[1]! : m[2]!, name: m[2]!, kind: 'camera' })
    }
    // This computer's own camera ahead of a phone's, or a desk view.
    const far = (d: Device) => /^[“"].*[”"]|['’]s camera|桌上视角|desk view|iphone|ipad/i.test(d.name) ? 1 : 0
    return out.sort((a, b) => far(a) - far(b))
  }
  if (process.platform === 'win32') {
    const text = await output(ffmpeg, ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], { any: true, timeout: 8000 })
    const cams = [...text.matchAll(/"([^"]+)"\s*\(video\)/g)].map(m => ({ id: m[1]!, name: m[1]!, kind: 'camera' as const }))
    return [...cams, { id: 'desktop', name: '屏幕', kind: 'screen' }]
  }
  const cams = existsSync('/dev') ? readdirSync('/dev').filter(f => /^video\d+$/.test(f)) : []
  return [
    ...cams.map(f => {
      let name = f
      try { name = readFileSync(`/sys/class/video4linux/${f}/name`, 'utf8').trim() || f } catch {}
      return { id: `/dev/${f}`, name, kind: 'camera' as const }
    }),
    ...(process.env.DISPLAY ? [{ id: process.env.DISPLAY, name: '屏幕', kind: 'screen' as const }] : []),
  ]
}

/** This computer's address on the local network (what another machine's OBS sends to). */
export function lan(): string {
  for (const list of Object.values(networkInterfaces())) for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) return a.address
  return '127.0.0.1'
}

const VIDEO_FILE = /\.(mp4|mov|mkv|webm|avi|m4v|mpg|mpeg|wmv)(\?|$)/i
const DIRECT = /^(rtsps?|rtmps?|srt|udp|tcp|rtp):\/\/|\.(m3u8|flv|ts|mjpe?g)(\?|$)/i

export interface Ways { ffmpeg: string; python: string; rtmpPort: number; pushKey: string }

/** How to open a source now (a live page's address is looked up afresh each time: they expire). */
export async function open(s: Source, w: Ways, attempt = 0, seen: (window: WindowState) => void = () => {}): Promise<Input> {
  if (s.kind === 'window') return pipe(['stream', s.value], w, seen)
  // The screen without this app's own windows (else a page that shows the screen shows itself, and itself in that).
  const screen = process.platform === 'darwin' && s.kind === 'screen' && attempt < 2 && /(\d+)$/.exec(s.value)
  if (screen) try { return await pipe(['screen', screen[1]!], w, seen) } catch (err) { if (/屏幕录制/.test((err as Error).message)) throw err }
  if (s.kind === 'camera' || s.kind === 'screen') return { args: device(s, attempt), copy: false }
  if (s.kind === 'push') return { args: [...QUEUE, '-listen', '1', '-i', `rtmp://0.0.0.0:${w.rtmpPort}/live/${w.pushKey}`], audio: '0:a:0?', copy: true }
  if (s.kind === 'replay') return { args: ['-re', '-i', s.value], audio: '0:a:0?', copy: await h264(w.ffmpeg, ['-i', s.value]) }
  const url = s.value
  if (VIDEO_FILE.test(url) && /^https?:/i.test(url)) return { args: ['-i', url], copy: false, vod: true }
  if (DIRECT.test(url)) {
    const args = [...QUEUE, ...(/^rtsp/i.test(url) ? ['-rtsp_transport', 'tcp'] : /^https?:/i.test(url) ? WEB : []), '-i', url]
    return { args, audio: '0:a:0?', copy: await h264(w.ffmpeg, args) }
  }
  return page(url, w)
}

function device(s: Source, attempt: number): string[] {
  const screen = s.kind === 'screen'
  if (process.platform === 'darwin') {
    // Not every camera has 720p at 30: ask for less, then for whatever it gives.
    const size = screen ? ['-framerate', '15', '-capture_cursor', '1'] : [['-framerate', '30', '-video_size', '1280x720'], ['-framerate', '30'], []][Math.min(attempt, 2)]!
    return [...QUEUE, '-f', 'avfoundation', ...size, '-i', `${s.value}:none`]
  }
  if (process.platform === 'win32') return screen ? [...QUEUE, '-f', 'gdigrab', '-framerate', '15', '-i', 'desktop'] : [...QUEUE, '-f', 'dshow', '-rtbufsize', '256M', '-i', `video=${s.value}`]
  return screen ? [...QUEUE, '-f', 'x11grab', '-framerate', '15', '-i', s.value] : [...QUEUE, '-f', 'v4l2', '-framerate', '30', '-i', s.value]
}

// ── One app's window (macOS) ──

export interface Window { id: string; app: string; title: string; width: number; height: number; minimised?: boolean }
/** Whether the watched window can be seen; tucked: out of the person's way, at the edge of the screen. */
export type WindowState = 'shown' | 'tucked' | 'hidden'
const SCRIPT = fileURLToPath(new URL('../engine/window.py', import.meta.url))
/** What it takes to see one window, and to click: a few MB, fetched when first needed. */
export const MAC_PACKAGES = ['pyobjc-framework-ScreenCaptureKit', 'pyobjc-framework-Quartz', 'pyobjc-framework-CoreMedia', 'pyobjc-framework-Vision', 'pyobjc-framework-ApplicationServices']

/** The windows there are; asks for permission to record the screen, the first time. */
export async function windows(python: string): Promise<{ allowed: boolean; windows: Window[] }> {
  return JSON.parse(await output(python, [SCRIPT, 'list', '--ask'], { timeout: 20_000 }))
}
/** A picture of each, made one after the other. */
export const windowThumbs = (python: string, list: { id: string; file: string }[]) => output(python, [SCRIPT, 'thumbs', ...list.flatMap(x => [x.id, x.file])], { timeout: 30_000 })

/** May windows be moved? (A minimised one has no picture: it is put at the edge of the screen instead.) Asks, the first time. */
export const mayMove = async (python: string) => (JSON.parse(await output(python, [SCRIPT, 'allow'], { timeout: 15_000 })) as { allowed: boolean }).allowed

async function pipe(what: string[], w: Ways, seen: (state: WindowState) => void): Promise<Input> {
  const feed = run(w.python, ['-u', SCRIPT, ...what], { stdio: ['ignore', 'pipe', 'pipe'] })
  const size = await new Promise<{ width: number; height: number; fps: number }>((ok, no) => {
    let err = '', rest = ''
    const timer = setTimeout(() => { feed.kill('SIGKILL'); no(new Error('录不到这个画面')) }, 20_000)
    feed.stderr!.on('data', b => {
      err = (err + b).slice(-2000); rest += b
      const lines = rest.split('\n')
      rest = lines.pop()!
      for (const l of lines) if (l.startsWith('{')) try { const j = JSON.parse(l); if (j.width) { clearTimeout(timer); ok(j) } else if (j.window) seen(j.window) } catch {}
    })
    feed.on('error', e => { clearTimeout(timer); no(e) })
    feed.on('exit', code => { clearTimeout(timer); no(new Error(code === 3 ? '窗口关了，打开它就接着盯' : code === 4 ? '录不到屏幕：到系统设置里允许屏幕录制' : err.trim().split('\n').at(-1) || '录不到这个画面')) })
  })
  return { args: [...QUEUE, '-f', 'rawvideo', '-pixel_format', 'bgra', '-video_size', `${size.width}x${size.height}`, '-framerate', String(size.fps), '-i', 'pipe:0'], copy: false, feed }
}

async function h264(ffmpeg: string, args: string[]): Promise<boolean> {
  return /Video: h264/.test(await output(ffmpeg, ['-hide_banner', '-nostdin', ...args], { any: true, timeout: 20_000 }))
}

/** A web page with a video on it (YouTube, 哔哩哔哩, 抖音, …), through yt-dlp. */
async function page(url: string, w: Ways): Promise<Input> {
  let j: any
  try {
    j = JSON.parse(await output(w.python, ['-m', 'yt_dlp', '-J', '--no-playlist', '--no-warnings', '-f', 'b[height<=1080]/bv*[height<=1080]+ba/b/bv*', url], { timeout: 60_000 }))
  } catch (err) {
    const why = (err as Error).message.replace(/^ERROR:\s*/, '')
    throw new Error(/unsupported url/i.test(why) ? '这个地址里没有找到视频' : /not currently live|offline|未开播/i.test(why) ? '还没开播' : why)
  }
  const parts: any[] = j.requested_formats ?? [j]
  const args: string[] = []
  for (const f of parts) {
    const h = f.http_headers ?? j.http_headers ?? {}
    const head = Object.entries(h).filter(([k]) => /^(referer|origin|cookie)$/i.test(k)).map(([k, v]) => `${k}: ${v}\r\n`).join('')
    const agent = h['User-Agent']
    args.push(...QUEUE, ...(agent ? ['-user_agent', agent] : []), ...(head ? ['-headers', head] : []), ...WEB, '-i', f.url)
  }
  return { args, audio: parts.length > 1 ? '1:a:0?' : '0:a:0?', copy: /^avc|^h264/i.test(parts[0]?.vcodec ?? ''), title: j.title, vod: !j.is_live }
}

// ── Permission for the camera and the screen (macOS) ──
// A program this host starts counts as the app itself, so a small system script can read the app's
// permission and ask for it; the capture that follows is then allowed.
const AV = '$.NSBundle.bundleWithPath("/System/Library/Frameworks/AVFoundation.framework").load; const D = $.NSClassFromString("AVCaptureDevice");'
const jxa = (script: string, timeout: number) => new Promise<string>(r => execFile('osascript', ['-l', 'JavaScript', '-e', script], { timeout }, (e, out) => r(e ? '' : String(out).trim())))

/** Whether the camera may be used (asks, the first time). */
export async function cameraAllowed(): Promise<boolean> {
  if (process.platform !== 'darwin') return true
  const now = () => jxa(`${AV} String(D.authorizationStatusForMediaType("vide"))`, 10_000)
  if (await now() === '0') {
    await jxa(`${AV} let done = null; D.requestAccessForMediaTypeCompletionHandler("vide", ok => { done = ok });
      const end = Date.now() + 120000;
      while (done === null && Date.now() < end) $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.2)); ''`, 130_000)
  }
  const s = await now()
  return s !== '1' && s !== '2'
}

export function privacySettings(kind: 'camera' | 'screen' | 'hands'): void {
  if (process.platform === 'darwin') spawn('open', [`x-apple.systempreferences:com.apple.preference.security?${{ camera: 'Privacy_Camera', screen: 'Privacy_ScreenCapture', hands: 'Privacy_Accessibility' }[kind]}`], { stdio: 'ignore' }).on('error', () => {})
  if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', 'ms-settings:privacy-webcam'], { stdio: 'ignore' }).on('error', () => {})
}

/** Show a file in the Finder / Explorer. */
export function reveal(file: string): void {
  const [cmd, args] = process.platform === 'darwin' ? ['open', ['-R', file]] as const : process.platform === 'win32' ? ['explorer', [`/select,${file}`]] as const : ['xdg-open', [file.replace(/\/[^/]*$/, '')]] as const
  spawn(cmd, args, { stdio: 'ignore' }).on('error', () => {})
}

export const SOUNDS = ['ding', 'bell', 'alarm'] as const
export type Sound = typeof SOUNDS[number]
const MAC_SOUND = { ding: ['Glass', 1], bell: ['Ping', 3], alarm: ['Sosumi', 5] } as const

/** Make a sound: one ding, a bell rung three times, an alarm. */
export function play(sound: Sound): void {
  if (process.platform === 'darwin') {
    const [name, times] = MAC_SOUND[sound]
    execFile('/bin/sh', ['-c', `for i in ${Array.from({ length: times }, (_, i) => i).join(' ')}; do afplay -v 2 /System/Library/Sounds/${name}.aiff & sleep 0.45; done; wait`], () => {})
  } else if (process.platform === 'win32') {
    execFile('powershell', ['-NoProfile', '-Command', `1..${{ ding: 1, bell: 3, alarm: 6 }[sound]} | % { [console]::beep(${sound === 'alarm' ? 1400 : 1000}, 250); Start-Sleep -Milliseconds 120 }`], () => {})
  } else execFile('/bin/sh', ['-c', `f=/usr/share/sounds/freedesktop/stereo/${{ ding: 'message', bell: 'bell', alarm: 'alarm-clock-elapsed' }[sound]}.oga; paplay "$f" || pw-play "$f"`], () => {})
}

/** Say it aloud. */
export function say(text: string): void {
  if (process.platform === 'darwin') execFile('say', ['--', text], () => {})
  else if (process.platform === 'win32') execFile('powershell', ['-NoProfile', '-Command', 'Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).Speak($env:BIGEYE_SAY)'], { env: { ...process.env, BIGEYE_SAY: text } }, () => {})
  else execFile('spd-say', ['--', text], () => {})
}

export function notify(title: string, text: string): void {
  if (process.platform === 'darwin') execFile('osascript', ['-e', 'on run a', '-e', 'display notification (item 2 of a) with title (item 1 of a)', '-e', 'end run', title, text], () => {})
  else if (process.platform === 'linux') execFile('notify-send', [title, text], () => {})
}
