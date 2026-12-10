/** Pieces every page shares: the top bar, lengths, settings, and the head of a point's lane. */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { type Act, colorOf, inUnit, LEVELS, type Level, LONGEST, parseSpan, type Point, PRESETS, SOUNDS, span, type State, STEPS, thenOf, type Unit, unitOf, UNITS } from './api.ts'
import { Icon } from './icons.tsx'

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

/** Closes on a click elsewhere, or Escape. */
export function useAway(open: boolean, box: RefObject<HTMLElement | null>, close: () => void): void {
  const fn = useRef(close)
  fn.current = close
  useEffect(() => {
    if (!open) return
    const out = (e: MouseEvent) => { if (box.current && !e.composedPath().includes(box.current)) fn.current() }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); fn.current() } }
    document.addEventListener('mousedown', out)
    document.addEventListener('keydown', key, true)
    return () => { document.removeEventListener('mousedown', out); document.removeEventListener('keydown', key, true) }
  }, [open, box])
}

export function Bar(p: { title: ReactNode; status: ReactNode; home(): void; children: ReactNode }) {
  return <header className="vg-bar">
    <button className="vg-ghost" onClick={p.home} aria-label="返回" data-tip="返回" data-tip-at="right"><Icon.back /></button>
    <div className="vg-bar-name"><b>{p.title}</b><span>{p.status}</span></div>
    <div className="vg-bar-right">{p.children}</div>
  </header>
}

export function Switch(p: { on: boolean; set(v: boolean): void; label: string }) {
  return <button className={`vg-switch ${p.on ? 'vg-on' : ''}`} role="switch" aria-checked={p.on} aria-label={p.label} onClick={() => p.set(!p.on)}><i /></button>
}

// ── How much to keep before and after ──

function Len(p: { label: string; title: string; v: number; set(v: number): void; bare: boolean }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [unit, setUnit] = useState<Unit>('s')
  const [typed, setTyped] = useState(false)
  const [shake, setShake] = useState(0)
  const box = useRef<HTMLSpanElement>(null), input = useRef<HTMLInputElement>(null)
  const show = (v: number) => { const u = unitOf(v); setUnit(u); setText(inUnit(v, u)); setTyped(false) }
  const begin = () => { show(p.v); setOpen(true) }
  useEffect(() => { if (open) { input.current?.focus(); input.current?.select() } }, [open])
  const parsed = parseSpan(text, unit)
  const commit = (v = parsed) => {
    if (v === undefined) { setShake(n => n + 1); input.current?.focus(); return }
    const n = Math.min(LONGEST, Math.max(0, v))
    if (n !== p.v) p.set(n)
    setOpen(false)
  }
  useAway(open, box, () => parsed === undefined || !typed ? setOpen(false) : commit())
  const step = (d: 1 | -1, from = p.v) => d > 0 ? STEPS.find(x => x > from) : [...STEPS].reverse().find(x => x < from)
  const nudge = (d: 1 | -1) => { const n = step(d, open ? parsed ?? p.v : p.v); if (n === undefined) return; p.set(n); if (open) { show(n); requestAnimationFrame(() => input.current?.select()) } }
  const bare = /^\s*\d*\.?\d+\s*$/.test(text)
  return <span className={`vg-len ${open ? 'vg-open' : ''}`} ref={box}>
    <em data-tip={open ? undefined : p.title}>{p.label}</em>
    {!p.bare && <button className="vg-len-b" onClick={() => nudge(-1)} disabled={p.v <= 0} aria-label={`${p.label}短一点`}>−</button>}
    {open
      ? <span className="vg-len-in" key={shake} data-shake={shake ? '' : undefined}>
        <input ref={input} value={text} spellCheck={false} aria-label={p.title}
          onChange={e => { setText(e.target.value); setTyped(true) }}
          onKeyDown={e => { if (e.nativeEvent.isComposing) return; if (e.key === 'Enter') { e.preventDefault(); commit() } else if (e.key === 'ArrowUp') { e.preventDefault(); nudge(1) } else if (e.key === 'ArrowDown') { e.preventDefault(); nudge(-1) } }} />
        {bare && <u>{UNITS[unit].name}</u>}
      </span>
      : <button className="vg-len-v" onClick={begin} data-tip="点一下，直接写多久">{span(p.v)}</button>}
    {!p.bare && <button className="vg-len-b" onClick={() => nudge(1)} disabled={p.v >= LONGEST} aria-label={`${p.label}长一点`}>+</button>}
    {open && <div className="vg-pop vg-len-pop" onMouseDown={e => { if (e.target !== input.current) e.preventDefault() }}>
      <div className="vg-len-top"><b>{p.title}</b><span className={parsed === undefined ? 'vg-bad' : ''}>{parsed === undefined ? '没看懂，换个写法' : parsed > LONGEST ? '最长 1 小时' : span(parsed)}</span></div>
      <div className="vg-len-row">
        <button className="vg-len-b" onClick={() => nudge(-1)} aria-label="短一点">−</button>
        <div className="vg-seg">{(Object.keys(UNITS) as Unit[]).map(u => <button key={u} className={unit === u && bare ? 'vg-on' : ''} onClick={() => {
          // Typed a number: it is in this unit. Not typed: the same length, shown in this unit.
          if (typed && bare) setUnit(u)
          else if (parsed !== undefined) { setUnit(u); setText(inUnit(Math.min(LONGEST, parsed), u)) }
          else { setUnit(u); setText('') }
          input.current?.focus()
        }}>{UNITS[u].name}</button>)}</div>
        <button className="vg-len-b" onClick={() => nudge(1)} aria-label="长一点">+</button>
      </div>
      <div className="vg-chips">{PRESETS.map(v => <button key={v} className={v === p.v ? 'vg-on' : ''} onClick={() => commit(v)}>{span(v)}</button>)}</div>
      <p className="vg-hint">也可以写 90、1分30秒、1:30、0.5小时</p>
    </div>}
  </span>
}

