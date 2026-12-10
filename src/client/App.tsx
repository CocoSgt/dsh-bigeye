import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react'
import { type Act, ago, clock, post, type Source, type State, type Tick, type Win, type Windows } from './api.ts'
import { Eye } from './eye.tsx'
import { Icon } from './icons.tsx'
import { LOGO } from './logo.ts'
import { Gear, useAway, useSize } from './parts.tsx'
import { ScanPage, WatchPage } from './work.tsx'

type View = 'home' | 'watch' | 'scan'
const kindIcon = { camera: Icon.camera, screen: Icon.screen, window: Icon.window, url: Icon.link, push: Icon.push, replay: Icon.film }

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
    setUploading({ name: file.name, pct: 0 }); setView('home')
    const x = new XMLHttpRequest()
    x.open('POST', `/bigeye/upload?name=${encodeURIComponent(file.name)}`)
    x.setRequestHeader('x-bigeye', '1')
    x.upload.onprogress = e => { if (e.lengthComputable) setUploading({ name: file.name, pct: Math.round((e.loaded / e.total) * 100) }) }
    x.onload = async () => {
      if (x.status === 200) { await load(); setView('scan') } else { try { setError(JSON.parse(x.responseText).error) } catch { setError('没能读进来') } }
      setUploading(undefined)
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
  const home = !!s && !!view && !!ready && !(view === 'watch' && s.watch) && !(view === 'scan' && s.scan)
  return <div className="vg"
    onDragOver={e => { if (files(e) && ready) { e.preventDefault(); e.stopPropagation(); setDragging(true) } }}
    onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false) }}
    onDrop={e => { if (!files(e)) return; e.preventDefault(); e.stopPropagation(); setDragging(false); const f = e.dataTransfer.files[0]; if (f && ready) upload(f) }}>
    {!s || !view ? <div className="vg-blank" />
      : !ready ? <SetupPage s={s} act={act} onClose={p.onClose} />
        : view === 'watch' && s.watch ? <WatchPage s={s} w={s.watch} act={act} home={() => setView('home')} />
          : view === 'scan' && s.scan ? <ScanPage key={s.scan.id} s={s} scan={s.scan} act={act} home={() => setView('home')} />
            : <Home s={s} go={go} act={act} upload={upload} uploading={uploading} show={setView} onClose={p.onClose} dragging={dragging} />}
    {dragging && !home && <div className="vg-dropping"><i /><i /><i /><i /><Eye size={84} wide /><b>松手，开始找</b></div>}
    {error && <div className="vg-toast" role="alert">{error}</div>}
  </div>
}

// ── First time ──

const STEP_NAMES: Record<string, string> = { python: '运行环境', packages: '看图程序', model: '视觉模型', start: '试着打开' }

function SetupPage(p: { s: State; act: Act; onClose?(): void }) {
  const { setup } = p.s
  const begun = setup.steps.length > 0
  return <div className="vg-home vg-setup">
    <header className="vg-home-top"><span className="vg-brand"><img src={LOGO} alt="" />BigEye</span><span className="vg-grow" />{p.onClose && <button className="vg-ghost" onClick={p.onClose} aria-label="关闭"><Icon.x /></button>}</header>
    <div className="vg-setup-mid">
      <div className="vg-halo"><Eye size={112} busy={setup.running} /></div>
      <h1>说一句要盯的事，它替你看着</h1>
      <p className="vg-lead">视频不用播放，直接找出那几段。直播一发生就录下来。<br />都在这台电脑上看，画面不上传。</p>
      {begun && <div className="vg-steps">
        {setup.steps.map((st, i) => <div key={st.id} className={`vg-step vg-${st.state}`}>
          <span className="vg-step-n">{st.state === 'done' ? <Icon.check /> : st.state === 'fail' ? <Icon.x /> : st.state === 'run' ? <i className="vg-spin" /> : i + 1}</span>
          <span className="vg-step-name">{STEP_NAMES[st.id] ?? st.id}</span>
          <span className="vg-step-detail">{st.state === 'run' ? st.detail : st.state === 'done' ? '好了' : ''}</span>
          {st.state === 'run' && <span className="vg-prog"><i style={{ width: `${st.pct ?? 0}%` }} className={st.pct === undefined ? 'vg-unknown' : ''} /></span>}
        </div>)}
      </div>}
      {setup.error && <p className="vg-err"><b>没准备好</b>{setup.error}</p>}
      {setup.blocked ? <p className="vg-err"><b>这台电脑用不了</b>{setup.blocked}</p>
        : setup.running ? <button className="vg-btn vg-quiet" onClick={() => p.act('setup/cancel')}>先停一下</button>
          : <>
            <button className="vg-btn vg-primary vg-big" onClick={() => p.act('setup')}>{setup.error ? '再试一次' : begun ? '接着准备' : '一键准备'}</button>
            {setup.bytes > 0 && <p className="vg-note">要下载约 {Math.ceil(setup.bytes / 1e9)} GB，只有这一次{begun ? '，下过的不会重下' : ''}</p>}
          </>}
    </div>
  </div>
}

