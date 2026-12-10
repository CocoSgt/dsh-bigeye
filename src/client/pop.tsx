/**
 * What floats over the page: one kind of layer for every menu and panel, and one for the small words of help.
 * Both are drawn at the root of BigEye and kept inside it, so no window is too narrow for them and no box cuts them off.
 */
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'

/** The element layers are drawn into: the root of BigEye. */
export const Layer = createContext<HTMLElement | null>(null)

/** Closes on a press elsewhere, or Escape. */
export function useAway(open: boolean, boxes: RefObject<HTMLElement | null>[], close: () => void): void {
  const fn = useRef(close), list = useRef(boxes)
  fn.current = close; list.current = boxes
  useEffect(() => {
    if (!open) return
    const out = (e: MouseEvent) => { const path = e.composedPath(); if (!list.current.some(b => b.current && path.includes(b.current))) fn.current() }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); fn.current() } }
    document.addEventListener('mousedown', out, true)
    document.addEventListener('keydown', key, true)
    return () => { document.removeEventListener('mousedown', out, true); document.removeEventListener('keydown', key, true) }
  }, [open])
}

export type Side = 'below' | 'above'
const EDGE = 8

/** Where a box of this size goes beside its anchor, without leaving the room. All in the room's own coordinates. */
export function place(a: { left: number; top: number; right: number; bottom: number }, w: number, h: number, room: { w: number; h: number }, side: Side, align: 'start' | 'end' | 'center', gap = 6) {
  const below = room.h - a.bottom - gap - EDGE, above = a.top - gap - EDGE
  const at: Side = side === 'below' ? (h <= below || below >= above ? 'below' : 'above') : (h <= above || above >= below ? 'above' : 'below')
  const want = align === 'start' ? a.left : align === 'end' ? a.right - w : (a.left + a.right) / 2 - w / 2
  const left = Math.max(EDGE, Math.min(want, room.w - w - EDGE))
  const top = at === 'below' ? Math.min(a.bottom + gap, Math.max(EDGE, room.h - h - EDGE)) : Math.max(EDGE, a.top - gap - h)
  return { left: Math.round(left), top: Math.round(top), at, maxH: Math.max(120, room.h - EDGE * 2) }
}

/** A panel beside what opened it. */
export function Pop(p: { anchor: RefObject<HTMLElement | null>; close(): void; side?: Side; align?: 'start' | 'end' | 'center'; width: number; className?: string; label: string; children: ReactNode }) {
  const root = useContext(Layer)
  const box = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState<{ left: number; top: number; at: Side; maxH: number }>()
  useAway(true, [box, p.anchor], p.close)
  useLayoutEffect(() => {
    const el = box.current, a = p.anchor.current
    if (!el || !a || !root) return
    const put = () => {
      const r = root.getBoundingClientRect(), ar = a.getBoundingClientRect()
      const next = place({ left: ar.left - r.left, top: ar.top - r.top, right: ar.right - r.left, bottom: ar.bottom - r.top }, el.offsetWidth, el.offsetHeight, { w: r.width, h: r.height }, p.side ?? 'below', p.align ?? 'start')
      setAt(o => o && o.left === next.left && o.top === next.top && o.at === next.at && o.maxH === next.maxH ? o : next)
    }
    put()
    const ro = new ResizeObserver(put)
    ro.observe(el); ro.observe(root); ro.observe(a)
    return () => ro.disconnect()
  })
  if (!root) return null
  const width = Math.min(p.width, root.clientWidth - EDGE * 2)
  return createPortal(<div ref={box} role="dialog" aria-label={p.label} className={`bigeye-pop ${at?.at === 'above' ? 'bigeye-up' : ''} ${p.className ?? ''}`}
    style={{ width, left: at?.left ?? 0, top: at?.top ?? 0, maxHeight: at?.maxH, visibility: at ? 'visible' : 'hidden' } as CSSProperties}>{p.children}</div>, root)
}

/** The small words that say what a thing is: shown at once for anything with data-tip, always inside the room. */
export function Tips() {
  const root = useContext(Layer)
  const box = useRef<HTMLDivElement>(null)
  const [tip, setTip] = useState<{ text: string; el: HTMLElement }>()
  useEffect(() => {
    if (!root) return
    const over = (e: Event) => {
      const el = (e.target as HTMLElement | null)?.closest?.('[data-tip]') as HTMLElement | null
      const text = el?.getAttribute('data-tip')
      setTip(o => el && text ? (o?.el === el && o.text === text ? o : { text, el }) : undefined)
    }
    const gone = () => setTip(undefined)
    root.addEventListener('pointerover', over); root.addEventListener('pointerdown', gone, true); root.addEventListener('pointerleave', gone)
    return () => { root.removeEventListener('pointerover', over); root.removeEventListener('pointerdown', gone, true); root.removeEventListener('pointerleave', gone) }
  }, [root])
  // Placed by hand at every drawing: what it points at may have moved, or gone.
  useLayoutEffect(() => {
    const el = box.current
    if (!tip || !el || !root) return
    if (!tip.el.isConnected) { el.style.visibility = 'hidden'; return }
    const r = root.getBoundingClientRect(), ar = tip.el.getBoundingClientRect()
    const n = place({ left: ar.left - r.left, top: ar.top - r.top, right: ar.right - r.left, bottom: ar.bottom - r.top }, el.offsetWidth, el.offsetHeight, { w: r.width, h: r.height }, tip.el.getAttribute('data-tip-at') === 'above' ? 'above' : 'below', 'center', 7)
    el.style.left = `${n.left}px`; el.style.top = `${n.top}px`; el.style.visibility = 'visible'
  })
  if (!root || !tip) return null
  return createPortal(<div ref={box} className="bigeye-tip" role="tooltip" style={{ left: 0, top: 0, visibility: 'hidden' }}>{tip.text}</div>, root)
}
