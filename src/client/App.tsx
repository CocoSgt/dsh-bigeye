import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from 'react'
import { Icon } from './icons.tsx'
import { LOGO } from './logo.ts'

// ── What the host says ──

type Level = 'loose' | 'normal' | 'strict'
interface Point { id: string; text: string; on: boolean; level: Level }
interface Clip { id: string; at: number; names: string[]; pointIds: string[]; from: number; to: number; source: string; state: 'recording' | 'saving' | 'saved' | 'failed'; error?: string }
interface Source { kind: 'camera' | 'screen' | 'url' | 'push' | 'replay'; value: string; title: string }
interface Hit { pointId: string; from: number; to: number; best: number }
interface Tick { t: number; s: Record<string, number> }
interface ScanInfo { id: string; path: string; title: string; duration: number; at: number }
interface ScanView extends ScanInfo { state: 'opening' | 'reading' | 'done' | 'paused' | 'failed'; error?: string; size: [number, number]; progress: { first: number; all: number }; hits: Hit[]; proxy: { state: 'none' | 'making' | 'ready' | 'failed'; pct: number }; lanes: Record<string, [number, number][]> }
interface WatchView { id: string; source: Source; state: 'opening' | 'waiting' | 'running' | 'retrying' | 'stopped' | 'failed'; error?: string; startedAt: number; ms: number; pushUrl?: string; recording: boolean; happening: string[]; ticks: Tick[] }
interface State {
  setup: { ready: boolean; running: boolean; steps: { id: string; state: 'wait' | 'run' | 'done' | 'fail'; pct?: number; detail?: string }[]; error?: string; bytes: number; blocked?: string }
  engine: { status: 'off' | 'starting' | 'ready' | 'failed'; error?: string }
  settings: { pre: number; post: number; saveDir: string; notify: boolean; pushKey: string }
  points: Point[]; recents: Source[]; scans: ScanInfo[]; clips: Clip[]
  watch?: WatchView; scan?: ScanView; fetching?: { title: string; pct: number; error?: string }
}

