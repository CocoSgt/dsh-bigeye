/**
 * Reading through a video file without playing it. First a look every so often across the whole film, so
 * there is something to see within the first minute or so however long it is; where an answer changes between
 * two looks, the change is tracked down to the second; then the gaps are filled in, finer and finer.
 * The same looks serve any sensitivity: hits are worked out from the scores when asked for.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { Engine } from './engine.ts'
import { output, places } from './proc.ts'
import { ffmpeg } from './setup.ts'
import { active, type Level, LEVELS, newId, type Point, type ScanInfo, type Store } from './store.ts'
import { free, safe } from './watch.ts'

/** How many looks the first pass may take. */
const FIRST_LOOKS = 90

/** Scores of one point: second → probability. */
export type Scores = Map<number, number>
export interface Hit { pointId: string; from: number; to: number; best: number }

/** The gap between looks: of the first pass, and the one at which a film of this length counts as read. */
export function strides(duration: number): { first: number; last: number } {
  const last = duration <= 20 * 60 ? 1 : duration <= 60 * 60 ? 2 : duration <= 3 * 3600 ? 4 : 8
  let first: number = last
  while (duration / first > FIRST_LOOKS) first *= 2
  return { first, last }
}

/** The next second to look at, or undefined when the film is read. `have` says whether a second has been looked at. */
export function nextLook(duration: number, series: { scores: Scores; level: number }[], have: (t: number) => boolean): number | undefined {
  const { first, last } = strides(duration), end = Math.max(0, Math.ceil(duration) - 1)
  for (let t = 0; t <= end; t += first) if (!have(t)) return t
  // Where a yes turns into a no (or back), halve the way between them.
  for (const { scores, level } of series) {
    const ts = [...scores.keys()].sort((a, b) => a - b)
    for (let i = 1; i < ts.length; i++) {
      const a = ts[i - 1]!, b = ts[i]!
      if (b - a <= 1 || (scores.get(a)! >= level) === (scores.get(b)! >= level)) continue
      const mid = Math.floor((a + b) / 2)
      if (!have(mid)) return mid
    }
  }
  for (let gap = first / 2; gap >= last; gap /= 2) for (let t = 0; t <= end; t += gap) if (!have(t)) return t
  return undefined
}

/** Stretches of yes. A short dip does not cut one in two. */
export function hits(pointId: string, scores: Scores, level: number, duration: number): Hit[] {
  const ts = [...scores.keys()].sort((a, b) => a - b)
  const out: Hit[] = []
  let cur: Hit | undefined, lastYes = 0
  ts.forEach((t, i) => {
    const p = scores.get(t)!
    if (p >= level) {
      // Two yeses in a row (nothing looked at between them said no), or with a dip of a couple of seconds.
      if (cur && (scores.get(ts[i - 1]!)! >= level || t - lastYes <= 3)) { cur.to = t; cur.best = Math.max(cur.best, p) } else { cur = { pointId, from: t, to: t, best: p }; out.push(cur) }
      lastYes = t
    }
  })
  for (const h of out) h.to = Math.min(duration, h.to + 1)
  return out
}

export class Scan {
  state: 'opening' | 'reading' | 'done' | 'paused' | 'failed' = 'opening'
  error?: string
  size: [number, number] = [0, 0]
  /** A copy the page can play, for files it cannot. */
  proxy: { state: 'none' | 'making' | 'ready' | 'failed'; pct: number; file?: string } = { state: 'none', pct: 0 }
  readonly scores = new Map<string, Scores>()
  private stopped = false
  private going = false

  constructor(readonly info: ScanInfo, private readonly o: { dataDir: string; store: Store; engine: Engine; log(msg: string): void }) {
    try {
      const saved = JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, [number, number][]>
      for (const [id, list] of Object.entries(saved)) this.scores.set(id, new Map(list))
    } catch {}
    const f = join(places(o.dataDir).scans, `${info.id}.mp4`)
    if (existsSync(f)) this.proxy = { state: 'ready', pct: 100, file: f }
  }

  /** What is looked for in this film. */
  get points(): Point[] { return this.info.points }

  private get file() { return join(places(this.o.dataDir).scans, `${this.info.id}.json`) }
  private of(id: string): Scores {
    let s = this.scores.get(id)
    if (!s) this.scores.set(id, (s = new Map()))
    return s
  }
  private level = (p: { level: Level }) => LEVELS[p.level]

  /** Read on (also after points were added, or a pause). */
  go(): void {
    this.stopped = false
    if (!this.going) { this.going = true; void this.read().finally(() => { this.going = false }) }
  }
  pause(): void { this.stopped = true; if (this.state === 'reading') this.state = 'paused' }
  close(): void { this.stopped = true; this.save(); this.o.engine.forget({ path: this.info.path }) }

  private async read(): Promise<void> {
    try {
      if (!this.info.duration || !this.size[0]) {
        this.state = 'opening'
        const f = await this.o.engine.file(this.info.path)
        if (!(f.duration > 0)) throw new Error('这个视频打不开')
        this.info.duration = f.duration; this.size = f.size
        this.o.store.save()
      }
      let since = Date.now()
      for (;;) {
        if (this.stopped) { this.state = 'paused'; break }
        const points = active(this.points)
        const missing = (t: number) => points.filter(p => !this.of(p.id).has(t))
        const t = points.length ? nextLook(this.info.duration, points.map(p => ({ scores: this.of(p.id), level: this.level(p) })), t => !missing(t).length) : undefined
        if (t === undefined) { this.state = 'done'; break }
        this.state = 'reading'
        const ask = missing(t)
        const r = await this.o.engine.look(this.info.path, t, ask.map(p => p.text))
        // Past the last picture (files often claim a little more than they have): nothing there.
        ask.forEach((p, i) => this.of(p.id).set(t, r.scores?.[i] ?? 0))
        if (Date.now() - since > 5000) { since = Date.now(); this.save() }
      }
    } catch (err) {
      this.state = 'failed'; this.error = (err as Error).message
      this.o.log(`scan: ${this.error}`)
    }
    this.save()
  }

