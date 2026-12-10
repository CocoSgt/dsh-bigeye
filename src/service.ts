/** Everything BigEye can do, for the page and for the agent alike. */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Actions, Codes, Hand, inWords } from './act.ts'
import { Engine } from './engine.ts'
import { output, places, sleep } from './proc.ts'
import { hits, Scan, scanInfo } from './scan.ts'
import { ffmpeg, Setup } from './setup.ts'
import { cameraAllowed, devices, open, play, privacySettings, type Sound, SOUNDS, type Source, type Ways, MAC_PACKAGES, mayMove, windows, windowThumbs } from './source.ts'
import { type Action, addPoint, type Level, LEVELS, newId, type Point, Store, type Then } from './store.ts'
import { safe, Watch } from './watch.ts'

export interface Config { dataDir: string; rtmpPort: number }

const PAGE = /^(https?|rtsps?|rtmps?|srt|udp|rtp):\/\//i

export class Service {
  readonly store: Store
  readonly setup: Setup
  readonly engine: Engine
  readonly hand: Hand
  readonly actions: Actions
  readonly codes: Codes
  watch?: Watch
  scan?: Scan
  /** A linked video being fetched, to be read through. */
  fetching?: { title: string; pct: number; error?: string }
  private fetchStop?: AbortController

  constructor(readonly config: Config, readonly log: (msg: string) => void) {
    this.store = new Store(config.dataDir)
    const at = places(config.dataDir)
    this.setup = new Setup(config.dataDir, { log, modelDir: () => this.store.data.settings.modelDir, start: () => this.engine.start() })
    this.engine = new Engine({ python: at.python, model: () => this.setup.model(), log })
    this.hand = new Hand({ python: () => at.python, ready: () => { this.needReady(); return this.setup.extra(MAC_PACKAGES) }, log })
    this.actions = new Actions({ store: this.store, hand: this.hand, log, note: n => { if (!this.watch?.over) this.watch?.note(n) }, sight: {
      source: () => this.watch?.over ? undefined : this.watch?.source, points: () => this.watch?.over ? undefined : this.watch?.points, picture: () => this.watch?.now(),
      find: (jpeg, thing) => this.engine.find(jpeg, thing),
      sees: async (jpeg, what) => { const id = newId(); const r = await this.engine.tick(id, 0, jpeg, [what]); this.engine.forget({ session: id }); return r.scores[0]! },
    } })
    this.codes = new Codes({ store: this.store, hand: this.hand, copy, log })
    if (this.setup.state().ready) {
      this.codes.sync()
      // So that the list of windows is there at once when it is asked for.
      if (process.platform === 'darwin') void this.setup.extra(MAC_PACKAGES).catch(() => {})
    }
    rmSync(at.ring, { recursive: true, force: true }) // left by a crash
    this.watch = Watch.last(this.watching())
  }

  private ways = (): Ways => ({ ffmpeg: ffmpeg(this.config.dataDir), python: places(this.config.dataDir).python, rtmpPort: this.config.rtmpPort, pushKey: this.store.data.settings.pushKey })

  private watching() { return { dataDir: this.config.dataDir, store: this.store, engine: this.engine, ways: this.ways, log: this.log, act: this.actions } }

  private needReady(): void {
    if (!this.setup.state().ready) throw new Error('还没准备好：先在 BigEye 页面点「一键准备」')
  }

  async dispose(): Promise<void> {
    this.scan?.close()
    this.setup.cancel()
    this.fetchStop?.abort()
    await this.watch?.stop()
    this.codes.stop()
    this.hand.stop()
    this.engine.stop()
  }

  // ── Live ──

  async start(s: Source, points: string[] = []): Promise<{ scan?: boolean; fetching?: boolean }> {
    this.needReady()
    if (!['camera', 'screen', 'window', 'url', 'push', 'replay'].includes(s.kind)) throw new Error('不认识这种画面')
    s = { kind: s.kind, value: String(s.value ?? '').trim(), title: String(s.title || s.value || 'OBS') }
    if (s.kind === 'url') {
      if (existsSync(tilde(s.value))) return this.openFile(tilde(s.value), undefined, false, points)
      if (!PAGE.test(s.value)) throw new Error('粘贴一个直播或摄像头的地址')
      // A recorded video behind a link is read through, not watched.
      if (/^https?:/i.test(s.value)) {
        const input = await open(s, this.ways())
        if (input.vod) { this.fetch(s.value, input.title ?? s.title, points); return { scan: true, fetching: true } }
      }
    }
    if (s.kind === 'camera' && !await cameraAllowed()) { privacySettings('camera'); throw new Error('先在打开的系统设置里允许使用摄像头，再试一次') }
    if (s.kind === 'screen' && process.platform === 'darwin') await this.setup.extra(MAC_PACKAGES).catch(err => this.log(`screen: ${(err as Error).message}`))
    const list: Point[] = []
    for (const p of points) addPoint(list, p)
    await this.begin(s, list)
    this.store.remember(s)
    return {}
  }

