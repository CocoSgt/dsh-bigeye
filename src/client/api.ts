/** What the host says, and how the page puts it into words. */

export type Level = 'loose' | 'normal' | 'strict'
export type Sound = '' | 'ding' | 'bell' | 'alarm'
/** What is done when a point is seen (live sources). */
export interface Then { record: boolean; sound: Sound; say: boolean }
export interface Point { id: string; text: string; on: boolean; level: Level; then?: Then }
export const thenOf = (p: Point): Then => ({ record: true, sound: '', say: false, ...p.then })
export const SOUNDS: { id: Sound; name: string }[] = [{ id: '', name: '不响' }, { id: 'ding', name: '叮' }, { id: 'bell', name: '铃' }, { id: 'alarm', name: '警报' }]
export interface Win { id: string; app: string; title: string; width: number; height: number; minimised?: boolean }
export interface Windows { supported: boolean; allowed: boolean; windows: Win[] }
export interface Clip { id: string; at: number; names: string[]; pointIds: string[]; from: number; to: number; source: string; state: 'recording' | 'saving' | 'saved' | 'failed'; error?: string; watch?: string }
export interface Source { kind: 'camera' | 'screen' | 'window' | 'url' | 'push' | 'replay'; value: string; title: string }
export interface Hit { pointId: string; from: number; to: number; best: number }
export interface Tick { t: number; s: Record<string, number> }
export interface ScanInfo { id: string; path: string; title: string; duration: number; at: number }
export interface ScanView extends ScanInfo { state: 'opening' | 'reading' | 'done' | 'paused' | 'failed'; error?: string; size: [number, number]; progress: { first: number; all: number }; hits: Hit[]; proxy: { state: 'none' | 'making' | 'ready' | 'failed'; pct: number }; lanes: Record<string, [number, number][]>; points: Point[] }
/** A stretch of watching. It stays after it has ended, until it is closed or another begins. */
export interface WatchView {
  id: string; source: Source; state: 'opening' | 'waiting' | 'running' | 'retrying' | 'failed' | 'paused' | 'ended'; error?: string
  startedAt: number; endedAt?: number; pauses: [number, number | null][]; points: Point[]; ticks: Tick[]; ms: number; pushUrl?: string
  recording: boolean; happening: string[]
  /** Something is done by itself here: then what was seen and done is what is kept. */
  acted?: boolean; log?: { t: number; pointId?: string; what?: string; did?: string; ok?: boolean; why?: string }[]
  /** The stretch of which small pictures were kept (watch/frame). */
  frames: { from: number; to: number } | null
  /** A window being watched: in sight, put at the edge of the screen, or out of sight. */
  window?: 'shown' | 'tucked' | 'hidden'
}
export interface Step { id: string; state: 'wait' | 'run' | 'done' | 'fail'; pct?: number; detail?: string }
/** Something BigEye does when it sees something. Made in DSH's chat; shown and switched here. */
export interface Action { id: string; name: string; on: boolean; kept: boolean; when: string; target?: string; quick?: boolean; pointId?: string; does: string; gap: number; runs: number; last?: { at: number; ok: boolean; why?: string; worked?: boolean } }
export interface State {
  setup: { ready: boolean; running: boolean; steps: Step[]; error?: string; bytes: number; found?: boolean; blocked?: string; newer?: boolean }
  engine: { status: 'off' | 'starting' | 'ready' | 'failed'; error?: string; device?: string }
  settings: { pre: number; post: number; saveDir: string; notify: boolean; pushKey: string; hands?: boolean; codes?: 'off' | 'copy' | 'fill'; codeSites?: string[] }
  actions?: Action[]; looking?: Record<string, [number, number, number, number]>; mac?: boolean
  recents: Source[]; scans: ScanInfo[]; clips: Clip[]
  watch?: WatchView; scan?: ScanView; fetching?: { title: string; pct: number; error?: string }
}
export type Act = <T>(route: string, body?: unknown) => Promise<T | undefined>

