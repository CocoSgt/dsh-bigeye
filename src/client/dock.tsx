/**
 * The timeline: a ruler, a strip of small pictures of what was on, and under them one lane per thing looked for,
 * with how sure BigEye was drawn moment by moment. Click or drag to go there; click what was found to watch only that.
 */
import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { RULER, scoreAt } from './api.ts'

export interface Found { from: number; to: number; key: string }
export interface LaneIn { id: string; name: string; color: string; level: number; cells: [number, number][]; bands?: Found[]; off?: boolean }
export interface Band { id: string; from: number; to: number; kind: 'saved' | 'recording' | 'saving' | 'failed' | 'did'; tip: string; open?(): void; here?: boolean }
/** Small pictures of the moments of a stretch. */
export interface Frames { url(t: number): string; lo: number; hi: number; aspect: number; slide?: boolean }

export const RULER_H = 22, STRIP_GAP = 6
const MINOR: Record<number, number> = { 1: 2, 2: 2, 5: 5, 10: 5, 15: 3, 30: 3, 60: 4, 120: 4, 300: 5, 600: 5, 900: 3, 1800: 3, 3600: 4, 7200: 4 }
const still = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

// Frames are made one by one by the host: ask for a few at a time.
const waiting: (() => void)[] = []
const got = new Map<string, boolean>()
let busy = 0
function fetchImage(url: string): Promise<boolean> {
  if (got.has(url)) return Promise.resolve(got.get(url)!)
  return new Promise(done => {
    const go = () => {
      busy++
      const im = new Image()
      const end = (ok: boolean) => { busy--; if (got.size > 4000) got.clear(); got.set(url, ok); waiting.shift()?.(); done(ok) }
      im.onload = () => end(true); im.onerror = () => end(false)
      im.src = url
    }
    if (busy < 3) go(); else waiting.push(go)
  })
}

function Tile(p: { url: string; left: string; width: string }) {
  const [ok, setOk] = useState(got.get(p.url) === true)
  useEffect(() => { let on = true; setOk(got.get(p.url) === true); void fetchImage(p.url).then(v => { if (on) setOk(v) }); return () => { on = false } }, [p.url])
  return <i className={ok ? 'bigeye-in' : ''} style={{ left: p.left, width: p.width, backgroundImage: ok ? `url("${p.url}")` : undefined }} />
}

