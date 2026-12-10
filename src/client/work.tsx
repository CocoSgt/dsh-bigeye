/** The two places where the work is done: a film being read, and a live picture being watched. */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { type Act, type Action, type Clip, clock, colorOf, hms, LEVELS, pct, type ScanView, scoreAt, span, type State, type WatchView, when } from './api.ts'
import { type Band, Dock, type LaneIn } from './dock.tsx'
import { Icon } from './icons.tsx'
import { AddPoint, Around, Bar, Gear, PointHead, Switch, useHands, useSize } from './parts.tsx'

const BAR = 52, PAD = 14, GAP = 12, RULER_H = 26

/** Sizes that make the window one whole: the picture as large as it can be, the lanes taking what is left. */
function layout(w: number, h: number, o: { lanes: number; aspect: number; foot: boolean; under: number; live: boolean }) {
  const narrow = w < 700
  const gutter = w < 560 ? 132 : w < 900 ? 196 : w < 1300 ? 216 : 256
  let stripH = o.live ? 20 : h < 700 ? 40 : w >= 1500 ? 64 : 50
  const n = o.lanes, foot = o.foot ? 40 : 0
  const fixed = RULER_H + stripH + 6 + foot + 18
  if (narrow || !w || !h) return { narrow: true, gutter, stripH, laneH: n > 3 ? 34 : 44, col: 0, wellH: 0 }
  const laneMin = 32, laneMax = n <= 1 ? 190 : n === 2 ? 116 : n <= 4 ? 72 : 50
  const sideMin = w >= 1500 ? 380 : w >= 1100 ? 320 : 272
  const dockMin = fixed + n * laneMin, dockMax = fixed + n * laneMax
  let dock = Math.min(dockMax, Math.max(dockMin, h * 0.32))
  const maxW = w - PAD * 2 - GAP - sideMin
  const fit = () => { const vh = h - BAR - dock - PAD - o.under; const vw = Math.max(200, Math.min(maxW, vh * o.aspect)); return { vh, vw } }
  let { vh, vw } = fit()
  const spare = vh - vw / o.aspect
  if (spare > 0) { dock = Math.min(dockMax, dock + spare); ({ vh, vw } = fit()) }
  // Still room under the picture: the film's own frames grow into it.
  const more = o.live ? 0 : Math.min(vh - vw / o.aspect, (n ? 84 : 120) - stripH)
  if (more > 4) { stripH += Math.floor(more); dock += Math.floor(more); ({ vh, vw } = fit()) }
  const col = vw < maxW - 8 ? Math.max(vw, 300) : maxW
  return { narrow: false, gutter, stripH, laneH: n ? Math.floor((dock - (RULER_H + stripH + 6 + foot + 18)) / n) : 0, col: Math.round(col), wellH: Math.round(Math.min(vh, col / o.aspect)) }
}

// ── A file ──

