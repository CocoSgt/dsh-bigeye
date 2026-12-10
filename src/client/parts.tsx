/** Pieces every page shares: the top bar, settings, and a thing looked for at the head of its lane. */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { type Act, IDEAS, inUnit, LEVELS, type Level, LONGEST, MOST, parseSpan, type Point, SOUNDS, span, type State, STEPS, thenOf, unitOf } from './api.ts'
import { Icon } from './icons.tsx'
import { Pop } from './pop.tsx'

export function useSize<T extends HTMLElement>(): [RefObject<T>, { w: number; h: number }] {
  const ref = useRef<T>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const el = ref.current!
    const read = () => setSize(o => o.w === el.clientWidth && o.h === el.clientHeight ? o : { w: el.clientWidth, h: el.clientHeight })
    const ro = new ResizeObserver(read)
    ro.observe(el); read()
    return () => ro.disconnect()
  }, [])
  return [ref, size]
}

/** The top of a working page. Going back only leaves the page: nothing is stopped by it. */
export function Bar(p: { title: ReactNode; status: ReactNode; home(): void; backTip: string; children: ReactNode }) {
  return <header className="bigeye-bar">
    <button className="bigeye-back" onClick={p.home} aria-label="返回" data-tip={p.backTip}><Icon.back /></button>
    <div className="bigeye-bar-name"><b>{p.title}</b><span>{p.status}</span></div>
    <div className="bigeye-bar-right">{p.children}</div>
  </header>
}

export function Switch(p: { on: boolean; set(v: boolean): void; label: string }) {
  return <button className={`bigeye-switch ${p.on ? 'bigeye-on' : ''}`} role="switch" aria-checked={p.on} aria-label={p.label} onClick={() => p.set(!p.on)}><i /></button>
}

/** A length of time: − and +, or click it and write (45, 1分30秒, 1:30). */
export function Stepper(p: { v: number; set(v: number): void; label: string }) {
  const [text, setText] = useState<string>()
  const [bad, setBad] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { if (text !== undefined) input.current?.select() }, [text === undefined])
  const commit = () => {
    if (text === undefined) return
    const u = unitOf(p.v), v = parseSpan(text, u)
    if (v === undefined) { setBad(n => n + 1); return }
    const n = Math.min(LONGEST, Math.max(0, v))
    if (n !== p.v) p.set(n)
    setText(undefined)
  }
  const step = (d: 1 | -1) => { const n = d > 0 ? STEPS.find(x => x > p.v) : [...STEPS].reverse().find(x => x < p.v); if (n !== undefined) p.set(n) }
  return <span className="bigeye-stepper">
    <button onClick={() => step(-1)} disabled={p.v <= 0} aria-label={`${p.label}，短一点`}>−</button>
    {text === undefined
      ? <button className="bigeye-stepper-v" onClick={() => setText(inUnit(p.v, unitOf(p.v)))} data-tip="点一下，直接写多久">{span(p.v)}</button>
      : <input ref={input} key={bad} className={bad ? 'bigeye-shake' : ''} value={text} spellCheck={false} aria-label={p.label} onChange={e => setText(e.target.value)} onBlur={() => { if (parseSpan(text, unitOf(p.v)) === undefined) setText(undefined); else commit() }}
        onKeyDown={e => { if (e.nativeEvent.isComposing) return; if (e.key === 'Enter') { e.preventDefault(); commit() } else if (e.key === 'Escape') { e.stopPropagation(); setText(undefined) } }} />}
    <button onClick={() => step(1)} disabled={p.v >= LONGEST} aria-label={`${p.label}，长一点`}>+</button>
  </span>
}

/** Letting BigEye use the mouse and keyboard: only the person turns it on, and the system has to allow it too. */
export function useHands(s: State, act: Act) {
  const [need, setNeed] = useState(false)
  const set = async (on: boolean) => {
    if (!on) { setNeed(false); void act('settings', { hands: false }); return }
    const r = await act<{ ok?: boolean; allowed?: boolean }>('hand')
    if (!r) return
    if (r.allowed === false) { setNeed(true); return }
    setNeed(false); void act('settings', { hands: true })
  }
  return { on: !!s.settings.hands, need, set, open: () => void act('privacy', { kind: 'hands' }) }
}

function Sites(p: { s: State; act: Act }) {
  const [text, setText] = useState('')
  const list = p.s.settings.codeSites ?? []
  const add = () => { const t = text.trim(); if (t) void p.act('settings', { codeSites: [...list, t] }); setText('') }
  return <div className="bigeye-sites">
    {list.map(x => <span key={x}>{x}<button onClick={() => p.act('settings', { codeSites: list.filter(y => y !== x) })} aria-label={`去掉 ${x}`}><Icon.x size={11} /></button></span>)}
    <form onSubmit={e => { e.preventDefault(); add() }}><input value={text} onChange={e => setText(e.target.value)} onBlur={add} placeholder={list.length ? '再加一个网站' : '加一个网站，比如 icbc.com.cn'} spellCheck={false} aria-label="加一个网站" /></form>
  </div>
}

