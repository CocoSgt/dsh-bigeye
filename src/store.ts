/** What BigEye remembers: settings, what to look for, recordings, scans. One JSON file in its folder. */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import type { Sound, Source } from './source.ts'

/** How easily a point fires: the probability it has to reach. */
export const LEVELS = { loose: 0.45, normal: 0.6, strict: 0.8 } as const
export type Level = keyof typeof LEVELS

/** What happens when it is seen (in a live picture). */
export interface Then { record: boolean; sound: Sound | ''; say: boolean }
const THEN: Then = { record: true, sound: '', say: false }

/** One thing to look for. It belongs to the picture, or the film, it was written for. */
export interface Point { id: string; text: string; on: boolean; level: Level; then: Then }

/** A step of an action. A click without `at` goes to the middle of what the action is about. */
export type Step =
  | { do: 'click'; button: 'left' | 'right'; times: 1 | 2; at?: [number, number] }
  | { do: 'key'; keys: string }
  | { do: 'type'; text: string }
  | { do: 'wait'; seconds: number }
  | { do: 'open'; what: string }

/** Something done when something is seen. */
export interface Action {
  id: string
  name: string
  on: boolean
  /** It has worked, and is remembered. */
  kept: boolean
  /** What has to happen, in words; seen by the model, or (quick) as `target` starting to move. */
  when: string
  target?: string
  quick?: boolean
  pointId?: string
  /** Where it belongs: an app, a screen (see `home`). */
  where?: string
  steps: Step[]
  /** What should be seen afterwards if it worked. */
  check?: string
  /** Seconds before it may be done again. */
  gap: number
  runs: number
  last?: { at: number; ok: boolean; why?: string; worked?: boolean }
}

/** A saved recording. */
export interface Clip {
  id: string
  /** When the first trigger came. */
  at: number
  /** What triggered: point texts. */
  names: string[]
  pointIds: string[]
  from: number
  to: number
  source: string
  /** The watch it was recorded in. */
  watch?: string
  state: 'recording' | 'saving' | 'saved' | 'failed'
  file?: string
  error?: string
}

export interface ScanInfo { id: string; path: string; title: string; duration: number; at: number; uploaded?: boolean; points: Point[] }

export interface Settings {
  /** Seconds kept before and after a trigger. */
  pre: number
  post: number
  saveDir: string
  notify: boolean
  /** May it click and type? Only the person can allow it, on the page. */
  hands: boolean
  /** Codes that come by text message: copy them; type them in, on these sites. */
  codes: 'off' | 'copy' | 'fill'
  codeSites: string[]
  modelDir?: string
  pushKey: string
}

interface Data { settings: Settings; actions: Action[]; clips: Clip[]; scans: ScanInfo[]; recents: Source[] }

export const newId = () => randomBytes(5).toString('hex')

export class Store {
  readonly data: Data
  private readonly file: string

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true })
    this.file = join(dir, 'bigeye.json')
    const defaults: Data = {
      settings: { pre: 60, post: 60, saveDir: join(homedir(), process.platform === 'darwin' ? 'Movies' : 'Videos', 'BigEye'), notify: true, hands: false, codes: 'off', codeSites: [], pushKey: `bigeye-${newId().slice(0, 4)}` },
      actions: [], clips: [], scans: [], recents: [],
    }
    let saved: Partial<Data> & { points?: Point[] } = {}
    try { saved = JSON.parse(readFileSync(this.file, 'utf8')) } catch {}
    const { points: shared = [], ...rest } = saved
    this.data = { ...defaults, ...rest, settings: { ...defaults.settings, ...saved.settings } }
    // Points used to be the same for everything: a film keeps those it was read for.
    for (const s of this.data.scans) if (!s.points) {
      let known: string[] = []
      try { known = Object.keys(JSON.parse(readFileSync(join(dir, 'scans', `${s.id}.json`), 'utf8'))) } catch {}
      s.points = shared.filter(p => known.includes(p.id))
    }
    for (const s of this.data.scans) for (const p of s.points) p.then = { ...THEN, ...p.then }
    // Being recorded when the app went away: saved if it got that far, else gone.
    for (const c of this.data.clips) if (c.state === 'recording' || c.state === 'saving') {
      if (c.file && existsSync(c.file) && statSync(c.file).size) c.state = 'saved'
      else { c.state = 'failed'; c.error = '录到一半时程序退出了' }
    }
    this.save()
  }

  save(): void {
    this.data.clips = this.data.clips.slice(0, 500)
    writeFileSync(this.file + '.new', JSON.stringify(this.data, null, 1))
    renameSync(this.file + '.new', this.file)
  }

  remember(s: Source): void {
    if (s.kind === 'replay') return
    this.data.recents = [s, ...this.data.recents.filter(r => r.kind !== s.kind || r.value !== s.value)].slice(0, 5)
    this.save()
  }
}

/** Those that are looked for now. */
export const active = (points: Point[]) => points.filter(p => p.on)

/** Write one more thing to look for into a list. */
export function addPoint(points: Point[], text: string): Point {
  text = text.trim().replace(/[？?。.！!]+$/, '').slice(0, 80)
  if (!text) throw new Error('写一句要盯的事')
  const same = points.find(p => p.text === text)
  if (same) { same.on = true; return same }
  if (points.length >= 6) throw new Error('最多盯 6 件事')
  const p: Point = { id: newId(), text, on: true, level: 'normal', then: { ...THEN } }
  points.push(p)
  return p
}