export function ScanPage(p: { s: State; scan: ScanView; act: Act; home(): void }) {
  const { s, scan } = p
  const [root, size] = useSize<HTMLDivElement>()
  const video = useRef<HTMLVideoElement>(null), list = useRef<HTMLDivElement>(null)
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
      const tag = (e.target as HTMLElement)?.tagName
      if (/^(INPUT|TEXTAREA)$/.test(tag) || (tag === 'BUTTON' && e.key === ' ') || e.metaKey || e.ctrlKey || e.altKey) return
      const f = { ' ': toggle, ArrowDown: () => jump(1), ArrowUp: () => jump(-1), ArrowRight: () => seek(Math.min(scan.duration, at + 5)), ArrowLeft: () => seek(Math.max(0, at - 5)) }[e.key]
      if (f) { e.preventDefault(); f() }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const active = s.points.filter(x => x.on)
  const done = Math.floor((scan.progress.first < 1 ? scan.progress.first : scan.progress.all) * 100)
  const waking = s.engine.status === 'starting' || (scan.state === 'opening' && s.engine.status !== 'ready')
  const reading = scan.state === 'reading' && active.length > 0
  const status = scan.state === 'failed' ? <span className="vg-bad">{scan.error ?? '打不开'}</span> : !active.length ? '先写一件要找的事'
    : scan.state === 'done' ? <><i className="vg-dot vg-ok" />看完了，找到 {scan.hits.length} 段</> : scan.state === 'paused' ? `停在 ${done}%，找到 ${scan.hits.length} 段`
      : waking ? <><i className="vg-spin" />模型正在醒来，要一会儿</> : scan.state === 'opening' ? <><i className="vg-spin" />正在打开</>
        : <><i className="vg-spin" />{scan.progress.first < 1 ? '先粗看一遍' : '再细看一遍'} {done}%{scan.hits.length ? `，已找到 ${scan.hits.length} 段` : ''}</>
  const cut = async (key: string, body: unknown) => { setSaving(key); const r = await p.act<{ files: string[] }>('scan/cut', body); setSaving(undefined); if (r?.files.length) { setSaved(r.files.length); setTimeout(() => setSaved(0), 6000) } }
  const usable = !broken || scan.proxy.state === 'ready'
  const aspect = scan.size[0] && scan.size[1] ? scan.size[0] / scan.size[1] : 16 / 9
  const L = layout(size.w, size.h, { lanes: s.points.length, aspect, foot: s.points.length < 6, under: 46, live: false })
  const join = Math.max(1, scan.duration / 90) * 2.2
  // The host gives the looks in the order it took them.
  const sig = s.points.map(pt => `${pt.id}:${scan.lanes[pt.id]?.length ?? 0}`).join()
  const sorted = useMemo(() => Object.fromEntries(Object.entries(scan.lanes).map(([id, c]) => [id, [...c].sort((a, b) => a[0] - b[0])])), [sig])
  const lanes: LaneIn[] = s.points.map((pt, i) => ({ id: pt.id, color: colorOf(i), level: LEVELS[pt.level].at, off: !pt.on, cells: sorted[pt.id] ?? [], bands: scan.hits.filter(h => h.pointId === pt.id).map(h => [h.from, h.to]) }))
  const looks = Math.max(0, ...lanes.map(l => l.cells.length))
  const here = scan.hits.find(h => at >= h.from - 0.05 && at < h.to)
  const hereKey = here ? `${here.pointId}${here.from}` : ''
  useEffect(() => { if (hereKey && playing) list.current?.querySelector('.vg-here')?.scrollIntoView({ block: 'nearest' }) }, [hereKey, playing])
  const stillAt = Math.min(Math.max(0, Math.floor(scan.duration) - 1), Math.round(at))
  return <div className={`vg-work ${L.narrow ? 'vg-narrow' : ''}`} ref={root}>
    <Bar title={scan.title} status={status} home={p.home}>
      {reading && <button className="vg-btn vg-quiet" onClick={() => p.act('scan/pause')} data-tip="不再往下看了">够了</button>}
      {scan.state === 'paused' && <button className="vg-btn" onClick={() => p.act('scan/go')}>接着看</button>}
      <Around s={s} act={p.act} live={false} bare={size.w < 900} />
      <Gear s={s} act={p.act} />
    </Bar>
    <div className="vg-main" style={L.narrow ? undefined : { gridTemplateColumns: `${L.col}px minmax(0, 1fr)` }}>
      <div className="vg-view">
        <div className="vg-well" style={L.narrow ? { aspectRatio: String(Math.max(aspect, 0.8)) } : { flex: 'none', height: L.wellH }}>
          {scan.state === 'failed' ? <div className="vg-msg"><b>{scan.error ?? '这个视频打不开'}</b><button className="vg-btn" onClick={p.home}>换一个</button></div>
            : usable ? <video ref={video} key={broken ? 'proxy' : 'own'} src={`/bigeye/film?id=${scan.id}${broken ? '&v=2' : ''}`} preload="auto" playsInline onClick={toggle}
              onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onTimeUpdate={e => setAt(e.currentTarget.currentTime)} onLoadedMetadata={e => { if (at) e.currentTarget.currentTime = at }}
              onError={() => { if (!broken) { setBroken(true); void p.act('scan/proxy') } }} />
              : <>
                {scan.duration > 0 && <img className="vg-still" key={stillAt} src={`/bigeye/film/thumb?id=${scan.id}&t=${stillAt}`} alt="" />}
                <div className="vg-chip vg-chip-c">{scan.proxy.state === 'failed' ? '这个视频播放不了，片段照样能找、能导出' : <><i className="vg-spin" />正在转成能播放的格式 {scan.proxy.pct}%</>}</div>
              </>}
          {scan.state === 'opening' && !scan.duration && <div className="vg-chip vg-chip-c"><i className="vg-spin" />{waking ? '模型正在醒来' : '正在打开'}</div>}
        </div>
        <div className="vg-ctl">
          <button className="vg-play" onClick={toggle} disabled={!usable} aria-label={playing ? '暂停' : '播放'} data-tip={playing ? '暂停 空格' : '播放 空格'} data-tip-at="right">{playing ? <Icon.pause /> : <Icon.play />}</button>
          <button className="vg-ghost" onClick={() => jump(-1)} disabled={!scan.hits.length} data-tip="上一段 ↑" aria-label="上一段"><Icon.prev /></button>
          <button className="vg-ghost" onClick={() => jump(1)} disabled={!scan.hits.length} data-tip="下一段 ↓" aria-label="下一段"><Icon.next /></button>
          <span className="vg-time">{clock(at)}<em> / {clock(scan.duration)}</em></span>
          <span className="vg-grow" />
          {here && <span className="vg-here-chip" style={{ '--c': colorOf(s.points.findIndex(x => x.id === here.pointId)) } as CSSProperties}><i />{s.points.find(x => x.id === here.pointId)?.text}</span>}
        </div>
      </div>
      <aside className="vg-aside">
        <h2>找到的{scan.hits.length ? <small>{scan.hits.length}</small> : null}<span className="vg-grow" />
          {saved ? <button className="vg-link" onClick={() => p.act('reveal')}><Icon.check size={14} />存好 {saved} 段，去看看</button> : scan.hits.length > 1 && <button className="vg-link" disabled={!!saving} onClick={() => cut('all', {})}>{saving === 'all' ? <><i className="vg-spin" />正在导出</> : <><Icon.save size={14} />全部导出</>}</button>}
        </h2>
        <div className="vg-rows" ref={list}>
          {!scan.hits.length && <Empty>{!s.points.length ? '写下要找的事，找到的片段会列在这里' : !active.length ? '点一下左下角的色块，接着找' : scan.state === 'done' ? <>没有找到。<br />换个说法，或者把它调得灵敏一些。</> : scan.state === 'failed' ? '没能读这个视频' : scan.state === 'paused' ? '还没找到，可以接着看' : '找到了会列在这里'}</Empty>}
          {scan.hits.map(h => { const key = `${h.pointId}${h.from}`, pi = s.points.findIndex(x => x.id === h.pointId), pt = s.points[pi]; return <div key={key} className={`vg-item ${key === hereKey ? 'vg-here' : ''}`} style={{ '--c': colorOf(pi) } as CSSProperties}>
            <button className="vg-item-main" onClick={() => seek(h.from)}>
              <span className="vg-item-pic"><img src={`/bigeye/film/thumb?id=${scan.id}&t=${Math.round(Math.min(h.from + 1, (h.from + h.to) / 2))}`}  alt="" loading="lazy" onError={e => { e.currentTarget.style.visibility = 'hidden' }} /></span>
              <span className="vg-item-txt"><b>{clock(h.from)} – {clock(h.to)}</b><small><i /><span>{pt?.text}</span></small><small className="vg-item-meta">{span(h.to - h.from)} · 把握 {pct(h.best)}</small></span>
            </button>
            <span className="vg-item-tools"><button className="vg-ghost" disabled={!!saving} onClick={() => cut(key, { from: h.from, to: h.to, pointId: h.pointId })} data-tip="导出这一段" data-tip-at="left" aria-label="导出这一段">{saving === key ? <i className="vg-spin" /> : <Icon.save />}</button></span>
          </div> })}
        </div>
      </aside>
    </div>
    <Dock live={false} from={0} to={scan.duration || 1} unit={1} lanes={lanes} laneH={L.laneH} stripH={L.stripH} gutter={L.gutter} join={join}
      corner={<span className="vg-corner-t">盯什么{looks > 0 && <small>{reading ? '已看' : '看了'} {looks} 帧</small>}</span>} stripLabel="画面"
      head={(l, i) => { const pt = s.points[i]!, n = scan.hits.filter(h => h.pointId === pt.id).length; return <PointHead pt={pt} i={i} act={p.act} live={false} stat={n ? `${n} 段` : ''} meter={pt.on ? scoreAt(l.cells, at, join / 2) ?? 0 : 0} /> }}
      foot={<AddPoint s={s} act={p.act} live={false} />}
      film={scan.duration > 0 ? { id: scan.id, duration: scan.duration, aspect } : undefined}
      at={at} playing={playing} seek={scan.duration > 0 ? seek : undefined} label={clock} ruler={t => clock(t)}
      reading={reading && !waking} progress={active.length && scan.state !== 'done' && scan.state !== 'failed' ? (scan.progress.first < 1 ? scan.progress.first : scan.progress.all) : undefined} />
  </div>
}