  /** A watch of its own, with what is to be looked for in it. The one before it is put away. */
  private async begin(s: Source, points: Point[]): Promise<void> {
    const old = this.watch
    await old?.stop()
    old?.discard()
    this.watch = new Watch({ ...s }, this.watching(), points)
    this.actions.bring(points)
    this.watch.start()
    this.engine.start().catch(() => {})
  }

  /** Over, but still there to look back at. */
  async stop(): Promise<void> { await this.watch?.stop() }

  /** Newer packages, because the person asked for them. */
  updateSetup(): void {
    if (this.watch && !this.watch.over) throw new Error('先结束正在盯的，再更新')
    this.scan?.pause()
    this.engine.stop()
    this.setup.update()
  }

  pause(): void { this.watch?.pause() }
  resume(): void { this.watch?.resume() }

  /** The same picture, looking for the same things. */
  async again(): Promise<void> {
    if (!this.watch) throw new Error('没有盯过的画面')
    this.needReady()
    const { source, points } = this.watch
    if (source.kind === 'camera' && !await cameraAllowed()) { privacySettings('camera'); throw new Error('先在打开的系统设置里允许使用摄像头，再试一次') }
    await this.begin(source, points)
  }

  /** Done with the one that is over. */
  async close(): Promise<void> {
    const w = this.watch
    if (!w) return
    await w.stop()
    if (this.watch === w) this.watch = undefined
    w.discard()
  }

  /** Let the watched window, when it is minimised, be kept in sight at the edge of the screen. */
  async keepWindow(): Promise<{ allowed: boolean }> { return { allowed: process.platform === 'darwin' && await mayMove(places(this.config.dataDir).python) } }

  /** The windows there are to watch. What it takes to see them is fetched the first time (a few MB, seconds). */
  async windows() {
    if (process.platform !== 'darwin') return { supported: false, allowed: false, windows: [] }
    this.needReady()
    await this.setup.extra(MAC_PACKAGES)
    const { python, thumbs } = places(this.config.dataDir), l = await windows(python)
    // Their pictures are on the way before the page asks for them.
    mkdirSync(thumbs, { recursive: true })
    for (const w of l.windows) rmSync(this.thumbOf(w.id), { force: true })
    const seen = l.windows.filter(w => !w.minimised)
    if (seen.length) this.thumbing = windowThumbs(python, seen.map(w => ({ id: w.id, file: this.thumbOf(w.id) }))).then(() => {}, err => this.log(`windows: ${(err as Error).message}`))
    return { supported: true, ...l }
  }

  private thumbing?: Promise<void>
  private thumbOf(id: string): string { return join(places(this.config.dataDir).thumbs, `window-${createHash('sha1').update(id).digest('hex').slice(0, 12)}.jpg`) }

  /** A picture of a window, as it was when they were listed. */
  async windowThumb(id: string): Promise<string> {
    const file = this.thumbOf(id)
    let over = false
    void this.thumbing?.then(() => { over = true })
    // Whole files only: the next one begun, or all of them done.
    for (let n = 0; n < 150 && !over && this.thumbing; n++) {
      if (existsSync(file) && Date.now() - statSync(file).mtimeMs > 120 && statSync(file).size) break
      await sleep(80)
    }
    return file
  }

  sound(name: unknown): void { if (SOUNDS.includes(name as Sound)) play(name as Sound) }

  devices() { return devices(ffmpeg(this.config.dataDir)) }

  // ── Files ──

  openFile(path: string, title?: string, uploaded = false, points: string[] = []): { scan: true } {
    this.needReady()
    path = tilde(path)
    if (!existsSync(path) || !statSync(path).isFile()) throw new Error('找不到这个视频')
    const known = this.store.data.scans.find(x => x.path === path)
    const info = known ?? scanInfo(path, title, uploaded)
    for (const p of points) addPoint(info.points, p)
    this.store.data.scans = [info, ...this.store.data.scans.filter(x => x !== info)]
    for (const old of this.store.data.scans.splice(8)) this.forget(old.id)
    this.store.save()
    this.scan?.close()
    this.scan = new Scan(info, { dataDir: this.config.dataDir, store: this.store, engine: this.engine, log: this.log })
    this.scan.go()
    return { scan: true }
  }

