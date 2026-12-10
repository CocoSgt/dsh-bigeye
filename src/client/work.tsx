/** The two places where the work is done: a film being read through, and a picture being watched. */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { type Act, type Action, type Clip, clock, colorOf, direct, type Hit, hm, hms, LEVELS, type ScanView, span, type State, type WatchView } from './api.ts'
import { type Band, Dock, type Frames, type LaneIn, RULER_H, STRIP_GAP } from './dock.tsx'
import { Icon } from './icons.tsx'
import { AddPoint, Bar, FirstPoint, Gear, PointHead, Switch, useHands, useSize } from './parts.tsx'
import { usePlayer } from './player.ts'
import { Pop } from './pop.tsx'

/** The grid every page is laid on: one margin left and right, one gap between things. */
export const EDGE = 16, GAP = 12
const BAR = 52, CTL = 44, FOOT = 36, SHELF = 72, FIRST = 212

/**
 * Sizes that make the window one whole. The picture is as large as it can be; what was found goes beside it,
 * or in a row under it when that leaves the picture larger (a window that is not wide).
 */
export function layout(w: number, h: number, o: { lanes: number; aspect: number; first: boolean }) {
  const gutter = w < 700 ? 172 : w < 900 ? 204 : w < 1300 ? 236 : 268
  const n = o.lanes
  let laneH = n <= 2 ? 56 : n <= 4 ? 46 : 38, stripH = 40
  const a = Math.min(3, Math.max(0.4, o.aspect)), full = Math.max(200, w - EDGE * 2)
  if (o.first) return { mode: 'solo' as const, gutter, laneH, stripH, wellW: full, wellH: Math.round(Math.min(Math.max(120, h - BAR - FIRST - GAP), full / a)) }
  const dock = () => CTL + RULER_H + stripH + STRIP_GAP + n * laneH + FOOT + 6
  const room = () => Math.max(120, h - BAR - dock() - GAP)
  // Beside the picture the list needs this much; it takes more only where the picture cannot use it.
  const LIST = 252
  const side = () => { const pw = Math.max(160, Math.min(full - GAP - LIST, room() * a)); return { pw, ph: Math.min(room(), pw / a) } }
  const shelf = () => { const ph = Math.max(100, Math.min(room() - GAP - SHELF, full / a)); return { ph, pw: Math.min(full, ph * a) } }
  const s1 = side(), s2 = shelf()
  // Under the picture only when that makes the picture clearly larger, and the picture then fills the row (no black bars beside it).
  const mode = (s2.pw * s2.ph > s1.pw * s1.ph * 1.2 && s2.pw > full * 0.9) || full - GAP - LIST < 240 ? 'shelf' as const : 'side' as const
  // Room the picture cannot use goes to the timeline, a little: taller frames, then taller lanes. Never a lane that towers.
  const spare = () => mode === 'side' ? room() - side().ph : room() - GAP - SHELF - shelf().ph
  stripH += Math.round(Math.max(0, Math.min(26, spare() * 0.4)))
  if (n) laneH += Math.floor(Math.max(0, Math.min(n <= 2 ? 22 : 12, spare() / n)))
  const f = mode === 'side' ? side() : shelf()
  return mode === 'shelf' ? { mode, gutter, laneH, stripH, wellW: full, wellH: Math.round(f.ph) } : { mode, gutter, laneH, stripH, wellW: Math.round(Math.max(f.pw, 280)), wellH: Math.round(f.ph) }
}

const hitKey = (h: Hit) => `${h.pointId}:${h.from}`
const padOf = () => { const v = Number(globalThis.localStorage?.getItem('bigeye.pad') ?? 2); return [0, 2, 5, 10].includes(v) ? v : 2 }
/** The part of the timeline shown while one stretch is watched alone: the stretch, and a little around it. */
const around = (from: number, to: number, lo: number, hi: number, least: number): [number, number] => { const pad = Math.max(least, (to - from) * 0.4); return [Math.max(lo, from - pad), Math.min(hi, to + pad)] }

function Empty(p: { children: ReactNode }) { return <div className="bigeye-none">{p.children}</div> }

/** The list of what was found or recorded: beside the picture, or as a row under it. */
function Finds(p: { mode: 'side' | 'shelf'; title: string; n: number; tools?: ReactNode; children: ReactNode; under?: ReactNode; listRef?: React.RefObject<HTMLDivElement> }) {
  if (p.mode === 'shelf') return <section className="bigeye-shelf" aria-label={p.title}>
    <div className="bigeye-shelf-head"><b>{p.title}{p.n ? <small>{p.n}</small> : null}</b><span>{p.tools}</span></div>
    <div className="bigeye-shelf-list" ref={p.listRef} onWheel={e => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY }}>{p.children}</div>
  </section>
  return <aside className="bigeye-aside" aria-label={p.title}>
    <h2>{p.title}{p.n ? <small>{p.n}</small> : null}<span className="bigeye-grow" />{p.tools}</h2>
    <div className="bigeye-list" ref={p.listRef}>{p.children}</div>
    {p.under}
  </aside>
}

// ── A film ──

