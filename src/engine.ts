/** The model, as a process of its own: started when first needed, put away when nobody has used it for a while. */
import { randomBytes } from 'node:crypto'
import type { ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { run } from './proc.ts'

/** It holds about 12 GB of memory, so it does not stay for nothing. */
const IDLE_MS = 10 * 60_000

export class Engine {
  status: 'off' | 'starting' | 'ready' | 'failed' = 'off'
  error?: string
  device?: string
  private p?: ChildProcess
  private port = 0
  private token = randomBytes(16).toString('hex')
  private starting?: Promise<void>
  private idle?: NodeJS.Timeout

  constructor(private readonly o: { python: string; model(): string | undefined; log(msg: string): void }) {}

  /** Ready to look (started if it was not). */
  start(): Promise<void> {
    if (this.status === 'ready') return Promise.resolve()
    return (this.starting ??= this.launch().finally(() => { this.starting = undefined }))
  }

  private launch(): Promise<void> {
    const model = this.o.model()
    if (!model) return Promise.reject(new Error('模型还没下载'))
    this.status = 'starting'; this.error = undefined
    return new Promise((resolve, reject) => {
      const script = fileURLToPath(new URL('../engine/engine.py', import.meta.url))
      const p = run(this.o.python, ['-u', script, '--model', model, '--token', this.token], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PYTHONIOENCODING: 'utf-8' } })
      this.p = p
      let rest = '', tail = ''
      const fail = (why: string) => {
        if (this.p !== p) return
        this.p = undefined; this.status = 'failed'; this.error = why
        this.o.log(`engine: ${why}`)
        reject(new Error(why))
      }
      p.stdout!.on('data', b => {
        const lines = (rest + b).split('\n')
        rest = lines.pop() ?? ''
        for (const l of lines) {
          let m: { port?: number; ready?: boolean; error?: string; device?: string; seconds?: number }
          try { m = JSON.parse(l) } catch { continue }
          if (m.port) this.port = m.port
          if (m.error) fail(m.error)
          if (m.ready) {
            this.status = 'ready'; this.device = m.device
            this.o.log(`engine: ready on ${m.device} in ${m.seconds}s`)
            this.touch(); resolve()
          }
        }
      })
      p.stderr!.on('data', b => { tail = (tail + b).slice(-4000) })
      p.on('exit', code => {
        if (this.p !== p) return
        const why = tail.split(/[\r\n]/).map(l => l.trim()).filter(l => /error|killed|memory/i.test(l)).at(-1)
        fail(why?.slice(0, 200) ?? `模型意外退出（${code}）`)
      })
    })
  }

  private touch(): void {
    clearTimeout(this.idle)
    this.idle = setTimeout(() => this.stop(), IDLE_MS)
    this.idle.unref()
  }

  stop(): void {
    clearTimeout(this.idle)
    const p = this.p
    this.p = undefined; this.status = 'off'
    p?.kill()
  }

  private async ask<T>(route: string, body: unknown): Promise<T> {
    await this.start()
    this.touch()
    const r = await fetch(`http://127.0.0.1:${this.port}${route}`, { method: 'POST', headers: { 'x-token': this.token }, body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) })
    const j = await r.json() as T & { error?: string }
    if (!r.ok) throw new Error(j.error ?? `engine ${r.status}`)
    return j
  }

  /** A new picture of a live source: how likely each point is, now. */
  tick(session: string, t: number, jpeg: Buffer, points: string[]): Promise<{ scores: number[]; ms: number }> {
    return this.ask('/tick', { session, t, jpeg: jpeg.toString('base64'), points })
  }
  /** A second of a file. `scores` is null past its end. */
  look(path: string, t: number, points: string[]): Promise<{ scores: number[] | null; ms: number }> {
    return this.ask('/look', { path, t, points })
  }
  /** Where a thing is in a picture (thousandths of it), if it is there. */
  async find(jpeg: Buffer, thing: string): Promise<[number, number, number, number] | undefined> {
    const r = await this.ask<{ box: [number, number, number, number] | null }>('/find', { jpeg: jpeg.toString('base64'), thing })
    return r.box ?? undefined
  }
  file(path: string): Promise<{ duration: number; fps: number; size: [number, number] }> { return this.ask('/file', { path }) }
  forget(q: { session?: string; path?: string }): void { if (this.status === 'ready') this.ask('/forget', q).catch(() => {}) }
}
