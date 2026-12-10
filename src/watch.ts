/**
 * Watching a live source. One ffmpeg gives two things: the recording, as two-second pieces in a ring (so the
 * minute before a trigger is already there when it comes), and small pictures, for the page and for the model.
 */
import type { ChildProcess } from 'node:child_process'
import type { ServerResponse } from 'node:http'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Engine } from './engine.ts'
import { output, places, run, sleep } from './proc.ts'
import { type Note, place } from './act.ts'
import { ffmpeg } from './setup.ts'
import { lan, notify, open, play, say, type Input, type Source, type Ways } from './source.ts'
import { QUICK } from './quick.ts'
import { active, type Clip, LEVELS, newId, type Point, type Store } from './store.ts'

/** A recording goes on while its trigger lasts, up to this; then a new one starts. */
const LONGEST_MS = 10 * 60_000
/** When a recording begun at `at` ends, with its trigger last seen at `t`. One sighting is always followed by all of `post`. */
export const until = (at: number, t: number, post: number) => Math.min(t + post, at + Math.max(LONGEST_MS, post))
/** Pieces older than the minutes before are dropped, with this much to spare. */
const SPARE_MS = 20_000
/** How long scores are kept for the timeline. */
const HISTORY_MS = 12 * 3600_000
/** Small pictures kept of the whole watch, to look back at: one every two seconds, and no more than this. */
const FRAME_S = 2, FRAMES = 3600

export interface Tick { t: number; s: Record<string, number> }
/** What was seen, and what was done about it. */
export interface Entry { t: number; pointId?: string; what?: string; did?: string; ok?: boolean; why?: string }
interface Piece { file: string; from: number; to: number }

/** `ended` is over, and can be looked back at; `paused` is not looking for now. */
export type WatchState = 'opening' | 'waiting' | 'running' | 'retrying' | 'paused' | 'ended' | 'failed'

/** Where a point stands: whether it is happening, and since when it has not been seen. */
export class Trigger {
  on = false
  private misses = 0
  /** Feed a score; true when it has just begun. */
  feed(score: number, level: number): boolean {
    if (score >= level) {
      this.misses = 0
      if (this.on) return false
      return (this.on = true)
    }
    // Two clear misses in a row, so a flicker does not make two events of one.
    if (this.on && score < level * 0.75 && ++this.misses >= 2) { this.on = false; this.misses = 0 }
    return false
  }
}

export class Watch {
  readonly id: string = newId()
  state: Exclude<WatchState, 'paused'> = 'opening'
  error?: string
  startedAt = Date.now()
  endedAt?: number
  ticks: Tick[] = []
  /** What is looked for in this picture. */
  points: Point[]
  /** When it was not looking: from, to (null: still). */
  pauses: [number, number | null][] = []
  /** What was seen and done. */
  log: Entry[] = []
  private keys: string[] = []
  /** Something is (or was) done by itself here: then no pictures are kept. */
  acted = false
  private actedAt = 0
  /** The watched window: to be seen, tucked away at the edge of the screen, or not to be seen at all. */
  window?: 'shown' | 'tucked' | 'hidden'
  /** How long the last look took. */
  ms = 0
  pushUrl?: string
  private ff?: ChildProcess
  private attempts = 0
  private ended = false
  private frame?: { at: number; jpeg: Buffer }
  private seen = 0
  private readonly viewers = new Set<ServerResponse>()
  private readonly triggers = new Map<string, Trigger>()
  private readonly told = new Map<string, number>()
  private active?: Clip
  private clock?: NodeJS.Timeout
  private readonly ring: string
  private readonly frames: string
  private runNo = 0
  /** When each run of ffmpeg gave its first picture. */
  private readonly begun = new Map<number, number>()
  private finishing = new Set<Promise<void>>()

  constructor(readonly source: Source, private readonly o: {
    dataDir: string
    store: Store
    engine: Engine
    ways(): Ways
    log(msg: string): void
    /** What is done when something is seen. */
    act?: { seen(pointId: string): void; feed(grey: Buffer): void; acting: boolean }
  }, points: Point[] = [], old?: Saved) {
    this.points = points
    if (old) {
      this.id = old.id
      Object.assign(this, { startedAt: old.startedAt, endedAt: old.endedAt, pauses: old.pauses, ticks: old.ticks, points: old.points, log: old.log ?? [], acted: !!old.acted })
      this.state = 'ended'; this.ended = true
    }
    this.ring = join(places(o.dataDir).ring, this.id)
    this.frames = join(places(o.dataDir).watch, this.id)
  }

