/**
 * The timeline: a ruler, a strip of the film's own frames (or what was recorded, when live), and under them
 * one lane per point with its score drawn second by second. Click or drag to go there.
 */
import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { pct, RULER, scoreAt } from './api.ts'

export interface LaneIn { id: string; color: string; level: number; cells: [number, number][]; bands?: [number, number][]; off?: boolean }
export interface Band { id: string; from: number; to: number; kind: 'saved' | 'recording' | 'saving' | 'failed'; tip: string; open?(): void }

const MINOR: Record<number, number> = { 1: 2, 2: 2, 5: 5, 10: 5, 15: 3, 30: 3, 60: 4, 120: 4, 300: 5, 600: 5, 900: 3, 1800: 3, 3600: 4, 7200: 4 }
const still = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

// Frames are made one by one by the host: ask for a few at a time.
const waiting: (() => void)[] = []
let busy = 0
function fetchImage(url: string): Promise<void> {
  return new Promise(done => {
    const go = () => {
      busy++
      const im = new Image()
      im.onload = im.onerror = () => { busy--; waiting.shift()?.(); done() }
      im.src = url
    }
    if (busy < 3) go(); else waiting.push(go)
  })
}

function Frame(p: { url: string }) {
  const [ok, setOk] = useState(false)
  useEffect(() => { let on = true; setOk(false); void fetchImage(p.url).then(() => { if (on) setOk(true) }); return () => { on = false } }, [p.url])
  return <i className={ok ? 'vg-ok' : ''} style={ok ? { backgroundImage: `url("${p.url}")` } : undefined} />
}

function drawLane(c: HTMLCanvasElement, w: number, h: number, o: { l: LaneIn; from: number; to: number; join: number; unit: number; fresh?: Map<number, number>; clock: number }): void {
  const dpr = Math.min(2, devicePixelRatio || 1)
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr) }
  const g = c.getContext('2d')!
  g.setTransform(dpr, 0, 0, dpr, 0, 0)
  g.clearRect(0, 0, w, h)
  const { l, from, to } = o, X = (t: number) => ((t - from) / Math.max(1e-6, to - from)) * w, Y = (v: number) => h - 1 - Math.min(1, Math.max(0, v)) * (h - 5)
  const dim = l.off ? 0.35 : 1
  // Where it was found.
  for (const [a, b] of l.bands ?? []) {
    const x0 = X(a), x1 = Math.max(x0 + 3, X(b))
    if (x1 < 0 || x0 > w) continue
    g.globalAlpha = 0.16 * dim; g.fillStyle = l.color; g.fillRect(x0, 0, x1 - x0, h)
    g.globalAlpha = 0.95 * dim; g.fillRect(x0, 0, x1 - x0, 2)
  }
  // The level it has to reach.
  const ty = Math.round(Y(l.level)) + 0.5
  g.globalAlpha = 0.22; g.strokeStyle = '#fff'; g.lineWidth = 1; g.setLineDash([2, 4])
  g.beginPath(); g.moveTo(0, ty); g.lineTo(w, ty); g.stroke(); g.setLineDash([])
  // The score: looks close to each other are joined, a lone one stands alone.
  const cells = l.cells, area = new Path2D(), line = new Path2D()
  let i = 0
  while (i < cells.length) {
    let j = i
    while (j + 1 < cells.length && cells[j + 1]![0] - cells[j]![0] <= o.join) j++
    const t0 = cells[i]![0], t1 = cells[j]![0]
    if (X(t1 + o.unit) >= -2 && X(t0) <= w + 2) {
      const x0 = X(t0), xe = Math.max(X(t1 + (j === i ? o.unit : 0)), x0 + 1.5)
      area.moveTo(x0, h); line.moveTo(x0, Y(cells[i]![1]))
      for (let k = i; k <= j; k++) { const x = X(cells[k]![0]), y = Y(cells[k]![1]); area.lineTo(x, y); line.lineTo(x, y) }
      if (j === i) { area.lineTo(xe, Y(cells[i]![1])); line.lineTo(xe, Y(cells[i]![1])) }
      area.lineTo(xe, h); area.closePath()
    }
    i = j + 1
  }
  g.lineJoin = 'round'
  g.save(); g.beginPath(); g.rect(0, ty, w, h - ty); g.clip()
  const low = g.createLinearGradient(0, ty, 0, h)
  low.addColorStop(0, l.color + '70'); low.addColorStop(1, l.color + '1c')
  g.globalAlpha = dim; g.fillStyle = low; g.fill(area)
  g.globalAlpha = 0.65 * dim; g.strokeStyle = l.color; g.lineWidth = 1; g.stroke(line)
  g.restore()
  g.save(); g.beginPath(); g.rect(0, 0, w, ty); g.clip()
  const grad = g.createLinearGradient(0, 0, 0, ty)
  grad.addColorStop(0, l.color); grad.addColorStop(1, l.color + 'a6')
  g.globalAlpha = 0.95 * dim; g.fillStyle = grad; g.fill(area)
  g.globalAlpha = 0.9 * dim; g.strokeStyle = '#ffffff'; g.lineWidth = 1; g.globalAlpha = 0.4 * dim; g.stroke(line)
  g.restore()
  // Looks that have just come in.
  if (o.fresh) for (const [t, born] of o.fresh) {
    const age = (o.clock - born) / 700
    if (age >= 1) continue
    const x = X(t)
    g.globalAlpha = (1 - age) * 0.9; g.fillStyle = '#fff'; g.fillRect(x - 0.75, 0, 1.5, h)
  }
  g.globalAlpha = 1
}