// ── Start page ──

function Home(p: { s: State; go(route: string, body: unknown): Promise<void>; act: Act; upload(f: File): void; uploading?: { name: string; pct: number }; show(v: View): void; onClose?(): void; dragging: boolean }) {
  const { s } = p
  const [url, setUrl] = useState('')
  const [menu, setMenu] = useState<{ id: string; name: string }[]>()
  const [picking, setPicking] = useState(false)
  const [busy, setBusy] = useState('')
  const pick = useRef<HTMLInputElement>(null), ways = useRef<HTMLDivElement>(null)
  useAway(!!menu, ways, () => setMenu(undefined))
  const start = async (src: Source) => { setBusy(src.kind); setMenu(undefined); setPicking(false); await p.go('start', src); setBusy('') }
  const camera = async () => {
    if (menu) return setMenu(undefined)
    setBusy('camera')
    const list = (await fetch('/bigeye/devices').then(r => r.json()).catch(() => ({ devices: [] }))).devices.filter((d: any) => d.kind === 'camera')
    setBusy('')
    if (list.length === 1) return start({ kind: 'camera', value: list[0].id, title: list[0].name })
    setMenu(list)
  }
  const f = s.fetching, up = p.uploading
  const saved = s.clips.filter(c => c.state === 'saved').length
  const old = s.scans.length > 0 || s.recents.length > 0
  const [root, size] = useSize<HTMLDivElement>(), big = size.w >= 1400 && size.h >= 900
  return <div ref={root} className={`vg-home ${old ? '' : 'vg-new'} ${big ? 'vg-big' : ''} ${size.h && size.h < 680 ? 'vg-short' : ''}`}>
    <header className="vg-home-top">
      <span className="vg-brand"><img src={LOGO} alt="" />BigEye</span>
      <span className="vg-grow" />
      {s.watch && <button className={`vg-nowpill ${s.watch.recording ? 'vg-rec' : ''}`} onClick={() => p.show('watch')}><i />{s.watch.recording ? '正在录' : '正在盯'}<b>{s.watch.source.title}</b><Icon.go /></button>}
      {s.scan && !s.watch && <button className="vg-nowpill vg-file" onClick={() => p.show('scan')}><Icon.film size={15} /><b>{s.scan.title}</b><Icon.go /></button>}
      <Gear s={s} act={p.act} />
      {p.onClose && <button className="vg-ghost" onClick={p.onClose} aria-label="关闭"><Icon.x /></button>}
    </header>
    <div className="vg-home-mid">
      <div className={`vg-finder ${p.dragging ? 'vg-over' : ''} ${up || f ? 'vg-busy' : ''}`} role="button" tabIndex={0} aria-label="选一个视频"
        onClick={() => { if (!up && !f) pick.current?.click() }} onKeyDown={e => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); pick.current?.click() } }}>
        <i className="vg-fc vg-fc1" /><i className="vg-fc vg-fc2" /><i className="vg-fc vg-fc3" /><i className="vg-fc vg-fc4" />
        <span className="vg-halo"><Eye size={(old ? 104 : 132) * (big ? 1.3 : size.h && size.h < 680 ? 0.75 : 1)} wide={p.dragging} busy={!!up || (!!f && !f.error)} /></span>
        {up ? <><b>正在读进来</b><small className="vg-file-name">{up.name}</small><span className="vg-prog vg-wide"><i style={{ width: `${up.pct}%` }} /></span><span className="vg-num">{up.pct}%</span></>
          : f ? f.error ? <><b>没能取到这个视频</b><small className="vg-file-name vg-bad">{f.error}</small><button className="vg-btn" onClick={e => { e.stopPropagation(); void p.act('fetch/cancel') }}>知道了</button></>
            : <><b>正在把视频取回来</b><small className="vg-file-name">{f.title}</small><span className="vg-prog vg-wide"><i style={{ width: `${f.pct}%` }} /></span><span className="vg-row"><span className="vg-num">{f.pct}%</span><button className="vg-link" onClick={e => { e.stopPropagation(); void p.act('fetch/cancel') }}>不取了</button></span></>
            : p.dragging ? <><b>松手，开始找</b><small>不用播放，要的片段自己出来</small></>
              : <><b>把视频拖进来</b><small>写一句要找的事，不用播放，那几段自己出来</small><span className="vg-pick">选一个视频</span></>}
      </div>
      <input ref={pick} type="file" accept="video/*,.mkv,.ts,.flv" hidden onChange={e => { const file = e.target.files?.[0]; if (file) p.upload(file); e.target.value = '' }} />
      <div className="vg-sub">或者盯着一路画面，一发生就录下来</div>
      <div className="vg-ways" ref={ways}>
        <button className="vg-way" onClick={camera} disabled={!!busy}>{busy === 'camera' ? <i className="vg-spin" /> : <Icon.camera />}摄像头</button>
        <button className="vg-way" onClick={() => setPicking(true)} disabled={!!busy}>{busy === 'screen' || busy === 'window' ? <i className="vg-spin" /> : <Icon.screen />}电脑画面</button>
        <button className="vg-way" onClick={() => start({ kind: 'push', value: '', title: 'OBS 推流' })} disabled={!!busy}>{busy === 'push' ? <i className="vg-spin" /> : <Icon.push />}OBS 推流</button>
        <form className="vg-field" onSubmit={e => { e.preventDefault(); if (url.trim()) void start({ kind: 'url', value: url.trim(), title: url.trim() }) }}>
          <Icon.link />
          <input value={url} onChange={e => setUrl(e.target.value)} placeholder="直播间、摄像头或视频的地址" spellCheck={false} aria-label="地址" />
          {url.trim() && <button className="vg-send" disabled={!!busy} aria-label="打开">{busy === 'url' ? <i className="vg-spin" /> : <Icon.go />}</button>}
        </form>
        {menu && <div className="vg-pop vg-menu">{menu.length ? menu.map(d => <button key={d.id} onClick={() => start({ kind: 'camera', value: d.id, title: d.name })}><Icon.camera size={16} />{d.name}</button>) : <span className="vg-none">没有找到摄像头</span>}</div>}
      </div>
      {old && <section className="vg-recent">
        <h2>最近{saved > 0 && <button className="vg-link" onClick={() => p.act('reveal')}>录下的 {saved} 段<Icon.go size={13} /></button>}</h2>
        <div className="vg-cards">
          {s.scans.slice(0, 8).map(x => <div key={x.id} className="vg-card">
            <button className="vg-card-main" onClick={() => p.go('scan/open', { id: x.id })}>
              <span className="vg-card-pic"><Icon.film /><img src={`/bigeye/poster?id=${x.id}`} alt="" loading="lazy" onError={e => { e.currentTarget.style.display = 'none' }} />{x.duration > 0 && <em>{clock(x.duration)}</em>}</span>
              <b title={x.title}>{x.title}</b><small>{ago(x.at)}</small>
            </button>
            <button className="vg-ghost vg-card-x" data-tip="从这里去掉" data-tip-at="left" onClick={() => p.act('scan/remove', { id: x.id })} aria-label="去掉"><Icon.x /></button>
          </div>)}
        </div>
        {s.recents.length > 0 && <div className="vg-srcs">{s.recents.map((r, i) => { const K = kindIcon[r.kind] ?? Icon.link; return <button key={i} onClick={() => start(r)} disabled={!!busy} title={r.value || r.title}><K size={15} /><span>{r.title}</span></button> })}</div>}
      </section>}
    </div>
    {picking && <Picker start={start} close={() => setPicking(false)} act={p.act} />}
  </div>
}