function Empty(p: { children: ReactNode }) { return <p className="vg-none">{p.children}</p> }

// ── Live ──

const stateOf = (c: Clip) => c.state

export function WatchPage(p: { s: State; w: WatchView; act: Act; home(): void }) {
  const { s, w } = p
  const [root, size] = useSize<HTMLDivElement>()
  const [clip, setClip] = useState<string>()
  const [aspect, setAspect] = useState(16 / 9)
  const pic = useRef<HTMLImageElement>(null)
  const [well, wsize] = useSize<HTMLDivElement>()
  const shown = s.clips.find(c => c.id === clip && c.state === 'saved')
  const last = w.ticks.at(-1)
  const now = Date.now()
  // The picture's own shape, once it has come.
  useEffect(() => { const im = pic.current; if (im?.naturalWidth && im.naturalHeight) { const a = im.naturalWidth / im.naturalHeight; if (Math.abs(a - aspect) > 0.01) setAspect(a) } })
  const active = s.points.filter(x => x.on)
  const rec = s.clips.find(c => c.state === 'recording')
  const asleep = s.engine.status !== 'ready'
  const status = w.state === 'running' ? (s.engine.status === 'failed' ? <span className="vg-bad">模型打不开：{s.engine.error}</span> : !active.length ? '先写一件要盯的事' : asleep ? <><i className="vg-spin" />模型正在醒来，要一会儿</>
    : w.recording ? <><i className="vg-dot vg-rec" />正在录</> : <><i className="vg-dot vg-ok" />正在盯{w.ms > 0 && <em>每 {Math.max(1, Math.round(w.ms / 100) / 10)} 秒看一眼</em>}</>)
    : w.state === 'waiting' ? '等 OBS 把画面推过来' : w.state === 'retrying' ? <><i className="vg-spin" />{w.error || '画面断了'}，正在重连</> : w.state === 'failed' ? <span className="vg-bad">画面打不开</span> : <><i className="vg-spin" />正在接画面</>
  const stop = async () => { p.home(); await p.act('stop') }
  const L = layout(size.w, size.h, { lanes: s.points.length, aspect, foot: s.points.length < 6, under: 0, live: true })
  // As much of the past as there is something to show, up to ten minutes; a little of what is to come on the right.
  const age = now - w.startedAt, win = (age < 100_000 ? 2 : age < 270_000 ? 5 : 10) * 60_000
  const to = now + win * 0.1, from = now - win
  const lanes: LaneIn[] = s.points.map((pt, i) => ({ id: pt.id, color: colorOf(i), level: LEVELS[pt.level].at, off: !pt.on, cells: w.ticks.filter(t => t.s[pt.id] !== undefined).map(t => [t.t, t.s[pt.id]!]) }))
  const bands: Band[] = s.clips.filter(c => c.to > from && c.from < to && (c.source === w.source.title)).map(c => ({ id: c.id, from: c.from, to: c.to, kind: stateOf(c), tip: c.state === 'recording' ? '正在录' : c.state === 'saved' ? `录下了：${c.names.join('、')}` : c.state === 'saving' ? '正在存' : '没存下来', open: c.state === 'saved' ? () => setClip(c.id) : undefined }))
  const live = w.state === 'running' || w.state === 'retrying'
  return <div className={`vg-work ${L.narrow ? 'vg-narrow' : ''}`} ref={root}>
    <Bar title={w.source.title} status={status} home={p.home}>
      <Around s={s} act={p.act} live bare={size.w < 900} />
      <Gear s={s} act={p.act} />
      <button className="vg-btn vg-stop" onClick={stop}><i />停止</button>
    </Bar>
    <div className="vg-main" style={L.narrow ? undefined : { gridTemplateColumns: `${L.col}px minmax(0, 1fr)` }}>
      <div className="vg-view">
        <div ref={well} className={`vg-well ${rec && !shown ? 'vg-recording' : ''}`} style={L.narrow ? { aspectRatio: String(Math.max(aspect, 0.8)) } : { flex: 'none', height: L.wellH }}>
          {shown ? <video key={shown.id} src={`/bigeye/clip?id=${shown.id}`} controls autoPlay />
            : w.state === 'waiting' ? <PushInfo url={w.pushUrl} k={s.settings.pushKey} />
              : w.state === 'failed' ? <div className="vg-msg"><b>{w.error ?? '画面打不开'}</b><span className="vg-row">{w.source.kind === 'camera' || w.source.kind === 'screen' || w.source.kind === 'window' ? <button className="vg-btn" onClick={() => p.act('privacy', { kind: w.source.kind === 'camera' ? 'camera' : 'screen' })}>打开系统设置</button> : null}<button className="vg-btn vg-primary" onClick={() => p.act('start', w.source)}>再试一次</button></span></div>
                : <>
                  <img ref={pic} className={w.state === 'retrying' ? 'vg-dim' : ''} key={w.id} src={`/bigeye/live?id=${w.id}`} alt="" onLoad={e => { const im = e.currentTarget; if (im.naturalWidth) setAspect(im.naturalWidth / im.naturalHeight) }} />
                  {w.state === 'opening' && <div className="vg-chip vg-chip-c"><i className="vg-spin" />正在接画面</div>}
                  {w.state === 'retrying' && <div className="vg-chip vg-chip-c"><i className="vg-spin" />{w.error || '画面断了'}，正在重连</div>}
                </>}
          {!shown && w.state === 'running' && s.mac && <Aims s={s} w={wsize.w} h={wsize.h} aspect={aspect} now={now} />}
          {shown && <button className="vg-chip vg-chip-tl vg-chip-btn" onClick={() => setClip(undefined)}><Icon.back size={15} />回到现在</button>}
          {!shown && live && <span className="vg-chip vg-chip-tl"><i className={`vg-dot ${w.state === 'running' ? 'vg-live' : ''}`} />现在</span>}
          {!shown && live && rec && <RecChip c={rec} now={now} happening={rec.pointIds.some(id => w.happening.includes(id))} post={s.settings.post} />}
          {!shown && w.state === 'running' && !rec && asleep && s.engine.status !== 'failed' && active.length > 0 && <span className="vg-chip vg-chip-tr"><i className="vg-spin" />模型正在醒来</span>}
        </div>
      </div>
      <aside className="vg-aside">
        <h2>录到的{s.clips.length ? <small>{s.clips.length}</small> : null}<span className="vg-grow" />{s.clips.some(c => c.state === 'saved') && <button className="vg-link" onClick={() => p.act('reveal')}><Icon.folder size={14} />打开文件夹</button>}</h2>
        <div className="vg-rows">
          {!s.clips.length && <Empty>{active.length ? <>一发生就录下来，列在这里。<br />发生前的 {span(s.settings.pre)} 也在里面。</> : '写下要盯的事，录到的会列在这里'}</Empty>}
          {s.clips.map(c => <div key={c.id} className={`vg-item ${clip === c.id ? 'vg-here' : ''} ${c.state === 'recording' ? 'vg-item-rec' : ''}`} style={{ '--c': colorOf(s.points.findIndex(x => x.id === c.pointIds[0])) } as CSSProperties}>
            <button className="vg-item-main" disabled={c.state !== 'saved'} onClick={() => setClip(c.id)}>
              <span className="vg-item-pic"><img src={`/bigeye/clip/thumb?id=${c.id}`} alt="" loading="lazy" onError={e => { e.currentTarget.style.visibility = 'hidden' }} />{c.state === 'saved' && <Icon.play size={18} />}</span>
              <span className="vg-item-txt"><b>{c.names.join('、')}</b>
                <small>{c.state === 'recording' ? <span className="vg-rec-t"><i className="vg-dot vg-rec" />正在录 {clock((now - c.from) / 1000)}</span> : c.state === 'saving' ? <><i className="vg-spin" />正在存</> : c.state === 'failed' ? <span className="vg-bad">{c.error ?? '没存下来'}</span> : <>{when(c.at)} · {span(Math.round((c.to - c.from) / 1000))}</>}</small>
                <small className="vg-item-meta">{c.source}</small></span>
            </button>
            {(c.state === 'saved' || c.state === 'failed') && <span className="vg-item-tools">
              {c.state === 'saved' && <button className="vg-ghost" onClick={() => p.act('clip/reveal', { id: c.id })} data-tip="在文件夹里看" data-tip-at="left" aria-label="在文件夹里看"><Icon.folder /></button>}
              <button className="vg-ghost" onClick={() => { if (clip === c.id) setClip(undefined); void p.act('clip/remove', { id: c.id }) }} data-tip="删除录像" data-tip-at="left" aria-label="删除录像"><Icon.trash /></button>
            </span>}
          </div>)}
        </div>
        {s.mac && <Actions s={s} act={p.act} now={now} />}
      </aside>
    </div>
    <Dock live from={from} to={to} now={now} unit={1000} lanes={lanes} laneH={L.laneH} stripH={L.stripH} gutter={L.gutter} join={2600}
      corner={<span className="vg-corner-t">盯什么<small>最近 {win / 60_000} 分钟</small></span>} stripLabel="录下的"
      head={(l, i) => { const pt = s.points[i]!, v = pt.on && live ? last?.s[pt.id] : undefined, hot = w.happening.includes(pt.id); return <PointHead pt={pt} i={i} act={p.act} live stat={hot ? '看到了' : v === undefined ? '' : pct(v)} hot={hot} meter={v ?? 0} acts={(s.actions ?? []).filter(a => a.on && a.pointId === pt.id).map(a => a.does).join('；')} /> }}
      foot={<AddPoint s={s} act={p.act} live />}
      bands={bands} label={t => hms(t)} ruler={(t, step) => step >= 60 ? hms(t).slice(0, 5) : hms(t)} />
  </div>
}