function drawLane(c: HTMLCanvasElement, w: number, h: number, o: { l: LaneIn; from: number; to: number; join: number; unit: number; fresh?: Map<number, number>; clock: number }): void {
  const dpr = Math.min(2, devicePixelRatio || 1)
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr) }
  const g = c.getContext('2d')!
  g.setTransform(dpr, 0, 0, dpr, 0, 0)
  g.clearRect(0, 0, w, h)
  const { l, from, to } = o, X = (t: number) => ((t - from) / Math.max(1e-6, to - from)) * w, Y = (v: number) => h - 1 - Math.min(1, Math.max(0, v)) * (h - 6)
  const dim = l.off ? 0.3 : 1
  // Where it was found.
  for (const b of l.bands ?? []) {
    const x0 = X(b.from), x1 = Math.max(x0 + 3, X(b.to))
    if (x1 < 0 || x0 > w) continue
    g.globalAlpha = 0.2 * dim; g.fillStyle = l.color; g.fillRect(x0, 0, x1 - x0, h)
    g.globalAlpha = dim; g.fillRect(x0, 0, x1 - x0, 2.5)
  }
  // How sure it was: looks close to each other are joined, a lone one stands alone. Many looks to a pixel: the surest of them.
  const all = l.cells, cells: [number, number][] = []
  const per = (to - from) / Math.max(1, w) / 1.5
  let lo = 0, hi = all.length
  while (lo < hi) { const m = (lo + hi) >> 1; if (all[m]![0] < from - o.join) lo = m + 1; else hi = m }
  for (let i = lo; i < all.length && all[i]![0] <= to + o.join; i++) {
    const last = cells[cells.length - 1]
    if (last && all[i]![0] - last[0] < per) { if (all[i]![1] > last[1]) last[1] = all[i]![1] } else cells.push([all[i]![0], all[i]![1]])
  }
  const join = Math.max(o.join, per * 2.5), area = new Path2D(), line = new Path2D()
  let i = 0
  while (i < cells.length) {
    let j = i
    while (j + 1 < cells.length && cells[j + 1]![0] - cells[j]![0] <= join) j++
    const x0 = X(cells[i]![0]), xe = Math.max(X(cells[j]![0] + (j === i ? o.unit : 0)), x0 + 1.5)
    area.moveTo(x0, h); line.moveTo(x0, Y(cells[i]![1]))
    for (let k = i; k <= j; k++) { const x = X(cells[k]![0]), y = Y(cells[k]![1]); area.lineTo(x, y); line.lineTo(x, y) }
    if (j === i) { area.lineTo(xe, Y(cells[i]![1])); line.lineTo(xe, Y(cells[i]![1])) }
    area.lineTo(xe, h); area.closePath()
    i = j + 1
  }
  g.lineJoin = 'round'
  // Under what counts as seen it is only a faint trace; over it, it is lit.
  const ty = Y(l.level)
  g.save(); g.beginPath(); g.rect(0, ty, w, h - ty); g.clip()
  const low = g.createLinearGradient(0, ty, 0, h)
  low.addColorStop(0, l.color + '55'); low.addColorStop(1, l.color + '14')
  g.globalAlpha = dim; g.fillStyle = low; g.fill(area)
  g.globalAlpha = 0.6 * dim; g.strokeStyle = l.color; g.lineWidth = 1; g.stroke(line)
  g.restore()
  g.save(); g.beginPath(); g.rect(0, 0, w, ty); g.clip()
  const grad = g.createLinearGradient(0, 0, 0, ty)
  grad.addColorStop(0, l.color); grad.addColorStop(1, l.color + 'b0')
  g.globalAlpha = 0.95 * dim; g.fillStyle = grad; g.fill(area)
  g.globalAlpha = 0.45 * dim; g.strokeStyle = '#ffffff'; g.lineWidth = 1; g.stroke(line)
  g.restore()
  // Looks that have just come in.
  if (o.fresh) for (const [t, born] of o.fresh) {
    const age = (o.clock - born) / 700
    if (age >= 1) continue
    g.globalAlpha = (1 - age) * 0.9; g.fillStyle = '#fff'; g.fillRect(X(t) - 0.75, 0, 1.5, h)
  }
  g.globalAlpha = 1
}

type LaneProps = { l: LaneIn; w: number; h: number; from: number; to: number; join: number; unit: number; fresh?: Map<number, number>; bump: number }
const bandsKey = (l: LaneIn) => (l.bands ?? []).map(b => b.key).join()
/** Drawn again only when what it shows has changed (not at every move of the pointer). */
const Lane = memo(function Lane(p: LaneProps) {
  const cv = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = cv.current
    if (!c || !p.w || !p.h) return
    let raf = 0
    const paint = () => {
      const clock = performance.now()
      drawLane(c, p.w, p.h, { l: p.l, from: p.from, to: p.to, join: p.join, unit: p.unit, fresh: p.fresh, clock })
      if (p.fresh) { for (const [t, born] of p.fresh) if (clock - born > 700) p.fresh.delete(t); if (p.fresh.size) raf = requestAnimationFrame(paint) }
    }
    paint()
    return () => cancelAnimationFrame(raf)
  })
  return <canvas ref={cv} className="bigeye-lane-cv" />
}, (a, b) => a.w === b.w && a.h === b.h && a.from === b.from && a.to === b.to && a.join === b.join && a.bump === b.bump && a.fresh === b.fresh && a.l.cells === b.l.cells && a.l.level === b.l.level && a.l.color === b.l.color && a.l.off === b.l.off && bandsKey(a.l) === bandsKey(b.l))