type LaneProps = { l: LaneIn; w: number; h: number; from: number; to: number; join: number; unit: number; fresh?: Map<number, number>; bump: number }
const bandsKey = (l: LaneIn) => (l.bands ?? []).map(b => `${b[0]}-${b[1]}`).join()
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
  return <canvas ref={cv} className="vg-lane-cv" />
}, (a, b) => a.w === b.w && a.h === b.h && a.from === b.from && a.to === b.to && a.join === b.join && a.bump === b.bump && a.fresh === b.fresh && a.l.cells === b.l.cells && a.l.level === b.l.level && a.l.color === b.l.color && a.l.off === b.l.off && bandsKey(a.l) === bandsKey(b.l))

export function Dock(p: {
  live: boolean
  from: number; to: number
  /** Live: the present moment (what is right of it has not happened yet). */
  now?: number
  /** Units in a second: 1 for a file, 1000 for clock time. */
  unit: number
  lanes: LaneIn[]
  laneH: number; stripH: number; gutter: number
  join: number
  corner: ReactNode; stripLabel: ReactNode
  head(l: LaneIn, i: number): ReactNode
  foot?: ReactNode
  /** The film whose frames fill the strip. */
  film?: { id: string; duration: number; aspect: number }
  bands?: Band[]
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
  const pos = (t: number) => `${Math.min(100, Math.max(0, ((t - p.from) / len) * 100))}%`

  // Which looks are new since the last answer (a film being read): they flash, and the newest is where the reading is.
  const seen = useRef(new Map<string, Set<number>>()), fresh = useRef(new Map<string, Map<number, number>>())
  const [bump, setBump] = useState(0)
  const [reader, setReader] = useState<{ t: number; glide: boolean }>()
  useLayoutEffect(() => {
    if (p.live) return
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
  const step = RULER.find(s => s * pps >= 86) ?? RULER.at(-1)!, minor = step / (MINOR[step] ?? 5), su = step * p.unit, mu = minor * p.unit
  const marks: { t: number; major: boolean }[] = []
  if (w) for (let t = Math.ceil(p.from / mu) * mu, n = 0; t <= p.to && n < 400; t += mu, n++) marks.push({ t, major: Math.abs(t / su - Math.round(t / su)) < 1e-6 })

  // Film frames: a number that does not change with every pixel of width, so they are made once.
  const film = p.film
  let frames: number[] = []
  if (film && film.duration > 0 && w) {
    const fit = w / (p.stripH * film.aspect)
    const n = [4, 6, 8, 12, 16, 24, 32, 48].reduce((a, b) => Math.abs(b - fit) < Math.abs(a - fit) ? b : a)
    frames = Array.from({ length: n }, (_, i) => Math.min(Math.max(0, Math.floor(film.duration) - 1), Math.round(((i + 0.5) / n) * film.duration)))
  }
  // The frame under the pointer, once it rests.
  useEffect(() => {
    if (hover === undefined || !film) { setTipAt(undefined); return }
    const g = Math.max(1, Math.round(film.duration / 240)), t = Math.min(Math.max(0, Math.floor(film.duration) - 1), Math.round(hover / g) * g)
    const timer = setTimeout(() => setTipAt(t), 90)
    return () => clearTimeout(timer)
  }, [hover, film?.id, film?.duration])

  const time = (e: { clientX: number }) => { const r = over.current!.getBoundingClientRect(); return p.from + Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * len }
  const hx = hover === undefined ? 0 : ((hover - p.from) / len) * w
  const future = p.now !== undefined && hover !== undefined && hover > p.now
  return <section className={`vg-dock ${p.live ? 'vg-live' : ''} ${p.seek ? 'vg-can' : ''}`} style={{ '--gut': `${p.gutter}px` } as CSSProperties}>
    {p.progress !== undefined && <div className={`vg-dock-prog ${p.reading ? 'vg-run' : ''}`}><i style={{ width: `${p.progress * 100}%` }} /></div>}
    <div className="vg-dock-rows">
      <div className="vg-dock-row vg-ruler-row"><div className="vg-dock-g vg-corner">{p.corner}</div>
        <div className="vg-dock-t vg-ruler">{marks.map(m => <span key={m.t} className={m.major ? 'vg-major' : ''} style={{ left: pos(m.t) }}>{m.major && (p.now === undefined ? m.t < p.from + len * 0.955 : m.t < p.now - len * (w ? Math.min(0.4, 112 / w) : 0.15)) ? <b>{p.ruler(m.t, step)}</b> : null}</span>)}
          {p.now !== undefined && <span className="vg-now" style={{ left: pos(p.now) }}><b>现在</b></span>}
        </div>
      </div>
      <div className="vg-dock-row vg-strip-row" style={{ height: p.stripH }}><div className="vg-dock-g vg-strip-g">{p.stripLabel}</div>
        <div className={`vg-dock-t ${film ? 'vg-strip' : 'vg-bands'}`}>
          {frames.map((t, i) => <Frame key={`${frames.length}-${i}`} url={`/bigeye/film/thumb?id=${film!.id}&t=${t}`} />)}
          {p.bands?.map(b => <i key={b.id} className={`vg-band vg-${b.kind}`} style={{ left: pos(b.from), width: `max(4px, calc(${pos(Math.min(b.to, p.to))} - ${pos(b.from)}))` }} />)}
        </div>
      </div>
      {p.lanes.map((l, i) => <div key={l.id} className="vg-dock-row vg-lane-row" style={{ height: p.laneH }}>
        <div className="vg-dock-g">{p.head(l, i)}</div>
        <div className="vg-dock-t vg-lane"><Lane l={l} w={w} h={p.laneH - 6} from={p.from} to={p.to} join={p.join} unit={p.unit} fresh={p.live ? undefined : fresh.current.get(l.id)} bump={bump} /></div>
      </div>)}
      <div className="vg-dock-over" ref={over}
        onPointerDown={e => { if (!p.seek || e.button) return; held.current = true; e.currentTarget.setPointerCapture(e.pointerId); p.seek(time(e)) }}
        onPointerMove={e => { const t = time(e); setHover(t); if (held.current) p.seek?.(t) }}
        onPointerUp={() => { held.current = false }} onPointerCancel={() => { held.current = false }} onPointerLeave={() => { if (!held.current) setHover(undefined) }}>
        {marks.filter(m => m.major).map(m => <span key={m.t} className="vg-grid" style={{ left: pos(m.t) }} />)}
        {p.now !== undefined && <><span className="vg-ahead" style={{ left: pos(p.now) }} /><span className="vg-nowline" style={{ left: pos(p.now) }} /></>}
        {p.bands?.map(b => b.open && <button key={b.id} className="vg-band-hit" style={{ left: pos(b.from), width: `max(8px, calc(${pos(Math.min(b.to, p.to))} - ${pos(b.from)}))`, height: p.stripH }} onPointerDown={e => e.stopPropagation()} onClick={b.open} aria-label={b.tip} />)}
        {reader && p.reading && <span className={`vg-reader ${reader.glide ? 'vg-glide' : ''}`} style={{ left: pos(reader.t) }} />}
        {p.at !== undefined && <span className={`vg-ph ${p.playing && !held.current ? 'vg-glide' : ''}`} style={{ left: pos(p.at) }}><i /></span>}
        {hover !== undefined && <span className="vg-hover" style={{ left: pos(hover) }} />}
        {hover !== undefined && <div className="vg-tip" style={{ left: Math.min(Math.max(hx, 92), Math.max(92, w - 92)) }}>
          {film && <span className="vg-tip-pic" style={{ aspectRatio: String(film.aspect) }}>{tipAt !== undefined && <img src={`/bigeye/film/thumb?id=${film.id}&t=${tipAt}`} alt="" />}</span>}
          <b>{p.label(hover)}</b>
          {!future && p.lanes.map(l => { const v = scoreAt(l.cells, hover, p.join / 2); return <span key={l.id} className="vg-tip-v" style={{ '--c': l.color } as CSSProperties}><i />{v === undefined ? '还没看' : pct(v)}</span> })}
          {p.bands?.filter(b => hover >= b.from && hover <= b.to).slice(0, 1).map(b => <span key={b.id} className="vg-tip-v vg-tip-band">{b.tip}</span>)}
        </div>}
      </div>
    </div>
    {p.foot}
  </section>
}