async function post<T = any>(route: string, body: unknown = {}): Promise<T> {
  const r = await fetch(`/bigeye/${route}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-bigeye': '1' }, body: JSON.stringify(body) })
  const j = await r.json()
  if (!r.ok) throw new Error(j.error)
  return j
}

// ── Words ──

const COLORS = ['#3b82f6', '#f59e0b', '#10b981', '#a855f7', '#ec4899', '#06b6d4']
const LEVELS: Record<Level, { name: string; at: number; tip: string }> = {
  loose: { name: '灵敏', at: 0.45, tip: '灵敏：宁可多录' }, normal: { name: '适中', at: 0.6, tip: '适中' }, strict: { name: '严格', at: 0.8, tip: '严格：少误报' },
}
const IDEAS = ['有人走进画面', '有动物出现', '有车停下来']
const STEPS = [0, 5, 10, 15, 30, 60, 120, 180, 300, 600]

const clock = (s: number) => { s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s % 60).padStart(2, '0')}` }
const hms = (t: number) => new Date(t).toLocaleTimeString('zh-CN', { hour12: false })
const when = (t: number) => { const d = new Date(t), now = new Date(); return d.toDateString() === now.toDateString() ? hms(t) : `${d.getMonth() + 1}月${d.getDate()}日 ${hms(t).slice(0, 5)}` }
const span = (s: number) => s < 60 ? `${Math.round(s)} 秒` : s % 60 ? `${Math.floor(s / 60)} 分 ${Math.round(s % 60)} 秒` : `${s / 60} 分`
const kindIcon = { camera: Icon.camera, screen: Icon.screen, url: Icon.link, push: Icon.push, replay: Icon.film }

// ── The page ──

type View = 'home' | 'watch' | 'scan'

export function App(p: { onClose?(): void }) {
  const [s, setS] = useState<State>()
  const [view, setView] = useState<View>()
  const [error, setError] = useState('')
  const [dragging, setDragging] = useState(false)
  const [uploading, setUploading] = useState<{ name: string; pct: number }>()
  const ticks = useRef<{ id: string; list: Tick[] }>({ id: '', list: [] })

  const load = useCallback(async () => {
    try {
      const since = ticks.current.list.at(-1)?.t ?? 0
      const n: State = await fetch(`/bigeye/state?since=${since}`, { cache: 'no-store' }).then(r => r.json())
      const w = n.watch
      if (!w) ticks.current = { id: '', list: [] }
      else {
        // Another source: its own history, from the start.
        if (ticks.current.id !== w.id) { ticks.current = { id: w.id, list: [] }; if (since) { void load(); return } }
        const list = [...ticks.current.list, ...w.ticks.filter(t => t.t > (ticks.current.list.at(-1)?.t ?? 0))]
        ticks.current.list = list.slice(-1200)
        w.ticks = ticks.current.list
      }
      setS(n)
      setView(v => {
        if (v === undefined) return w ? 'watch' : 'home'
        if (v === 'watch' && !w) return 'home'
        if (v === 'scan' && !n.scan) return 'home'
        return v
      })
    } catch {}
  }, [])
  useEffect(() => { void load(); const timer = setInterval(load, 1000); return () => clearInterval(timer) }, [load])

  const act = useCallback(async <T,>(route: string, body?: unknown): Promise<T | undefined> => {
    try { setError(''); return await post<T>(route, body) } catch (e) { setError((e as Error).message); return undefined } finally { void load() }
  }, [load])
  useEffect(() => { if (!error) return; const timer = setTimeout(() => setError(''), 7000); return () => clearTimeout(timer) }, [error])

  const go = async (route: string, body: unknown) => {
    const r = await act<{ scan?: boolean; fetching?: boolean }>(route, body)
    if (r) { await load(); setView(r.fetching ? 'home' : r.scan ? 'scan' : 'watch') }
  }
  const upload = (file: File) => {
    if (!/^video\/|\.(mkv|ts|flv|avi|wmv|mts|m2ts)$/i.test(file.type || file.name) && !/\.(mp4|mov|m4v|webm|mkv)$/i.test(file.name)) { setError('这不是视频'); return }
    setUploading({ name: file.name, pct: 0 })
    const x = new XMLHttpRequest()
    x.open('POST', `/bigeye/upload?name=${encodeURIComponent(file.name)}`)
    x.setRequestHeader('x-bigeye', '1')
    x.upload.onprogress = e => { if (e.lengthComputable) setUploading({ name: file.name, pct: Math.round((e.loaded / e.total) * 100) }) }
    x.onload = async () => {
      setUploading(undefined)
      if (x.status === 200) { await load(); setView('scan') } else { try { setError(JSON.parse(x.responseText).error) } catch { setError('没能读进来') } }
    }
    x.onerror = () => { setUploading(undefined); setError('没能读进来') }
    x.send(file)
  }
  // A linked video that has been fetched opens by itself.
  const fetched = useRef(false)
  useEffect(() => {
    if (s?.fetching) fetched.current = true
    else if (fetched.current) { fetched.current = false; if (s?.scan) setView('scan') }
  }, [s?.fetching, s?.scan])

  const files = (e: DragEvent) => e.dataTransfer.types.includes('Files')
  const ready = s?.setup.ready
  return <div className="vg"
    onDragOver={e => { if (files(e) && ready) { e.preventDefault(); e.stopPropagation(); setDragging(true) } }}
    onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false) }}
    onDrop={e => { if (!files(e)) return; e.preventDefault(); e.stopPropagation(); setDragging(false); const f = e.dataTransfer.files[0]; if (f && ready) upload(f) }}>
    {!s || !view ? null
      : !ready ? <SetupPage s={s} act={act} onClose={p.onClose} />
        : view === 'watch' && s.watch ? <WatchPage s={s} w={s.watch} act={act} home={() => setView('home')} />
          : view === 'scan' && s.scan ? <ScanPage key={s.scan.id} s={s} scan={s.scan} act={act} home={() => setView('home')} />
            : <Home s={s} go={go} act={act} upload={upload} uploading={uploading} show={setView} onClose={p.onClose} />}
    {dragging && <div className="vg-dropping"><Icon.drop /><b>松手，开始找</b></div>}
    {error && <div className="vg-toast" role="alert">{error}</div>}
  </div>
}

type Act = <T>(route: string, body?: unknown) => Promise<T | undefined>

// ── First time ──

const STEP_NAMES: Record<string, string> = { python: '运行环境', packages: '看图程序', model: '视觉模型', start: '试着打开' }