export function Gear(p: { s: State; act: Act }) {
  const [open, setOpen] = useState(false)
  const [dir, setDir] = useState(p.s.settings.saveDir)
  const btn = useRef<HTMLButtonElement>(null)
  const hands = useHands(p.s, p.act), codes = p.s.settings.codes ?? 'off'
  const { pre, post } = p.s.settings
  const [more, setMore] = useState(false)
  return <>
    <button ref={btn} className={`bigeye-ghost ${open ? 'bigeye-on' : ''}`} onClick={() => { setDir(p.s.settings.saveDir); setMore(false); setOpen(!open) }} aria-label="设置" data-tip={open ? undefined : '设置'}><Icon.gear /></button>
    {open && <Pop anchor={btn} close={() => setOpen(false)} align="end" width={336} className="bigeye-gear-pop" label="设置">
      <div className="bigeye-line"><span>看到时通知我</span><Switch on={p.s.settings.notify} set={v => void p.act('settings', { notify: v })} label="看到时通知我" /></div>
      <div className="bigeye-line"><span>发生之前的也录下</span><Stepper v={pre} set={v => void p.act('settings', { pre: v })} label="发生之前留多久" /></div>
      <div className="bigeye-line"><span>结束之后再录</span><Stepper v={post} set={v => void p.act('settings', { post: v })} label="结束之后再录多久" /></div>
      <h3>录像存到</h3>
      <div className="bigeye-path"><input value={dir} onChange={e => setDir(e.target.value)} onBlur={() => { if (dir.trim() && dir !== p.s.settings.saveDir) void p.act('settings', { saveDir: dir }) }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} spellCheck={false} aria-label="录像存到" />
        <button className="bigeye-ghost" onClick={() => p.act('reveal')} data-tip="打开文件夹" aria-label="打开文件夹"><Icon.folder /></button></div>
      <button className={`bigeye-more ${more ? 'bigeye-on' : ''}`} onClick={() => setMore(!more)} aria-expanded={more}>更多<Icon.down /></button>
      {more && <div className="bigeye-more-body">
        {p.s.mac && <>
          <div className="bigeye-line"><span data-tip="在 DSH 里说“当……的时候，帮我点一下”，它就会替你动手。要先在这里允许">允许操作鼠标键盘</span><Switch on={hands.on} set={hands.set} label="允许操作鼠标键盘" /></div>
          {hands.need && <div className="bigeye-need">要先在系统设置的「辅助功能」里允许 DSH<button className="bigeye-link" onClick={hands.open}>打开系统设置</button></div>}
          <div className="bigeye-line"><span>短信验证码</span><div className="bigeye-seg">{([['off', '不管'], ['copy', '复制好'], ['fill', '自动填']] as const).map(([k, n]) => <button key={k} className={codes === k ? 'bigeye-on' : ''} onClick={() => p.act('settings', { codes: k })}>{n}</button>)}</div></div>
          {codes === 'fill' && <><Sites s={p.s} act={p.act} /><p className="bigeye-hint">只在你点中输入框、而且网站在名单里时才填</p></>}
        </>}
        <p className="bigeye-foot"><span data-tip="抓不到网页视频时，更新一下试试。模型不会重下">运行环境{p.s.setup.newer ? ' · 有新的' : ''}</span><button onClick={() => { setOpen(false); void p.act('setup/update', {}) }}>更新</button></p>
        <p className="bigeye-foot"><span>画面只在这台电脑上看，不上传</span></p>
      </div>}
    </Pop>}
  </>
}

// ── A thing looked for: the head of its lane ──

export type Of = 'watch' | 'scan'