  /** The one that was watched last, to look back at. What is left of others is cleared away. */
  static last(o: ConstructorParameters<typeof Watch>[1]): Watch | undefined {
    const dir = places(o.dataDir).watch
    let found: Saved | undefined
    for (const id of existsSync(dir) ? readdirSync(dir) : []) {
      let s: Saved | undefined
      try { s = JSON.parse(readFileSync(join(dir, id, 'watch.json'), 'utf8')) } catch {}
      if (s?.id === id && (!found || s.endedAt > found.endedAt)) { if (found) rmSync(join(dir, found.id), { recursive: true, force: true }); found = s }
      else rmSync(join(dir, id), { recursive: true, force: true })
    }
    return found && new Watch(found.source, o, found.points, found)
  }

  /** Nothing more is wanted of it. */
  discard(): void { rmSync(this.frames, { recursive: true, force: true }) }

  get over(): boolean { return this.ended }
  get paused(): boolean { return !this.ended && !!this.pauses.length && this.pauses.at(-1)![1] === null }

  /** Not looking for a while. The picture stays, so going on takes no time. */
  pause(): void {
    if (this.ended || this.paused) return
    this.pauses.push([Date.now(), null])
    // What is being recorded ends here (and is saved once the piece holding its end is complete).
    if (this.active) this.active.to = Math.min(this.active.to, Date.now())
    this.triggers.clear()
  }
  resume(): void { if (this.paused) this.pauses.at(-1)![1] = Date.now() }

  start(): void {
    mkdirSync(this.ring, { recursive: true })
    mkdirSync(this.frames, { recursive: true })
    this.clock = setInterval(() => this.every(), 1000)
    void this.capture()
    void this.look()
  }

  /** It is over (or, with a reason, it failed). What was seen can still be looked at. */
  async stop(why?: string): Promise<void> {
    if (this.ended) return
    this.resume()
    this.ended = true
    this.endedAt = Date.now()
    this.state = why ? 'failed' : 'ended'
    this.error = why
    this.window = undefined
    const ff = this.ff
    this.ff = undefined
    ff?.kill('SIGTERM')
    if (ff && ff.exitCode === null) await Promise.race([new Promise(r => ff.once('exit', r)), sleep(3000)])
    for (const v of this.viewers) v.end()
    if (this.active) this.finish(true)
    await Promise.allSettled(this.finishing)
    clearInterval(this.clock)
    this.o.engine.forget({ session: this.id })
    rmSync(this.ring, { recursive: true, force: true })
    if (why) return
    const s: Saved = { id: this.id, source: this.source, startedAt: this.startedAt, endedAt: this.endedAt, pauses: this.pauses, points: this.points, ticks: this.ticks, log: this.log, acted: this.acted }
    try { writeFileSync(join(this.frames, 'watch.json'), JSON.stringify(s)) } catch {}
  }

  // ── Capture ──

