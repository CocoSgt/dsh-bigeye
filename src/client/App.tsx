import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from 'react'
import { type Act, ago, type Clip, clock, direct, hm, post, type ScanInfo, type Source, span, type State, type Tick, type WatchView, when, type Win, type Windows } from './api.ts'
import { Eye } from './eye.tsx'
import { Icon } from './icons.tsx'
import { LOGO } from './logo.ts'
import { Gear, useSize } from './parts.tsx'
import { Layer, Pop, Tips, useAway } from './pop.tsx'
import { ScanPage, WatchPage } from './work.tsx'

type View = 'home' | 'watch' | 'scan'
const kindIcon = { camera: Icon.camera, screen: Icon.screen, window: Icon.window, url: Icon.link, push: Icon.push, replay: Icon.film }
const kindName = { camera: '摄像头', screen: '屏幕', window: '应用', url: '地址', push: 'OBS 推流', replay: '画面' }
/** A watch can go on for hours: this many looks are kept in the page. */
const KEPT = 20000

export function App(p: { onClose?(): void }) {
  const [s, setS] = useState<State>()
  const [view, setView] = useState<View>()
  const [error, setError] = useState('')
  const [dragging, setDragging] = useState(false)
  const [uploading, setUploading] = useState<{ name: string; pct: number }>()
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const ticks = useRef<{ id: string; list: Tick[] }>({ id: '', list: [] })

  const load = useCallback(async () => {
    try {
      const w0 = ticks.current
      const since = w0.list.at(-1)?.t ?? 0
      const n: State = await fetch(`/bigeye/state?since=${since}`, { cache: 'no-store' }).then(r => r.json())
      const w = n.watch
      if (!w) ticks.current = { id: '', list: [] }
      else {
        // Another watch: its own history, from the start.
        if (w0.id !== w.id) { ticks.current = { id: w.id, list: [] }; if (since) { void load(); return } }
        const last = ticks.current.list.at(-1)?.t ?? 0, more = (w.ticks ?? []).filter(t => t.t > last)
        if (more.length) ticks.current.list = [...ticks.current.list, ...more].slice(-KEPT)
        w.ticks = ticks.current.list
      }
      setS(n)
      setView(v => {
        if (v === undefined) return w && w.state !== 'ended' ? 'watch' : 'home'
        if (v === 'watch' && !w) return 'home'
        if (v === 'scan' && !n.scan) return 'home'
        return v
      })
    } catch {}
  }, [])
  useEffect(() => { void load(); const timer = setInterval(load, 1000); return () => clearInterval(timer) }, [load])

  const act = useCallback(async <T,>(route: string, body?: unknown): Promise<T | undefined> => {
    try { setError(''); return await post<T>(route, body) } catch (e) { setError((e as Error).message || '没做成'); return undefined } finally { await load() }
  }, [load])
  useEffect(() => { if (!error) return; const timer = setTimeout(() => setError(''), 7000); return () => clearTimeout(timer) }, [error])

  const go = async (route: string, body: unknown) => {
    const r = await act<{ scan?: boolean; fetching?: boolean }>(route, body)
    if (r) setView(r.fetching ? 'home' : r.scan ? 'scan' : 'watch')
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
  const home = !!s && !!view && !!ready && !s.setup.running && !(view === 'watch' && s.watch) && !(view === 'scan' && s.scan)
  return <div className="bigeye-root" ref={setRoot}
    onDragOver={e => { if (files(e) && ready) { e.preventDefault(); e.stopPropagation(); setDragging(true) } }}
    onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false) }}
    onDrop={e => { if (!files(e)) return; e.preventDefault(); e.stopPropagation(); setDragging(false); const f = e.dataTransfer.files[0]; if (f && ready) upload(f) }}>
    <Layer.Provider value={root}>
      {!s || !view ? <div className="bigeye-blank" />
        : !ready || s.setup.running ? <SetupPage s={s} act={act} onClose={p.onClose} />
          : view === 'watch' && s.watch ? <WatchPage s={s} w={s.watch} act={act} home={() => setView('home')} />
            : view === 'scan' && s.scan ? <ScanPage key={s.scan.id} s={s} scan={s.scan} act={act} home={() => setView('home')} />
              : <Home s={s} go={go} act={act} upload={upload} uploading={uploading} show={setView} onClose={p.onClose} dragging={dragging} />}
      {dragging && !home && <div className="bigeye-dropping"><Eye size={84} wide /><b>松手，在这个视频里找</b></div>}
      {error && <div className="bigeye-toast" role="alert">{error}</div>}
      <Tips />
    </Layer.Provider>
  </div>
}