export function PointHead(p: { pt: Point; i: number; color: string; act: Act; of: Of; stat?: ReactNode; hot?: boolean; acts?: string; locked?: boolean }) {
  const { pt } = p, live = p.of === 'watch'
  const [open, setOpen] = useState(false)
  const row = useRef<HTMLDivElement>(null)
  const th = thenOf(pt), set = (body: object) => void p.act('points', { of: p.of, op: 'set', id: pt.id, ...body })
  const [text, setText] = useState(pt.text)
  useEffect(() => { setText(pt.text) }, [pt.text, open])
  // Another wording makes another thing of it on the host: said once only.
  const sent = useRef('')
  const rename = () => { const t = text.trim(); if (t && t !== pt.text) { if (sent.current !== t) { sent.current = t; set({ text: t }) } setOpen(false) } else setText(pt.text) }
  const loud = live && (th.sound || th.say)
  return <div ref={row} className={`bigeye-th ${pt.on ? '' : 'bigeye-off'} ${open ? 'bigeye-open' : ''} ${p.hot ? 'bigeye-hot' : ''}`} style={{ '--bigeye-c': p.color } as CSSProperties}>
    <button className="bigeye-th-main" onClick={() => setOpen(!open)} aria-label={`${pt.text}，点开改`} aria-expanded={open} data-tip={open ? undefined : pt.text} data-tip-at="above">
      <i className="bigeye-th-sq" /><span className="bigeye-th-text">{pt.text}</span>
    </button>
    {(loud || (live && p.acts)) && <span className="bigeye-th-marks">{loud && <Icon.bell />}{live && p.acts ? <Icon.hand size={14} /> : null}</span>}
    {p.stat ? <span className="bigeye-th-stat">{p.stat}</span> : null}
    <button className="bigeye-th-more" onClick={() => setOpen(!open)} aria-label="改这件事" tabIndex={-1}><Icon.more /></button>
    {open && <Pop anchor={row} close={() => { rename(); setOpen(false) }} side="above" width={320} className="bigeye-pt-pop" label="改这件事">
      <textarea className="bigeye-pt-text" value={text} rows={2} maxLength={80} spellCheck={false} aria-label={live ? '要盯的事' : '要找的事'} disabled={p.locked} onChange={e => setText(e.target.value.replace(/\n/g, ''))} onBlur={rename}
        onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.blur() } }} />
      <h3>多灵敏</h3>
      <div className="bigeye-seg bigeye-full">{(Object.keys(LEVELS) as Level[]).map(l => <button key={l} className={pt.level === l ? 'bigeye-on' : ''} onClick={() => set({ level: l })}>{LEVELS[l].name}</button>)}</div>
      <p className="bigeye-hint">{LEVELS[pt.level].tip}</p>
      {live && <>
        <h3>看到时</h3>
        <div className="bigeye-line"><span>录下来</span><Switch on={th.record} set={v => set({ then: { record: v } })} label="录下来" /></div>
        <div className="bigeye-line"><span>响一下</span>
          <div className="bigeye-seg">{SOUNDS.map(x => <button key={x.id} className={th.sound === x.id ? 'bigeye-on' : ''} onClick={() => { set({ then: { sound: x.id } }); if (x.id) void p.act('sound', { sound: x.id }) }}>{x.name}</button>)}</div>
        </div>
        <div className="bigeye-line"><span>念出来</span><Switch on={th.say} set={v => set({ then: { say: v } })} label="念出来" /></div>
        {p.acts ? <p className="bigeye-hint">还会：{p.acts}</p> : null}
      </>}
      <div className="bigeye-pt-foot">
        <button className="bigeye-btn bigeye-small" onClick={() => set({ on: !pt.on })}>{pt.on ? (live ? '先不盯这件' : '先不找这件') : (live ? '接着盯这件' : '接着找这件')}</button>
        <span className="bigeye-grow" />
        <button className="bigeye-btn bigeye-small bigeye-danger" onClick={() => { setOpen(false); void p.act('points', { of: p.of, op: 'remove', id: pt.id }) }}><Icon.trash size={14} />去掉</button>
      </div>
    </Pop>}
  </div>
}

/** One more thing to look for, under the lanes and in line with them. */
export function AddPoint(p: { n: number; act: Act; of: Of }) {
  const [text, setText] = useState('')
  const add = () => { if (text.trim()) void p.act('points', { of: p.of, op: 'add', text: text.trim() }); setText('') }
  if (p.n >= MOST) return <div className="bigeye-add bigeye-full-up">最多同时{p.of === 'watch' ? '盯' : '找'} {MOST} 件</div>
  return <form className="bigeye-add" onSubmit={e => { e.preventDefault(); add() }}>
    <Icon.plus size={14} />
    <input value={text} onChange={e => setText(e.target.value)} placeholder={p.of === 'watch' ? '再盯一件' : '再找一件'} maxLength={80} aria-label="再加一件" />
    {text.trim() ? <button className="bigeye-add-go" aria-label="加上"><Icon.go size={14} /></button> : null}
  </form>
}

/** A new picture has nothing to look for yet: this asks for the first. */
export function FirstPoint(p: { act: Act; of: Of; note?: ReactNode }) {
  const [text, setText] = useState('')
  const live = p.of === 'watch'
  const add = (t: string) => { if (t.trim()) void p.act('points', { of: p.of, op: 'add', text: t.trim() }); setText('') }
  return <form className="bigeye-first" onSubmit={e => { e.preventDefault(); add(text) }}>
    <h2>{live ? '要盯什么？' : '要找什么？'}</h2>
    <p>{p.note ?? (live ? '写一句。一发生就录下来，发生前的一小段也在里面。' : '写一句。不用播放，有这件事的那几段自己出来。')}</p>
    <div className="bigeye-first-field">
      <input value={text} onChange={e => setText(e.target.value)} placeholder="比如：有人走到门口" maxLength={80} aria-label={live ? '要盯的事' : '要找的事'} autoFocus />
      <button className="bigeye-btn bigeye-primary" disabled={!text.trim()}>{live ? '开始盯' : '开始找'}</button>
    </div>
    <div className="bigeye-ideas"><span>或者试试</span>{IDEAS.map(t => <button type="button" key={t} onClick={() => add(t)}>{t}</button>)}</div>
  </form>
}
