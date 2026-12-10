import { useEffect, useRef } from 'react'

/**
 * BigEye's mark, drawn so that it can look: the pupil follows the pointer (or whatever `look` names),
 * and the lid blinks now and then. `wide` opens it up, as when a video is held over the page.
 */
export function Eye(p: { size: number; wide?: boolean; busy?: boolean }) {
  const root = useRef<SVGSVGElement>(null), pupil = useRef<SVGGElement>(null)
  useEffect(() => {
    const el = root.current, pu = pupil.current
    if (!el || !pu) return
    let raf = 0
    const aim = (x: number, y: number) => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const r = el.getBoundingClientRect()
        if (!r.width) return
        const dx = x - (r.left + r.width * 0.42), dy = y - (r.top + r.height * 0.51), d = Math.hypot(dx, dy) || 1
        const k = Math.min(1, d / (r.width * 1.6)) * 36
        pu.style.transform = `translate(${(dx / d) * k}px, ${(dy / d) * k * 0.8}px)`
      })
    }
    const move = (e: PointerEvent | DragEvent) => aim(e.clientX, e.clientY)
    window.addEventListener('pointermove', move, { passive: true })
    window.addEventListener('dragover', move, { passive: true })
    return () => { cancelAnimationFrame(raf); window.removeEventListener('pointermove', move); window.removeEventListener('dragover', move) }
  }, [])
  return <svg ref={root} className={`bigeye-eye ${p.wide ? 'bigeye-wide' : ''} ${p.busy ? 'bigeye-busy' : ''}`} viewBox="0 0 512 512" style={{ width: p.size, height: p.size, flex: 'none', display: 'block' }} aria-hidden>
    <defs>
      <linearGradient id="bigeye-eye-body" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#FF9A2E" /><stop offset="1" stopColor="#FF7A12" /></linearGradient>
      <clipPath id="bigeye-eye-shape"><path d="M52 92C52 44 103 14 145 38L456 214C489 233 489 279 456 298L145 474C103 498 52 468 52 420Z" /></clipPath>
      <clipPath id="bigeye-eye-white"><circle cx="215" cy="262" r="136" /></clipPath>
    </defs>
    <g clipPath="url(#bigeye-eye-shape)">
      <rect width="512" height="512" fill="url(#bigeye-eye-body)" />
      <circle cx="215" cy="262" r="136" fill="#fff" />
      <g clipPath="url(#bigeye-eye-white)">
        <g ref={pupil} className="bigeye-eye-pupil" style={{ transform: 'translate(30px, 0)' }}>
          <circle cx="215" cy="262" r="90" fill="#14213D" />
          <circle cx="255" cy="218" r="22" fill="#fff" />
        </g>
      </g>
      <path className="bigeye-eye-lid" d="M40 0H520V250L470 232C420 200 370 160 300 148C240 128 190 122 130 134C95 130 70 110 40 86Z" fill="#E84E0F" />
    </g>
  </svg>
}