function SetupPage(p: { s: State; act: Act; onClose?(): void }) {
  const { setup } = p.s
  return <div className="vg-center">
    {p.onClose && <button className="vg-ghost corner" onClick={p.onClose} aria-label="关闭"><Icon.x /></button>}
    <div className="vg-hero">
      <img className="vg-mark" src={LOGO} alt="" />
      <h1>替你盯着</h1>
      <p>告诉它要盯什么，一发生就录下前后一段。<br />画面只在这台电脑上看，不上传。</p>
    </div>
    {setup.steps.length > 0
      ? <div className="vg-card vg-steps">
        {setup.steps.map(st => <div key={st.id} className={`step ${st.state}`}>
          <span className="dot">{st.state === 'done' ? <Icon.check /> : st.state === 'fail' ? <Icon.x /> : null}</span>
          <span className="name">{STEP_NAMES[st.id]}</span>
          <span className="detail">{st.state === 'run' ? st.detail : ''}</span>
          {st.state === 'run' && st.pct !== undefined && <span className="bar"><i style={{ width: `${st.pct}%` }} /></span>}
        </div>)}
      </div> : null}
    {setup.error && <p className="vg-err">{setup.error}</p>}
    {setup.blocked ? <p className="vg-err">{setup.blocked}</p>
      : setup.running ? <button className="vg-btn quiet" onClick={() => p.act('setup/cancel')}>先停一下</button>
        : <>
          <button className="vg-btn primary big" onClick={() => p.act('setup')}>{setup.steps.length ? '接着准备' : '一键准备'}</button>
          {setup.bytes > 0 && <p className="vg-note">要下载约 {Math.ceil(setup.bytes / 1e9)} GB，只有这一次</p>}
        </>}
  </div>
}

// ── Start page ──

function Home(p: { s: State; go(route: string, body: unknown): Promise<void>; act: Act; upload(f: File): void; uploading?: { name: string; pct: number }; show(v: View): void; onClose?(): void }) {
  const { s } = p
  const [url, setUrl] = useState('')
  const [menu, setMenu] = useState<{ kind: 'camera' | 'screen'; list: { id: string; name: string }[] }>()
  const [busy, setBusy] = useState('')
  const pick = useRef<HTMLInputElement>(null)
  const start = async (src: Source) => { setBusy(src.kind); setMenu(undefined); await p.go('start', src); setBusy('') }
  const device = async (kind: 'camera' | 'screen') => {
    if (menu?.kind === kind) return setMenu(undefined)
    setBusy(kind)
    const list = (await fetch('/bigeye/devices').then(r => r.json()).catch(() => ({ devices: [] }))).devices.filter((d: any) => d.kind === kind)
    setBusy('')
    if (list.length === 1) return start({ kind, value: list[0].id, title: list[0].name })
    setMenu({ kind, list })
  }
  const recents = [...s.scans.map(x => ({ at: x.at, node: <Recent key={x.id} icon={<Icon.film />} title={x.title} meta={x.duration ? clock(x.duration) : ''} open={() => p.go('scan/open', { id: x.id })} remove={() => p.act('scan/remove', { id: x.id })} /> })), ...s.recents.map((r, i) => ({ at: 0, node: <Recent key={`r${i}`} icon={kindIcon[r.kind]()} title={r.title} meta="" open={() => start(r)} /> }))].slice(0, 6)
  return <div className="vg-center home">
    {p.onClose && <button className="vg-ghost corner" onClick={p.onClose} aria-label="关闭"><Icon.x /></button>}
    {s.watch && <button className="vg-nowpill" onClick={() => p.show('watch')}><i className={s.watch.recording ? 'rec' : ''} />{s.watch.recording ? '正在录' : '正在看'} {s.watch.source.title}<Icon.go /></button>}
    <div className="vg-card vg-start">
      <button className="drop" onClick={() => pick.current?.click()} disabled={!!p.uploading}>
        {p.uploading ? <><b>正在读 {p.uploading.name}</b><span className="bar"><i style={{ width: `${p.uploading.pct}%` }} /></span></>
          : s.fetching ? <><b>{s.fetching.error ? '没能取到这个视频' : `正在取 ${s.fetching.title}`}</b>{s.fetching.error ? <small>{s.fetching.error}</small> : <span className="bar"><i style={{ width: `${s.fetching.pct}%` }} /></span>}</>
            : <><Icon.drop /><b>把视频拖进来</b><small>不用播放，直接找出要的片段</small></>}
      </button>
      <input ref={pick} type="file" accept="video/*,.mkv,.ts,.flv" hidden onChange={e => { const f = e.target.files?.[0]; if (f) p.upload(f); e.target.value = '' }} />
      <div className="or"><span>或者盯一路直播的画面</span></div>
      <div className="ways">
        <div className="way"><button onClick={() => device('camera')} disabled={!!busy}><Icon.camera />摄像头</button></div>
        <div className="way"><button onClick={() => device('screen')} disabled={!!busy}><Icon.screen />屏幕</button></div>
        <div className="way"><button onClick={() => start({ kind: 'push', value: '', title: 'OBS 推流' })} disabled={!!busy}><Icon.push />OBS 推流</button></div>
        {menu && <div className="vg-menu">{menu.list.length ? menu.list.map(d => <button key={d.id} onClick={() => start({ kind: menu.kind, value: d.id, title: d.name })}>{d.name}</button>) : <span className="none">{menu.kind === 'camera' ? '没有找到摄像头' : '录不了屏幕'}</span>}</div>}
      </div>
      <form className="vg-field" onSubmit={e => { e.preventDefault(); if (url.trim()) void start({ kind: 'url', value: url.trim(), title: url.trim() }) }}>
        <Icon.link />
        <input value={url} onChange={e => setUrl(e.target.value)} placeholder="直播间、RTSP 摄像头或视频的地址" spellCheck={false} />
        {url.trim() && <button className="send" disabled={!!busy} aria-label="打开">{busy === 'url' ? <i className="spin" /> : <Icon.go />}</button>}
      </form>
    </div>
    {recents.length > 0 && <div className="vg-recents">{recents.map(r => r.node)}</div>}
  </div>
}

