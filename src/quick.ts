/**
 * The quick eye: watches one small part of the picture fifteen times a second and says when it starts to move in
 * a way it was not moving before. It knows nothing of what it looks at; the model says where to look. Water that
 * ripples all the time is what is usual there, and so is a camera that shakes: both are measured and taken off.
 */

/** Left, top, right, bottom, in thousandths of the picture. */
export type Box = [number, number, number, number]
/** The size pictures come in, grey, one byte a point. */
export const QUICK = { width: 480, height: 270, fps: 15 } as const

const HISTORY = 5 * QUICK.fps
const ENOUGH = 2 * QUICK.fps

export class QuickEye {
  private last?: Buffer
  private readonly usual: number[] = []
  /** Scores that stand out, while they last. */
  private readonly odd: number[] = []
  private readonly x0: number
  private readonly x1: number
  private readonly y0: number
  private readonly y1: number

  constructor(readonly box: Box) {
    // A little around it, so that what leaves its place is still seen.
    const [l, t, r, b] = box, mx = Math.max(6, (r - l) * 0.25), my = Math.max(8, (b - t) * 0.25)
    const at = (v: number, side: number) => Math.round(Math.max(0, Math.min(1000, v)) / 1000 * side)
    this.x0 = at(l - mx, QUICK.width); this.x1 = Math.max(this.x0 + 2, at(r + mx, QUICK.width))
    this.y0 = at(t - my, QUICK.height); this.y1 = Math.max(this.y0 + 2, at(b + my, QUICK.height))
  }

  /** The next picture; true when the movement has just started. */
  feed(grey: Buffer): boolean {
    const last = this.last
    this.last = grey
    if (!last) return false
    let here = 0, around = 0, n = 0
    for (let y = this.y0; y < this.y1; y++) for (let x = this.x0; x < this.x1; x++) { here += Math.abs(grey[y * QUICK.width + x]! - last[y * QUICK.width + x]!); n++ }
    let m = 0
    for (let i = 0; i < grey.length; i += 37) { around += Math.abs(grey[i]! - last[i]!); m++ }
    // The same picture again (the source gives fewer): tells nothing.
    if (!here && !around) return false
    const score = (here / n + 1) / (around / m + 1)
    if (this.usual.length < ENOUGH) { this.usual.push(score); return false }
    const sorted = [...this.usual].sort((a, b) => a - b), at = (share: number) => sorted[Math.floor(share * (sorted.length - 1))]!
    const mid = at(0.5), spread = this.usual.map(v => Math.abs(v - mid)).sort((a, b) => a - b)[sorted.length >> 1]!
    const moving = score > Math.max(mid + 6 * spread, 1.35 * mid, 1.2 * at(0.96))
    if (moving) this.odd.push(score)
    // It did not last, or it does not stop: then it is usual too.
    if (!moving || this.odd.length > 2 * QUICK.fps) {
      this.usual.push(...this.odd.length > 4 && !moving ? [] : this.odd, ...moving ? [] : [score])
      this.usual.splice(0, Math.max(0, this.usual.length - HISTORY))
      this.odd.length = 0
    }
    // Two pictures running, so that one bad picture is not taken for it.
    return this.odd.length === 2
  }
}