// ── First time ──

const STEP_NAMES: Record<string, string> = { python: '运行环境', packages: '看图程序', model: '视觉模型', start: '试着打开' }

function SetupPage(p: { s: State; act: Act; onClose?(): void }) {
  const { setup } = p.s
  const begun = setup.steps.length > 0
  return <div className="bigeye-home bigeye-setup">
    <header className="bigeye-top"><span className="bigeye-brand"><img src={LOGO} alt="" />BigEye</span><span className="bigeye-grow" />{p.onClose && <button className="bigeye-ghost" onClick={p.onClose} aria-label="关闭"><Icon.x /></button>}</header>
    <div className="bigeye-setup-mid">
      <div className="bigeye-halo"><Eye size={104} busy={setup.running} /></div>
      {setup.ready ? <><h1>正在更新运行环境</h1><p className="bigeye-lead">一会儿就好。模型不会重下。</p></>
        : <><h1>说一句要盯的事，它替你看着</h1><p className="bigeye-lead">视频不用播放，直接找出那几段。画面一发生就录下来。<br />都在这台电脑上看，画面不上传。</p></>}
      {begun && <div className="bigeye-steps">
        {setup.steps.map((st, i) => <div key={st.id} className={`bigeye-step bigeye-${st.state}`}>
          <span className="bigeye-step-n">{st.state === 'done' ? <Icon.check size={13} /> : st.state === 'fail' ? <Icon.x size={13} /> : st.state === 'run' ? <i className="bigeye-spin" /> : i + 1}</span>
          <span className="bigeye-step-name">{STEP_NAMES[st.id] ?? st.id}</span>
          <span className="bigeye-step-detail">{st.state === 'run' ? st.detail : st.state === 'done' ? '好了' : ''}</span>
          {st.state === 'run' && <span className="bigeye-prog"><i style={{ width: `${st.pct ?? 0}%` }} className={st.pct === undefined ? 'bigeye-unknown' : ''} /></span>}
        </div>)}
      </div>}
      {setup.error && <p className="bigeye-err"><b>没准备好</b>{setup.error}</p>}
      {setup.blocked ? <p className="bigeye-err"><b>这台电脑用不了</b>{setup.blocked}</p>
        : setup.running ? <button className="bigeye-btn" onClick={() => p.act('setup/cancel')}>先停一下</button>
          : <>
            <button className="bigeye-btn bigeye-primary bigeye-big" onClick={() => p.act('setup')}>{setup.error ? '再试一次' : begun ? '接着准备' : '一键准备'}</button>
            {setup.bytes > 0 ? <p className="bigeye-note">要下载约 {Math.ceil(setup.bytes / 1e9)} GB，只有这一次{setup.found ? '。模型这台电脑上已经有了，不用再下' : begun ? '，下过的不会重下' : ''}</p> : setup.found && <p className="bigeye-note">模型这台电脑上已经有了，不用再下</p>}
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
  const [library, setLibrary] = useState(false)
  const [busy, setBusy] = useState('')
  const pick = useRef<HTMLInputElement>(null), cam = useRef<HTMLButtonElement>(null)
  const start = async (src: Source) => { setBusy(src.kind); setMenu(undefined); setPicking(false); await p.go('start', src); setBusy('') }
  const camera = async () => {
    if (menu) return setMenu(undefined)
    setBusy('camera')
    const list = (await fetch('/bigeye/devices').then(r => r.json()).catch(() => ({ devices: [] }))).devices.filter((d: any) => d.kind === 'camera')
    setBusy('')
    if (list.length === 1) return start({ kind: 'camera', value: list[0].id, title: list[0].name })
    setMenu(list)
  }
  const f = s.fetching, up = p.uploading, w = s.watch
  const saved = s.clips.filter(c => c.state === 'saved').length
  // What was opened lately, films and pictures alike. The picture being watched now has its own place above.
  const sources = s.recents.filter(r => !(w && r.kind === w.source.kind && r.value === w.source.value))
  const [col, csize] = useSize<HTMLDivElement>()
  // Whole rows only: one, two or three to a row, never a row with a hole at its end.
  const every: ({ film: ScanInfo } | { src: Source })[] = [...s.scans.map(film => ({ film })), ...sources.map(src => ({ src }))]
  const per = Math.min(every.length, csize.w && csize.w < 640 ? 2 : 3)
  const recent = every.slice(0, every.length <= per ? per : Math.min(2, Math.floor(every.length / per)) * per)
  const taken = !!up || !!f
  return <div className="bigeye-home">
    <header className="bigeye-top">
      <span className="bigeye-brand"><img src={LOGO} alt="" />BigEye</span>
      <span className="bigeye-grow" />
      <Gear s={s} act={p.act} />
      {p.onClose && <button className="bigeye-ghost" onClick={p.onClose} aria-label="关闭"><Icon.x /></button>}
    </header>
    <div className="bigeye-home-mid">
      <div className="bigeye-col" ref={col}>
        {w && <NowCard w={w} clips={s.clips} show={() => p.show('watch')} act={p.act} />}
        <div className="bigeye-doors">
          <section className={`bigeye-door bigeye-door-film ${p.dragging ? 'bigeye-dragover' : ''}`}>
            <h2>在视频里找</h2>
            <p>写一句要找的事。不用播放，那几段自己出来。</p>
            <div className={`bigeye-drop ${taken ? 'bigeye-taken' : ''}`} role="button" tabIndex={0} aria-label="选一个视频"
              onClick={() => { if (!taken) pick.current?.click() }} onKeyDown={e => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); pick.current?.click() } }}>
              <span className="bigeye-halo"><Eye size={68} wide={p.dragging} busy={!!up || (!!f && !f.error)} /></span>
              {up ? <><b>正在读进来 {up.pct}%</b><small className="bigeye-file-name">{up.name}</small><span className="bigeye-prog"><i style={{ width: `${up.pct}%` }} /></span></>
                : f ? f.error ? <><b>没能取到这个视频</b><small className="bigeye-file-name bigeye-bad">{f.error}</small><button className="bigeye-btn bigeye-small" onClick={e => { e.stopPropagation(); void p.act('fetch/cancel') }}>知道了</button></>
                  : <><b>正在把视频取回来 {f.pct}%</b><small className="bigeye-file-name">{f.title}</small><span className="bigeye-prog"><i style={{ width: `${f.pct}%` }} /></span><button className="bigeye-link" onClick={e => { e.stopPropagation(); void p.act('fetch/cancel') }}>不取了</button></>
                  : p.dragging ? <b>松手，就在这个视频里找</b>
                    : <><b>把视频拖到这里</b><span className="bigeye-pick">或者选一个</span></>}
            </div>
            <input ref={pick} type="file" accept="video/*,.mkv,.ts,.flv" hidden onChange={e => { const file = e.target.files?.[0]; if (file) p.upload(file); e.target.value = '' }} />
          </section>
          <section className="bigeye-door bigeye-door-live">
            <h2>盯着画面</h2>
            <p>写一句要盯的事。一发生就录下来。</p>
            <div className="bigeye-ways">
              <button className="bigeye-way" onClick={() => setPicking(true)} disabled={!!busy}>{busy === 'screen' || busy === 'window' ? <i className="bigeye-spin" /> : <Icon.window />}<span><b>应用或屏幕</b><small>盯一个应用的窗口，或者整个屏幕</small></span><Icon.go size={15} /></button>
              <button className="bigeye-way" ref={cam} onClick={camera} disabled={!!busy}>{busy === 'camera' ? <i className="bigeye-spin" /> : <Icon.camera />}<span><b>摄像头</b><small>电脑上的，或者接着的</small></span><Icon.go size={15} /></button>
              <button className="bigeye-way" onClick={() => start({ kind: 'push', value: '', title: 'OBS 推流' })} disabled={!!busy}>{busy === 'push' ? <i className="bigeye-spin" /> : <Icon.push />}<span><b>OBS 推流</b><small>把 OBS 里的画面推过来</small></span><Icon.go size={15} /></button>
            </div>
          </section>
        </div>
        <form className="bigeye-field" onSubmit={e => { e.preventDefault(); if (url.trim()) void start({ kind: 'url', value: url.trim(), title: url.trim() }) }}>
          <Icon.link />
          <input value={url} onChange={e => setUrl(e.target.value)} placeholder="或者粘贴一个地址：直播间、网络摄像头、视频链接" spellCheck={false} aria-label="地址" />
          {url.trim() && <button className="bigeye-send" disabled={!!busy} aria-label="打开">{busy === 'url' ? <i className="bigeye-spin" /> : <Icon.go />}</button>}
        </form>
        {(recent.length > 0 || saved > 0) && <section className="bigeye-recent">
          <h2><span>{recent.length ? '最近' : ''}</span>{saved > 0 && <button className="bigeye-link" onClick={() => setLibrary(true)}>录下的 {saved} 段<Icon.go size={13} /></button>}</h2>
          {recent.length > 0 && <div className="bigeye-recents" style={{ '--bigeye-n': per } as CSSProperties}>
            {recent.map(x => 'film' in x ? <FilmRow key={`f${x.film.id}`} x={x.film} now={s.scan} open={() => p.go('scan/open', { id: x.film.id })} remove={() => p.act('scan/remove', { id: x.film.id })} />
              : <div key={`s${x.src.kind}${x.src.value}${x.src.title}`} className="bigeye-rc">
                <button className="bigeye-rc-main" onClick={() => start(x.src)} disabled={!!busy} data-tip={x.src.kind === 'url' ? x.src.value : undefined}>
                  <span className="bigeye-rc-pic bigeye-rc-src">{(() => { const K = kindIcon[x.src.kind] ?? Icon.link; return <K size={20} /> })()}</span>
                  <span className="bigeye-rc-txt"><b>{x.src.title}</b><small>{kindName[x.src.kind] && kindName[x.src.kind] !== x.src.title ? `${kindName[x.src.kind]} · ` : ''}再盯一次</small></span>
                </button>
              </div>)}
          </div>}
        </section>}
      </div>
    </div>
    {menu && <Pop anchor={cam} close={() => setMenu(undefined)} width={280} className="bigeye-menu" label="选一个摄像头">{menu.length ? menu.map(d => <button key={d.id} onClick={() => start({ kind: 'camera', value: d.id, title: d.name })}><Icon.camera size={16} />{d.name}</button>) : <span className="bigeye-menu-none">没有找到摄像头</span>}</Pop>}
    {picking && <Picker start={start} close={() => setPicking(false)} act={p.act} />}
    {library && <Library s={s} act={p.act} close={() => setLibrary(false)} />}
  </div>
}