function Recent(p: { icon: ReactNode; title: string; meta: string; open(): void; remove?(): void }) {
  return <div className="recent"><button className="main" onClick={p.open}>{p.icon}<span>{p.title}</span><small>{p.meta}</small></button>{p.remove && <button className="vg-ghost" data-tip="从这里去掉" onClick={p.remove} aria-label="去掉"><Icon.x /></button>}</div>
}

// ── Shared pieces ──

function Bar(p: { title: string; status: ReactNode; home(): void; children: ReactNode }) {
  return <header className="vg-bar">
    <button className="vg-ghost" onClick={p.home} aria-label="返回" data-tip="返回"><Icon.back /></button>
    <div className="name"><b>{p.title}</b><span>{p.status}</span></div>
    <div className="right">{p.children}</div>
  </header>
}

/** How much to keep before and after. */
function Around(p: { s: State; act: Act; tip: string }) {
  const { pre, post: after } = p.s.settings
  const step = (key: 'pre' | 'post', v: number, d: 1 | -1) => {
    const next = d > 0 ? STEPS.find(x => x > v) : [...STEPS].reverse().find(x => x < v)
    if (next !== undefined) void p.act('settings', { [key]: next })
  }
  const one = (key: 'pre' | 'post', label: string, v: number) => <span className="one"><em>{label}</em><button onClick={() => step(key, v, -1)} disabled={v <= STEPS[0]!} aria-label={`${label}短一点`}>−</button><b>{span(v)}</b><button onClick={() => step(key, v, 1)} disabled={v >= STEPS.at(-1)!} aria-label={`${label}长一点`}>+</button></span>
  return <div className="vg-around" data-tip={p.tip}>{one('pre', '前', pre)}<i />{one('post', '后', after)}</div>
}

function Gear(p: { s: State; act: Act }) {
  const [open, setOpen] = useState(false)
  const [dir, setDir] = useState(p.s.settings.saveDir)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const out = (e: MouseEvent) => { if (!e.composedPath().includes(box.current!)) setOpen(false) }
    document.addEventListener('mousedown', out)
    return () => document.removeEventListener('mousedown', out)
  }, [open])
  return <div className="vg-gear" ref={box}>
    <button className="vg-ghost" onClick={() => { setDir(p.s.settings.saveDir); setOpen(!open) }} aria-label="设置" data-tip={open ? undefined : '设置'}><Icon.gear /></button>
    {open && <div className="vg-pop">
      <label className="line"><span>发生时通知我</span><button className={`vg-switch ${p.s.settings.notify ? 'on' : ''}`} role="switch" aria-checked={p.s.settings.notify} onClick={() => p.act('settings', { notify: !p.s.settings.notify })}><i /></button></label>
      <div className="line col"><span>录像存到</span><div className="path"><input value={dir} onChange={e => setDir(e.target.value)} onBlur={() => { if (dir.trim() && dir !== p.s.settings.saveDir) void p.act('settings', { saveDir: dir }) }} spellCheck={false} /><button className="vg-ghost" onClick={() => p.act('reveal')} data-tip="打开" aria-label="打开"><Icon.folder /></button></div></div>
    </div>}
  </div>
}