  openScan(id: string): void {
    const info = this.store.data.scans.find(x => x.id === id)
    if (!info) throw new Error('没有这个视频')
    if (!existsSync(info.path)) { this.removeScan(id); throw new Error('视频文件已经不在了') }
    this.openFile(info.path)
  }

  removeScan(id: string): void {
    if (this.scan?.info.id === id) { this.scan.close(); this.scan = undefined }
    this.forget(id)
    this.store.data.scans = this.store.data.scans.filter(x => x.id !== id)
    this.store.save()
  }

  /** Its scores, and the copy that was dropped in (never the user's own file). */
  private forget(id: string): void {
    const at = places(this.config.dataDir), info = this.store.data.scans.find(x => x.id === id)
    for (const f of [`${id}.json`, `${id}.mp4`]) rmSync(join(at.scans, f), { force: true })
    if (info?.uploaded && info.path.startsWith(at.uploads)) rmSync(info.path, { force: true })
  }

  private fetch(url: string, title: string, points: string[] = []): void {
    this.fetchStop?.abort()
    const stop = (this.fetchStop = new AbortController())
    const job = (this.fetching = { title, pct: 0 } as NonNullable<Service['fetching']>)
    const dir = places(this.config.dataDir).uploads, file = join(dir, `${newId()}.mp4`)
    mkdirSync(dir, { recursive: true })
    void output(places(this.config.dataDir).python, ['-m', 'yt_dlp', '--newline', '--no-playlist', '--no-warnings', '--ffmpeg-location', ffmpeg(this.config.dataDir), '-f', 'bv*[height<=1080][vcodec^=avc]+ba[ext=m4a]/b[height<=1080]/bv*[height<=1080]+ba/b', '--merge-output-format', 'mp4', '-o', file, url], {
      signal: stop.signal, onLine: l => { const m = /(\d+(?:\.\d+)?)%/.exec(l); if (m) job.pct = Math.round(Number(m[1])) },
    }).then(() => { if (this.fetching === job) { this.fetching = undefined; this.openFile(file, safe(title), true, points) } }, err => {
      if (stop.signal.aborted) return
      job.error = (err as Error).message.replace(/^ERROR:\s*/, '')
    })
  }
  cancelFetch(): void { this.fetchStop?.abort(); this.fetching = undefined }

  // ── What is done about it ──

  /** Add, try, remember, switch or remove an action. */
  async action(a: { op: string; id?: string; on?: boolean; name?: string; [k: string]: unknown }): Promise<unknown> {
    const told = (x: Action) => ({ ...x, does: inWords(x.steps) })
    if (a.op === 'add') return told(this.actions.add(a))
    const x = this.actions.one(String(a.id ?? ''))
    if (a.op === 'try') return { ...told(x), tried: await this.actions.run(x) }
    if (a.op === 'remove') { this.actions.remove(x.id); return {} }
    if (a.op === 'set') return told(this.actions.set(x.id, { on: a.on, name: a.name, kept: a.kept }))
    throw new Error('不认识这个操作')
  }

  /** Where a thing is in the picture now. */
  async find(thing: string) {
    const jpeg = this.watch?.now()
    if (!jpeg) throw new Error('现在没有画面：先盯一个屏幕、窗口或别的画面')
    return { found: await this.engine.find(jpeg, thing) ?? null }
  }

  // ── What to look for ──

  points(a: { of?: string; op: string; id?: string; text?: string; level?: string; on?: boolean; then?: Partial<Then> }): Point[] {
    const of = a.of === 'scan' || a.of === 'watch' ? a.of : this.watch && !this.watch.over ? 'watch' : 'scan'
    const all = of === 'scan' ? this.scan?.points : this.watch?.points, p = all?.find(x => x.id === a.id)
    if (!all) throw new Error('先打开一个视频，或盯一路画面')
    if (a.op === 'add') { const p = addPoint(all, String(a.text ?? '')); if (of === 'watch' && this.watch?.acted) p.then.record = false }
    else if (!p) throw new Error('没有这一条')
    else if (a.op === 'remove') {
      all.splice(all.indexOf(p), 1)
      if (of === 'watch') this.store.data.actions = this.store.data.actions.filter(x => x.pointId !== p.id)
    }
    else if (a.op === 'set') {
      if (a.level && a.level in LEVELS) p.level = a.level as Level
      if (typeof a.on === 'boolean') p.on = a.on
      if (typeof a.then?.record === 'boolean') p.then.record = a.then.record
      if (typeof a.then?.say === 'boolean') p.then.say = a.then.say
      if (a.then?.sound === '' || SOUNDS.includes(a.then?.sound as Sound)) p.then.sound = a.then!.sound!
      // Another wording is another thing to look for: nothing known about the old one holds.
      if (a.text?.trim() && a.text.trim() !== p.text) {
        const was = p.id
        p.text = a.text.trim().slice(0, 80); p.id = newId()
        for (const x of this.store.data.actions) if (x.pointId === was) { x.pointId = p.id; x.when = p.text }
      }
    }
    this.store.save()
    if (of === 'scan' && this.scan && this.scan.state !== 'paused') this.scan.go()
    return all
  }