function FilmRow(p: { x: ScanInfo; now?: State['scan']; open(): void; remove(): void }) {
  const { x } = p
  const [pic, setPic] = useState(true)
  const going = p.now?.id === x.id && (p.now.state === 'reading' || p.now.state === 'opening') ? p.now : undefined
  return <div className="bigeye-rc">
    <button className="bigeye-rc-main" onClick={p.open} data-tip={x.title.length > 18 ? x.title : undefined}>
      <span className="bigeye-rc-pic"><Icon.film size={20} />{pic && <img src={`/bigeye/poster?id=${x.id}`} alt="" loading="lazy" onError={() => setPic(false)} />}</span>
      <span className="bigeye-rc-txt"><b>{x.title}</b><small>{going ? <span className="bigeye-going"><i className="bigeye-spin" />正在找 {Math.floor(going.progress.all * 100)}%</span> : <>视频{x.duration > 0 ? ` · ${clock(x.duration)}` : ''} · {ago(x.at)}</>}</small></span>
    </button>
    <button className="bigeye-ghost bigeye-rc-x" data-tip="从这里去掉（不删视频）" onClick={p.remove} aria-label="去掉"><Icon.x /></button>
  </div>
}

/** The picture being watched, or just watched: the way back to it. */
function NowCard(p: { w: WatchView; clips: Clip[]; show(): void; act: Act }) {
  const { w } = p
  const ended = w.state === 'ended', paused = w.state === 'paused'
  const n = p.clips.filter(c => c.watch === w.id && c.state !== 'failed').length
  const [pic, setPic] = useState(true)
  const t = w.frames?.to
  const say = ended ? '刚盯完' : paused ? '暂停着' : w.recording ? '正在录' : w.state === 'failed' ? '画面打不开' : '正在盯'
  return <div className={`bigeye-nowcard ${ended ? 'bigeye-ended' : w.recording ? 'bigeye-rec' : ''}`}>
    <button className="bigeye-now-main" onClick={p.show}>
      <span className="bigeye-rc-pic">{(() => { const K = kindIcon[w.source.kind] ?? Icon.link; return <K size={20} /> })()}{pic && t ? <img key={ended ? 'end' : Math.floor(t / 10000)} src={`/bigeye/watch/frame?id=${w.id}&t=${Math.round(t / 1000) * 1000}`} alt="" onError={() => setPic(false)} /> : null}</span>
      <span className="bigeye-rc-txt"><b><i className={`bigeye-dot ${ended ? '' : paused ? 'bigeye-held' : w.recording ? 'bigeye-rec' : w.state === 'failed' ? '' : 'bigeye-live'}`} />{say}<span>{w.source.title}</span></b>
        <small>{ended ? `${hm(w.startedAt)}–${hm(w.endedAt ?? Date.now())}` : `从 ${hm(w.startedAt)} 开始`}{n ? ` · 录下 ${n} 段` : ''}{(w.points ?? []).length ? ` · ${w.points.map(x => x.text).join('、')}` : ''}</small></span>
      <span className="bigeye-now-go">{ended ? '回看' : '回去看'}<Icon.go size={14} /></span>
    </button>
    {ended && <button className="bigeye-ghost" onClick={() => p.act('close')} data-tip="收起来。录下的都还在" aria-label="收起来"><Icon.x /></button>}
  </div>
}

