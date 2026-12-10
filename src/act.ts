/**
 * What is done when something is seen. Said in words to DSH ("when the float dips, right-click it"), tried, and
 * once it has worked, remembered: from then on it needs nobody to think about it.
 * The model says whether it happens and where the thing is; the hand (engine/hand.py) clicks.
 */
import type { ChildProcess } from 'node:child_process'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { codeIn } from './code.ts'
import { run, sleep } from './proc.ts'
import { type Box, QuickEye } from './quick.ts'
import { notify, type Source } from './source.ts'
import { type Action, addPoint, newId, type Point, type Step, type Store } from './store.ts'

const SCRIPT = fileURLToPath(new URL('../engine/hand.py', import.meta.url))

/** The hand's process: started when first needed, one request at a time. */
export class Hand {
  private p?: ChildProcess
  private no = 0
  private readonly waiting = new Map<number, (r: any) => void>()
  constructor(private readonly o: { python(): string; ready(): Promise<void>; log(m: string): void }) {}

  async ask(q: Record<string, unknown>, timeout = 40_000): Promise<any> {
    if (process.platform !== 'darwin') return { ok: false, why: '操作鼠标键盘目前只支持 Mac' }
    await this.o.ready()
    const p = this.p ?? this.start()
    const id = ++this.no
    return new Promise(done => {
      const timer = setTimeout(() => { this.waiting.delete(id); p.kill('SIGKILL'); done({ ok: false, why: '没有反应' }) }, timeout)
      this.waiting.set(id, r => { clearTimeout(timer); this.waiting.delete(id); done(r) })
      p.stdin!.write(JSON.stringify({ id, ...q }) + '\n')
    })
  }

  private start(): ChildProcess {
    const p = run(this.o.python(), ['-u', SCRIPT], { stdio: ['pipe', 'pipe', 'pipe'] })
    this.p = p
    let rest = '', err = ''
    p.stdout!.on('data', b => {
      const lines = (rest + b).split('\n')
      rest = lines.pop()!
      for (const l of lines) try { const r = JSON.parse(l); this.waiting.get(r.id)?.(r) } catch {}
    })
    p.stderr!.on('data', b => { err = (err + b).slice(-2000) })
    p.on('exit', () => {
      if (err.trim()) this.o.log(`hand: ${err.trim().split('\n').at(-1)}`)
      if (this.p === p) this.p = undefined
      for (const done of [...this.waiting.values()]) done({ ok: false, why: '操作程序退出了' })
    })
    return p
  }
  stop(): void { this.p?.kill(); this.p = undefined }
}

/** Where on the screen a source's picture is, as the hand knows it. */
export function place(s: Source | undefined): { window: string } | { screen: number } | undefined {
  if (s?.kind === 'window') return { window: s.value }
  const m = s?.kind === 'screen' && /(\d+)$/.exec(s.value)
  return m ? { screen: Number(m[1]) } : undefined
}

/** What a source is, apart from which window or which day: an app, a screen, a camera. */
export const home = (s: Source | undefined) => s && (s.kind === 'window' ? `window:${s.value.replace(/\/[^/]*$/, '')}` : `${s.kind}:${s.value}`)

/** Steps as they came from outside, checked. */
export function steps(list: unknown): Step[] {
  if (!Array.isArray(list) || !list.length || list.length > 20) throw new Error('要有 1 到 20 步')
  return list.map((x: any): Step => {
    if (x?.do === 'click') {
      const at = Array.isArray(x.at) && x.at.length === 2 && x.at.every((v: unknown) => Number.isFinite(v) && Number(v) >= 0 && Number(v) <= 1000) ? { at: [Number(x.at[0]), Number(x.at[1])] as [number, number] } : {}
      return { do: 'click', button: x.button === 'right' ? 'right' : 'left', times: x.times === 2 ? 2 : 1, ...at }
    }
    if (x?.do === 'key' && x.keys) return { do: 'key', keys: String(x.keys).slice(0, 40) }
    if (x?.do === 'type' && x.text) return { do: 'type', text: String(x.text).slice(0, 500) }
    if (x?.do === 'wait' && x.seconds > 0) return { do: 'wait', seconds: Math.min(30, Number(x.seconds)) }
    if (x?.do === 'open' && x.what) return { do: 'open', what: String(x.what).slice(0, 500) }
    throw new Error('每一步只能是 click、key、type、wait、open')
  })
}