  settings(a: Record<string, unknown>) {
    const s = this.store.data.settings
    const sec = (v: unknown, old: number) => Number.isFinite(Number(v)) && v !== undefined ? Math.min(3600, Math.max(0, Math.round(Number(v)))) : old
    s.pre = sec(a.pre, s.pre); s.post = sec(a.post, s.post)
    if (typeof a.notify === 'boolean') s.notify = a.notify
    if (typeof a.hands === 'boolean') { s.hands = a.hands; if (a.hands) void this.hand.ask({ op: 'state' }) }
    if (a.codes === 'off' || a.codes === 'copy' || a.codes === 'fill') { if (process.platform !== 'darwin' && a.codes !== 'off') throw new Error('目前只支持 Mac'); s.codes = a.codes; this.codes.sync() }
    if (Array.isArray(a.codeSites)) s.codeSites = [...new Set(a.codeSites.map(x => host(String(x))).filter(Boolean))].slice(0, 50)
    if (typeof a.saveDir === 'string' && a.saveDir.trim()) { const d = tilde(a.saveDir.trim()); mkdirSync(d, { recursive: true }); s.saveDir = d }
    this.store.save()
    return s
  }

  // ── Recordings ──

  clip(id: string) { return this.store.data.clips.find(c => c.id === id) }

  removeClip(id: string): void {
    const c = this.clip(id)
    if (!c || c.state === 'recording' || c.state === 'saving') return
    if (c.file) rmSync(c.file, { force: true })
    rmSync(join(places(this.config.dataDir).thumbs, `${id}.jpg`), { force: true })
    this.store.data.clips = this.store.data.clips.filter(x => x.id !== id)
    this.store.save()
  }

  /** Put the hits of the film being read into the recordings folder. */
  async cut(a: { from?: number; to?: number; pointId?: string; pre?: number; post?: number }): Promise<string[]> {
    if (!this.scan) throw new Error('没有打开视频')
    const list = a.from !== undefined && a.to !== undefined ? [{ from: a.from, to: a.to, pointId: a.pointId ?? '' }] : this.scan.hits()
    const files: string[] = []
    for (const h of list) files.push(await this.scan.cut(h.from, h.to, this.scan.points.find(p => p.id === h.pointId)?.text ?? '片段', { pre: around(a.pre), post: around(a.post) }))
    return files
  }

  state(since = 0) {
    const d = this.store.data
    return {
      setup: this.setup.state(),
      engine: { status: this.engine.status, error: this.engine.error, device: this.engine.device },
      settings: d.settings, recents: d.recents, scans: d.scans,
      clips: d.clips.slice(0, 60),
      actions: d.actions.map(a => ({ ...a, does: inWords(a.steps) })), looking: this.actions.watching(), mac: process.platform === 'darwin',
      watch: this.watch && { ...this.watch.summary(), ticks: this.watch.ticks.filter(t => t.t > since) },
      scan: this.scan?.summary(),
      fetching: this.fetching,
    }
  }
}

export { hits }
const around = (v: unknown) => Number.isFinite(v) ? Math.min(3600, Math.max(0, Number(v))) : undefined
export const tilde = (p: string) => p.startsWith('~') ? join(homedir(), p.slice(1)) : p
/** The site in an address, or a bare site name. */
const host = (s: string) => s.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/[/:?#].*$/, '').replace(/^www\./, '').replace(/[^a-z0-9.-]/g, '')
function copy(text: string): void {
  if (process.platform !== 'darwin') return
  const p = spawn('pbcopy', { stdio: ['pipe', 'ignore', 'ignore'] })
  p.on('error', () => {})
  p.stdin.end(text)
}