export function Around(p: { s: State; act: Act; live: boolean; bare: boolean }) {
  const { pre, post } = p.s.settings
  return <div className="vg-around">
    <Len label="前" title={p.live ? '发生之前，留多久' : '导出时，往前多留多久'} v={pre} set={v => void p.act('settings', { pre: v })} bare={p.bare} />
    <i />
    <Len label="后" title={p.live ? '结束之后，再录多久' : '导出时，往后多留多久'} v={post} set={v => void p.act('settings', { post: v })} bare={p.bare} />
  </div>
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
  return <div className="vg-sites">
    {list.map(x => <span key={x}>{x}<button onClick={() => p.act('settings', { codeSites: list.filter(y => y !== x) })} aria-label={`去掉 ${x}`}><Icon.x size={11} /></button></span>)}
    <form onSubmit={e => { e.preventDefault(); add() }}><input value={text} onChange={e => setText(e.target.value)} onBlur={add} placeholder={list.length ? '再加一个网站' : '加一个网站，比如 icbc.com.cn'} spellCheck={false} aria-label="加一个网站" /></form>
  </div>
}

export function Gear(p: { s: State; act: Act }) {
  const [open, setOpen] = useState(false)
  const [dir, setDir] = useState(p.s.settings.saveDir)
  const box = useRef<HTMLDivElement>(null)
  useAway(open, box, () => setOpen(false))
  const saved = p.s.clips.filter(c => c.state === 'saved').length
  const hands = useHands(p.s, p.act), codes = p.s.settings.codes ?? 'off'
  return <div className="vg-gear" ref={box}>
    <button className={`vg-ghost ${open ? 'vg-on' : ''}`} onClick={() => { setDir(p.s.settings.saveDir); setOpen(!open) }} aria-label="设置" data-tip={open ? undefined : '设置'} data-tip-at="left"><Icon.gear /></button>
    {open && <div className="vg-pop vg-gear-pop">
      <label className="vg-pop-line"><span>看到时通知我</span><Switch on={p.s.settings.notify} set={v => void p.act('settings', { notify: v })} label="看到时通知我" /></label>
      <div className="vg-pop-line vg-col"><span>录像存到{saved ? <small>已有 {saved} 段</small> : null}</span>
        <div className="vg-path"><input value={dir} onChange={e => setDir(e.target.value)} onBlur={() => { if (dir.trim() && dir !== p.s.settings.saveDir) void p.act('settings', { saveDir: dir }) }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} spellCheck={false} aria-label="录像存到" />
          <button className="vg-ghost" onClick={() => p.act('reveal')} data-tip="打开文件夹" data-tip-at="left" aria-label="打开文件夹"><Icon.folder /></button></div>
      </div>
      {p.s.mac && <>
        <label className="vg-pop-line"><span>允许操作鼠标键盘<small>动作要用</small></span><Switch on={hands.on} set={hands.set} label="允许操作鼠标键盘" /></label>
        {hands.need && <div className="vg-pop-need">要先在系统设置的「辅助功能」里允许 DSH<button className="vg-link" onClick={hands.open}>打开系统设置</button></div>}
        <div className="vg-pop-line"><span>短信验证码</span><div className="vg-seg">{([['off', '关'], ['copy', '复制好'], ['fill', '自动填']] as const).map(([k, n]) => <button key={k} className={codes === k ? 'vg-on' : ''} onClick={() => p.act('settings', { codes: k })}>{n}</button>)}</div></div>
        {codes === 'fill' && <><Sites s={p.s} act={p.act} /><p className="vg-hint">自动填只在你点中输入框、而且网站在名单里时进行</p></>}
      </>}
      <p className="vg-hint vg-pop-end">画面只在这台电脑上看，不上传</p>
    </div>}
  </div>
}

// ── A point: the head of its lane ──

