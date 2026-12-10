/**
 * dsh-bigeye: watches a live picture and records the minutes around whatever it was asked to look for; finds
 * the same moments in a video file. All of it on this computer.
 */
import { appendFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { basename, extname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { places } from './proc.ts'
import { poster } from './scan.ts'
import { Service } from './service.ts'
import { privacySettings, reveal } from './source.ts'
import { newId } from './store.ts'
import { tools } from './tools.ts'

export const name = 'dsh-bigeye'
export const inject = ['webServer']
export interface Config { dataDir: string; rtmpPort: number }

export const Config: z<Config> = z.object({
  dataDir: z.string().default(join(homedir(), '.dsh', 'bigeye')).description('模型和工作文件放在这里（约 12 GB）。'),
  rtmpPort: z.number().default(1936).description('接收 OBS 推流的端口。'),
}) as never

const TYPES: Record<string, string> = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.jpg': 'image/jpeg' }

/** Only this computer: these addresses have no lock of their own. */
const local = (req: IncomingMessage) => ['127.0.0.1', 'localhost', '[::1]'].includes((req.headers.host ?? '').replace(/:\d+$/, ''))

async function json(req: IncomingMessage): Promise<any> {
  const c: Buffer[] = []
  let n = 0
  for await (const b of req) { n += (b as Buffer).length; if (n > 1 << 20) throw new Error('请求太大'); c.push(b as Buffer) }
  return JSON.parse(Buffer.concat(c).toString('utf8') || '{}')
}

function send(res: ServerResponse, status: number, v: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(v ?? {}))
}

/** A file, or the part of it asked for (so a player can jump). */
function sendFile(req: IncomingMessage, res: ServerResponse, file: string | undefined): void {
  if (!file || !existsSync(file)) { res.writeHead(404); res.end(); return }
  const { size } = statSync(file), type = TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream'
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '')
  const start = m ? (m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]))) : 0
  const end = m && m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
  if (start > end) { res.writeHead(416, { 'content-range': `bytes */${size}` }); res.end(); return }
  res.writeHead(m ? 206 : 200, { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': end - start + 1, 'cache-control': 'no-cache', ...(m ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}) })
  const s = createReadStream(file, { start, end })
  s.on('error', () => res.destroy())
  res.on('close', () => s.destroy())
  s.pipe(res)
}

export function apply(ctx: Context, config: Config): void {
  mkdirSync(config.dataDir, { recursive: true })
  const logger = (ctx as any).logger?.('dsh-bigeye')
  const log = (msg: string) => {
    logger?.info?.(msg)
    try { appendFileSync(join(config.dataDir, 'bigeye.log'), `${new Date().toISOString()} ${msg}\n`) } catch {}
  }
  const v = new Service(config, log)
  // What is being recorded is saved first.
  ctx.effect(() => () => v.dispose(), 'dsh-bigeye: service')

  const actions: Record<string, (b: any) => unknown> = {
    'setup': () => v.setup.begin(),
    'setup/update': () => v.updateSetup(),
    'setup/cancel': () => v.setup.cancel(),
    'start': b => v.start({ kind: b.kind, value: b.value, title: b.title }),
    'stop': () => v.stop(),
    'pause': () => v.pause(),
    'resume': () => v.resume(),
    'again': () => v.again(),
    'close': () => v.close(),
    'window': () => v.keepWindow(),
    'points': b => v.points(b),
    'settings': b => v.settings(b),
    'scan/open': b => b.id ? (v.openScan(b.id), { scan: true }) : v.openFile(String(b.path ?? '')),
    'scan/pause': () => v.scan?.pause(),
    'scan/go': () => v.scan?.go(),
    'scan/remove': b => v.removeScan(b.id),
    'scan/proxy': () => { void v.scan?.makeProxy() },
    'scan/cut': async b => ({ files: await v.cut(b) }),
    'fetch/cancel': () => v.cancelFetch(),
    'sound': b => v.sound(b.sound),
    'action': b => v.action(b),
    'hand': () => v.hand.ask({ op: 'state' }),
    'clip/remove': b => v.removeClip(b.id),
    'clip/reveal': b => { const f = v.clip(b.id)?.file; if (f) reveal(f) },
    'reveal': () => { mkdirSync(v.store.data.settings.saveDir, { recursive: true }); reveal(join(v.store.data.settings.saveDir, '.')) },
    'privacy': b => privacySettings(b.kind === 'screen' || b.kind === 'hands' ? b.kind : 'camera'),
  }

  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (!local(req)) return send(res, 403, { error: '只能在这台电脑上用' })
    const url = new URL(req.url ?? '/', 'http://x'), route = url.pathname.replace(/^\/bigeye\/?/, ''), q = url.searchParams
    try {
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (route === 'state') return send(res, 200, v.state(Number(q.get('since')) || 0))
        if (route === 'devices') return send(res, 200, { devices: await v.devices() })
        if (route === 'windows') return send(res, 200, await v.windows())
        if (route === 'windows/thumb') return sendFile(req, res, await v.windowThumb(q.get('id') ?? ''))
        if (route === 'live') { if (!v.watch || v.watch.over) { res.writeHead(404); res.end(); return } return v.watch.view(res) }
        if (route === 'watch/frame') { const w = v.watch; return sendFile(req, res, w && w.id === q.get('id') ? w.shot(Number(q.get('t')) || 0) : undefined) }
        if (route === 'clip') return sendFile(req, res, v.clip(q.get('id') ?? '')?.file)
        if (route === 'clip/thumb') return sendFile(req, res, join(places(config.dataDir).thumbs, `${basename(q.get('id') ?? '')}.jpg`))
        if (route === 'film') { const s = v.scan; return sendFile(req, res, s?.info.id === q.get('id') ? (s!.proxy.file ?? s!.info.path) : undefined) }
        if (route === 'film/thumb') { const s = v.scan; return sendFile(req, res, s?.info.id === q.get('id') ? await s!.thumb(Number(q.get('t')) || 0) : undefined) }
        if (route === 'poster') { const info = v.store.data.scans.find(x => x.id === q.get('id')); return sendFile(req, res, info && existsSync(info.path) ? await poster(config.dataDir, info).catch(() => undefined) : undefined) }
        return send(res, 404, { error: 'no such page' })
      }
      // A header of our own: another site's page cannot send it.
      if (req.headers['x-bigeye'] !== '1') return send(res, 403, { error: '不允许' })
      if (route === 'upload') {
        const title = (q.get('name') ?? 'video').replace(/[\\/]+/g, ' ').slice(-160)
        const dir = places(config.dataDir).uploads
        mkdirSync(dir, { recursive: true })
        const path = join(dir, `${newId()}${/^\.\w{1,5}$/.test(extname(title)) ? extname(title).toLowerCase() : '.mp4'}`)
        try {
          await new Promise<void>((ok, no) => { const w = createWriteStream(path); req.pipe(w); w.on('finish', ok); w.on('error', no); req.on('aborted', () => no(new Error('没传完'))) })
        } catch (err) { rmSync(path, { force: true }); throw err }
        return send(res, 200, v.openFile(path, title, true))
      }
      const act = Object.hasOwn(actions, route) ? actions[route] : undefined
      if (!act) return send(res, 404, { error: 'no such action' })
      send(res, 200, await act(await json(req)))
    } catch (err) {
      if (res.headersSent) res.destroy()
      else send(res, 400, { error: (err as Error).message })
    }
  }
  ctx.effect(() => (ctx as any).webServer.register({ kind: 'prefix', path: '/bigeye', handler }), 'dsh-bigeye: page')

  ctx.inject(['tools'], (c: any) => {
    for (const t of tools(v)) c.effect(() => c.tools.register({
      name: t.name, description: t.description, parameters: t.parameters,
      output: { schema: { type: 'object' }, render: (_a: unknown, r: unknown) => [{ type: 'text', text: JSON.stringify(r, null, 1) }] },
      execute: async (args: any) => JSON.parse(JSON.stringify(await t.execute(args ?? {}).catch((e: Error) => ({ error: e.message })))),
      presentCall: () => ({ card: 'generic', title: t.title, kind: t.kind }),
    }), `dsh-bigeye: tool ${t.name}`)
  })
}
