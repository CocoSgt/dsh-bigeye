/**
 * One click from an empty computer to a working BigEye. Nothing has to be there beforehand and nothing is put
 * anywhere but BigEye's own folder: a Python of its own, the packages, ffmpeg, the model (about 12 GB in all).
 * Whatever is already there is used; a stopped download goes on where it stopped. Downloads come from the
 * faster of the official site and a mirror in China, timed when it starts.
 */
import { createHash } from 'node:crypto'
import { chmodSync, constants, copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, realpathSync, statfsSync, statSync, writeFileSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { homedir, totalmem } from 'node:os'
import { dirname, join } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { find, output, places, sleep, WIN } from './proc.ts'
import { MAC_PACKAGES } from './source.ts'

export const REPO = 'lmms-lab-encoder/LLaVA-OneVision-2.5-4B-Instruct'
/** The model brings its own code, which runs here: only ever this exact, looked-at version. */
export const REVISION = '9cc2f8890673e66981a4b2f794e2999157b3243b'
const MODEL_BYTES = 9.95e9
/** The big files of it. Found anywhere on this computer, by name and size, they are not fetched again. */
export const WEIGHTS: Record<string, number> = { 'model-00001-of-00003.safetensors': 4958192968, 'model-00002-of-00003.safetensors': 4995605400, 'model-00003-of-00003.safetensors': 552472944 }
const PACKAGES = ['torch>=2.6', 'torchvision', 'transformers==5.9.0', 'accelerate>=1.1', 'pillow>=10', 'numpy', 'opencv-python-headless', 'huggingface_hub', 'yt-dlp', 'imageio-ffmpeg']
/** Earlier lists this version still works with: those who have them need not do anything, but may. */
const STILL_GOOD: string[] = []
/** What goes stale by itself: sites change, and it has to follow them. */
const FRESH = ['yt-dlp']
const INDEXES = ['https://pypi.org/simple', 'https://mirrors.aliyun.com/pypi/simple']
const HUBS = ['https://huggingface.co', 'https://hf-mirror.com']
const PYTHON_MIRROR = 'https://registry.npmmirror.com/-/binary/python-build-standalone'

export type StepId = 'python' | 'packages' | 'model' | 'start'
export interface Step { id: StepId; state: 'wait' | 'run' | 'done' | 'fail'; pct?: number; detail?: string }
export interface SetupState { ready: boolean; running: boolean; steps: Step[]; error?: string; bytes: number; blocked?: string; newer?: boolean; found?: boolean }

/** A folder holding the whole model. */
export function isModel(dir: string): boolean {
  try {
    const index = JSON.parse(readFileSync(join(dir, 'model.safetensors.index.json'), 'utf8')) as { weight_map: Record<string, string> }
    return existsSync(join(dir, 'config.json')) && [...new Set(Object.values(index.weight_map))].every(f => statSync(join(dir, f)).size > 1e6)
  } catch { return false }
}

/** Not looked into: what macOS would ask the person about, and what cannot hold a model. */
const NOT = new Set(['Library', 'Desktop', 'Documents', 'Downloads', 'Pictures', 'Movies', 'Music', 'Public', 'Applications', 'node_modules', 'site-packages', '__pycache__'])
/** A folder with the model's big files, from some other program: in the usual caches, or a few folders deep at home. */
export async function findWeights(home = homedir(), seconds = 20): Promise<string | undefined> {
  const env = process.env, first = Object.keys(WEIGHTS)[0]!, end = Date.now() + seconds * 1000
  const whole = (dir: string) => Object.entries(WEIGHTS).every(([f, n]) => { try { return statSync(join(dir, f)).size === n } catch { return false } })
  const caches = [env.HF_HUB_CACHE, env.HF_HOME, env.MODELSCOPE_CACHE, join(home, '.cache', 'huggingface'), join(home, '.cache', 'modelscope'), join(home, '.cache'), join(home, '.lmstudio')].filter(d => !!d) as string[]
  let next: [string, number][] = [...caches.map((d): [string, number] => [d, 7]), [home, 5]]
  const seen = new Set<string>()
  while (next.length && Date.now() < end) {
    const now = next
    next = []
    for (const [dir, deep] of now) {
      if (seen.has(dir) || Date.now() > end) continue
      seen.add(dir)
      const list = await readdir(dir, { withFileTypes: true }).catch(() => [])
      if (list.some(f => f.name === first) && whole(dir)) return dir
      if (deep > 0 && list.length < 3000) for (const f of list) if (f.isDirectory() && !NOT.has(f.name) && (!f.name.startsWith('.') || dir !== home)) next.push([join(dir, f.name), deep - 1])
    }
  }
  // Wherever else (another disk, a folder of downloads): what the Mac itself has listed.
  if (process.platform === 'darwin') for (const f of (await output('mdfind', ['-name', first], { timeout: 5000 }).catch(() => '')).split('\n')) if (f.endsWith(`/${first}`) && whole(dirname(f))) return dirname(f)
  return undefined
}

export class Setup {
  private s: SetupState = { ready: false, running: false, steps: [], bytes: 0 }
  private readonly at
  private abort?: AbortController

  constructor(private readonly dataDir: string, private readonly o: {
    log(msg: string): void
    /** A model folder chosen in the settings. */
    modelDir(): string | undefined
    /** Start the model; throws with the reason when it cannot. */
    start(): Promise<void>
  }) {
    this.at = places(dataDir)
    if (!this.model()) void findWeights().then(d => { this.found = d }, () => {})
  }
  /** The model's big files, in some other program's folder. */
  private found?: string

  /** Where the model is, if it is anywhere on this computer. */
  model(): string | undefined {
    const hub = join(process.env.HF_HOME ?? join(homedir(), '.cache', 'huggingface'), 'hub', `models--${REPO.replace('/', '--')}`, 'snapshots')
    const name = REPO.split('/')[1]!
    const cached = existsSync(hub) ? readdirSync(hub).map(d => join(hub, d)) : []
    return [this.o.modelDir(), this.at.model, join(homedir(), '.cache', 'ov-local', 'models', name), join(homedir(), 'ov25', 'model-4b'), ...cached].find(d => d && isModel(d))
  }

  private get stamp() { return join(this.at.env, '.bigeye') }
  private get recipe() { return createHash('sha1').update(PACKAGES.join()).digest('hex') }
  private packagesReady(): boolean {
    try { return existsSync(this.at.python) && [this.recipe, ...STILL_GOOD].includes(readFileSync(this.stamp, 'utf8')) } catch { return false }
  }
  /** Is there a newer set of packages, that nobody has to take? */
  private newer(): boolean { return this.packagesReady() && readFileSync(this.stamp, 'utf8') !== this.recipe }

  /** Why this computer cannot run it, if so. */
  private blocked(): string | undefined {
    if (process.platform === 'darwin' && process.arch !== 'arm64') return '需要 Apple 芯片的 Mac'
    if (totalmem() < 15e9) return '内存不够：至少要 16 GB'
    return undefined
  }

  state(): SetupState {
    const ready = this.packagesReady() && !!this.model()
    const bytes = (this.packagesReady() ? 0 : 1.6e9) + (this.model() || this.found ? 0 : MODEL_BYTES)
    return { ...this.s, ready: ready && !this.s.running, bytes, blocked: this.blocked(), newer: this.newer(), found: !!this.found }
  }

  begin(): void { if (!this.s.running) void this.run() }
  /** Bring the packages up to date, when the person asks for it. The model stays. */
  update(): void { if (!this.s.running && this.packagesReady()) void this.run(true) }
  cancel(): void { this.abort?.abort() }

  private step(id: StepId): Step { return this.s.steps.find(x => x.id === id)! }

  private async run(update = false): Promise<void> {
    const abort = (this.abort = new AbortController())
    this.s = { ready: false, running: true, bytes: 0, steps: (['python', 'packages', 'model', 'start'] as const).map(id => ({ id, state: 'wait' })) }
    let now: StepId = 'python'
    const go = async (id: StepId, fn: (st: Step) => Promise<void>) => {
      now = id
      const st = this.step(id)
      st.state = 'run'
      await fn(st)
      if (abort.signal.aborted) throw new Error('已停止')
      st.state = 'done'; st.pct = undefined; st.detail = undefined
    }
    try {
      mkdirSync(this.dataDir, { recursive: true })
      const free = statfsSync(this.dataDir)
      const need = this.state().bytes
      if (free.bavail * free.bsize < need + 2e9) throw new Error(`磁盘空间不够：还要 ${Math.ceil((need + 2e9) / 1e9)} GB`)
      let index = INDEXES[0]!
      await go('python', async st => {
        if (this.packagesReady() && !update) return
        st.detail = '找最快的下载源'
        index = await faster(INDEXES, async i => new URL((await wheels(i)).at(-1)!.url).href)
        this.o.log(`setup: packages from ${index}`)
        const uv = await this.uv(index, st)
        if (update) return // what is there is built on
        st.detail = '准备 Python'
        const env = { ...process.env, ...(index === INDEXES[0] ? {} : { UV_PYTHON_INSTALL_MIRROR: PYTHON_MIRROR }) }
        await output(uv, ['venv', '--clear', '--python', '>=3.10,<3.14', this.at.env], { env, signal: abort.signal })
      })
      await go('packages', async st => {
        if (this.packagesReady() && !update) return
        const uv = await this.uv(index, st)
        const args = ['pip', 'install', '--python', this.at.python, '--index-url', index, ...(process.platform === 'darwin' ? MAC_PACKAGES : ['--torch-backend', 'auto']), ...FRESH.flatMap(p => ['--upgrade-package', p]), ...PACKAGES]
        // uv says what it starts on and what has arrived: "Downloading torch (78.3MiB)", "Downloaded torch".
        const sizes = new Map<string, number>(), got = new Set<string>()
        await output(uv, args, {
          env: { ...process.env, UV_HTTP_TIMEOUT: '120', NO_COLOR: '1' }, signal: abort.signal,
          onLine: l => {
            const a = /Downloading (\S+) \(([\d.]+)\s*([KMG])iB\)/.exec(l), b = /Downloaded (\S+)/.exec(l)
            if (a) sizes.set(a[1]!, Number(a[2]) * { K: 1, M: 1024, G: 1024 ** 2 }[a[3] as 'K' | 'M' | 'G'])
            if (b) got.add(b[1]!)
            if (/^Installed|^Prepared/.test(l)) st.detail = '快好了'
            else if (sizes.size) {
              const sum = (of: Iterable<string>) => [...of].reduce((n, k) => n + (sizes.get(k) ?? 0), 0)
              const left = [...sizes.keys()].filter(k => !got.has(k)).sort((x, y) => sizes.get(y)! - sizes.get(x)!)
              st.pct = Math.round((sum(got) / sum(sizes.keys())) * 100)
              st.detail = left.length ? `正在下载 ${left[0]}，还有 ${left.length} 个` : '快好了'
            } else st.detail = '在算要装哪些'
          },
        })
        writeFileSync(this.stamp, this.recipe)
        if (process.platform === 'darwin') writeFileSync(this.mark(MAC_PACKAGES), '')
      })
      await go('model', async st => { if (!this.model()) await this.download(st, abort.signal) })
      await go('start', async () => { await this.o.start() })
    } catch (err) {
      const st = this.step(now)
      st.state = 'fail'
      this.s.error = abort.signal.aborted ? undefined : (err as Error).message
      this.o.log(`setup: ${now} failed: ${(err as Error).message}`)
    } finally {
      this.s.running = false
      if (!this.s.error) this.s.steps = abort.signal.aborted ? [] : this.s.steps
    }
  }

  /** uv (installs Python and packages, fast): the one on this computer, else a copy of our own. */
  private async uv(index: string, st: Step): Promise<string> {
    const have = find('uv', [this.at.bin])
    if (have) return have
    st.detail = '下载安装工具'
    const wheel = (await wheels(index)).at(-1)!
    const data = Buffer.from(await (await fetch(wheel.url)).arrayBuffer())
    if (createHash('sha256').update(data).digest('hex') !== wheel.sha256) throw new Error('下载的文件不完整，请再试一次')
    const name = WIN ? 'uv.exe' : 'uv'
    const file = join(this.at.bin, name)
    mkdirSync(this.at.bin, { recursive: true })
    writeFileSync(file, unzip(data, n => n.endsWith(`/scripts/${name}`)))
    if (!WIN) chmodSync(file, 0o755)
    return file
  }

  private mark = (packages: string[]) => join(this.at.env, `.bigeye-${createHash('sha1').update(packages.join()).digest('hex').slice(0, 8)}`)
  /** A few more packages, for those who had the rest before these were needed. */
  async extra(packages: string[]): Promise<void> {
    if (existsSync(this.mark(packages))) return
    const index = await faster(INDEXES, async i => new URL((await wheels(i)).at(-1)!.url).href)
    await output(await this.uv(index, { id: 'packages', state: 'run' }), ['pip', 'install', '--python', this.at.python, '--index-url', index, ...packages], { timeout: 180_000 })
    writeFileSync(this.mark(packages), '')
  }

  /** Take over the big files from wherever they are. On a Mac that costs no room, and nothing is lost when they are deleted there. */
  private async adopt(): Promise<boolean> {
    const from = await findWeights()
    if (!from || from === this.at.model) return false
    mkdirSync(this.at.model, { recursive: true })
    for (const f of Object.keys(WEIGHTS)) {
      const a = join(from, f), b = join(this.at.model, f)
      if (existsSync(b)) continue
      const ways = [() => copyFileSync(a, b, constants.COPYFILE_FICLONE_FORCE), () => linkSync(realpathSync(a), b)]
      if (!ways.some(way => { try { way(); return true } catch { return false } })) return false
    }
    this.o.log(`setup: model files from ${from}`)
    return true
  }

  private async download(st: Step, signal: AbortSignal): Promise<void> {
    st.detail = '看看这台电脑上有没有'
    const own = await this.adopt()
    st.detail = '找最快的下载源'
    const hub = await faster(HUBS, h => `${h}/${REPO}/resolve/${REVISION}/model-00003-of-00003.safetensors`)
    this.o.log(`setup: model from ${hub}`)
    mkdirSync(this.at.model, { recursive: true })
    const code = `from huggingface_hub import snapshot_download\nsnapshot_download(${JSON.stringify(REPO)}, revision=${JSON.stringify(REVISION)}, local_dir=${JSON.stringify(this.at.model)})`
    const env = { ...process.env, HF_ENDPOINT: hub, HF_HUB_DISABLE_PROGRESS_BARS: '1', HF_HUB_DOWNLOAD_TIMEOUT: '30', ...(hub === HUBS[0] ? {} : { HF_HUB_DISABLE_XET: '1' }) }
    let last = { at: Date.now(), bytes: size(this.at.model) }
    const timer = setInterval(() => {
      // (The ones that were here are checked to the last byte, and only the small files fetched.)
      if (own) { st.detail = '这台电脑上有，正在核对'; st.pct = undefined; return }
      const bytes = size(this.at.model), sec = (Date.now() - last.at) / 1000
      st.pct = Math.min(99, Math.floor((bytes / MODEL_BYTES) * 100))
      if (sec >= 3) {
        const speed = Math.max(0, bytes - last.bytes) / sec
        st.detail = `${(bytes / 1e9).toFixed(1)} / ${(MODEL_BYTES / 1e9).toFixed(1)} GB${speed > 1e5 ? ` · ${(speed / 1e6).toFixed(1)} MB/s · 还要 ${minutes((MODEL_BYTES - bytes) / speed)}` : ''}`
        last = { at: Date.now(), bytes }
      }
    }, 1000)
    try {
      // A dropped connection is not the end of it: go on from what has arrived.
      for (let tries = 0; ; tries++) {
        try { await output(this.at.python, ['-c', code], { env, signal }); break } catch (err) {
          if (signal.aborted) throw err
          if (tries >= 5) throw new Error(`模型没下完：${(err as Error).message}`)
          await sleep(3000)
        }
      }
    } finally { clearInterval(timer) }
    if (!signal.aborted && !isModel(this.at.model)) throw new Error('模型没下完，请再点一次')
  }
}

const minutes = (sec: number) => sec > 5400 ? `${(sec / 3600).toFixed(1)} 小时` : sec > 90 ? `${Math.round(sec / 60)} 分钟` : '1 分钟'

/** Bytes in a folder (what has been downloaded so far, unfinished files too). */
function size(dir: string): number {
  let n = 0
  try { for (const f of readdirSync(dir, { withFileTypes: true, recursive: true })) if (f.isFile()) try { n += statSync(join(f.parentPath, f.name)).size } catch {} } catch {}
  return n
}

/** The one that delivers most in a few seconds (they are tried side by side). */
async function faster(bases: string[], file: (base: string) => string | Promise<string>): Promise<string> {
  const speeds = await Promise.all(bases.map(async base => {
    const stop = new AbortController()
    const timer = setTimeout(() => stop.abort(), 5000)
    let bytes = 0
    const start = Date.now()
    try {
      const r = await fetch(await file(base), { headers: { range: 'bytes=0-8388607' }, signal: stop.signal })
      if (r.ok) for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) bytes += c.length
    } catch {} finally { clearTimeout(timer) }
    return { base, speed: bytes / Math.max(0.2, (Date.now() - start) / 1000) }
  }))
  const best = speeds.sort((a, b) => b.speed - a.speed)[0]!
  if (!best.speed) throw new Error('连不上下载源，检查一下网络')
  return best.base
}

