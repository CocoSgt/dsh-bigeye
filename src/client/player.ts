/**
 * Playing a film, or one stretch of it: going to a moment is checked (and mended when the film cannot be jumped in),
 * and the end of a stretch is watched frame by frame, so that not half a second more is played.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

const MOST = 300 << 20

export interface Player {
  ref: RefObject<HTMLVideoElement>
  /** What the video element is given. */
  src: string
  at: number; playing: boolean
  /** The film is being fetched whole, because it could not be jumped in. */
  mending: boolean
  /** It cannot be played at all. */
  broken: boolean
  seek(t: number): void
  toggle(): void
  play(from?: number): void
  pause(): void
  on: { onPlay(): void; onPause(): void; onLoadedMetadata(): void; onSeeked(): void; onError(): void; onEnded(): void }
}

/**
 * `url` is where the film plays from, `plain` the same film through the page's own address (fetched whole if jumping fails).
 * `lo`..`hi` is the stretch being watched: nothing outside it is played or gone to.
 */
export function usePlayer(o: { url: string; plain: string; lo: number; hi: number; onBroken?(): void }): Player {
  const ref = useRef<HTMLVideoElement>(null)
  const [src, setSrc] = useState(o.url)
  const [at, setAt] = useState(o.lo)
  const [playing, setPlaying] = useState(false)
  const [mending, setMending] = useState(false)
  const [broken, setBroken] = useState(false)
  const want = useRef<number>(), resume = useRef(false), mended = useRef(false), blob = useRef<string>()
  const bounds = useRef({ lo: o.lo, hi: o.hi })
  bounds.current = { lo: o.lo, hi: o.hi }
  const clamp = (t: number) => Math.min(bounds.current.hi, Math.max(bounds.current.lo, t))

  // Another film.
  const first = useRef(true)
  useEffect(() => {
    if (first.current) { first.current = false; return }
    if (blob.current) { URL.revokeObjectURL(blob.current); blob.current = undefined }
    mended.current = false; want.current = undefined; resume.current = false
    setSrc(o.url); setMending(false); setBroken(false); setPlaying(false); setAt(bounds.current.lo)
  }, [o.url])
  useEffect(() => () => { if (blob.current) URL.revokeObjectURL(blob.current) }, [])

  /** The whole film, fetched and played from memory: that can always be jumped in. */
  const mend = useCallback(async () => {
    if (mended.current) return
    mended.current = true
    const v = ref.current
    resume.current = resume.current || (!!v && !v.paused)
    if (want.current === undefined && v) want.current = v.currentTime
    setMending(true)
    try {
      const r = await fetch(o.plain)
      if (!r.ok) throw new Error('no film')
      if (Number(r.headers.get('content-length') ?? 0) > MOST) throw new Error('too large')
      const b = await r.blob()
      if (b.size > MOST) throw new Error('too large')
      blob.current = URL.createObjectURL(b)
      setSrc(blob.current)
    } catch { want.current = undefined /* stays as it was: it plays, from the start */ }
    setMending(false)
  }, [o.plain])

  const jumps = (v: HTMLVideoElement) => Number.isFinite(v.duration) && v.seekable.length > 0 && v.seekable.end(v.seekable.length - 1) > 0.01
  const seek = useCallback((t: number) => {
    t = clamp(t)
    want.current = t
    setAt(t)
    const v = ref.current
    if (!v || v.readyState < 1) return
    if (!jumps(v) && !mended.current) { void mend(); return }
    v.currentTime = t
  }, [mend])
  const play = useCallback((from?: number) => {
    const v = ref.current
    const { lo, hi } = bounds.current
    const t = from ?? (v && (v.currentTime >= hi - 0.05 || v.currentTime < lo - 0.05) ? lo : undefined)
    if (t !== undefined) seek(t)
    resume.current = true
    if (v && v.readyState >= 1 && !mending) void v.play().catch(() => {})
  }, [seek, mending])
  const pause = useCallback(() => { resume.current = false; ref.current?.pause() }, [])
  const toggle = useCallback(() => { const v = ref.current; if (!v) return; if (v.paused) play(); else pause() }, [play, pause])

  // While it plays: where it is, and whether the stretch is over.
  useEffect(() => {
    if (!playing) return
    const v = ref.current
    if (!v) return
    let id = 0, last = 0, on = true
    const frames = typeof (v as any).requestVideoFrameCallback === 'function'
    const tick = () => {
      if (!on) return
      const t = v.currentTime, { hi } = bounds.current
      if (t >= hi - 0.004 && want.current === undefined) {
        resume.current = false
        v.pause()
        if (Math.abs(v.currentTime - hi) > 0.02 && jumps(v)) v.currentTime = hi
        setAt(hi)
        return
      }
      const now = performance.now()
      if (now - last > 80) { last = now; setAt(t) }
      id = frames ? (v as any).requestVideoFrameCallback(tick) : requestAnimationFrame(tick)
    }
    tick()
    // A frame callback does not come when the picture is out of sight; the clock still does.
    const slow = setInterval(() => { if (v.currentTime >= bounds.current.hi - 0.004 && want.current === undefined) tick() }, 120)
    return () => { on = false; clearInterval(slow); if (frames) (v as any).cancelVideoFrameCallback?.(id); else cancelAnimationFrame(id) }
  }, [playing, src])

  const on = {
    onPlay: () => setPlaying(true),
    onPause: () => setPlaying(false),
    onEnded: () => { resume.current = false; setPlaying(false) },
    onLoadedMetadata: () => {
      const v = ref.current
      if (!v) return
      if (!jumps(v) && !mended.current) { void mend(); return }
      const t = want.current ?? bounds.current.lo
      if (t > 0.01 && jumps(v)) v.currentTime = t
      else want.current = undefined
      if (resume.current) void v.play().catch(() => {})
    },
    onSeeked: () => {
      const v = ref.current, t = want.current
      if (!v || t === undefined) return
      // Asked to go there and it is somewhere else: this film cannot be jumped in as it comes.
      if (Math.abs(v.currentTime - t) > 0.75) { if (!mended.current) void mend(); else want.current = undefined; return }
      want.current = undefined
      setAt(v.currentTime)
    },
    onError: () => { if (!mended.current && src === o.url && ref.current?.error?.code === 2) void mend(); else { setBroken(true); o.onBroken?.() } },
  }
  return { ref, src, at, playing, mending, broken, seek, toggle, play, pause, on }
}