/** What to look for. */
function Points(p: { s: State; act: Act; side(pt: Point): ReactNode }) {
  const [text, setText] = useState('')
  const add = (t: string) => { if (t.trim()) void p.act('points', { op: 'add', text: t }); setText('') }
  const next: Record<Level, Level> = { loose: 'normal', normal: 'strict', strict: 'loose' }
  return <section className="vg-points">
    <h2>盯什么</h2>
    {p.s.points.map((pt, i) => <div key={pt.id} className={`pt ${pt.on ? '' : 'off'}`} style={{ '--c': COLORS[i % COLORS.length] } as CSSProperties}>
      <button className="dot" onClick={() => p.act('points', { op: 'set', id: pt.id, on: !pt.on })} data-tip={pt.on ? '先不盯' : '接着盯'} aria-label={pt.on ? '先不盯' : '接着盯'} />
      <input defaultValue={pt.text} spellCheck={false} onBlur={e => { const t = e.target.value.trim(); if (!t) e.target.value = pt.text; else if (t !== pt.text) void p.act('points', { op: 'set', id: pt.id, text: t }) }} onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur() }} aria-label="要盯的事" />
      <span className="side">{p.side(pt)}</span>
      <span className="tools">
        <button className="lv" onClick={() => p.act('points', { op: 'set', id: pt.id, level: next[pt.level] })} data-tip={LEVELS[pt.level].tip}>{LEVELS[pt.level].name}</button>
        <button className="vg-ghost" onClick={() => p.act('points', { op: 'remove', id: pt.id })} aria-label="去掉"><Icon.x /></button>
      </span>
    </div>)}
    {p.s.points.length < 6 && <form className="add" onSubmit={e => { e.preventDefault(); add(text) }}>
      <Icon.plus /><input value={text} onChange={e => setText(e.target.value)} placeholder={p.s.points.length ? '再加一件' : '要盯的事，比如：有人走到门口'} />
    </form>}
    {!p.s.points.length && <div className="ideas">{IDEAS.map(t => <button key={t} onClick={() => add(t)}>{t}</button>)}</div>}
  </section>
}

interface Lane { id: string; color: string; level: number; cells: [number, number][] }

/** The whole stretch at a glance: one lane per point, strongest where it is surest. Click to go there. */
function Timeline(p: { lanes: Lane[]; from: number; to: number; widest: number; at?: number; label(t: number): string; seek?(t: number): void }) {
  const box = useRef<HTMLDivElement>(null), cv = useRef<HTMLCanvasElement>(null)
  const [w, setW] = useState(0)
  const [hover, setHover] = useState<number>()
  const held = useRef(false)
  useLayoutEffect(() => {
    const el = box.current!
    const ro = new ResizeObserver(() => setW(el.clientWidth))
    ro.observe(el); setW(el.clientWidth)
    return () => ro.disconnect()
  }, [])
  const n = Math.max(1, p.lanes.length), laneH = n > 3 ? 12 : 16, gap = 4, h = n * laneH + (n - 1) * gap
  useEffect(() => {
    const c = cv.current
    if (!c || !w) return
    const dpr = devicePixelRatio || 1
    c.width = w * dpr; c.height = h * dpr
    const g = c.getContext('2d')!
    g.scale(dpr, dpr)
    const x = (t: number) => ((t - p.from) / Math.max(0.001, p.to - p.from)) * w
    p.lanes.forEach((l, i) => {
      const y = i * (laneH + gap)
      g.save()
      g.beginPath(); g.roundRect(0, y, w, laneH, 5); g.clip()
      const cells = [...l.cells].sort((a, b) => a[0] - b[0])
      cells.forEach(([t, v], k) => {
        const end = Math.min(cells[k + 1]?.[0] ?? Infinity, t + p.widest)
        // On whole pixels, so that neighbours neither overlap nor leave a seam.
        const snap = (v: number) => Math.round(v * dpr) / dpr
        const x0 = snap(x(t)), x1 = Math.max(x0 + 1 / dpr, snap(x(end)))
        if (x1 < 0 || x0 > w) return
        g.globalAlpha = v >= l.level ? 0.55 + 0.45 * v : 0.04 + 0.2 * v
        g.fillStyle = l.color
        g.fillRect(x0, y, x1 - x0, laneH)
      })
      g.restore()
    })
  })
  const time = (e: { clientX: number }) => { const r = box.current!.getBoundingClientRect(); return p.from + Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * (p.to - p.from) }
  const pos = (t: number) => `${Math.min(100, Math.max(0, ((t - p.from) / Math.max(0.001, p.to - p.from)) * 100))}%`
  return <div className={`vg-line ${p.seek ? 'can' : ''}`}>
    <div className="lanes" ref={box} style={{ height: h }}
      onPointerDown={e => { if (!p.seek) return; held.current = true; e.currentTarget.setPointerCapture(e.pointerId); p.seek(time(e)) }}
      onPointerMove={e => { const t = time(e); setHover(t); if (held.current) p.seek?.(t) }}
      onPointerUp={() => { held.current = false }} onPointerLeave={() => setHover(undefined)}>
      {Array.from({ length: n }, (_, i) => <span key={i} className="track" style={{ top: i * (laneH + gap), height: laneH }} />)}
      <canvas ref={cv} style={{ height: h }} />
      {p.at !== undefined && <span className="head" style={{ left: pos(p.at) }} />}
      {hover !== undefined && <span className="hover" style={{ left: pos(hover) }}><b>{p.label(hover)}</b></span>}
    </div>
  </div>
}