/** The whole screen, or one app's window. */
function Picker(p: { start(src: Source): void; close(): void; act: Act }) {
  const [screens, setScreens] = useState<{ id: string; name: string }[]>()
  const [wins, setWins] = useState<Windows>()
  const [err, setErr] = useState('')
  const [n, setN] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  useAway(true, box, p.close)
  useEffect(() => {
    let on = true
    setWins(undefined); setErr('')
    fetch('/bigeye/devices').then(r => r.json()).then(j => { if (on) setScreens((j.devices ?? []).filter((d: any) => d.kind === 'screen')) }).catch(() => { if (on) setScreens([]) })
    fetch('/bigeye/windows').then(async r => { const j = await r.json(); if (!r.ok) throw new Error(j.error); return j }).then((j: Windows) => { if (on) setWins(j) }).catch(e => { if (on) { setErr((e as Error).message || '没能列出窗口'); setWins({ supported: true, allowed: true, windows: [] }) } })
    return () => { on = false }
  }, [n])
  const apps = wins?.windows ?? []
  return <div className="vg-sheet-back">
    <div className="vg-sheet" ref={box} role="dialog" aria-label="盯哪个画面">
      <header><b>盯哪个画面</b><span className="vg-grow" /><button className="vg-ghost" onClick={() => setN(n + 1)} data-tip="再看一次" aria-label="再看一次"><Icon.refresh /></button><button className="vg-ghost" onClick={p.close} aria-label="关闭"><Icon.x /></button></header>
      <div className="vg-sheet-body">
        <div className="vg-tiles">
          {(screens ?? []).map(d => <button key={d.id} className="vg-tile vg-tile-screen" onClick={() => p.start({ kind: 'screen', value: d.id, title: d.name })}>
            <span className="vg-tile-pic"><Icon.screen size={30} /></span><b>{d.name === '屏幕' ? '整个屏幕' : `整个${d.name}`}</b><small>屏幕上有什么就盯什么</small>
          </button>)}
          {apps.map(w => <WinTile key={w.id} w={w} start={p.start} />)}
        </div>
        {!wins ? <p className="vg-sheet-note"><i className="vg-spin" />正在找打开着的窗口，第一次要十几秒</p>
          : !wins.supported ? null
            : !wins.allowed ? <div className="vg-sheet-ask"><Icon.lock size={20} /><div><b>想只盯某个应用的窗口，要先允许「屏幕录制」</b><small>在系统设置里给 DSH 打开，再回来看一次</small></div><button className="vg-btn" onClick={() => p.act('privacy', { kind: 'screen' })}>打开系统设置</button><button className="vg-btn vg-quiet" onClick={() => setN(n + 1)}>再看一次</button></div>
              : err ? <p className="vg-sheet-note vg-bad">{err}</p>
                : !apps.length ? <p className="vg-sheet-note">没有找到打开着的窗口</p> : null}
      </div>
    </div>
  </div>
}

function WinTile(p: { w: Win; start(src: Source): void }) {
  const [ok, setOk] = useState(true)
  return <button className="vg-tile" onClick={() => p.start({ kind: 'window', value: p.w.id, title: p.w.app })}>
    <span className="vg-tile-pic">{ok ? <img src={`/bigeye/windows/thumb?id=${encodeURIComponent(p.w.id)}`} alt="" loading="lazy" onError={() => setOk(false)} /> : <Icon.window size={30} />}</span>
    <b>{p.w.app}</b><small title={p.w.title}>{p.w.title || `${p.w.width} × ${p.w.height}`}</small>
  </button>
}