export function Dock(p: {
  from: number; to: number
  /** The present moment, while watching (what is right of it has not happened yet). */
  now?: number
  /** Units in a second: 1 for a film, 1000 for clock time. */
  unit: number
  lanes: LaneIn[]
  laneH: number; stripH: number; gutter: number
  join: number
  /** The row of buttons over the timeline. */
  ctl?: ReactNode
  stripLabel: ReactNode
  head(l: LaneIn, i: number): ReactNode
  foot?: ReactNode
  frames?: Frames
  bands?: Band[]
  /** Stretches in which nothing was looked at. */
  quiet?: [number, number][]
  /** The stretch being watched alone: the rest is dimmed. */
  focus?: [number, number]
  /** What was found and is being watched. */
  hereKey?: string
  onFound?(l: LaneIn, b: Found): void
  at?: number; playing?: boolean
  seek?(t: number): void
  label(t: number): string
  ruler(t: number, step: number): string
  reading?: boolean
  progress?: number
}) {
  const over = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(0)
  const [hover, setHover] = useState<number>()
  const [tipAt, setTipAt] = useState<number>()
  const held = useRef(false)
  useLayoutEffect(() => {
    const el = over.current!
    const ro = new ResizeObserver(() => setW(el.clientWidth))
    ro.observe(el); setW(el.clientWidth)
    return () => ro.disconnect()
  }, [])
  const len = Math.max(1e-6, p.to - p.from)
  const frac = (t: number) => Math.min(1, Math.max(0, (t - p.from) / len))
  const pos = (t: number) => `${frac(t) * 100}%`
  const wide = (a: number, b: number) => `${(frac(b) - frac(a)) * 100}%`

  // Which looks are new since the last answer (a film being read): they flash, and the newest is where the reading is.
  const live = p.now !== undefined
  const seen = useRef(new Map<string, Set<number>>()), fresh = useRef(new Map<string, Map<number, number>>())
  const [bump, setBump] = useState(0)
  const [reader, setReader] = useState<{ t: number; glide: boolean }>()
  useLayoutEffect(() => {
    if (live || !p.reading) return
    let newest: number | undefined, any = false
    const clock = performance.now()
    for (const l of p.lanes) {
      let known = seen.current.get(l.id)
      const first = !known
      if (!known) seen.current.set(l.id, (known = new Set()))
      for (const [t] of l.cells) if (!known.has(t)) {
        known.add(t)
        if (first || still()) continue
        let f = fresh.current.get(l.id)
        if (!f) fresh.current.set(l.id, (f = new Map()))
        f.set(t, clock); newest = t; any = true
      }
    }
    if (any) { setBump(n => n + 1); setReader(r => ({ t: newest!, glide: !!r && newest! > r.t && newest! - r.t < len * 0.12 })) }
  })
  useEffect(() => { if (!p.reading) setReader(undefined) }, [p.reading])

  // Ruler.
  const pps = (w / len) * p.unit
  const step = RULER.find(s => s * pps >= 84) ?? RULER.at(-1)!, minor = step / (MINOR[step] ?? 5), su = step * p.unit, mu = minor * p.unit
  const marks: { t: number; major: boolean }[] = []
  if (w) for (let t = Math.ceil(p.from / mu) * mu, n = 0; t <= p.to && n < 400; t += mu, n++) marks.push({ t, major: Math.abs(t / su - Math.round(t / su)) < 1e-6 })
  const lastLabel = live ? p.now! - len * (w ? Math.min(0.4, 96 / w) : 0.15) : p.from + len * (w ? 1 - Math.min(0.4, 44 / w) : 0.95)

  // Small pictures: as many as fit, each standing for its own stretch. On a timeline that slides they keep their moments.
  const fr = p.frames
  const tiles: { k: number; t: number; a: number; b: number }[] = []
  if (fr && w && fr.hi > fr.lo) {
    const fit = Math.max(2, Math.min(48, Math.round(w / Math.max(24, p.stripH * fr.aspect))))
    const g = fr.slide ? (RULER.find(s => s * p.unit >= len / fit) ?? RULER.at(-1)!) * p.unit : len / fit
    for (let k = Math.floor(p.from / g), n = 0; k * g < p.to && n < 80; k++, n++) {
      const a = Math.max(p.from, fr.lo, k * g), b = Math.min(p.to, fr.hi, (k + 1) * g), mid = k * g + g / 2
      if (b - a < g * 0.02) continue
      // The newest tile shows its first moment until its middle has come: one picture, not a new one every second.
      tiles.push({ k, t: mid <= fr.hi ? Math.max(fr.lo, mid) : Math.max(fr.lo, Math.min(fr.hi, k * g)), a, b })
    }
  }
  // The picture under the pointer, once it rests.
  useEffect(() => {
    if (hover === undefined || !fr || hover < fr.lo || hover > fr.hi) { setTipAt(undefined); return }
    const g = Math.max(p.unit, Math.round((fr.hi - fr.lo) / 240 / p.unit) * p.unit), t = Math.round(hover / g) * g
    const timer = setTimeout(() => setTipAt(Math.min(fr.hi, Math.max(fr.lo, t))), 90)
    return () => clearTimeout(timer)
  }, [hover, fr?.lo, fr?.hi, p.unit])

  const time = (e: { clientX: number }) => { const r = over.current!.getBoundingClientRect(); return p.from + Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * len }
  const hx = hover === undefined ? 0 : ((hover - p.from) / len) * w
  const future = live && hover !== undefined && hover > p.now!
  const lanesTop = RULER_H + p.stripH + STRIP_GAP
  const sees = hover === undefined || future ? [] : p.lanes.filter(l => !l.off && (scoreAt(l.cells, hover, p.join / 2) ?? 0) >= l.level)
  const band = hover === undefined ? undefined : p.bands?.find(b => hover >= b.from && hover <= b.to)
  const paused = hover !== undefined && p.quiet?.some(q => hover >= q[0] && hover <= q[1])
  return <section className={`bigeye-dock ${p.seek ? 'bigeye-can' : ''}`} style={{ '--bigeye-gut': `${p.gutter}px` } as CSSProperties}>
    {p.progress !== undefined && <div className={`bigeye-dock-prog ${p.reading ? 'bigeye-run' : ''}`}><i style={{ width: `${p.progress * 100}%` }} /></div>}
    {p.ctl}
    <div className="bigeye-rows">
      <div className="bigeye-row bigeye-ruler-row" style={{ height: RULER_H }}><div className="bigeye-g" />
        <div className="bigeye-t bigeye-ruler">{marks.map(m => <span key={m.t} className={m.major ? 'bigeye-major' : ''} style={{ left: pos(m.t) }}>{m.major && m.t < lastLabel ? <b>{p.ruler(m.t, step)}</b> : null}</span>)}
          {live && p.now! <= p.to && <span className="bigeye-now" style={{ left: pos(p.now!) }}><b>现在</b></span>}
        </div>
      </div>
      <div className="bigeye-row bigeye-strip-row" style={{ height: p.stripH, marginBottom: STRIP_GAP }}><div className="bigeye-g bigeye-strip-g">{p.stripLabel}</div>
        <div className="bigeye-t bigeye-strip">
          {tiles.map(x => <Tile key={x.k} url={fr!.url(x.t)} left={pos(x.a)} width={wide(x.a, x.b)} />)}
          {p.bands?.filter(b => b.to > p.from && b.from < p.to).map(b => <i key={b.id} className={`bigeye-band bigeye-${b.kind} ${b.here ? 'bigeye-here' : ''}`} style={{ left: pos(b.from), width: `max(5px, ${wide(b.from, Math.min(b.to, p.to))})` }} />)}
        </div>
      </div>
      {p.lanes.map((l, i) => <div key={l.id} className="bigeye-row bigeye-lane-row" style={{ height: p.laneH }}>
        <div className="bigeye-g">{p.head(l, i)}</div>
        <div className="bigeye-t bigeye-lane"><Lane l={l} w={w} h={p.laneH - 4} from={p.from} to={p.to} join={p.join} unit={p.unit} fresh={live ? undefined : fresh.current.get(l.id)} bump={bump} /></div>
      </div>)}
      <div className="bigeye-over" ref={over}
        onPointerDown={e => { if (!p.seek || e.button) return; held.current = true; e.currentTarget.setPointerCapture(e.pointerId); p.seek(time(e)) }}
        onPointerMove={e => { const t = time(e); setHover(t); if (held.current) p.seek?.(t) }}
        onPointerUp={() => { held.current = false }} onPointerCancel={() => { held.current = false }} onPointerLeave={() => { if (!held.current) setHover(undefined) }}>
        {marks.filter(m => m.major).map(m => <span key={m.t} className="bigeye-grid" style={{ left: pos(m.t), top: RULER_H }} />)}
        {p.quiet?.filter(q => q[1] > p.from && q[0] < p.to).map(q => <span key={q[0]} className="bigeye-quiet" style={{ left: pos(q[0]), width: wide(q[0], q[1]), top: RULER_H }}><b>暂停</b></span>)}
        {live && p.now! < p.to && <span className="bigeye-ahead" style={{ left: pos(p.now!), top: RULER_H }} />}
        {live && p.now! <= p.to && <span className="bigeye-nowline" style={{ left: pos(p.now!) }} />}
        {p.focus && <><span className="bigeye-dim" style={{ left: 0, width: pos(p.focus[0]), top: RULER_H }} /><span className="bigeye-dim" style={{ left: pos(p.focus[1]), right: 0, top: RULER_H }} /></>}
        {p.bands?.map(b => b.open && b.to > p.from && b.from < p.to && <button key={b.id} className="bigeye-hit" style={{ left: pos(b.from), width: `max(8px, ${wide(b.from, Math.min(b.to, p.to))})`, top: RULER_H, height: p.stripH }} onPointerDown={e => e.stopPropagation()} onClick={b.open} aria-label={b.tip} />)}
        {p.onFound && p.lanes.map((l, i) => l.bands?.map(b => b.to > p.from && b.from < p.to && <button key={b.key} className={`bigeye-hit ${b.key === p.hereKey ? 'bigeye-here' : ''} ${b.key === p.hereKey && p.focus ? 'bigeye-through' : ''}`} style={{ left: pos(b.from), width: `max(8px, ${wide(b.from, b.to)})`, top: lanesTop + i * p.laneH + 2, height: p.laneH - 4, '--bigeye-c': l.color } as CSSProperties}
          tabIndex={b.key === p.hereKey && p.focus ? -1 : undefined} onPointerDown={e => e.stopPropagation()} onClick={() => p.onFound!(l, b)} aria-label={`只看这一段：${l.name}`} />))}
        {reader && p.reading && <span className={`bigeye-reader ${reader.glide ? 'bigeye-glide' : ''}`} style={{ left: pos(reader.t), top: RULER_H }}><b>正在看这里</b></span>}
        {p.at !== undefined && p.at >= p.from && p.at <= p.to && <span className={`bigeye-ph ${p.playing && !held.current ? 'bigeye-glide' : ''}`} style={{ left: pos(p.at) }}><i /></span>}
        {hover !== undefined && <span className="bigeye-hover" style={{ left: pos(hover), top: RULER_H - 6 }} />}
        {hover !== undefined && <div className={`bigeye-peek ${fr && tipAt !== undefined ? 'bigeye-pic' : ''}`} style={{ left: Math.min(Math.max(hx, 84), Math.max(84, w - 84)) }}>
          {fr && tipAt !== undefined && <span className="bigeye-peek-pic" style={{ aspectRatio: String(Math.max(0.6, fr.aspect)) }}><img key={tipAt} src={fr.url(tipAt)} alt="" onError={e => { e.currentTarget.style.visibility = 'hidden' }} /></span>}
          <b>{p.label(hover)}</b>
          {sees.map(l => <span key={l.id} className="bigeye-peek-v" style={{ '--bigeye-c': l.color } as CSSProperties}><i />{l.name}</span>)}
          {band && <span className="bigeye-peek-v bigeye-peek-band">{band.tip}</span>}
          {paused && <span className="bigeye-peek-v">暂停着，没有看</span>}
        </div>}
      </div>
    </div>
    {p.foot}
  </section>
}