// ── Live ──

const WINDOW_MS = 10 * 60_000

function WatchPage(p: { s: State; w: WatchView; act: Act; home(): void }) {
  const { s, w } = p
  const [clip, setClip] = useState<string>()
  const shown = s.clips.find(c => c.id === clip && c.state === 'saved')
  const now = w.ticks.at(-1)
  const mine = s.clips
  const status = w.state === 'running' ? (s.engine.status === 'ready' ? (s.points.some(x => x.on) ? (w.recording ? <><i className="rec" />正在录</> : <><i className="on" />正在看</>) : '先写一件要盯的事') : s.engine.status === 'failed' ? `模型打不开：${s.engine.error}` : <><i className="spin" />模型正在醒来</>)
    : w.state === 'waiting' ? '等 OBS 推过来' : w.state === 'retrying' ? <><i className="spin" />画面断了，正在重连</> : w.state === 'failed' ? (w.error ?? '画面打不开') : <><i className="spin" />正在接画面</>
  const stop = async () => { p.home(); await p.act('stop') }
  return <div className="vg-work">
    <Bar title={w.source.title} status={status} home={p.home}>
      <Around s={s} act={p.act} tip="发生时，前后各录多久" />
      <Gear s={s} act={p.act} />
      <button className="vg-btn" onClick={stop}>停止</button>
    </Bar>
    <div className="vg-body">
      <div className="left">
        <div className="vg-stage">
          {shown ? <video key={shown.id} src={`/bigeye/clip?id=${shown.id}`} controls autoPlay />
            : w.state === 'waiting' ? <PushInfo url={w.pushUrl} k={s.settings.pushKey} />
              : w.state === 'failed' ? <div className="msg"><b>{w.error ?? '画面打不开'}</b>{w.source.kind === 'camera' || w.source.kind === 'screen' ? <button className="vg-btn" onClick={() => p.act('privacy', { kind: w.source.kind })}>打开系统设置</button> : null}<button className="vg-btn" onClick={() => p.act('start', w.source)}>再试一次</button></div>
                : <img key={w.id} src={`/bigeye/live?id=${w.id}`} alt="" />}
          {shown && <button className="float" onClick={() => setClip(undefined)}><Icon.back />回到现在</button>}
        </div>
        <Timeline lanes={s.points.map((pt, i) => ({ id: pt.id, color: COLORS[i % COLORS.length]!, level: LEVELS[pt.level].at, cells: w.ticks.filter(t => t.s[pt.id] !== undefined).map(t => [t.t, t.s[pt.id]!]) }))}
          from={Date.now() - WINDOW_MS} to={Date.now()} widest={2500} label={t => hms(t)} />
        <div className="vg-ends"><span>10 分钟前</span><span>现在</span></div>
      </div>
      <aside>
        <Points s={s} act={p.act} side={pt => <Meter v={now?.s[pt.id]} level={LEVELS[pt.level].at} />} />
        <section className="vg-list">
          <h2>录到的{mine.length ? <small>{mine.length}</small> : null}</h2>
          {!mine.length && <p className="none">发生了会出现在这里</p>}
          {mine.map(c => <div key={c.id} className={`row ${clip === c.id ? 'on' : ''}`}>
            <button className="main" disabled={c.state !== 'saved'} onClick={() => setClip(c.id)}>
              <img src={`/bigeye/clip/thumb?id=${c.id}`} alt="" loading="lazy" />
              <span className="txt"><b>{c.names.join('、')}</b><small>{c.state === 'recording' ? <><i className="rec" />正在录</> : c.state === 'saving' ? '正在存' : c.state === 'failed' ? (c.error ?? '没存下来') : <>{when(c.at)} · {span(Math.round((c.to - c.from) / 1000))}</>}</small></span>
            </button>
            {(c.state === 'saved' || c.state === 'failed') && <span className="tools">
              {c.state === 'saved' && <button className="vg-ghost" onClick={() => p.act('clip/reveal', { id: c.id })} data-tip="在文件夹里看" aria-label="在文件夹里看"><Icon.folder /></button>}
              <button className="vg-ghost" onClick={() => { if (clip === c.id) setClip(undefined); void p.act('clip/remove', { id: c.id }) }} data-tip="删除录像" aria-label="删除录像"><Icon.trash /></button>
            </span>}
          </div>)}
        </section>
      </aside>
    </div>
  </div>
}