/** The steps in short, for the person. */
export const inWords = (list: Step[]) => list.map(s => s.do === 'click' ? `${s.times === 2 ? '双击' : s.button === 'right' ? '右键点' : '点'}${s.at ? '固定位置' : '它'}` : s.do === 'key' ? `按 ${s.keys}` : s.do === 'type' ? `输入“${s.text.slice(0, 12)}”` : s.do === 'wait' ? `等 ${s.seconds} 秒` : `打开 ${s.what}`).join(' → ')

/** More than this in a minute is not what anybody meant. */
const PER_MINUTE = 40

/** What was seen, what was done: all that is kept of a watch that acts on an app. `key` ties the two together. */
export interface Note { key: string; pointId?: string; what?: string; did?: string; ok?: boolean; why?: string }

export interface Sight {
  source(): Source | undefined
  /** What is looked for in the picture that is watched now. */
  points(): Point[] | undefined
  /** The newest picture. */
  picture(): Buffer | undefined
  /** Where a thing is in it, if it is there. */
  find(jpeg: Buffer, thing: string): Promise<Box | undefined>
  /** How likely this is so, in it. */
  sees(jpeg: Buffer, what: string): Promise<number>
}

export class Actions {
  /** Where each quick action is looking. */
  private readonly eyes = new Map<string, { eye: QuickEye; since: number }>()
  private readonly looking = new Set<string>()
  private readonly rest = new Map<string, number>()
  private busy = false
  private readonly recent: number[] = []
  private readonly misses = new Map<string, number>()

  constructor(private readonly o: { store: Store; hand: Pick<Hand, 'ask'>; sight: Sight; log(m: string): void; open?(what: string): void; note?(e: Note): void }) {}

  get list(): Action[] { return this.o.store.data.actions }
  /** Those that may be done here and now. */
  private get live(): Action[] { const here = home(this.o.sight.source()); return this.o.store.data.settings.hands ? this.list.filter(a => a.on && (!a.where || a.where === here)) : [] }

  /** What has to be looked for in this picture, for the actions that belong to it. */
  bring(points: Point[]): void {
    for (const a of this.live) if (!a.quick) {
      const known = points.some(p => p.text === a.when)
      try { const p = addPoint(points, a.when); if (!known) p.then = { ...p.then, record: false }; a.pointId = p.id } catch {}
    }
  }

  /** Is something done by itself in what is watched now? */
  get acting(): boolean { return this.live.length > 0 }
  /** Is anything waiting for the quick eye? */
  get quick(): boolean { return this.live.some(a => a.quick) }
  /** Where the quick eye is looking now, for the page. */
  watching(): Record<string, Box> { return Object.fromEntries([...this.eyes].map(([id, e]) => [id, e.eye.box])) }

  add(a: { name?: unknown; when?: unknown; target?: unknown; quick?: unknown; steps?: unknown; check?: unknown; gap?: unknown }): Action {
    const when = String(a.when ?? '').trim().slice(0, 80), target = String(a.target ?? '').trim().slice(0, 60)
    if (!when) throw new Error('说说什么时候做')
    const list = steps(a.steps)
    if (!target && (a.quick || list.some(s => s.do === 'click' && !s.at))) throw new Error('要说清点的是什么（target）')
    if (this.list.length >= 20) throw new Error('最多记 20 个动作')
    const points = this.o.sight.points(), where = home(this.o.sight.source())
    if (!points || !where) throw new Error('先盯一个应用或画面，再加动作')
    const known = points.some(p => p.text === when)
    const point = a.quick ? undefined : addPoint(points, when)
    if (point && !known) point.then = { ...point.then, record: false }
    // From now on this is about what is seen and done: no films of it, unless somebody asks for them again.
    for (const p of points) p.then.record = false
    const x: Action = {
      id: newId(), name: String(a.name ?? '').trim().slice(0, 40) || when, when, steps: list, on: true, kept: false, runs: 0, gap: Math.min(3600, Math.max(1, Number(a.gap) || 3)),
      ...(target ? { target } : {}), ...(a.quick ? { quick: true } : {}), where, ...(point ? { pointId: point.id } : {}), ...(a.check ? { check: String(a.check).trim().slice(0, 80) } : {}),
    }
    this.list.unshift(x)
    this.o.store.save()
    return x
  }