  private async capture(): Promise<void> {
    let input: Input
    try {
      input = await open(this.source, this.o.ways(), this.attempts, w => { this.window = w })
      if (this.ended) { if (input.feed) endFeed(input.feed); return }
      if (input.vod) { await this.stop('这是录好的视频，请拖进来扫读'); return }
      if (input.title && /^https?:/.test(this.source.title)) this.source.title = input.title
    } catch (err) { this.again((err as Error).message); return }
    if (this.source.kind === 'push') {
      const w = this.o.ways()
      this.pushUrl = `rtmp://${lan()}:${w.rtmpPort}/live`
      this.state = 'waiting'
    }
    const run1 = ++this.runNo
    const bin = ffmpeg(this.o.dataDir)
    const encode = process.platform === 'darwin' ? ['-c:v', 'h264_videotoolbox', '-b:v', '5M', '-pix_fmt', 'yuv420p'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p']
    const quick = !!this.o.act && place(this.source) !== undefined
    const ff = run(bin, [
      '-hide_banner', '-loglevel', 'warning', '-nostdin', '-y', ...input.args,
      '-map', '0:v:0', ...(input.audio ? ['-map', input.audio, '-c:a', 'aac', '-b:a', '128k'] : []),
      ...(input.copy ? ['-c:v', 'copy'] : [...encode, '-r', '25', '-g', '50']),
      '-f', 'segment', '-segment_time', '2', '-segment_format', 'mpegts', '-reset_timestamps', '1', join(this.ring, `${String(run1).padStart(4, '0')}-%08d.ts`),
      '-map', '0:v:0', '-an', '-vf', "fps=6,scale='min(1280,iw)':-2", '-q:v', '5', '-f', 'mjpeg', 'pipe:1',
      '-map', '0:v:0', '-an', '-vf', `fps=1/${FRAME_S},scale='min(960,iw)':-2`, '-q:v', '6', '-f', 'image2', '-strftime', '1', join(this.frames, '%Y%m%d%H%M%S.jpg'),
      ...(quick ? ['-map', '0:v:0', '-an', '-vf', `fps=${QUICK.fps},scale=${QUICK.width}:${QUICK.height},format=gray`, '-f', 'rawvideo', 'pipe:3'] : []),
    ], { stdio: [input.feed ? 'pipe' : 'ignore', 'pipe', 'pipe', ...(quick ? ['pipe' as const] : [])] })
    this.ff = ff
    input.feed?.stdout!.pipe(ff.stdin!)
    if (quick) {
      const size = QUICK.width * QUICK.height
      let grey: Buffer = Buffer.alloc(0)
      ;(ff.stdio[3] as NodeJS.ReadableStream).on('data', (b: Buffer) => {
        grey = grey.length ? Buffer.concat([grey, b]) : b
        // Only the newest counts, should it not keep up.
        for (; grey.length >= size; grey = grey.subarray(size)) if (grey.length < size * 4 && !this.paused) this.o.act!.feed(Buffer.from(grey.subarray(0, size)))
      })
    }
    let buf: Buffer = Buffer.alloc(0), tail = ''
    const begun = Date.now()
    ff.stdout!.on('data', (b: Buffer) => {
      buf = buf.length ? Buffer.concat([buf, b]) : b
      for (;;) {
        const end = buf.indexOf(Buffer.from([0xff, 0xd9]))
        if (end < 0) break
        const start = buf.indexOf(Buffer.from([0xff, 0xd8]))
        if (start >= 0 && start < end) this.picture(buf.subarray(start, end + 2))
        buf = buf.subarray(end + 2)
      }
    })
    ff.stderr!.on('data', b => {
      tail = (tail + b).slice(-3000)
      // ffmpeg's RTMP listener only warns about a wrong stream key and records it anyway.
      if (/Unexpected stream/.test(String(b))) ff.kill('SIGKILL')
    })
    // A camera that opens but never sends a picture (macOS: not allowed to).
    const silent = setTimeout(() => {
      if (this.ff === ff && !this.frame && (this.source.kind === 'camera' || this.source.kind === 'screen')) ff.kill('SIGKILL')
    }, 12_000)
    ff.on('exit', code => {
      clearTimeout(silent)
      if (input.feed) endFeed(input.feed)
      if (this.ff !== ff) return
      this.ff = undefined
      if (Date.now() - begun > 30_000) this.attempts = 0
      if (this.source.kind === 'replay' && code === 0) { void this.stop(); return }
      if (this.source.kind === 'window') { this.again('窗口关了，打开它就接着盯'); return }
      this.again(plain(tail, this.source) ?? (code ? `画面断了（${code}）` : '画面断了'))
    })
  }

  /** The picture went away: try again, less and less often, until told to stop. */
  private again(why: string): void {
    if (this.ended) return
    this.attempts++
    this.o.log(`watch: ${why}`)
    if (this.source.kind === 'push') { this.state = 'waiting'; setTimeout(() => void this.capture(), 500); return }
    // Never had a picture: say what is wrong instead of trying for ever.
    if (!this.seen && this.attempts >= 3) { void this.stop(why); return }
    this.state = this.seen ? 'retrying' : 'opening'
    this.error = why
    setTimeout(() => { if (!this.ended) void this.capture() }, Math.min(30_000, 1000 * 2 ** Math.min(this.attempts - 1, 5)))
  }

  private picture(jpeg: Buffer): void {
    if (this.ended) return
    this.frame = { at: Date.now(), jpeg }
    this.seen++
    if (!this.begun.has(this.runNo)) this.begun.set(this.runNo, Date.now())
    if (this.state !== 'running') { this.state = 'running'; this.error = undefined }
    for (const v of this.viewers) if (v.writableLength < 2e6) send(v, jpeg)
  }

  /** The newest picture, unless it is an old one. */
  now(): Buffer | undefined { return this.frame && Date.now() - this.frame.at < 5000 ? this.frame.jpeg : undefined }

  /** Show the picture on a page for as long as it stays. */
  view(res: ServerResponse): void {
    res.writeHead(200, { 'content-type': 'multipart/x-mixed-replace; boundary=frame', 'cache-control': 'no-store' })
    this.viewers.add(res)
    res.on('close', () => this.viewers.delete(res))
    if (this.frame) send(res, this.frame.jpeg)
  }

  // ── Looking ──

  private async look(): Promise<void> {
    let last = 0
    while (!this.ended) {
      const f = this.frame, points = active(this.points)
      if (this.paused || !f || f.at === last || !points.length || Date.now() - f.at > 5000) { await sleep(200); continue }
      const started = Date.now()
      last = f.at
      try {
        const r = await this.o.engine.tick(this.id, (f.at - this.startedAt) / 1000, f.jpeg, points.map(p => p.text))
        if (this.ended) return
        if (this.paused) continue
        this.ms = Date.now() - started
        const s: Record<string, number> = {}
        points.forEach((p, i) => { s[p.id] = r.scores[i]! })
        this.ticks.push({ t: f.at, s })
        while (this.ticks.length && f.at - this.ticks[0]!.t > HISTORY_MS) this.ticks.shift()
        this.judge(f.at, f.jpeg, s)
      } catch (err) {
        if (this.ended) return
        this.o.log(`look: ${(err as Error).message}`)
        await sleep(3000)
      }
      await sleep(Math.max(0, 1000 - (Date.now() - started)))
    }
  }

  private judge(t: number, jpeg: Buffer, s: Record<string, number>): void {
    for (const p of active(this.points)) {
      const score = s[p.id]
      if (score === undefined) continue
      let tr = this.triggers.get(p.id)
      if (!tr) this.triggers.set(p.id, (tr = new Trigger()))
      const began = tr.feed(score, LEVELS[p.level])
      if (began) { this.o.log(`trigger: ${p.text} ${score}`); this.note({ key: p.id, pointId: p.id, what: p.text }); this.tell(p); this.o.act?.seen(p.id) }
      // Goes on: what is being recorded lasts as long. (Also starts the next one when the longest was reached.)
      if (tr.on && p.then.record) this.record(t, p.id, p.text, jpeg, began)
    }
  }

  /** Write down what was seen, or what was done about it. */
  note(n: Note): void {
    const { key, ...e } = n, now = Date.now()
    // What is done belongs with what was seen just before.
    const at = e.did ? this.keys.lastIndexOf(key) : -1, was = this.log[at]
    if (was && !was.did && now - was.t < 20_000) Object.assign(was, e)
    else { this.log.push({ t: now, ...e }); this.keys.push(key) }
    if (this.log.length > 2000) { this.log.shift(); this.keys.shift() }
  }

  /** Let the person know, wherever they are looking. */
  private tell(p: Point): void {
    // Something that comes and goes does not ring all the time.
    if (Date.now() - (this.told.get(p.id) ?? 0) < 10_000) return
    this.told.set(p.id, Date.now())
    if (p.then.sound) play(p.then.sound)
    if (p.then.say) setTimeout(() => say(p.text), p.then.sound ? 900 : 0)
    if (this.o.store.data.settings.notify) notify('BigEye', `${p.text}（${this.source.title}）`)
  }

  /** Is this point happening now? */
  happening(pointId: string): boolean { return this.triggers.get(pointId)?.on ?? false }

  // ── Recording ──

  private record(t: number, pointId: string, name: string, jpeg: Buffer, began: boolean): void {
    const { store } = this.o, { pre, post } = store.data.settings
    if (!this.active) {
      const before = store.data.clips.find(c => c.source === this.source.title && c.to > t - pre * 1000 && c.at >= this.startedAt)
      const c: Clip = {
        id: newId(), at: t, names: [name], pointIds: [pointId], source: this.source.title, watch: this.id, state: 'recording',
        from: Math.max(t - pre * 1000, before ? Math.min(before.to, t) : 0, this.startedAt, this.pauses.at(-1)?.[1] ?? 0), to: t + post * 1000,
      }
      this.active = c
      store.data.clips.unshift(c)
      mkdirSync(places(this.o.dataDir).thumbs, { recursive: true })
      writeFileSync(join(places(this.o.dataDir).thumbs, `${c.id}.jpg`), jpeg)
      store.save()
      return
    }
    const c = this.active
    c.to = Math.max(c.to, until(c.at, t, post * 1000))
    if (began && !c.pointIds.includes(pointId)) {
      c.pointIds.push(pointId); c.names.push(name)
      store.save()
    }
  }

  /** The finished pieces of the ring, oldest first, with the time each covers. */
  private pieces(): Piece[] {
    const files = existsSync(this.ring) ? readdirSync(this.ring).filter(f => f.endsWith('.ts')).sort() : []
    const out: Piece[] = []
    files.forEach((f, i) => {
      // The newest is still being written.
      if (i === files.length - 1 && this.ff) return
      let at: { mtimeMs: number; size: number }
      try { at = statSync(join(this.ring, f)) } catch { return }
      if (!at.size) return
      // A piece starts where the one before it ended. (They are cut at key frames, so one may last much longer than
      // two seconds.) The first of a run starts with the first picture; if older ones are gone, two seconds is a guess.
      const prev = out.at(-1), no = Number(f.split('-')[0]), same = prev && Number(prev.file.split('-')[0]) === no
      const first = /-0+\.ts$/.test(f) ? this.begun.get(no) : undefined
      out.push({ file: f, from: same ? prev.to : Math.min(first ?? at.mtimeMs - 2000, at.mtimeMs), to: at.mtimeMs })
    })
    return out
  }

  private every(): void {
    const now = Date.now(), c = this.active
    if (this.o.act?.acting && !this.acted) { this.acted = true; this.actedAt = now }
    // (What was kept before that stays.)
    if (this.acted) for (const f of this.shots()) if (shotTime(f) >= this.actedAt - 1000) rmSync(join(this.frames, f), { force: true })
    if (Math.floor(now / 1000) % 60 === 0) this.thin()
    if (c) {
      // A little after the end, so that the piece holding it is complete.
      if (now > c.to + 4000) this.finish(false)
    }
    const keep = Math.min(now - this.o.store.data.settings.pre * 1000, this.active?.from ?? now) - SPARE_MS
    if (!this.finishing.size) for (const p of this.pieces()) if (p.to < keep) rmSync(join(this.ring, p.file), { force: true })
  }

  /** Too many small pictures: every second one will do. */
  private thin(): void {
    const all = this.shots()
    if (all.length > FRAMES) all.forEach((f, i) => { if (i % 2) rmSync(join(this.frames, f), { force: true }) })
  }
  private shots(): string[] { try { return readdirSync(this.frames).filter(f => /^\d{14}\.jpg$/.test(f)).sort() } catch { return [] } }

  /** What it looked like about then. */
  shot(t: number): string | undefined {
    let best: string | undefined, gap = 20_000
    const all = this.shots()
    // The newest may still be being written.
    if (!this.ended) all.pop()
    for (const f of all) { const d = Math.abs(shotTime(f) - t); if (d < gap) { gap = d; best = f } }
    return best && join(this.frames, best)
  }

  private finish(early: boolean): void {
    const c = this.active
    if (!c) return
    this.active = undefined
    if (early) c.to = Math.min(c.to, Date.now())
    c.state = 'saving'
    const job = this.write(c).catch(err => { c.state = 'failed'; c.error = (err as Error).message; this.o.log(`clip: ${c.error}`) }).finally(() => { this.finishing.delete(job); this.o.store.save() })
    this.finishing.add(job)
  }

  private async write(c: Clip): Promise<void> {
    const use = this.pieces().filter(p => p.to > c.from && p.from < c.to)
    if (!use.length) throw new Error('没有录到画面')
    const list = join(this.ring, `${c.id}.txt`)
    writeFileSync(list, use.map(p => `file '${p.file}'`).join('\n'))
    const { saveDir } = this.o.store.data.settings
    mkdirSync(saveDir, { recursive: true })
    const file = (c.file = free(join(saveDir, `${stamp(c.at)} ${safe(c.names.join('、'))}`)))
    this.o.store.save()
    await output(ffmpeg(this.o.dataDir), ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', file], { timeout: 15 * 60_000 })
    c.from = use[0]!.from; c.to = use.at(-1)!.to
    c.state = 'saved'
    this.o.log(`clip: ${file}`)
  }

  private spanOf?: { at: number; v: { from: number; to: number } | null }
  /** From when to when there are pictures to look back at. */
  private span(): { from: number; to: number } | null {
    if (!this.spanOf || (!this.ended && Date.now() - this.spanOf.at > 2000) || (this.ended && this.spanOf.at < (this.endedAt ?? 0) + 3000)) {
      const all = this.shots()
      this.spanOf = { at: Date.now(), v: all.length ? { from: shotTime(all[0]!), to: shotTime(all.at(-1)!) } : null }
    }
    return this.spanOf.v
  }

  summary() {
    return {
      id: this.id, source: this.source, state: this.paused ? 'paused' as const : this.state, error: this.error, startedAt: this.startedAt, endedAt: this.endedAt, pauses: this.pauses, points: this.points, ms: this.ms, pushUrl: this.pushUrl, window: this.window,
      log: this.log.slice(-300), acted: this.acted,
      frames: this.span(), recording: !!this.active, happening: active(this.points).filter(p => this.happening(p.id)).map(p => p.id),
    }
  }
}

/** What is kept of a watch that is over. */
interface Saved { id: string; source: Source; startedAt: number; endedAt: number; pauses: [number, number | null][]; points: Point[]; ticks: Tick[]; log?: Entry[]; acted?: boolean }

/** 20261210155718.jpg, in this computer's time. */
const shotTime = (f: string) => { const n = (a: number, b: number) => Number(f.slice(a, b)); return new Date(n(0, 4), n(4, 6) - 1, n(6, 8), n(8, 10), n(10, 12), n(12, 14)).getTime() }

/** Ask it to end: it may have a window to put back. It may also be stuck, writing. */
function endFeed(feed: ChildProcess): void {
  feed.kill('SIGTERM')
  setTimeout(() => { if (feed.exitCode === null) feed.kill('SIGKILL') }, 1500).unref()
}

function send(res: ServerResponse, jpeg: Buffer): void {
  res.write(`--frame\r\ncontent-type: image/jpeg\r\ncontent-length: ${jpeg.length}\r\n\r\n`)
  res.write(jpeg)
  res.write('\r\n')
}

const two = (n: number) => String(n).padStart(2, '0')
export function stamp(t: number): string {
  const d = new Date(t)
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}.${two(d.getSeconds())}`
}
export const safe = (s: string) => s.replace(/[\\/:*?"<>|\n]+/g, ' ').slice(0, 60).trim()
/** The path with .mp4, numbered when there is one already. */
export function free(base: string): string {
  for (let i = 1; ; i++) { const f = `${base}${i > 1 ? ` (${i})` : ''}.mp4`; if (!existsSync(f)) return f }
}

/** What went wrong, in words. */
function plain(err: string, s: Source): string | undefined {
  if (s.kind === 'camera' && /not authorized|Input\/output error|Cannot open|Failed to create AV capture|SIGKILL|^$/i.test(err)) return '摄像头打不开：看看是不是没给权限，或者正被别的软件用着'
  if (s.kind === 'screen' && /not authorized|Input\/output error|Configuration of video device failed|^$/i.test(err)) return '录不到屏幕：到系统设置里允许屏幕录制'
  if (/Address already in use/i.test(err)) return '推流端口被占用了'
  if (/401|403|Unauthorized|Forbidden/i.test(err)) return '对方不让看：账号密码不对，或地址过期了'
  if (/404|Not Found/i.test(err)) return '地址不对，没有这路画面'
  if (/timed? ?out|refused|unreachable|No route|resolve/i.test(err)) return '连不上这个地址'
  return undefined
}
