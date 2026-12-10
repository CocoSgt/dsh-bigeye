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
  const [at, setAt] = useState<'' | 'on' | 'rec'>('')
  useEffect(() => {
    const look = () => fetch(`/bigeye/state?since=${Date.now()}`).then(r => r.json()).then(s => setAt(!s.watch ? '' : s.watch.recording ? 'rec' : 'on')).catch(() => {})
    void look()
    const timer = setInterval(look, 4000)
    return () => clearInterval(timer)
  }, [])
  return <button className={`vg-side ${p.wide ? 'wide' : 'rail'} ${here ? 'here' : ''}`} title="BigEye" onClick={() => panel ? panel.select(PANEL) : setOpen(true)}>
    <span className={`eye ${at}`}><img src={LOGO} alt="" /></span>
    {p.wide && <span className="label">BigEye</span>}
    {p.wide && at && <span className="meta">{at === 'rec' ? '正在录' : '监看中'}</span>}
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
