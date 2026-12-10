/** Running command-line tools, and where the ones BigEye installed for itself are. */
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'

export const WIN = process.platform === 'win32'
const EXE = WIN ? '.exe' : ''

/** Where BigEye keeps its own things. */
export const places = (dataDir: string) => ({
  env: join(dataDir, 'env'),
  python: WIN ? join(dataDir, 'env', 'Scripts', 'python.exe') : join(dataDir, 'env', 'bin', 'python'),
  bin: join(dataDir, 'bin'),
  model: join(dataDir, 'model'),
  ring: join(dataDir, 'ring'),
  watch: join(dataDir, 'watch'),
  uploads: join(dataDir, 'uploads'),
  scans: join(dataDir, 'scans'),
  thumbs: join(dataDir, 'thumbs'),
})

/** An app started from the Dock gets a short PATH: look where tools usually are, too. */
const EXTRA = WIN ? [] : ['/opt/homebrew/bin', '/usr/local/bin', join(process.env.HOME ?? '', '.local/bin')]

/** A tool's full path: in `first`, on PATH, or where tools usually are. */
export function find(name: string, first: string[] = []): string | undefined {
  for (const dir of [...first, ...(process.env.PATH ?? '').split(delimiter), ...EXTRA]) {
    const file = dir && join(dir, name + EXE)
    if (file && existsSync(file)) return file
  }
  return undefined
}

/**
 * Start a tool. One that is not there makes Node raise "error" instead of "exit", and with nobody listening
 * that ends the whole host: here it becomes an ordinary failed run (a line on stderr, exit code 127).
 */
export function run(cmd: string, args: string[], options: SpawnOptions = {}): ChildProcess {
  const p = spawn(cmd, args, { windowsHide: true, ...options })
  for (const s of p.stdio ?? []) s?.on('error', () => {})
  p.on('error', err => {
    if (p.pid !== undefined) return
    p.stderr?.emit('data', Buffer.from(`${cmd}: ${err.message}\n`))
    p.emit('exit', 127, null)
  })
  return p
}

/** Run to the end: its output, or an error carrying the last meaningful line of what it complained about. */
export function output(cmd: string, args: string[], o: { timeout?: number; env?: NodeJS.ProcessEnv; any?: boolean; onLine?(line: string): void; signal?: AbortSignal } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = run(cmd, args, { env: o.env ?? process.env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = '', rest = ''
    const line = (b: Buffer) => {
      if (!o.onLine) return
      const parts = (rest + b.toString()).split(/[\r\n]+/)
      rest = parts.pop() ?? ''
      for (const l of parts) if (l.trim()) o.onLine(l.trim())
    }
    const timer = o.timeout ? setTimeout(() => p.kill('SIGKILL'), o.timeout) : undefined
    const stop = () => p.kill('SIGTERM')
    o.signal?.addEventListener('abort', stop)
    p.stdout!.on('data', b => { out += b; line(b) })
    p.stderr!.on('data', b => { err = (err + b).slice(-20000); line(b) })
    p.on('exit', code => {
      clearTimeout(timer)
      o.signal?.removeEventListener('abort', stop)
      if (o.any) return resolve(out + err)
      if (code === 0) return resolve(out)
      const lines = err.split('\n').map(l => l.trim()).filter(Boolean)
      reject(new Error((lines.filter(l => /error|错误|failed|not /i.test(l)).at(-1) ?? lines.at(-1) ?? `${cmd} (${code})`).slice(0, 300)))
    })
  })
}

export const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
