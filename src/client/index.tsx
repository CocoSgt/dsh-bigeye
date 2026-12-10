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
  const [at, setAt] = useState<{ k: '' | 'on' | 'rec' | 'seen'; say: string }>({ k: '', say: '' })
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>, on = true
    const look = () => fetch(`/bigeye/state?since=${Date.now()}`).then(r => r.json()).then(s => {
      if (!on) return
      const w = s.watch
      // Out of sight most of the time: say what has just been seen, then what is going on.
      const seen = w && (s.points.find((x: any) => w.happening?.includes(x.id))?.text ?? s.clips.find((c: any) => c.source === w.source.title && Date.now() - c.at < 20_000)?.names?.[0])
      setAt(!w ? { k: '', say: '' } : seen ? { k: 'seen', say: `刚看到 ${seen}` } : w.recording ? { k: 'rec', say: '正在录' } : { k: 'on', say: '正在盯' })
      timer = setTimeout(look, w ? 2000 : 5000)
    }).catch(() => { timer = setTimeout(look, 5000) })
    void look()
    return () => { on = false; clearTimeout(timer) }
  }, [])
  return <button className={`vg-side ${p.wide ? 'vg-side-wide' : 'vg-side-rail'} ${here ? 'vg-side-here' : ''}`} title="BigEye" onClick={() => panel ? panel.select(PANEL) : setOpen(true)}>
    <span className={`vg-side-eye ${at.k ? `vg-side-${at.k}` : ''}`}><img src={LOGO} alt="" /></span>
    {p.wide && <span className="vg-side-label">BigEye</span>}
    {p.wide && at.k && <span className={`vg-side-meta ${at.k === 'seen' ? 'vg-side-hot' : ''}`}>{at.say}</span>}
  </button>
}
function Overlay() { const here = useOpen(); return !panel && here ? <div className="vg-page">{createElement(App, { onClose: () => setOpen(false) })}</div> : null }
function Panel() { return <div className="vg-panel">{createElement(App, {})}</div> }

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
