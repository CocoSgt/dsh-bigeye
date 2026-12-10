/** A file played as if live, with a stand-in for the model: does what is saved hold the seconds around the trigger? */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { find, places } from '../src/proc.ts'
import { Store } from '../src/store.ts'
import { Watch } from '../src/watch.ts'

const ffmpeg = find('ffmpeg')
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

test('records the seconds before and after, and one recording for two triggers', { skip: !ffmpeg, timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bigeye-'))
  try {
    const film = join(dir, 'film.mp4')
    execFileSync(ffmpeg!, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-t', '34', '-c:v', 'libx264', '-g', '30', '-pix_fmt', 'yuv420p', film])
    const store = new Store(dir)
    Object.assign(store.data.settings, { pre: 5, post: 4, saveDir: join(dir, 'out'), notify: false })
    const p = store.add('测试'), q = store.add('另一件')
    const started = Date.now(), sec = () => (Date.now() - started) / 1000
    const looks: number[] = []
    const engine = { tick: async (_s: string, _t: number, jpeg: Buffer, points: string[]) => {
      assert.equal(jpeg.readUInt16BE(0), 0xffd8)
      looks.push(sec())
      return { ms: 1, scores: points.map(x => x === '测试' ? (sec() > 10 && sec() < 12 ? 0.9 : 0.1) : (sec() > 14 && sec() < 15.5 ? 0.9 : 0.1)) }
    }, forget() {} }
    const w = new Watch({ kind: 'replay', value: film, title: '测试' }, { dataDir: dir, store, engine: engine as never, ways: () => ({ ffmpeg: ffmpeg!, python: '', rtmpPort: 0, pushKey: '' }), log: () => {} })
    w.start()
    await wait(3000)
    assert.equal(w.state, 'running')
    await wait(24_000)
    const [c] = store.data.clips
    assert.ok(c, 'a recording was made')
    assert.equal(store.data.clips.length, 1, 'both triggers are in one recording')
    assert.deepEqual(c.pointIds, [p.id, q.id])
    assert.equal(c.state, 'saved', c.error)
    assert.ok(looks.length >= 18, `looked about once a second (${looks.length})`)
    const err = execFileSync('sh', ['-c', `"${ffmpeg}" -hide_banner -i "${c.file}" -f null - 2>&1 | grep Duration`]).toString()
    const m = /Duration: 00:00:(\d+\.\d+)/.exec(err)!
    const len = Number(m[1])
    // From 5 s before the first trigger (10 s) to 4 s after the last of the second (about 15): some 14 s, in two-second pieces.
    assert.ok(len >= 12 && len <= 19, `length ${len}`)
    const at = (c.at - started) / 1000
    assert.ok(Math.abs(at - 10.5) < 1.6, `triggered at ${at}`)
    assert.ok((c.at - c.from) / 1000 >= 4.5 && (c.at - c.from) / 1000 <= 8.5, `before: ${(c.at - c.from) / 1000}`)
    // Pieces no longer needed are gone.
    const ring = join(places(dir).ring, w.id)
    assert.ok(existsSync(ring) && readdirSync(ring).length < 18)
    await w.stop()
    assert.ok(!existsSync(ring), 'nothing left behind')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