/** One app's window, or the whole screen. Apps first: that is what is watched most. */
function Picker(p: { start(src: Source): void; close(): void; act: Act }) {
  const [screens, setScreens] = useState<{ id: string; name: string }[]>()
  const [wins, setWins] = useState<Windows>()
  const [err, setErr] = useState('')
  const [n, setN] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  useAway(true, [box], p.close)
  useEffect(() => {
    let on = true
    setWins(undefined); setErr('')
    fetch('/bigeye/devices').then(r => r.json()).then(j => { if (on) setScreens((j.devices ?? []).filter((d: any) => d.kind === 'screen')) }).catch(() => { if (on) setScreens([]) })
    fetch('/bigeye/windows').then(async r => { const j = await r.json(); if (!r.ok) throw new Error(j.error); return j }).then((j: Windows) => { if (on) setWins(j) }).catch(e => { if (on) { setErr((e as Error).message || '没能列出窗口'); setWins({ supported: true, allowed: true, windows: [] }) } })
    return () => { on = false }
  }, [n])
  const apps = useMemo(() => [...(wins?.windows ?? [])].sort((a, b) => Number(!!a.minimised) - Number(!!b.minimised)), [wins])
  return <div className="bigeye-sheet-back">
    <div className="bigeye-sheet" ref={box} role="dialog" aria-label="盯哪个应用">
      <header><b>盯哪个应用</b><span className="bigeye-grow" /><button className="bigeye-ghost" onClick={() => setN(n + 1)} data-tip="重新找一遍" aria-label="重新找一遍"><Icon.refresh /></button><button className="bigeye-ghost" onClick={p.close} aria-label="关闭"><Icon.x /></button></header>
      <div className="bigeye-sheet-body">
        {apps.length > 0 && <div className="bigeye-tiles">{apps.map(w => <WinTile key={w.id} w={w} start={p.start} />)}</div>}
        {!wins ? <p className="bigeye-sheet-note"><i className="bigeye-spin" />正在找打开着的应用，第一次要十几秒</p>
          : !wins.supported ? null
            : !wins.allowed ? <div className="bigeye-sheet-ask"><Icon.lock size={20} /><div><b>要盯某个应用，先允许「屏幕录制」</b><small>在系统设置里给 DSH 打开，再回来重新找一遍</small></div><button className="bigeye-btn bigeye-primary" onClick={() => p.act('privacy', { kind: 'screen' })}>打开系统设置</button><button className="bigeye-btn" onClick={() => setN(n + 1)}>重新找一遍</button></div>
              : err ? <p className="bigeye-sheet-note bigeye-bad">{err}</p>
                : !apps.length ? <p className="bigeye-sheet-note">没有找到打开着的应用</p> : null}
        {(screens ?? []).length > 0 && <div className="bigeye-screens">
          {(screens ?? []).map(d => <button key={d.id} className="bigeye-screen" onClick={() => p.start({ kind: 'screen', value: d.id, title: d.name })}>
            <Icon.screen /><span><b>{d.name === '屏幕' ? '整个屏幕' : `整个${d.name}`}</b><small>屏幕上有什么就盯什么（不含 DSH 自己）</small></span><Icon.go size={15} />
          </button>)}
        </div>}
      </div>
    </div>
  </div>
}

