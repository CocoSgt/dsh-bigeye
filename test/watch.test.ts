/** A file played as if live, with a stand-in for the model: does what is saved hold the seconds around the trigger? */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { find, places } from '../src/proc.ts'
import { addPoint, type Point, Store } from '../src/store.ts'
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
    const points: Point[] = [], p = addPoint(points, '测试'), q = addPoint(points, '另一件')
    const started = Date.now(), sec = () => (Date.now() - started) / 1000
    const looks: number[] = []
    const engine = { tick: async (_s: string, _t: number, jpeg: Buffer, points: string[]) => {
      assert.equal(jpeg.readUInt16BE(0), 0xffd8)
      looks.push(sec())
      return { ms: 1, scores: points.map(x => x === '测试' ? (sec() > 10 && sec() < 12 ? 0.9 : 0.1) : (sec() > 14 && sec() < 15.5 ? 0.9 : 0.1)) }
    }, forget() {} }
    const w = new Watch({ kind: 'replay', value: film, title: '测试' }, { dataDir: dir, store, engine: engine as never, ways: () => ({ ffmpeg: ffmpeg!, python: '', rtmpPort: 0, pushKey: '' }), log: () => {} }, points)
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

test('a window comes through a pipe; a point that only rings records nothing', { skip: !ffmpeg || process.platform === 'win32', timeout: 40_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bigeye-'))
  let w: Watch | undefined
  try {
    // Stands in for engine/window.py: says its size, then gives raw pictures.
    const feed = join(dir, 'feed')
    writeFileSync(feed, `#!/bin/sh\necho '{"width": 320, "height": 180, "fps": 15}' >&2\nexec "${ffmpeg}" -loglevel error -re -f lavfi -i testsrc2=size=320x180:rate=15 -pix_fmt bgra -f rawvideo -\n`)
    chmodSync(feed, 0o755)
    const store = new Store(dir)
    Object.assign(store.data.settings, { pre: 2, post: 2, saveDir: join(dir, 'out'), notify: false })
    const points: Point[] = [], rings = addPoint(points, '只提醒'), films = addPoint(points, '录下来')
    rings.then.record = false
    let seen = { rings: 0, films: 0 }
    const started = Date.now(), sec = () => (Date.now() - started) / 1000
    const engine = { tick: async (_s: string, _t: number, _j: Buffer, points: string[]) => ({ ms: 1, scores: points.map(x => x === '只提醒' ? (sec() > 3 ? 0.9 : 0.1) : (sec() > 7 && sec() < 8.5 ? 0.9 : 0.1)) }), forget() {} }
    w = new Watch({ kind: 'window', value: 'x/1', title: '窗口' }, { dataDir: dir, store, engine: engine as never, ways: () => ({ ffmpeg: ffmpeg!, python: feed, rtmpPort: 0, pushKey: '' }), log: m => { if (m.startsWith('trigger: 只提醒')) seen.rings++; if (m.startsWith('trigger: 录下来')) seen.films++ } }, points)
    w.start()
    await wait(6000)
    assert.equal(w.state, 'running', w.error)
    assert.equal(seen.rings, 1)
    assert.equal(store.data.clips.length, 0, 'ringing alone records nothing')
    await wait(14_000)
    assert.equal(seen.films, 1)
    assert.equal(store.data.clips.length, 1)
    assert.deepEqual(store.data.clips[0]!.pointIds, [films.id])
    assert.equal(store.data.clips[0]!.state, 'saved', store.data.clips[0]!.error)
    await w.stop()
    await wait(2000)
    assert.equal(execFileSync('sh', ['-c', `pgrep -f "rawvideo -$" | wc -l`]).toString().trim(), '0', 'the feed ends with it')
  } finally { await w?.stop(); rmSync(dir, { recursive: true, force: true }) }
})

test('a pause is not looked at; what is over can be looked back at, and after a restart', { skip: !ffmpeg, timeout: 40_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bigeye-'))
  let w: Watch | undefined
  try {
    const film = join(dir, 'film.mp4')
    execFileSync(ffmpeg!, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-t', '60', '-c:v', 'libx264', '-g', '30', '-pix_fmt', 'yuv420p', film])
    const store = new Store(dir), points: Point[] = []
    Object.assign(store.data.settings, { pre: 5, post: 60, saveDir: join(dir, 'out'), notify: false })
    addPoint(points, '一直有')
    let looks = 0
    const engine = { tick: async () => { looks++; return { ms: 1, scores: [0.9] } }, forget() {} }
    const o = { dataDir: dir, store, engine: engine as never, ways: () => ({ ffmpeg: ffmpeg!, python: '', rtmpPort: 0, pushKey: '' }), log: () => {} }
    w = new Watch({ kind: 'replay', value: film, title: '测试' }, o, points)
    w.start()
    await wait(7000)
    assert.equal(store.data.clips[0]?.state, 'recording')
    assert.equal(store.data.clips[0]!.watch, w.id)
    w.pause()
    assert.equal(w.summary().state, 'paused')
    await wait(300)
    const before = looks
    await wait(6500)
    assert.equal(looks, before, 'nothing is looked at')
    assert.ok(w.now(), 'the picture stays')
    assert.equal(store.data.clips.length, 1)
    assert.equal(store.data.clips[0]!.state, 'saved', 'what was being recorded is saved')
    w.resume()
    await wait(3000)
    assert.ok(looks > before, 'and goes on at once')
    const resumed = w.pauses[0]![1]!
    assert.equal(store.data.clips.length, 2)
    assert.ok(store.data.clips[0]!.from >= resumed, 'nothing of the pause is in the next one')
    await w.stop()
    const s = w.summary()
    assert.equal(s.state, 'ended')
    assert.equal(store.data.clips[0]!.state, 'saved', store.data.clips[0]!.error)
    assert.ok(s.endedAt && s.frames && s.frames.from >= s.startedAt - 1000 && s.frames.to > s.startedAt + 10_000)
    assert.ok(existsSync(w.shot(s.startedAt + 5000)!))
    assert.equal(w.shot(s.startedAt - 60_000), undefined)
    const again = Watch.last(o)!
    assert.equal(again.id, w.id)
    assert.equal(again.summary().state, 'ended')
    assert.equal(again.ticks.length, w.ticks.length)
    assert.deepEqual(again.points.map(p => p.text), ['一直有'])
    again.discard()
    assert.equal(Watch.last(o), undefined)
  } finally { await w?.stop(); rmSync(dir, { recursive: true, force: true }) }
})

test('what is seen and what is done about it are one line of the record', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bigeye-'))
  try {
    const w = new Watch({ kind: 'window', value: 'com.game/1', title: '游戏' }, { dataDir: dir, store: new Store(dir), engine: {} as never, ways: () => ({}) as never, log: () => {} })
    w.note({ key: 'p', pointId: 'p', what: '鱼漂抖动' })
    w.note({ key: 'q', what: '背包满了' })
    w.note({ key: 'p', did: '右键点鱼漂', ok: true })
    w.note({ key: 'p', did: '右键点鱼漂', ok: false, why: '没看到鱼漂' })
    assert.deepEqual(w.log.map(({ t: _, ...e }) => e), [{ pointId: 'p', what: '鱼漂抖动', did: '右键点鱼漂', ok: true }, { what: '背包满了' }, { did: '右键点鱼漂', ok: false, why: '没看到鱼漂' }])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