  set(id: string, a: { on?: unknown; kept?: unknown; name?: unknown }): Action {
    const x = this.one(id)
    if (typeof a.on === 'boolean') { x.on = a.on; this.misses.delete(id); this.eyes.delete(id); const p = this.o.sight.points()?.find(p => p.id === x.pointId); if (p && a.on) p.on = true }
    if (a.kept === true) x.kept = true
    if (typeof a.name === 'string' && a.name.trim()) x.name = a.name.trim().slice(0, 40)
    this.o.store.save()
    return x
  }

  remove(id: string): void {
    const x = this.one(id), d = this.o.store.data
    d.actions = d.actions.filter(a => a !== x)
    // What was only looked for because of it.
    const points = this.o.sight.points(), at = points?.findIndex(p => p.id === x.pointId && !p.then.record) ?? -1
    if (at >= 0 && !d.actions.some(a => a.pointId === x.pointId)) points!.splice(at, 1)
    this.eyes.delete(id)
    this.o.store.save()
  }

  one(id: string): Action { const x = this.list.find(a => a.id === id || a.name === id); if (!x) throw new Error('没有这个动作'); return x }

  /** A point has just been seen. */
  seen(pointId: string): void { for (const a of this.live) if (!a.quick && a.pointId === pointId) void this.run(a) }

  /** A picture for the quick eye. */
  feed(grey: Buffer): void {
    for (const a of this.live) {
      if (!a.quick || (this.rest.get(a.id) ?? 0) > Date.now()) continue
      const e = this.eyes.get(a.id)
      // It may have gone, or be somewhere else by now.
      if (!e || Date.now() - e.since > 20_000) { void this.locate(a); if (!e) continue }
      if (e!.eye.feed(grey)) { this.eyes.delete(a.id); this.o.note?.({ key: a.pointId ?? a.id, what: a.when }); void this.run(a, e!.eye.box) }
    }
  }

  private async locate(a: Action): Promise<void> {
    if (this.looking.has(a.id)) return
    this.looking.add(a.id)
    try {
      const jpeg = this.o.sight.picture(), box = jpeg && await this.o.sight.find(jpeg, a.target!)
      const old = this.eyes.get(a.id)
      if (!box) this.eyes.delete(a.id)
      // Still about there: go on with what is known of it.
      else if (old && overlap(old.eye.box, box) > 0.4) old.since = Date.now()
      else this.eyes.set(a.id, { eye: new QuickEye(box), since: Date.now() })
    } catch (err) { this.o.log(`locate: ${(err as Error).message}`) }
    await sleep(1000)
    this.looking.delete(a.id)
  }

  /** Do it, now. `try` runs it whether or not anything was seen. */
  async run(a: Action, box?: Box): Promise<{ ok: boolean; why?: string }> {
    if (!this.o.store.data.settings.hands) return { ok: false, why: '还没允许操作：请用户在 BigEye 里打开「允许操作鼠标键盘」' }
    if (this.busy) return { ok: false, why: '正在做另一个动作' }
    if ((this.rest.get(a.id) ?? 0) > Date.now()) return { ok: false, why: '刚做过' }
    this.busy = true
    const r = await this.steps(a, box).catch(err => ({ ok: false, why: (err as Error).message }))
    this.busy = false
    this.rest.set(a.id, Date.now() + a.gap * 1000)
    a.last = { at: Date.now(), ok: r.ok, ...(r.why ? { why: r.why } : {}) }
    this.o.log(`action: ${a.name}: ${r.ok ? 'done' : r.why}`)
    this.o.note?.({ key: a.pointId ?? a.id, pointId: a.pointId, did: inWords(a.steps).replaceAll('它', a.target ?? '它'), ok: r.ok, ...(r.why ? { why: r.why } : {}) })
    if (r.ok) {
      a.runs++
      this.misses.delete(a.id)
      if (a.check) { const checked = await this.worked(a); if (checked !== undefined) { a.last.worked = checked; if (checked && !a.kept) { a.kept = true; notify('BigEye', `记住了：${a.name}`) } } }
    } else {
      const n = (this.misses.get(a.id) ?? 0) + 1
      this.misses.set(a.id, n)
      if (n >= 8) { a.on = false; a.last.why = `${r.why}（连着 ${n} 次，先停了）`; notify('BigEye', `${a.name}：${r.why}，先停了`) }
    }
    this.o.store.save()
    return r
  }

