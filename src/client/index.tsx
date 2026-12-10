/** BigEye in the app: a button in the sidebar and a page of its own. */
import { createElement, useEffect, useState, useSyncExternalStore } from 'react'
import { App } from './App.tsx'
import { LOGO } from './logo.ts'
import { ensureStyles } from './styles.ts'

export const inject = ['slots']
const PANEL = 'bigeye'
let open = false
const ls = new Set<() => void>()
const setOpen = (v: boolean) => { open = v; for (const l of ls) l() }
const useOpen = () => useSyncExternalStore(f => { ls.add(f); return () => ls.delete(f) }, () => open)
let panel: { select(id: string | null): void } | undefined

function Button(p: { wide?: boolean }) {
  const here = useOpen()
  const [at, setAt] = useState<{ k: '' | 'on' | 'rec' | 'seen' | 'held'; say: string }>({ k: '', say: '' })
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>, on = true
    const look = () => fetch(`/bigeye/state?since=${Date.now()}`).then(r => r.json()).then(s => {
      if (!on) return
      const w = s.watch
      // Out of sight most of the time: say what has just been seen, then what is going on.
      const going = w && w.state !== 'ended' && w.state !== 'failed'
      const seen = going && w.state !== 'paused' && ((w.points ?? []).find((x: any) => w.happening?.includes(x.id))?.text ?? s.clips.find((c: any) => (c.watch ? c.watch === w.id : c.source === w.source.title) && Date.now() - c.at < 20_000)?.names?.[0])
      setAt(!going ? { k: '', say: '' } : seen ? { k: 'seen', say: `刚看到 ${seen}` } : w.state === 'paused' ? { k: 'held', say: '暂停着' } : w.recording ? { k: 'rec', say: '正在录' } : { k: 'on', say: `正在盯 ${w.source.title}` })
      timer = setTimeout(look, going ? 2000 : 5000)
    }).catch(() => { timer = setTimeout(look, 5000) })
    void look()
    return () => { on = false; clearTimeout(timer) }
  }, [])
  return <button className={`bigeye-side ${p.wide ? 'bigeye-side-wide' : 'bigeye-side-rail'} ${here ? 'bigeye-side-here' : ''}`} title="BigEye" onClick={() => panel ? panel.select(PANEL) : setOpen(true)}>
    <span className={`bigeye-side-eye ${at.k ? `bigeye-side-${at.k}` : ''}`}><img src={LOGO} alt="" /></span>
    {p.wide && <span className="bigeye-side-label">BigEye</span>}
    {p.wide && at.k && <span className={`bigeye-side-meta ${at.k === 'seen' ? 'bigeye-side-hot' : ''}`}>{at.say}</span>}
  </button>
}
function Overlay() { const here = useOpen(); return !panel && here ? <div className="bigeye-page">{createElement(App, { onClose: () => setOpen(false) })}</div> : null }
function Panel() { return <div className="bigeye-panel">{createElement(App, {})}</div> }

export function apply(ctx: any): void {
  ensureStyles()
  ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({ name: 'sidebar.footer.action', id: 'dsh-bigeye', order: 52, label: () => 'BigEye', inject: () => ({}) }, Button))
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'dsh-bigeye.page', order: 52, label: () => 'BigEye', inject: () => ({}) }, Overlay))
  ctx.inject(['layout'], (c: any) => {
    c.effect(() => {
      panel = { select: id => c.layout.selectPanel(id) }
      const sync = () => setOpen(c.layout.panelInfo.getSnapshot().activePanelId === PANEL)
      const off = c.layout.panelInfo.subscribe(sync); sync()
      return () => { off(); panel = undefined }
    }, 'dsh-bigeye: panel')
    c.slots.inject('main', () => c.slots.register({ name: 'main', key: PANEL, inject: () => ({}) }, Panel))
  })
}