export function PointHead(p: { pt: Point; i: number; act: Act; live: boolean; stat: ReactNode; hot?: boolean; meter?: number; acts?: string }) {
  const { pt } = p
  const [menu, setMenu] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useAway(menu, box, () => setMenu(false))
  const th = thenOf(pt), set = (body: object) => void p.act('points', { op: 'set', id: pt.id, ...body })
  const sound = SOUNDS.find(x => x.id === th.sound)
  return <div ref={box} className={`vg-th ${pt.on ? '' : 'vg-off'} ${menu ? 'vg-open' : ''} ${p.hot ? 'vg-hot' : ''}`} style={{ '--c': colorOf(p.i) } as CSSProperties}>
    <button className="vg-th-sw" onClick={() => set({ on: !pt.on })} data-tip={pt.on ? '先不盯这件' : '接着盯'} data-tip-at="right" aria-label={pt.on ? '先不盯这件' : '接着盯'} />
    <input className="vg-th-text" defaultValue={pt.text} spellCheck={false} aria-label="要盯的事" title={pt.text}
      onBlur={e => { const t = e.target.value.trim(); if (!t) e.target.value = pt.text; else if (t !== pt.text) set({ text: t }); e.target.scrollLeft = 0 }}
      onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur() }} />
    <span className="vg-th-marks">
      {pt.level !== 'normal' && <i className="vg-th-lv" data-tip={LEVELS[pt.level].tip}>{LEVELS[pt.level].name}</i>}
      {p.live && th.sound && <i data-tip={`看到时响一下：${sound?.name}`}><Icon.bell /></i>}
      {p.live && th.say && <i data-tip="看到时念出来"><Icon.say /></i>}
      {p.live && !th.record && <i data-tip="不录像"><Icon.norec /></i>}
      {p.live && p.acts ? <i data-tip={`看到时：${p.acts}`}><Icon.hand /></i> : null}
    </span>
    <span className="vg-th-stat">{p.stat}</span>
    <span className="vg-th-tools">
      <button className="vg-ghost" onClick={() => setMenu(!menu)} data-tip={menu ? undefined : p.live ? '多灵敏、看到时做什么' : '多灵敏'} aria-label="这件事的设置"><Icon.more /></button>
      <button className="vg-ghost" onClick={() => p.act('points', { op: 'remove', id: pt.id })} data-tip="去掉" aria-label="去掉"><Icon.x /></button>
    </span>
    {p.meter !== undefined && <span className="vg-th-meter"><i style={{ height: `${Math.round(p.meter * 100)}%` }} /><em style={{ bottom: `${LEVELS[pt.level].at * 100}%` }} /></span>}
    {menu && <div className="vg-pop vg-pt-pop">
      <h3>多灵敏</h3>
      <div className="vg-seg vg-full">{(Object.keys(LEVELS) as Level[]).map(l => <button key={l} className={pt.level === l ? 'vg-on' : ''} onClick={() => set({ level: l })}>{LEVELS[l].name}</button>)}</div>
      <p className="vg-hint">{LEVELS[pt.level].tip}</p>
      {p.live && <>
        <h3>看到时</h3>
        <label className="vg-pop-line"><span><Icon.norec size={15} />录下来</span><Switch on={th.record} set={v => set({ then: { record: v } })} label="录下来" /></label>
        <div className="vg-pop-line"><span><Icon.bell size={15} />响一下</span>
          <div className="vg-seg">{SOUNDS.map(x => <button key={x.id} className={th.sound === x.id ? 'vg-on' : ''} onClick={() => { set({ then: { sound: x.id } }); if (x.id) void p.act('sound', { sound: x.id }) }}>{x.name}</button>)}</div>
        </div>
        <label className="vg-pop-line"><span><Icon.say size={15} />念出来</span><Switch on={th.say} set={v => set({ then: { say: v } })} label="念出来" /></label>
      </>}
    </div>}
  </div>
}

export function AddPoint(p: { s: State; act: Act; live: boolean }) {
  const [text, setText] = useState('')
  const none = !p.s.points.length
  const add = (t: string) => { if (t.trim()) void p.act('points', { op: 'add', text: t }); setText('') }
  if (p.s.points.length >= 6) return null
  return <form className={`vg-add ${none ? 'vg-first' : ''}`} onSubmit={e => { e.preventDefault(); add(text) }}>
    <Icon.plus />
    <input value={text} onChange={e => setText(e.target.value)} placeholder={none ? (p.live ? '要盯什么？写一句，比如：有人走到门口' : '要找什么？写一句，比如：有人走到门口') : '再加一件'} aria-label="加一件要盯的事" autoFocus={none} />
    {text.trim() ? <button className="vg-add-go" aria-label="加上"><Icon.go /></button> : null}
    {none && <span className="vg-ideas">{p.s.points.length === 0 && ['有人走进画面', '有动物出现', '有车停下来'].map(t => <button type="button" key={t} onClick={() => add(t)}>{t}</button>)}</span>}
  </form>
}