  private async steps(a: Action, box?: Box): Promise<{ ok: boolean; why?: string }> {
    const now = Date.now()
    while (this.recent.length && now - this.recent[0]! > 60_000) this.recent.shift()
    if (this.recent.length >= PER_MINUTE) { a.on = false; return { ok: false, why: '一分钟里做得太多次，先停了' } }
    const on = place(this.o.sight.source())
    const clicks = a.steps.some(s => s.do === 'click')
    if (clicks && !on) return { ok: false, why: '要盯着屏幕或应用窗口才能点' }
    if (clicks && !box && a.steps.some(s => s.do === 'click' && !s.at)) {
      const jpeg = this.o.sight.picture()
      box = jpeg && await this.o.sight.find(jpeg, a.target!)
      if (!box) return { ok: false, why: `没看到${a.target}` }
    }
    // What the hand does in one go; opening something is done here, in between.
    let part: unknown[] = []
    const flush = async () => {
      if (!part.length) return { ok: true }
      const r = await this.o.hand.ask({ op: 'do', steps: part, on: on ?? {}, still: a.quick ? 0.3 : 0.8 })
      part = []
      return r as { ok: boolean; why?: string }
    }
    this.recent.push(now)
    for (const s of a.steps) {
      if (s.do === 'open') { const r = await flush(); if (!r.ok) return r; (this.o.open ?? openIt)(s.what) }
      else part.push(s.do === 'click' ? { ...s, at: s.at ?? middle(box!) } : s)
    }
    const r = await flush()
    return { ok: r.ok, ...(r.why ? { why: r.why } : {}) }
  }

  /** Did it do what it was for? */
  private async worked(a: Action): Promise<boolean | undefined> {
    await sleep(2000)
    const jpeg = this.o.sight.picture()
    return jpeg ? await this.o.sight.sees(jpeg, a.check!).then(p => p >= 0.6, () => undefined) : undefined
  }
}

const middle = (b: Box): [number, number] => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]
export function overlap(a: Box, b: Box): number {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), h = Math.min(a[3], b[3]) - Math.max(a[1], b[1])
  if (w <= 0 || h <= 0) return 0
  const size = (x: Box) => (x[2] - x[0]) * (x[3] - x[1])
  return w * h / (size(a) + size(b) - w * h)
}
function openIt(what: string): void {
  // An address, or an app by its name. Never a file: that could be a program.
  if (/^https?:\/\//i.test(what)) spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [what], { stdio: 'ignore' }).on('error', () => {})
  else if (process.platform === 'darwin') spawn('open', ['-a', what.replace(/\//g, '')], { stdio: 'ignore' }).on('error', () => {})
}

/**
 * Codes that come by text message. Reads the corner of the screen where messages pop up (no model needed, nothing
 * kept), copies a code it finds, and types it into the box the person is in, on the sites they chose.
 */
export class Codes {
  private timer?: NodeJS.Timeout
  private last?: { code: string; at: number }
  private busy = false
  constructor(private readonly o: { store: Store; hand: Pick<Hand, 'ask'>; copy(text: string): void; log(m: string): void }) {}

  /** Start or stop, as the settings say. */
  sync(): void {
    const on = this.o.store.data.settings.codes !== 'off'
    if (on && !this.timer) { this.timer = setInterval(() => void this.look(), 1500); this.timer.unref() }
    if (!on) this.stop()
  }
  stop(): void { clearInterval(this.timer); this.timer = undefined }

  async look(): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      const s = this.o.store.data.settings, r = await this.o.hand.ask({ op: 'read' }, 12_000)
      const code = r.ok ? codeIn(r.lines ?? []) : undefined
      if (!code || (this.last?.code === code && Date.now() - this.last.at < 10 * 60_000)) return
      this.last = { code, at: Date.now() }
      this.o.copy(code)
      const filled = s.codes === 'fill' && s.hands ? await this.o.hand.ask({ op: 'fill', text: code, sites: s.codeSites }, 8000) : undefined
      this.o.log(filled?.filled ? 'code: filled in' : 'code: copied') // never the code itself
      notify('BigEye', filled?.filled ? `验证码已填到 ${filled.host}` : `验证码已复制，粘贴就行${filled?.host ? `（想自动填，就在设置里加上 ${filled.host}）` : ''}`)
    } finally { this.busy = false }
  }
}