function Meter(p: { v?: number; level: number }) {
  return <span className={`vg-meter ${p.v !== undefined && p.v >= p.level ? 'hit' : ''}`}><i style={{ width: `${Math.round((p.v ?? 0) * 100)}%` }} /><em style={{ left: `${p.level * 100}%` }} /></span>
}

function PushInfo(p: { url?: string; k: string }) {
  const [copied, setCopied] = useState('')
  const row = (name: string, v: string) => <div className="kv"><span>{name}</span><code>{v}</code><button onClick={() => { void navigator.clipboard?.writeText(v); setCopied(name); setTimeout(() => setCopied(''), 1500) }} aria-label="复制">{copied === name ? <Icon.check /> : <Icon.copy />}</button></div>
  return <div className="msg push"><b>在 OBS 的「直播」设置里填上，然后开始推流</b>{row('服务器', p.url ?? '')}{row('串流密钥', p.k)}</div>
}

// ── A file ──

function ScanPage(p: { s: State; scan: ScanView; act: Act; home(): void }) {
  const { s, scan } = p
  const video = useRef<HTMLVideoElement>(null)
  const [at, setAt] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [broken, setBroken] = useState(false)
  const [saving, setSaving] = useState<string>()
  const [saved, setSaved] = useState(0)
  const seek = useCallback((t: number) => { const v = video.current; if (v) v.currentTime = t; setAt(t) }, [])
  const toggle = () => { const v = video.current; if (v) v.paused ? void v.play() : v.pause() }
  const jump = (d: 1 | -1) => {
    const h = d > 0 ? scan.hits.find(x => x.from > at + 0.3) : [...scan.hits].reverse().find(x => x.from < at - 0.8)
    if (h) seek(h.from)
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (/^(INPUT|TEXTAREA)$/.test((e.target as HTMLElement)?.tagName) || e.metaKey || e.ctrlKey || e.altKey) return
      const f = { ' ': toggle, ArrowDown: () => jump(1), ArrowUp: () => jump(-1), ArrowRight: () => seek(Math.min(scan.duration, at + 5)), ArrowLeft: () => seek(Math.max(0, at - 5)) }[e.key]
      if (f) { e.preventDefault(); f() }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const color = (id: string) => COLORS[Math.max(0, s.points.findIndex(x => x.id === id)) % COLORS.length]!
  const active = s.points.filter(x => x.on)
  const pct = Math.floor((scan.progress.first < 1 ? scan.progress.first : scan.progress.all) * 100)
  const status = scan.state === 'failed' ? (scan.error ?? '打不开') : !active.length ? '先写一件要盯的事'
    : scan.state === 'done' ? '看完了' : scan.state === 'paused' ? '停在这里了'
      : s.engine.status === 'starting' || scan.state === 'opening' ? <><i className="spin" />{s.engine.status === 'ready' ? '正在打开' : '模型正在醒来'}</>
        : <><i className="spin" />{scan.progress.first < 1 ? '先粗看一遍' : '再细看'} {pct}%</>
  const cut = async (key: string, body: unknown) => { setSaving(key); const r = await p.act<{ files: string[] }>('scan/cut', body); setSaving(undefined); if (r?.files.length) { setSaved(r.files.length); setTimeout(() => setSaved(0), 5000) } }
  const usable = !broken || scan.proxy.state === 'ready'
  const first = Math.max(1, scan.duration / 90) * 2
  return <div className="vg-work">
    <Bar title={scan.title} status={status} home={p.home}>
      {scan.state === 'reading' && active.length > 0 && <button className="vg-btn quiet" onClick={() => p.act('scan/pause')}>够了</button>}
      {scan.state === 'paused' && <button className="vg-btn quiet" onClick={() => p.act('scan/go')}>接着看</button>}
      <Around s={s} act={p.act} tip="导出片段时，前后各留多久" />
      <Gear s={s} act={p.act} />
    </Bar>
    <div className="vg-body">
      <div className="left">
        <div className="vg-stage" style={scan.size[0] ? { aspectRatio: `${scan.size[0]} / ${scan.size[1]}` } : undefined}>
          {usable ? <video ref={video} key={broken ? 'proxy' : 'own'} src={`/bigeye/film?id=${scan.id}${broken ? '&v=2' : ''}`} preload="auto" onClick={toggle}
            onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onTimeUpdate={e => setAt(e.currentTarget.currentTime)} onLoadedMetadata={e => { if (at) e.currentTarget.currentTime = at }}
            onError={() => { if (!broken) { setBroken(true); void p.act('scan/proxy') } }} />
            : <div className="msg"><b>{scan.proxy.state === 'failed' ? '这个视频播放不了，片段还是能导出' : `正在转成能播放的格式 ${scan.proxy.pct}%`}</b></div>}
        </div>
        <Timeline lanes={s.points.map((pt, i) => ({ id: pt.id, color: COLORS[i % COLORS.length]!, level: LEVELS[pt.level].at, cells: scan.lanes[pt.id] ?? [] }))} from={0} to={scan.duration || 1} widest={first} at={at} label={clock} seek={seek} />
        <div className="vg-ctl">
          <button className="vg-ghost" onClick={toggle} aria-label={playing ? '暂停' : '播放'}>{playing ? <Icon.pause /> : <Icon.play />}</button>
          <button className="vg-ghost" onClick={() => jump(-1)} data-tip="上一段 ↑" aria-label="上一段"><Icon.prev /></button>
          <button className="vg-ghost" onClick={() => jump(1)} data-tip="下一段 ↓" aria-label="下一段"><Icon.next /></button>
          <span className="t">{clock(at)} <em>/ {clock(scan.duration)}</em></span>
        </div>
      </div>
      <aside>
        <Points s={s} act={p.act} side={pt => { const n = scan.hits.filter(h => h.pointId === pt.id).length; return n ? <span className="n">{n} 段</span> : null }} />
        <section className="vg-list">
          <h2>找到的{scan.hits.length ? <small>{scan.hits.length}</small> : null}
            {saved ? <button className="act" onClick={() => p.act('reveal')}>存好 {saved} 段，去看看</button> : scan.hits.length > 1 && <button className="act" disabled={!!saving} onClick={() => cut('all', {})}>{saving === 'all' ? '正在导出' : '全部导出'}</button>}
          </h2>
          {!scan.hits.length && active.length > 0 && <p className="none">{scan.state === 'done' ? '没有找到' : '找到了会出现在这里'}</p>}
          {scan.hits.map(h => { const key = `${h.pointId}${h.from}`, pt = s.points.find(x => x.id === h.pointId); return <div key={key} className={`row ${at >= h.from - 0.05 && at < h.to ? 'on' : ''}`} style={{ '--c': color(h.pointId) } as CSSProperties}>
            <button className="main" onClick={() => seek(h.from)}>
              <img src={`/bigeye/film/thumb?id=${scan.id}&t=${Math.min(h.from + 1, (h.from + h.to) / 2)}`} alt="" loading="lazy" />
              <span className="txt"><b className="num">{clock(h.from)} – {clock(h.to)}</b><small><i className="c" />{pt?.text}</small></span>
            </button>
            <span className="tools"><button className="vg-ghost" disabled={!!saving} onClick={() => cut(key, { from: h.from, to: h.to, pointId: h.pointId })} data-tip="导出这一段" aria-label="导出这一段">{saving === key ? <i className="spin" /> : <Icon.save />}</button></span>
          </div> })}
        </section>
      </aside>
    </div>
  </div>
}