/** uv's wheels for this computer, oldest first. */
async function wheels(index: string): Promise<{ url: string; sha256: string }[]> {
  const page = `${index}/uv/`
  const html = await (await fetch(page, { headers: { accept: 'text/html' }, signal: AbortSignal.timeout(20_000) })).text()
  const tag = ({ 'darwin-arm64': /macosx_[\d_]+_arm64\.whl$/, 'linux-x64': /manylinux[^/]*x86_64\.whl$/, 'linux-arm64': /manylinux[^/]*aarch64\.whl$/, 'win32-x64': /win_amd64\.whl$/, 'win32-arm64': /win_arm64\.whl$/ } as Record<string, RegExp>)[`${process.platform}-${process.arch}`]
  const out: { url: string; sha256: string; v: number[] }[] = []
  for (const m of html.matchAll(/href="([^"#]+)#sha256=([0-9a-f]{64})"/g)) {
    const name = m[1]!.split('/').at(-1)!, v = /^uv-(\d+)\.(\d+)\.(\d+)-/.exec(name)
    if (v && tag?.test(name)) out.push({ url: new URL(m[1]!, page).href, sha256: m[2]!, v: v.slice(1).map(Number) })
  }
  if (!out.length) throw new Error('没有适合这台电脑的安装工具')
  return out.sort((a, b) => a.v[0]! - b.v[0]! || a.v[1]! - b.v[1]! || a.v[2]! - b.v[2]!)
}

/** One file out of a zip (a Python wheel is one). */
export function unzip(zip: Buffer, want: (name: string) => boolean): Buffer {
  const end = zip.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'))
  let p = zip.readUInt32LE(end + 16)
  for (let i = 0, n = zip.readUInt16LE(end + 10); i < n; i++) {
    const method = zip.readUInt16LE(p + 10), packed = zip.readUInt32LE(p + 20)
    const nl = zip.readUInt16LE(p + 28), xl = zip.readUInt16LE(p + 30), cl = zip.readUInt16LE(p + 32), at = zip.readUInt32LE(p + 42)
    if (want(zip.toString('utf8', p + 46, p + 46 + nl))) {
      const from = at + 30 + zip.readUInt16LE(at + 26) + zip.readUInt16LE(at + 28)
      const body = zip.subarray(from, from + packed)
      return method === 8 ? inflateRawSync(body) : Buffer.from(body)
    }
    p += 46 + nl + xl + cl
  }
  throw new Error('压缩包里没有需要的文件')
}

/** ffmpeg: the one on this computer, else the copy that came with the packages. */
let bundled: string | undefined
export function ffmpeg(dataDir: string): string {
  const have = find('ffmpeg')
  if (have) return have
  if (bundled && existsSync(bundled)) return bundled
  const env = places(dataDir).env
  const roots = WIN ? [join(env, 'Lib', 'site-packages')] : existsSync(join(env, 'lib')) ? readdirSync(join(env, 'lib')).map(d => join(env, 'lib', d, 'site-packages')) : []
  for (const r of roots) {
    const dir = join(r, 'imageio_ffmpeg', 'binaries')
    const f = existsSync(dir) ? readdirSync(dir).find(x => /^ffmpeg-/.test(x)) : undefined
    if (f) return (bundled = join(dir, f))
  }
  return 'ffmpeg'
}