/** Where the quick eye is staring, drawn on the picture itself (inside its letterboxing). */
function Aims(p: { s: State; w: number; h: number; aspect: number; now: number }) {
  const looking = Object.entries(p.s.looking ?? {})
  if (!looking.length || !p.w || !p.h) return null
  const pw = Math.min(p.w, p.h * p.aspect), ph = pw / p.aspect, x0 = (p.w - pw) / 2, y0 = (p.h - ph) / 2
  return <>{looking.map(([id, b]) => {
    const a = p.s.actions?.find(x => x.id === id), pi = p.s.points.findIndex(x => x.id === a?.pointId)
    const fresh = a?.last && p.now - a.last.at < 2500
    return <div key={id} className={`vg-aim ${fresh ? (a!.last!.ok ? 'vg-fired' : 'vg-missed') : ''}`} style={{ left: x0 + (b[0] / 1000) * pw, top: y0 + (b[1] / 1000) * ph, width: Math.max(14, ((b[2] - b[0]) / 1000) * pw), height: Math.max(14, ((b[3] - b[1]) / 1000) * ph), '--c': pi >= 0 ? colorOf(pi) : '#ff8a1f' } as CSSProperties}>
      <i /><i /><i /><i />
      <b>{fresh ? (a!.last!.ok ? '做了' : '没做成') : a?.target || a?.name || ''}</b>
    </div>
  })}</>
}