export async function post<T = any>(route: string, body: unknown = {}): Promise<T> {
  const r = await fetch(`/bigeye/${route}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-bigeye': '1' }, body: JSON.stringify(body) })
  const j = await r.json()
  if (!r.ok) throw new Error(j.error)
  return j
}

/** One colour per thing looked for. The first is BigEye's own orange. */
export const COLORS = ['#FF8A1F', '#5AA2FF', '#3DDC97', '#B58CFF', '#FF6FAE', '#35D0E6']
export const colorOf = (i: number) => COLORS[((i % COLORS.length) + COLORS.length) % COLORS.length]!
export const LEVELS: Record<Level, { name: string; at: number; tip: string }> = {
  loose: { name: '灵敏', at: 0.45, tip: '宁可多找，可能有误报' }, normal: { name: '适中', at: 0.6, tip: '一般用这个' }, strict: { name: '严格', at: 0.8, tip: '很有把握才算' },
}
export const IDEAS = ['有人走进画面', '有动物出现', '有车停下来']
/** How many things one picture can be watched for. */
export const MOST = 6
/** Where films are played from. The desktop app's own pages cannot jump in a film that comes through them, so films come straight from the host. */
export const direct = (path: string) => `${(globalThis as any).__DSH_TRANSPORT__?.streamBaseUrl ?? ''}${path}`
/** HH:MM, for a stretch of the day. */
export const hm = (t: number) => hms(t).slice(0, 5)

const two = (n: number) => String(n).padStart(2, '0')
export const clock = (s: number) => { s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return `${h ? `${h}:${two(m)}` : m}:${two(s % 60)}` }
export const hms = (t: number) => { const d = new Date(t); return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}` }
export const when = (t: number) => { const d = new Date(t), now = new Date(); return d.toDateString() === now.toDateString() ? hms(t) : `${d.getMonth() + 1}月${d.getDate()}日 ${hms(t).slice(0, 5)}` }
export const ago = (t: number) => { const d = (Date.now() - t) / 1000; return d < 90 ? '刚刚' : d < 3600 ? `${Math.round(d / 60)} 分钟前` : d < 86400 ? `${Math.round(d / 3600)} 小时前` : `${Math.round(d / 86400)} 天前` }
/** A length in everyday words: 45 秒, 1 分 30 秒, 1 小时. */
export function span(s: number): string {
  s = Math.max(0, Math.round(s))
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, r = s % 60
  return [h && `${h} 小时`, m && `${m} 分`, (r || (!h && !m)) && `${r} 秒`].filter(Boolean).join(' ')
}
export const pct = (v: number | undefined) => v === undefined ? '–' : `${Math.round(v * 100)}%`

export type Unit = 's' | 'm' | 'h'
export const UNITS: Record<Unit, { name: string; n: number }> = { s: { name: '秒', n: 1 }, m: { name: '分', n: 60 }, h: { name: '时', n: 3600 } }
export const LONGEST = 3600
/** The unit a length reads best in. */
export const unitOf = (s: number): Unit => s > 0 && s % 3600 === 0 ? 'h' : s >= 60 && s % 30 === 0 ? 'm' : 's'
export const inUnit = (s: number, u: Unit) => String(Math.round((s / UNITS[u].n) * 1000) / 1000)

/**
 * A length as typed: 45, 90秒, 1分30秒, 1分30, 1:30, 0.5小时, 2m, 1h30m. A bare number is in `unit`.
 * Whole seconds; undefined when it cannot be read.
 */
export function parseSpan(text: string, unit: Unit = 's'): number | undefined {
  let t = text.trim().toLowerCase().replace(/[０-９．：]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/\s+/g, '')
  if (!t) return undefined
  const colon = /^(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(t)
  if (colon) return Math.round(Number(colon[1] ?? 0) * 3600 + Number(colon[2]) * 60 + Number(colon[3]))
  if (/^\d*\.?\d+$/.test(t)) return Math.round(Number(t) * UNITS[unit].n)
  t = t.replace(/个?半小时/g, '.5h').replace(/个?小时|hours?|hrs?|时/g, 'h').replace(/分钟|mins?|分/g, 'm').replace(/秒钟|secs?|秒/g, 's').replace(/个/g, '')
  const re = /(\d*\.?\d+)([hms]?)/gy
  let total = 0, last: Unit | undefined, end = 0, any = false
  for (let m = re.exec(t); m; m = re.exec(t)) {
    // What follows hours is minutes, what follows minutes is seconds: 1分30.
    const u = (m[2] || (last === 'h' ? 'm' : last === 'm' ? 's' : undefined)) as Unit | undefined
    if (!u) return undefined
    total += Number(m[1]) * UNITS[u].n; last = u; end = re.lastIndex; any = true
  }
  return any && end === t.length && Number.isFinite(total) ? Math.round(total) : undefined
}

/** The steps of − and +. */
export const STEPS = [0, 5, 10, 15, 30, 45, 60, 90, 120, 180, 300, 600, 900, 1800, 3600]

/** Round gaps for a ruler, in seconds. */
export const RULER = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200]

/** The score a lane has nearest a moment, if it has looked close to it. */
export function scoreAt(cells: [number, number][], t: number, within: number): number | undefined {
  let best: number | undefined, gap = within
  for (const [ct, v] of cells) { const d = Math.abs(ct - t); if (d <= gap) { gap = d; best = v } }
  return best
}