  private save(): void {
    mkdirSync(places(this.o.dataDir).scans, { recursive: true })
    writeFileSync(this.file, JSON.stringify(Object.fromEntries([...this.scores].map(([id, s]) => [id, [...s]]))))
  }

  /** How far: of the first pass (then something is known about all of it), and of the whole reading. */
  progress(): { first: number; all: number } {
    const points = active(this.points), d = this.info.duration
    if (!points.length || !d) return { first: 0, all: 0 }
    const { first, last } = strides(d)
    const share = (gap: number) => {
      const n = Math.floor(Math.max(0, Math.ceil(d) - 1) / gap) + 1
      let done = 0
      for (let i = 0; i < n; i++) if (points.every(p => this.scores.get(p.id)?.has(i * gap))) done++
      return done / n
    }
    return { first: share(first), all: share(last) }
  }

  hits(points: Point[] = active(this.points)): Hit[] {
    return points.flatMap(p => hits(p.id, this.scores.get(p.id) ?? new Map(), this.level(p), this.info.duration)).sort((a, b) => a.from - b.from)
  }

  summary() {
    const points = active(this.points)
    return {
      ...this.info, state: this.state, error: this.error, size: this.size, progress: this.progress(), hits: this.hits(),
      proxy: { state: this.proxy.state, pct: this.proxy.pct },
      lanes: Object.fromEntries(points.map(p => [p.id, [...(this.scores.get(p.id) ?? [])]])),
    }
  }

  async thumb(t: number): Promise<string> {
    const dir = places(this.o.dataDir).thumbs, file = join(dir, `${this.info.id}-${Math.round(t)}.jpg`)
    if (!existsSync(file)) {
      mkdirSync(dir, { recursive: true })
      await output(ffmpeg(this.o.dataDir), ['-loglevel', 'error', '-nostdin', '-y', '-ss', String(Math.max(0, t)), '-i', this.info.path, '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '4', file], { timeout: 20_000 })
    }
    return file
  }

  /** Cut a stretch out, with a little around it, into the recordings folder. */
  async cut(from: number, to: number, name: string, around: { pre?: number; post?: number } = {}): Promise<string> {
    const { saveDir } = this.o.store.data.settings, { pre = 2, post = 2 } = around
    const a = Math.max(0, from - pre), b = Math.min(this.info.duration, to + post)
    mkdirSync(saveDir, { recursive: true })
    const m = Math.floor(from / 60), s = Math.floor(from % 60)
    const file = free(join(saveDir, `${safe(this.info.title.replace(/\.\w+$/, ''))} ${m}分${s}秒 ${safe(name)}`))
    const encode = process.platform === 'darwin' ? ['-c:v', 'h264_videotoolbox', '-b:v', '8M'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20']
    await output(ffmpeg(this.o.dataDir), ['-loglevel', 'error', '-nostdin', '-y', '-ss', String(a), '-i', this.info.path, '-t', String(b - a), '-map', '0:v:0', '-map', '0:a:0?', ...encode, '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', file], { timeout: 30 * 60_000 })
    return file
  }

  /** Make a copy the page can play. */
  async makeProxy(): Promise<void> {
    if (this.proxy.state === 'making' || this.proxy.state === 'ready') return
    this.proxy = { state: 'making', pct: 0 }
    const file = join(places(this.o.dataDir).scans, `${this.info.id}.mp4`)
    mkdirSync(places(this.o.dataDir).scans, { recursive: true })
    const encode = process.platform === 'darwin' ? ['-c:v', 'h264_videotoolbox', '-b:v', '4M'] : ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '24']
    try {
      await output(ffmpeg(this.o.dataDir), ['-loglevel', 'error', '-nostdin', '-y', '-progress', 'pipe:1', '-i', this.info.path, '-map', '0:v:0', '-map', '0:a:0?', '-vf', "scale='min(1280,iw)':-2", ...encode, '-pix_fmt', 'yuv420p', '-g', '50', '-c:a', 'aac', '-movflags', '+faststart', file], {
        onLine: l => { const m = /^out_time_us=(\d+)/.exec(l); if (m && this.info.duration) this.proxy.pct = Math.min(99, Math.round(Number(m[1]) / 1e4 / this.info.duration)) },
      })
      this.proxy = { state: 'ready', pct: 100, file }
    } catch (err) { this.proxy = { state: 'failed', pct: 0 }; this.o.log(`proxy: ${(err as Error).message}`) }
  }
}

/** A picture of a film that is not open, for the start page: a little way in, past a black beginning. */
export async function poster(dataDir: string, info: ScanInfo): Promise<string> {
  const dir = places(dataDir).thumbs, file = join(dir, `${info.id}-poster.jpg`)
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true })
    await output(ffmpeg(dataDir), ['-loglevel', 'error', '-nostdin', '-y', '-ss', String(Math.min(30, (info.duration || 4) * 0.25)), '-i', info.path, '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '4', file], { timeout: 20_000 })
  }
  return file
}

export const scanInfo = (path: string, title?: string, uploaded = false): ScanInfo => ({ id: newId(), path, title: title ?? basename(path), duration: 0, at: Date.now(), points: [], ...(uploaded ? { uploaded } : {}) })