/** What it does when it sees something. Made in DSH's chat; here they are shown, switched and tried. */
function Actions(p: { s: State; act: Act; now: number }) {
  const list = p.s.actions ?? []
  const hands = useHands(p.s, p.act)
  const [tried, setTried] = useState<{ id: string; ok: boolean; why?: string }>()
  const [busy, setBusy] = useState('')
  const attempt = async (a: Action) => {
    setBusy(a.id)
    const r = await p.act<{ tried?: { ok: boolean; why?: string } }>('action', { op: 'try', id: a.id })
    setBusy('')
    if (r?.tried) { setTried({ id: a.id, ...r.tried }); setTimeout(() => setTried(t => t?.id === a.id ? undefined : t), 6000) }
  }
  if (!list.length) return <p className="vg-actn-none"><Icon.hand />想让它替你动手，在 DSH 里说：当……的时候，帮我点一下</p>
  return <section className="vg-actns">
    <h2>动作<small>{list.length}</small><span className="vg-grow" /><label className="vg-hands" data-tip="动作要用鼠标键盘，只有你能打开" data-tip-at="left">允许操作鼠标键盘<Switch on={hands.on} set={hands.set} label="允许操作鼠标键盘" /></label></h2>
    {hands.need ? <div className="vg-actn-warn">要先在系统设置的「辅助功能」里允许 DSH<button className="vg-link" onClick={hands.open}>打开系统设置</button></div>
      : !hands.on && list.some(a => a.on) && <div className="vg-actn-warn">还没允许操作鼠标键盘，动作不会做<button className="vg-link" onClick={() => hands.set(true)}>允许</button></div>}
    <div className="vg-actn-list">
      {list.map(a => { const pi = p.s.points.findIndex(x => x.id === a.pointId), t = tried?.id === a.id ? tried : undefined; return <div key={a.id} className={`vg-actn ${a.on ? '' : 'vg-off'}`} style={{ '--c': pi >= 0 ? colorOf(pi) : '#ff8a1f' } as CSSProperties}>
        <div className="vg-actn-top"><i /><b title={a.name}>{a.name}</b>{a.kept && <em data-tip="做成过，已经记住">记住了</em>}<Switch on={a.on} set={on => void p.act('action', { op: 'set', id: a.id, on })} label={a.name} /></div>
        <p className="vg-actn-does" title={`当${a.when}：${a.does}`}><span>当{a.when}</span>{a.does}</p>
        <div className="vg-actn-foot">
          <span className={t ? (t.ok ? 'vg-good' : 'vg-bad') : a.last && !a.last.ok ? 'vg-bad' : ''}>{t ? (t.ok ? '试了一次，成了' : `没做成：${t.why ?? '不知道为什么'}`) : <>{a.runs ? `做了 ${a.runs} 次` : '还没做过'}{a.last ? (a.last.ok ? ` · 上次成了 ${hms(a.last.at)}` : ` · 上次没成：${a.last.why ?? ''}`) : ''}</>}</span>
          <button className="vg-link" disabled={!!busy} onClick={() => attempt(a)} data-tip="现在就做一次看看" data-tip-at="left">{busy === a.id ? <i className="vg-spin" /> : null}试一次</button>
          <button className="vg-ghost" onClick={() => p.act('action', { op: 'remove', id: a.id })} data-tip="去掉这个动作" data-tip-at="left" aria-label="去掉这个动作"><Icon.x /></button>
        </div>
      </div> })}
    </div>
  </section>
}