export function ScanPage(p: { s: State; scan: ScanView; act: Act; home(): void }) {
  const { s, scan } = p, points = scan.points ?? []
  const [root, size] = useSize<HTMLDivElement>()
  const list = useRef<HTMLDivElement>(null)
  const [segKey, setSegKey] = useState<string>()
  const [needProxy, setNeedProxy] = useState(false)
  const [saving, setSaving] = useState<string>()
  const [saved, setSaved] = useState(0)
  const [pad, setPadV] = useState(padOf)
  const [exp, setExp] = useState(false)
  const expBtn = useRef<HTMLButtonElement>(null)
  const setPad = (v: number) => { setPadV(v); try { localStorage.setItem('bigeye.pad', String(v)) } catch {} }

  const hits = scan.hits
  const seg = segKey ? hits.find(h => hitKey(h) === segKey) : undefined
  const segAt = seg ? hits.indexOf(seg) : -1
  useEffect(() => { if (segKey && !seg) setSegKey(undefined) }, [segKey, seg])
  const dur = scan.duration || 0
  const proxied = needProxy && scan.proxy.state === 'ready'
  const film = `/bigeye/film?id=${scan.id}${proxied ? '&v=2' : ''}`
  const pl = usePlayer({ url: direct(film), plain: film, lo: seg ? seg.from : 0, hi: seg ? seg.to : dur || Infinity, onBroken: () => { if (!needProxy) { setNeedProxy(true); void p.act('scan/proxy') } } })
  const at = pl.at
  // A stretch was picked: it plays from its start, and stops at its end.
  useEffect(() => { if (seg) pl.play(seg.from) }, [segKey])
  const open = (h: Hit) => { if (hitKey(h) === segKey) pl.play(h.from); else setSegKey(hitKey(h)) }
  const step = (d: 1 | -1) => {
    const h = seg ? hits[segAt + d] : d > 0 ? hits.find(x => x.from > at + 0.3) : [...hits].reverse().find(x => x.to < at - 0.3)
    if (h) open(h)
  }
  const canStep = (d: 1 | -1) => seg ? !!hits[segAt + d] : d > 0 ? hits.some(x => x.from > at + 0.3) : hits.some(x => x.to < at - 0.3)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (/^(INPUT|TEXTAREA)$/.test(tag) || (tag === 'BUTTON' && e.key === ' ') || e.metaKey || e.ctrlKey || e.altKey) return
      const hop = seg && seg.to - seg.from < 20 ? 1 : 5
      const f = { ' ': pl.toggle, ArrowDown: () => step(1), ArrowUp: () => step(-1), ArrowRight: () => pl.seek(at + hop), ArrowLeft: () => pl.seek(at - hop), Escape: seg ? () => setSegKey(undefined) : undefined }[e.key]
      if (f) { e.preventDefault(); f() }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  const active = points.filter(x => x.on)
  const done = Math.floor(scan.progress.all * 100)
  const waking = s.engine.status === 'starting' || (scan.state === 'opening' && s.engine.status !== 'ready')
  const reading = scan.state === 'reading' && active.length > 0
  const found = hits.length ? `找到 ${hits.length} 段` : ''
  const status = scan.state === 'failed' ? <span className="bigeye-bad">{scan.error ?? '打不开'}</span> : !points.length ? '' : !active.length ? '都先不找了'
    : scan.state === 'done' ? <><i className="bigeye-dot bigeye-ok" />找完了{found ? ` · ${found}` : ' · 没找到'}</> : scan.state === 'paused' ? `停在 ${done}%${found ? ` · ${found}` : ''}`
      : waking ? <><i className="bigeye-spin" />正在准备，要等一会儿</> : scan.state === 'opening' ? <><i className="bigeye-spin" />正在打开</>
        : <><i className="bigeye-spin" />正在找 {done}%{found ? ` · 已${found}` : ''}</>
  const cut = async (key: string, body: object) => {
    setSaving(key); setExp(false)
    const r = await p.act<{ files: string[] }>('scan/cut', { ...body, pre: pad, post: pad })
    setSaving(undefined)
    if (r?.files.length) { setSaved(r.files.length); setTimeout(() => setSaved(0), 8000) }
  }
  const usable = !needProxy || proxied
  const aspect = scan.size[0] && scan.size[1] ? scan.size[0] / scan.size[1] : 16 / 9
  const L = layout(size.w, size.h, { lanes: points.length, aspect, first: !points.length })
  const join = Math.max(1, dur / 90) * 2.2
  // The host gives the looks in the order it took them.
  const sig = points.map(pt => `${pt.id}:${scan.lanes[pt.id]?.length ?? 0}`).join()
  const sorted = useMemo(() => Object.fromEntries(Object.entries(scan.lanes).map(([id, c]) => [id, [...c].sort((a, b) => a[0] - b[0])])), [sig])
  const lanes: LaneIn[] = points.map((pt, i) => ({ id: pt.id, name: pt.text, color: colorOf(i), level: LEVELS[pt.level].at, off: !pt.on, cells: sorted[pt.id] ?? [], bands: hits.filter(h => h.pointId === pt.id).map(h => ({ from: h.from, to: h.to, key: hitKey(h) })) }))
  const here = seg ?? hits.find(h => at >= h.from - 0.05 && at < h.to)
  const hereKey = here ? hitKey(here) : ''
  useEffect(() => { if (hereKey) list.current?.querySelector('.bigeye-here')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, [hereKey])
  const stillAt = Math.min(Math.max(0, Math.floor(dur) - 1), Math.round(at))
  const last = Math.max(0, Math.floor(dur) - 1)
  const frames: Frames | undefined = dur > 0 ? { url: t => `/bigeye/film/thumb?id=${scan.id}&t=${Math.min(last, Math.max(0, Math.round(t)))}`, lo: 0, hi: dur, aspect } : undefined
  const [from, to] = seg ? around(seg.from, seg.to, 0, dur || 1, 2) : [0, dur || 1]
  const nameOf = (h: Hit) => points.find(x => x.id === h.pointId)?.text ?? ''
  const colorAt = (h: Hit) => colorOf(points.findIndex(x => x.id === h.pointId))
  const loosen = active.filter(x => x.level !== 'loose')
  const none = !hits.length
  const wide = size.w >= 900

  const tools = saved ? <button className="bigeye-link" onClick={() => p.act('reveal')}><Icon.check size={14} />存好 {saved} 段，去看看</button>
    : hits.length > 0 && <button ref={expBtn} className="bigeye-link" disabled={!!saving} onClick={() => setExp(!exp)}>{saving === 'all' ? <><i className="bigeye-spin" />正在导出</> : <><Icon.save size={14} />导出</>}</button>

  return <div className={`bigeye-work bigeye-m-${L.mode}`} ref={root}>
    <Bar title={scan.title} status={status} home={p.home} backTip={reading ? '返回，后台接着找' : '返回'}>
      {reading && <button className="bigeye-btn" onClick={() => p.act('scan/pause')} data-tip="不往下找了，找到的都留着"><Icon.pause size={14} />先停下</button>}
      {scan.state === 'paused' && active.length > 0 && <button className="bigeye-btn bigeye-primary" onClick={() => p.act('scan/go')}><Icon.play size={14} />接着找</button>}
      <Gear s={s} act={p.act} />
    </Bar>
    <div className="bigeye-main" style={{ height: L.wellH }}>
      <div className="bigeye-well" style={{ width: L.wellW, height: L.wellH }}>
        {scan.state === 'failed' ? <div className="bigeye-msg"><b>{scan.error ?? '这个视频打不开'}</b><button className="bigeye-btn" onClick={p.home}>换一个</button></div>
          : usable ? <video ref={pl.ref} key={proxied ? 'proxy' : 'own'} src={pl.src} preload="auto" playsInline onClick={pl.toggle} {...pl.on} />
            : <>
              {dur > 0 && <img className="bigeye-still" key={stillAt} src={`/bigeye/film/thumb?id=${scan.id}&t=${stillAt}`} alt="" />}
              <div className="bigeye-chip bigeye-chip-c">{scan.proxy.state === 'failed' ? '这个视频播放不了，片段照样能找、能导出' : <><i className="bigeye-spin" />正在转成能播放的格式 {scan.proxy.pct}%</>}</div>
            </>}
        {scan.state === 'opening' && !dur && <div className="bigeye-chip bigeye-chip-c"><i className="bigeye-spin" />{waking ? '正在准备' : '正在打开'}</div>}
        {pl.mending && <div className="bigeye-chip bigeye-chip-c"><i className="bigeye-spin" />正在准备，马上就能跳到那里</div>}
      </div>
      {L.mode === 'side' && <Finds mode="side" title="找到的" n={hits.length} tools={tools} listRef={list}>
        {none ? noHits() : hits.map(hitItem)}
      </Finds>}
    </div>
    {L.mode === 'shelf' && <Finds mode="shelf" title="找到的" n={hits.length} tools={tools} listRef={list}>
      {none ? noHits() : hits.map(hitItem)}
    </Finds>}
    {exp && <Pop anchor={expBtn} close={() => setExp(false)} align="end" width={280} className="bigeye-exp-pop" label="导出">
      <h3>每段前后各多留</h3>
      <div className="bigeye-seg bigeye-full">{[0, 2, 5, 10].map(v => <button key={v} className={pad === v ? 'bigeye-on' : ''} onClick={() => setPad(v)}>{v ? `${v} 秒` : '不留'}</button>)}</div>
      <button className="bigeye-btn bigeye-primary bigeye-wide" onClick={() => cut('all', {})}><Icon.save size={15} />导出全部 {hits.length} 段</button>
      <p className="bigeye-hint">存到录像文件夹。只要一段：点那一段旁边的导出。</p>
    </Pop>}
    {!points.length ? (scan.state === 'failed' ? <div className="bigeye-first" /> : <FirstPoint act={p.act} of="scan" />)
      : <Dock from={from} to={to} unit={1} lanes={lanes} laneH={L.laneH} stripH={L.stripH} gutter={L.gutter} join={join} frames={frames}
        ctl={<div className={`bigeye-ctl ${seg ? 'bigeye-seg-on' : ''}`} style={seg ? { '--bigeye-c': colorAt(seg) } as CSSProperties : undefined}>
          <button className="bigeye-play" onClick={pl.toggle} disabled={!usable || !dur} aria-label={pl.playing ? '暂停' : '播放'} data-tip={pl.playing ? '暂停（空格）' : seg ? '播放这一段（空格）' : '播放（空格）'} data-tip-at="above">{pl.playing ? <Icon.pause /> : <Icon.play />}</button>
          <span className="bigeye-time">{seg ? <>{clock(at - seg.from)}<em> / {clock(seg.to - seg.from)}</em></> : <>{clock(at)}<em> / {clock(dur)}</em></>}</span>
          <span className="bigeye-pair">
            <button className="bigeye-ghost" onClick={() => step(-1)} disabled={!canStep(-1)} data-tip="上一段（↑）" data-tip-at="above" aria-label="上一段"><Icon.prev /></button>
            <button className="bigeye-ghost" onClick={() => step(1)} disabled={!canStep(1)} data-tip="下一段（↓）" data-tip-at="above" aria-label="下一段"><Icon.next /></button>
          </span>
          {seg ? <span className="bigeye-seg-name"><i /><b>第 {segAt + 1} 段</b><span>{nameOf(seg)}</span><em>{clock(seg.from)} – {clock(seg.to)}</em></span>
            : here ? <button className="bigeye-here-chip" style={{ '--bigeye-c': colorAt(here) } as CSSProperties} onClick={() => open(here)} data-tip="只看这一段" data-tip-at="above"><i /><span>{nameOf(here)}</span></button> : null}
          <span className="bigeye-grow" />
          {seg && <>
            <button className="bigeye-btn bigeye-small" disabled={!!saving} onClick={() => cut(hitKey(seg), { from: seg.from, to: seg.to, pointId: seg.pointId })} data-tip={pad ? `前后各多留 ${pad} 秒` : undefined} data-tip-at="above">{saving === hitKey(seg) ? <i className="bigeye-spin" /> : <Icon.save size={14} />}{wide ? '导出这一段' : '导出'}</button>
            <button className="bigeye-btn bigeye-small bigeye-out" onClick={() => setSegKey(undefined)} data-tip="Esc" data-tip-at="above"><Icon.whole size={14} />看整个视频</button>
          </>}
        </div>}
        stripLabel="画面"
        head={(l, i) => { const pt = points[i]!, n = hits.filter(h => h.pointId === pt.id).length; return <PointHead pt={pt} i={i} color={l.color} act={p.act} of="scan" stat={n ? `${n} 段` : ''} /> }}
        foot={<AddPoint n={points.length} act={p.act} of="scan" />}
        focus={seg ? [seg.from, seg.to] : undefined} hereKey={hereKey} onFound={(_, b) => { const h = hits.find(x => hitKey(x) === b.key); if (h) open(h) }}
        at={at} playing={pl.playing} seek={dur > 0 ? pl.seek : undefined} label={t => seg ? `${clock(Math.max(0, t - seg.from))}（全片 ${clock(t)}）` : clock(t)} ruler={t => clock(t)}
        reading={reading && !waking} progress={active.length && (scan.state === 'reading' || scan.state === 'opening') ? scan.progress.all : undefined} />}
  </div>

  // Plain functions, not components: as components they would be new ones at every drawing, and every picture in the list would load again.
  function noHits() {
    return <Empty>{!points.length ? '找到的片段会列在这里' : !active.length ? '点下面的一件事，接着找' : scan.state === 'failed' ? '没能读这个视频'
      : scan.state === 'done' ? <><b>没有找到</b><span>换个说法试试：点下面那件事就能改。</span>{loosen.length > 0 && <button className="bigeye-btn bigeye-small" onClick={() => { for (const x of loosen) void p.act('points', { of: 'scan', op: 'set', id: x.id, level: 'loose' }) }}>调灵敏一些，再找一遍</button>}</>
        : scan.state === 'paused' ? <><span>还没找到</span><button className="bigeye-btn bigeye-small" onClick={() => p.act('scan/go')}>接着找</button></> : <span>正在找，找到一段就列出一段</span>}</Empty>
  }
  function hitItem(h: Hit) {
    const key = hitKey(h)
    return <div key={key} className={`bigeye-item ${key === hereKey ? 'bigeye-here' : ''}`} style={{ '--bigeye-c': colorAt(h) } as CSSProperties}>
      <button className="bigeye-item-main" onClick={() => open(h)} aria-label={`只看这一段：${clock(h.from)} ${nameOf(h)}`}>
        <span className="bigeye-item-pic"><img src={`/bigeye/film/thumb?id=${scan.id}&t=${Math.round(Math.min(h.from + 1, (h.from + h.to) / 2))}`} alt="" loading="lazy" onError={e => { e.currentTarget.style.visibility = 'hidden' }} /><Icon.play size={18} /></span>
        <span className="bigeye-item-txt"><b>{clock(h.from)} – {clock(h.to)}<em>{span(h.to - h.from)}</em></b><small><i /><span>{nameOf(h)}</span></small></span>
      </button>
      <span className="bigeye-item-tools"><button className="bigeye-ghost" disabled={!!saving} onClick={() => cut(key, { from: h.from, to: h.to, pointId: h.pointId })} data-tip={`导出这一段${pad ? `（前后各多留 ${pad} 秒）` : ''}`} aria-label="导出这一段">{saving === key ? <i className="bigeye-spin" /> : <Icon.save />}</button></span>
    </div>
  }
}

// ── A picture being watched ──

export function WatchPage(p: { s: State; w: WatchView; act: Act; home(): void }) {
  const { s, w } = p, points = w.points ?? []
  const [root, size] = useSize<HTMLDivElement>()
  const list = useRef<HTMLDivElement>(null)
  const [clipId, setClipId] = useState<string>()
  const [back, setBack] = useState<number>()
  const [whole, setWhole] = useState(false)
  const [aspect, setAspect] = useState(16 / 9)
  const [busy, setBusy] = useState('')
  const [needAx, setNeedAx] = useState(false)
  const [acts, setActs] = useState(false)
  const actsBtn = useRef<HTMLButtonElement>(null)
  const [well, wsize] = useSize<HTMLDivElement>()
  const shape = (im: HTMLImageElement) => { if (im.naturalWidth && im.naturalHeight) { const a = im.naturalWidth / im.naturalHeight; if (Math.abs(a - aspect) > 0.01) setAspect(a) } }
  // Another stretch of watching (the same picture once more): nothing of the old one is being looked at.
  useEffect(() => { setClipId(undefined); setBack(undefined); setNeedAx(false) }, [w.id])

  const now = Date.now()
  const ended = w.state === 'ended', paused = w.state === 'paused'
  const going = w.state === 'running' || w.state === 'retrying'
  const end = ended ? (w.endedAt ?? now) : now
  const mine = useMemo(() => s.clips.filter(c => c.watch ? c.watch === w.id : c.source === w.source.title && c.to >= w.startedAt && c.from <= end + 1000), [s.clips, w.id, w.startedAt, ended])
  const clips = useMemo(() => [...mine].sort((a, b) => a.from - b.from), [mine])
  const clip = clips.find(c => c.id === clipId && c.state === 'saved')
  useEffect(() => { if (clipId && !clip) setClipId(undefined) }, [clipId, clip])
  const clipLen = clip ? Math.max(1, (clip.to - clip.from) / 1000) : 0
  const clipUrl = clip ? `/bigeye/clip?id=${clip.id}` : ''
  const pl = usePlayer({ url: clip ? direct(clipUrl) : '', plain: clipUrl, lo: 0, hi: Infinity })
  useEffect(() => { if (clip) pl.play(0) }, [clip?.id])

  const active = points.filter(x => x.on)
  const rec = going ? mine.find(c => c.state === 'recording') : undefined
  const asleep = s.engine.status !== 'ready'
  const savedN = mine.filter(c => c.state === 'saved').length
  const first = w.frames?.from ?? w.startedAt
  // Looking back at a moment: an ended watch always is, at its last moment unless another was picked.
  const at = clip ? undefined : back ?? (ended ? Math.min(end, w.frames?.to ?? end) : undefined)
  // Watched only to act on (with the quick eye): there is nothing that has to be written first.
  const blank = !points.length && !w.acted
  const log = w.acted ? w.log ?? [] : [], did = log.filter(e => e.ok).length
  const status = ended ? <><i className="bigeye-dot" />盯完了 · {hm(w.startedAt)}–{hm(end)}{w.acted ? ` · 替你做了 ${did} 次` : savedN ? ` · 录下 ${savedN} 段` : ' · 没有录到'}</>
    : paused ? <><i className="bigeye-dot bigeye-held" />暂停着，不看也不录</>
      : w.state === 'running' ? (s.engine.status === 'failed' ? <span className="bigeye-bad">看不了：{s.engine.error}</span> : blank ? '' : !active.length && points.length ? '都先不盯了' : asleep ? <><i className="bigeye-spin" />正在准备，要等一会儿</>
        : w.recording ? <><i className="bigeye-dot bigeye-rec" />正在录</> : <><i className="bigeye-dot bigeye-live" />正在盯{now - w.startedAt < 60_000 ? ' · 刚开始' : ` · 已盯 ${span(Math.floor((now - w.startedAt) / 60000) * 60)}`}</>)
        : w.state === 'waiting' ? '等 OBS 把画面推过来' : w.state === 'retrying' ? <><i className="bigeye-spin" />{w.error || '画面断了'}，正在重连</> : w.state === 'failed' ? <span className="bigeye-bad">画面打不开</span> : <><i className="bigeye-spin" />正在接画面</>
  const run = async (route: string) => { setBusy(route); await p.act(route); setBusy('') }
  const keep = async () => { setBusy('window'); const r = await p.act<{ allowed: boolean }>('window'); setBusy(''); if (r) setNeedAx(r.allowed === false) }

  const L = layout(size.w, size.h, { lanes: points.length, aspect, first: blank })
  // As much of the past as there is something to show, up to ten minutes; a little of what is to come on the right.
  const age = end - w.startedAt, recent = 10 * 60_000
  // A young watch fills the timeline; a long one shows its last ten minutes, or all of it.
  const all = ended || whole || age <= recent
  let from = all ? w.startedAt : now - recent, to = ended ? end : all ? w.startedAt + Math.max(120_000, age) * 1.05 : now + recent * 0.05
  if (ended && to - from < 20_000) to = from + 20_000
  if (clip) [from, to] = around(clip.from, clip.to, w.startedAt, Math.max(end, clip.to), 4000)
  // Looks are joined into a line when they are as close as looks usually are (a slow computer looks less often).
  const pace = useMemo(() => { const t = w.ticks.slice(-40).map(x => x.t), d = t.slice(1).map((x, i) => x - t[i]!).sort((a, b) => a - b); return d[d.length >> 1] ?? 1000 }, [w.ticks])
  const join = Math.max(2600, pace * 2.6, (to - from) / 400)
  const cells = useMemo(() => Object.fromEntries(points.map(pt => [pt.id, w.ticks.filter(t => t.s[pt.id] !== undefined).map(t => [t.t, t.s[pt.id]!] as [number, number])])), [w.ticks, points.map(x => x.id).join()])
  const lanes: LaneIn[] = points.map((pt, i) => ({ id: pt.id, name: pt.text, color: colorOf(i), level: LEVELS[pt.level].at, off: !pt.on, cells: cells[pt.id] ?? [] }))
  const showClip = (c: Clip) => { setBack(undefined); setClipId(c.id) }
  const noted: Band[] = log.filter(e => e.did && e.t > from && e.t < to).map(e => ({ id: `n${e.t}`, from: e.t - 1, to: e.t + 1, kind: e.ok ? 'did' : 'failed', tip: e.ok ? e.did! : `没做成：${e.why ?? ''}` }))
  const bands: Band[] = noted.concat(clips.filter(c => c.to > from && c.from < to).map(c => ({ id: c.id, from: c.from, to: c.state === 'recording' ? Math.max(c.to, now) : c.to, kind: c.state, here: c.id === clipId, tip: c.state === 'recording' ? '正在录' : c.state === 'saved' ? `录下了：${c.names.join('、')}（点一下看）` : c.state === 'saving' ? '正在存' : '没存下来', open: c.state === 'saved' ? () => showClip(c) : undefined })))
  const quiet = (w.pauses ?? []).map(q => [q[0], q[1] ?? end] as [number, number])
  const frameUrl = (t: number) => `/bigeye/watch/frame?id=${w.id}&t=${Math.round(t / 1000) * 1000}`
  const frames: Frames | undefined = w.frames && w.frames.to > w.frames.from ? { url: frameUrl, lo: w.frames.from, hi: w.frames.to, aspect, slide: !ended && !clip } : undefined
  const seek = (t: number) => {
    if (clip) { pl.seek((t - clip.from) / 1000); return }
    t = Math.min(end, Math.max(first, t))
    setBack(!ended && t > now - 2500 ? undefined : t)
  }
  const toNow = () => { setClipId(undefined); setBack(undefined) }
  const saved = clips.filter(c => c.state === 'saved')
  const step = (d: 1 | -1) => {
    const t = clip ? clip.from : at ?? now
    const c = d > 0 ? saved.find(x => x.from > t) : [...saved].reverse().find(x => x.from < t)
    if (c) showClip(c)
  }
  const canStep = (d: 1 | -1) => { const t = clip ? clip.from : at ?? now; return d > 0 ? saved.some(x => x.from > t) : saved.some(x => x.from < t) }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (/^(INPUT|TEXTAREA)$/.test(tag) || (tag === 'BUTTON' && e.key === ' ') || e.metaKey || e.ctrlKey || e.altKey) return
      const f = { ' ': clip ? pl.toggle : undefined, ArrowDown: () => step(1), ArrowUp: () => step(-1), ArrowRight: clip ? () => pl.seek(pl.at + 2) : undefined, ArrowLeft: clip ? () => pl.seek(pl.at - 2) : undefined, Escape: clip || (back !== undefined) ? toNow : undefined }[e.key]
      if (f) { e.preventDefault(); f() }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  useEffect(() => { if (clipId) list.current?.querySelector('.bigeye-here')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, [clipId])

  const hidden = going && w.window === 'hidden' && !clip && at === undefined
  const canSeek = !!frames || saved.length > 0
  const wide = size.w >= 900
  const nowLabel = ended ? '看整场' : '回到现在'
  const sys = w.source.kind === 'camera' || w.source.kind === 'screen' || w.source.kind === 'window'
  const listName = w.acted && !mine.length ? '记录' : '录到的'
  const listTools = <>
    {s.mac && L.mode === 'shelf' && <button ref={actsBtn} className="bigeye-link bigeye-mute" onClick={() => setActs(!acts)}><Icon.hand size={14} />动作{(s.actions ?? []).length ? ` ${(s.actions ?? []).length}` : ''}</button>}
    {savedN > 0 && <button className="bigeye-link" onClick={() => p.act('reveal')} data-tip="打开录像文件夹"><Icon.folder size={14} />{L.mode === 'side' ? '打开文件夹' : '文件夹'}</button>}
  </>
  const logged = [...log].reverse().map((e, i) => <div key={`${e.t}-${log.length - i}`} className="bigeye-item bigeye-log" data-tip={e.why ?? undefined}><div className="bigeye-item-main">
    <span className={`bigeye-item-pic bigeye-log-ic ${e.did ? e.ok ? 'bigeye-good' : 'bigeye-bad' : ''}`}>{e.did ? e.ok ? <Icon.check /> : <Icon.x /> : <i className="bigeye-dot" style={{ background: colorOf(Math.max(0, points.findIndex(x => x.id === e.pointId))) }} />}</span>
    <span className="bigeye-item-txt"><b>{hms(e.t)}</b><small><span>{[e.what && `看到${e.what}`, e.did && (e.ok ? e.did : `没做成：${e.why ?? e.did}`)].filter(Boolean).join('，')}</span></small></span>
  </div></div>)
  const items = w.acted && !mine.length ? logged.length ? logged : <Empty><span>看到了什么、替你做了什么，都记在这里</span></Empty> : !mine.length ? <Empty>{ended ? <span>这一场没有录到</span> : !points.length ? <span>录到的会列在这里</span> : <span>一发生就录下来，列在这里。{s.settings.pre > 0 ? `发生前的 ${span(s.settings.pre)} 也在里面。` : ''}</span>}</Empty>
    : [...mine].sort((a, b) => b.from - a.from).map(c => <div key={c.id} className={`bigeye-item ${clipId === c.id ? 'bigeye-here' : ''} ${c.state === 'recording' ? 'bigeye-item-rec' : ''}`} style={{ '--bigeye-c': colorOf(points.findIndex(x => x.id === c.pointIds[0])) } as CSSProperties}>
      <button className="bigeye-item-main" disabled={c.state !== 'saved'} onClick={() => showClip(c)} aria-label={`看这一段：${c.names.join('、')}`}>
        <span className="bigeye-item-pic"><img src={`/bigeye/clip/thumb?id=${c.id}`} alt="" loading="lazy" onError={e => { e.currentTarget.style.visibility = 'hidden' }} />{c.state === 'saved' && <Icon.play size={18} />}</span>
        <span className="bigeye-item-txt"><b>{c.state === 'recording' ? <span className="bigeye-rec-t"><i className="bigeye-dot bigeye-rec" />正在录 {clock((now - c.from) / 1000)}</span> : <>{hms(c.at)}<em>{c.state === 'saving' ? '正在存' : c.state === 'failed' ? '' : span(Math.round((c.to - c.from) / 1000))}</em></>}</b>
          <small>{c.state === 'failed' ? <span className="bigeye-bad">{c.error ?? '没存下来'}</span> : <><i /><span>{c.names.join('、')}</span></>}</small></span>
      </button>
      {(c.state === 'saved' || c.state === 'failed') && <span className="bigeye-item-tools">
        {c.state === 'saved' && <button className="bigeye-ghost" onClick={() => p.act('clip/reveal', { id: c.id })} data-tip="在文件夹里看" aria-label="在文件夹里看"><Icon.folder /></button>}
        <button className="bigeye-ghost" onClick={() => { if (clipId === c.id) setClipId(undefined); void p.act('clip/remove', { id: c.id }) }} data-tip="删掉这段录像" aria-label="删掉这段录像"><Icon.trash /></button>
      </span>}
    </div>)

  return <div className={`bigeye-work bigeye-m-${L.mode}`} ref={root}>
    <Bar title={w.source.title} status={status} home={p.home} backTip={ended ? '返回' : '返回，后台照样盯'}>
      {ended ? <button className="bigeye-btn bigeye-primary" disabled={!!busy} onClick={() => run('again')} data-tip="同一个画面，同样的事"><Icon.again size={15} />再盯一次</button>
        : w.state === 'failed' ? <><button className="bigeye-btn bigeye-primary" disabled={!!busy} onClick={() => run('again')}><Icon.again size={15} />再试一次</button><button className="bigeye-btn bigeye-end" disabled={!!busy} onClick={() => run('stop')}><Icon.stop size={14} />结束</button></>
          : <div className="bigeye-duo">
            {paused ? <button className="bigeye-btn bigeye-primary" disabled={!!busy} onClick={() => run('resume')}><Icon.play size={14} />接着盯</button>
              : <button className="bigeye-btn" disabled={!!busy} onClick={() => run('pause')} data-tip="歇一会儿：画面还在，不看也不录"><Icon.pause size={14} />暂停</button>}
            <button className="bigeye-btn bigeye-end" disabled={!!busy} onClick={() => run('stop')} data-tip="这一场盯完了。录到的都留着，还在这一页"><Icon.stop size={14} />结束</button>
          </div>}
      <Gear s={s} act={p.act} />
    </Bar>
    <div className="bigeye-main" style={{ height: L.wellH }}>
      <div ref={well} className={`bigeye-well ${rec && !clip && at === undefined ? 'bigeye-recording' : ''}`} style={{ width: L.wellW, height: L.wellH }}>
        {clip ? <video ref={pl.ref} key={clip.id} src={pl.src} preload="auto" playsInline onClick={pl.toggle} {...pl.on} />
          : at !== undefined ? (frames ? <img key="back" className="bigeye-still" src={frameUrl(Math.min(frames.hi, Math.max(frames.lo, at)))} alt="" onLoad={e => shape(e.currentTarget)} onError={e => { e.currentTarget.style.visibility = 'hidden' }} /> : <div className="bigeye-msg"><b>盯完了</b><small>{w.acted ? '这一场只记了看到什么、做了什么' : '这一场没有留下画面'}</small></div>)
            : w.state === 'waiting' ? <PushInfo url={w.pushUrl} k={s.settings.pushKey} />
              : w.state === 'failed' ? <div className="bigeye-msg"><b>{w.error ?? '画面打不开'}</b><span className="bigeye-rowx">{sys ? <button className="bigeye-btn" onClick={() => p.act('privacy', { kind: w.source.kind === 'camera' ? 'camera' : 'screen' })}>打开系统设置</button> : null}<button className="bigeye-btn bigeye-primary" onClick={() => run('again')}>再试一次</button></span></div>
                : hidden ? <div className="bigeye-msg"><span className="bigeye-msg-ic"><Icon.mini /></span><b>{w.source.title}最小化了，看不到</b>
                  {needAx ? <><small>要接着盯，先在系统设置里给 DSH 打开「辅助功能」</small><span className="bigeye-rowx"><button className="bigeye-btn bigeye-primary" onClick={() => p.act('privacy', { kind: 'hands' })}>打开系统设置</button><button className="bigeye-btn" disabled={!!busy} onClick={keep}>再试一次</button></span></>
                    : <><small>可以把它收到屏幕边上，不挡你，照样看得到</small><button className="bigeye-btn bigeye-primary" disabled={!!busy} onClick={keep}>{busy === 'window' ? <i className="bigeye-spin" /> : null}接着盯</button></>}</div>
                  : <>
                    <img className={w.state === 'retrying' || paused ? 'bigeye-dimmed' : ''} key={w.id} src={`/bigeye/live?id=${w.id}`} alt="" onLoad={e => shape(e.currentTarget)} />
                    {w.state === 'opening' && <div className="bigeye-chip bigeye-chip-c"><i className="bigeye-spin" />正在接画面</div>}
                    {w.state === 'retrying' && <div className="bigeye-chip bigeye-chip-c"><i className="bigeye-spin" />{w.error || '画面断了'}，正在重连</div>}
                    {paused && <div className="bigeye-msg"><b>暂停着</b><small>画面还在，不看也不录</small><button className="bigeye-btn bigeye-primary" disabled={!!busy} onClick={() => run('resume')}><Icon.play size={14} />接着盯</button></div>}
                  </>}
        {!clip && at === undefined && w.state === 'running' && s.mac && <Aims s={s} points={points} w={wsize.w} h={wsize.h} aspect={aspect} now={now} />}
        {!clip && at === undefined && going && w.window === 'tucked' && <span className="bigeye-chip bigeye-chip-tl bigeye-soft" data-tip="窗口最小化了，所以收在屏幕边上露一条缝。结束后放回原处"><Icon.tuck />收在屏幕边上，照样看得到</span>}
        {pl.mending && <div className="bigeye-chip bigeye-chip-c"><i className="bigeye-spin" />正在准备，马上就能跳到那里</div>}
      </div>
      {L.mode === 'side' && <Finds mode="side" title={listName} n={mine.length || logged.length} tools={listTools} listRef={list} under={s.mac ? <Actions s={s} points={points} act={p.act} /> : null}>{items}</Finds>}
    </div>
    {L.mode === 'shelf' && <Finds mode="shelf" title={listName} n={mine.length || logged.length} tools={listTools} listRef={list}>{items}</Finds>}
    {acts && <Pop anchor={actsBtn} close={() => setActs(false)} width={340} className="bigeye-acts-pop" label="动作"><Actions s={s} points={points} act={p.act} /></Pop>}
    {blank ? (ended ? <div className="bigeye-first"><h2>盯完了</h2><p>这一场没有写要盯的事。</p></div> : <FirstPoint act={p.act} of="watch" />)
      : <Dock from={from} to={to} now={ended ? undefined : now} unit={1000} lanes={lanes} laneH={L.laneH} stripH={L.stripH} gutter={L.gutter} join={join} frames={frames} bands={bands} quiet={quiet}
        ctl={<div className={`bigeye-ctl ${clip ? 'bigeye-seg-on' : ''}`} style={clip ? { '--bigeye-c': colorOf(points.findIndex(x => x.id === clip.pointIds[0])) } as CSSProperties : undefined}>
          {clip ? <>
            <button className="bigeye-play" onClick={pl.toggle} aria-label={pl.playing ? '暂停' : '播放'} data-tip={pl.playing ? '暂停（空格）' : '播放这一段（空格）'} data-tip-at="above">{pl.playing ? <Icon.pause /> : <Icon.play />}</button>
            <span className="bigeye-time">{clock(Math.min(pl.at, clipLen))}<em> / {clock(clipLen)}</em></span>
          </> : at !== undefined ? <span className="bigeye-state"><i className="bigeye-dot" /><b>{ended ? '回看' : '回看'}</b><span className="bigeye-num">{hms(at)}</span></span>
            : paused ? <span className="bigeye-state"><i className="bigeye-dot bigeye-held" /><b>暂停着</b></span>
              : rec ? <RecState c={rec} now={now} happening={rec.pointIds.some(id => w.happening.includes(id))} post={s.settings.post} />
                : <span className="bigeye-state"><i className={`bigeye-dot ${w.state === 'running' ? 'bigeye-live' : ''}`} /><b>现在</b><span className="bigeye-num">{hms(now)}</span></span>}
          {saved.length > 0 && <span className="bigeye-pair">
            <button className="bigeye-ghost" onClick={() => step(-1)} disabled={!canStep(-1)} data-tip="上一段录像（↑）" data-tip-at="above" aria-label="上一段录像"><Icon.prev /></button>
            <button className="bigeye-ghost" onClick={() => step(1)} disabled={!canStep(1)} data-tip="下一段录像（↓）" data-tip-at="above" aria-label="下一段录像"><Icon.next /></button>
          </span>}
          {clip && <span className="bigeye-seg-name"><i /><b>第 {saved.indexOf(clip) + 1} 段</b><span>{clip.names.join('、')}</span><em>{hms(clip.at)}</em></span>}
          <span className="bigeye-grow" />
          {clip && <button className="bigeye-btn bigeye-small" onClick={() => p.act('clip/reveal', { id: clip.id })}><Icon.folder size={14} />{wide ? '在文件夹里看' : '文件夹'}</button>}
          {(clip || (back !== undefined)) && <button className="bigeye-btn bigeye-small bigeye-out" onClick={toNow} data-tip="Esc" data-tip-at="above">{ended ? <Icon.whole size={14} /> : <i className="bigeye-dot bigeye-live" />}{nowLabel}</button>}
          {!clip && back === undefined && !ended && age > recent && <div className="bigeye-seg bigeye-range"><button className={!whole ? 'bigeye-on' : ''} onClick={() => setWhole(false)}>最近 {recent / 60_000} 分钟</button><button className={whole ? 'bigeye-on' : ''} onClick={() => setWhole(true)}>整场</button></div>}
        </div>}
        stripLabel={frames ? '画面' : w.acted ? '替你做的' : '录下的'}
        head={(l, i) => { const pt = points[i]!, hot = going && w.happening.includes(pt.id); return <PointHead pt={pt} i={i} color={l.color} act={p.act} of="watch" locked={ended} stat={hot ? '看到了' : ''} hot={hot} acts={(s.actions ?? []).filter(a => a.on && a.pointId === pt.id).map(a => a.does).join('；')} /> }}
        foot={ended ? <div className="bigeye-add bigeye-full-up">想换一件事盯：点右上角「再盯一次」，再改</div> : <AddPoint n={points.length} act={p.act} of="watch" />}
        focus={clip ? [clip.from, clip.to] : undefined}
        at={clip ? clip.from + pl.at * 1000 : at} playing={clip ? pl.playing : false} seek={canSeek ? seek : undefined}
        label={t => hms(t)} ruler={(t, st) => st >= 60 ? hm(t) : hms(t)} />}
  </div>
}

/** Where the quick eye is staring, drawn on the picture itself (inside its letterboxing). */
function Aims(p: { s: State; points: { id: string }[]; w: number; h: number; aspect: number; now: number }) {
  const looking = Object.entries(p.s.looking ?? {})
  if (!looking.length || !p.w || !p.h) return null
  const pw = Math.min(p.w, p.h * p.aspect), ph = pw / p.aspect, x0 = (p.w - pw) / 2, y0 = (p.h - ph) / 2
  return <>{looking.map(([id, b]) => {
    const a = p.s.actions?.find(x => x.id === id), pi = p.points.findIndex(x => x.id === a?.pointId)
    const fresh = a?.last && p.now - a.last.at < 2500
    return <div key={id} className={`bigeye-aim ${fresh ? (a!.last!.ok ? 'bigeye-fired' : 'bigeye-missed') : ''}`} style={{ left: x0 + (b[0] / 1000) * pw, top: y0 + (b[1] / 1000) * ph, width: Math.max(14, ((b[2] - b[0]) / 1000) * pw), height: Math.max(14, ((b[3] - b[1]) / 1000) * ph), '--bigeye-c': pi >= 0 ? colorOf(pi) : '#ff8a1f' } as CSSProperties}>
      <i /><i /><i /><i />
      <b>{fresh ? (a!.last!.ok ? '做了' : '没做成') : a?.target || a?.name || ''}</b>
    </div>
  })}</>
}

/** What it does when it sees something. Made in DSH's chat; here they are shown, switched and tried. */
function Actions(p: { s: State; points: { id: string }[]; act: Act }) {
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
  if (!list.length) return <p className="bigeye-actn-none"><Icon.hand /><span>想让它替你动手，在 DSH 里说：<br />当……的时候，帮我点一下</span></p>
  return <section className="bigeye-actns">
    <h2>动作<small>{list.length}</small><span className="bigeye-grow" /><span className="bigeye-hands" data-tip="动作要用鼠标键盘，只有你能打开">允许动鼠标键盘<Switch on={hands.on} set={hands.set} label="允许操作鼠标键盘" /></span></h2>
    {hands.need ? <div className="bigeye-need">要先在系统设置的「辅助功能」里允许 DSH<button className="bigeye-link" onClick={hands.open}>打开系统设置</button></div>
      : !hands.on && list.some(a => a.on) && <div className="bigeye-need">还没允许，动作不会做<button className="bigeye-link" onClick={() => hands.set(true)}>允许</button></div>}
    <div className="bigeye-actn-list">
      {list.map(a => { const pi = p.points.findIndex(x => x.id === a.pointId), t = tried?.id === a.id ? tried : undefined; return <div key={a.id} className={`bigeye-actn ${a.on ? '' : 'bigeye-off'}`} style={{ '--bigeye-c': pi >= 0 ? colorOf(pi) : '#ff8a1f' } as CSSProperties}>
        <div className="bigeye-actn-top"><b data-tip={a.name}>{a.name}</b>{a.kept && <em data-tip="做成过，已经记住怎么做">记住了</em>}<Switch on={a.on} set={on => void p.act('action', { op: 'set', id: a.id, on })} label={a.name} /></div>
        <p className="bigeye-actn-does" data-tip={`当${a.when}：${a.does}`}><span>当{a.when}</span>{a.does}</p>
        <div className="bigeye-actn-foot">
          <span className={t ? (t.ok ? 'bigeye-good' : 'bigeye-bad') : a.last && !a.last.ok ? 'bigeye-bad' : ''}>{t ? (t.ok ? '试了一次，成了' : `没做成：${t.why ?? '不知道为什么'}`) : <>{a.runs ? `做了 ${a.runs} 次` : '还没做过'}{a.last && !a.last.ok ? ` · 上次没成：${a.last.why ?? ''}` : ''}</>}</span>
          <button className="bigeye-link" disabled={!!busy} onClick={() => attempt(a)} data-tip="现在就做一次看看">{busy === a.id ? <i className="bigeye-spin" /> : null}试一次</button>
          <button className="bigeye-ghost" onClick={() => p.act('action', { op: 'remove', id: a.id })} data-tip="去掉这个动作" aria-label="去掉这个动作"><Icon.x /></button>
        </div>
      </div> })}
    </div>
  </section>
}

/** What is being recorded: how long by now, and how much is still to come. */
function RecState(p: { c: Clip; now: number; happening: boolean; post: number }) {
  const { c, now } = p, left = Math.max(0, c.to - now)
  return <span className="bigeye-state bigeye-rec-state"><i className="bigeye-dot bigeye-rec" /><b>正在录</b><span className="bigeye-num">{clock((now - c.from) / 1000)}</span><em>{p.happening ? `还在发生，结束后再录 ${span(p.post)}` : `再录 ${span(Math.ceil(left / 1000))} 就存`}</em></span>
}

function PushInfo(p: { url?: string; k: string }) {
  const [copied, setCopied] = useState('')
  const row = (name: string, v: string) => <div className="bigeye-kv"><span>{name}</span><code>{v}</code><button onClick={() => { void navigator.clipboard?.writeText(v); setCopied(name); setTimeout(() => setCopied(''), 1500) }} aria-label={`复制${name}`} data-tip={copied === name ? '复制了' : '复制'}>{copied === name ? <Icon.check /> : <Icon.copy />}</button></div>
  return <div className="bigeye-msg bigeye-push"><span className="bigeye-msg-ic bigeye-wave"><Icon.push size={26} /></span><b>等 OBS 把画面推过来</b><small>在 OBS 的「设置 → 直播」里选「自定义」，填上这两行，再点「开始直播」</small>{row('服务器', p.url ?? '')}{row('推流码', p.k)}</div>
}