function WinTile(p: { w: Win; start(src: Source): void }) {
  const [ok, setOk] = useState(!p.w.minimised)
  return <button className={`bigeye-tile ${p.w.minimised ? 'bigeye-mini' : ''}`} onClick={() => p.start({ kind: 'window', value: p.w.id, title: p.w.app })}>
    <span className="bigeye-tile-pic">{ok ? <img src={`/bigeye/windows/thumb?id=${encodeURIComponent(p.w.id)}`} alt="" loading="lazy" onError={() => setOk(false)} /> : p.w.minimised ? <Icon.mini /> : <Icon.window size={30} />}{p.w.minimised && <em>已最小化</em>}</span>
    <b>{p.w.app}</b><small>{p.w.title || `${p.w.width} × ${p.w.height}`}</small>
  </button>
}

/** Everything that was recorded, from every watch. */
function Library(p: { s: State; act: Act; close(): void }) {
  const box = useRef<HTMLDivElement>(null)
  useAway(true, [box], p.close)
  const [id, setId] = useState<string>()
  const clips = p.s.clips.filter(c => c.state === 'saved' || c.state === 'failed')
  const shown = clips.find(c => c.id === id && c.state === 'saved')
  return <div className="bigeye-sheet-back">
    <div className="bigeye-sheet bigeye-lib" ref={box} role="dialog" aria-label="录下的">
      <header>{shown ? <button className="bigeye-back" onClick={() => setId(undefined)} aria-label="回到列表"><Icon.back /></button> : null}<b>{shown ? shown.names.join('、') : '录下的'}</b>{shown ? <small>{when(shown.at)} · {shown.source}</small> : <small>{clips.length} 段</small>}<span className="bigeye-grow" />
        {shown ? <button className="bigeye-btn bigeye-small" onClick={() => p.act('clip/reveal', { id: shown.id })}><Icon.folder size={14} />在文件夹里看</button> : <button className="bigeye-btn bigeye-small" onClick={() => p.act('reveal')}><Icon.folder size={14} />打开文件夹</button>}
        <button className="bigeye-ghost" onClick={p.close} aria-label="关闭"><Icon.x /></button></header>
      {shown ? <div className="bigeye-lib-play"><video key={shown.id} src={direct(`/bigeye/clip?id=${shown.id}`)} controls autoPlay playsInline /></div>
        : <div className="bigeye-sheet-body">
          {!clips.length ? <p className="bigeye-sheet-note">还没有录下什么</p> : <div className="bigeye-lib-list">
            {clips.map(c => <div key={c.id} className="bigeye-item">
              <button className="bigeye-item-main" disabled={c.state !== 'saved'} onClick={() => setId(c.id)}>
                <span className="bigeye-item-pic"><img src={`/bigeye/clip/thumb?id=${c.id}`} alt="" loading="lazy" onError={e => { e.currentTarget.style.visibility = 'hidden' }} /><Icon.play size={18} /></span>
                <span className="bigeye-item-txt"><b>{c.names.join('、')}</b><small>{c.state === 'failed' ? <span className="bigeye-bad">{c.error ?? '没存下来'}</span> : <span>{when(c.at)} · {span(Math.round((c.to - c.from) / 1000))} · {c.source}</span>}</small></span>
              </button>
              <span className="bigeye-item-tools"><button className="bigeye-ghost" onClick={() => p.act('clip/remove', { id: c.id })} data-tip="删掉这段录像" aria-label="删掉这段录像"><Icon.trash /></button></span>
            </div>)}
          </div>}
        </div>}
    </div>
  </div>
}