/** What is being recorded, so that it cannot be missed: how long by now, and how much is still to come. */
function RecChip(p: { c: Clip; now: number; happening: boolean; post: number }) {
  const { c, now } = p
  const before = Math.max(0, c.at - c.from), during = Math.max(0, Math.min(now, c.to) - c.at), left = Math.max(0, c.to - now), all = Math.max(1, before + during + left)
  return <div className="vg-recchip">
    <span className="vg-rec-top"><i className="vg-dot vg-rec" /><b>正在录</b><span className="vg-num">{clock((now - c.from) / 1000)}</span></span>
    <span className="vg-rec-bar"><i className="vg-rb-pre" style={{ flexGrow: before / all }} /><i className="vg-rb-on" style={{ flexGrow: during / all }} /><i className="vg-rb-post" style={{ flexGrow: left / all }} /></span>
    <span className="vg-rec-say">{before >= 1000 ? `前 ${span(before / 1000)} 已留下 · ` : ''}{p.happening ? `还在发生，结束后再录 ${span(p.post)}` : `再录 ${span(Math.ceil(left / 1000))} 就存`}</span>
  </div>
}

function PushInfo(p: { url?: string; k: string }) {
  const [copied, setCopied] = useState('')
  const row = (name: string, v: string) => <div className="vg-kv"><span>{name}</span><code>{v}</code><button onClick={() => { void navigator.clipboard?.writeText(v); setCopied(name); setTimeout(() => setCopied(''), 1500) }} aria-label={`复制${name}`} data-tip={copied === name ? '复制了' : '复制'} data-tip-at="left">{copied === name ? <Icon.check /> : <Icon.copy />}</button></div>
  return <div className="vg-msg vg-push"><span className="vg-push-ic"><Icon.push size={26} /></span><b>等 OBS 把画面推过来</b><small>在 OBS 的「设置 → 直播」里选「自定义」，填上这两行，再点「开始直播」</small>{row('服务器', p.url ?? '')}{row('推流码', p.k)}</div>
}
