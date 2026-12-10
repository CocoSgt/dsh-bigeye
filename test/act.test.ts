import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { codeIn } from '../src/code.ts'
import { find } from '../src/proc.ts'
import { QUICK, QuickEye } from '../src/quick.ts'

test('a code is found in a message', () => {
  assert.equal(codeIn(['信息', '【某某】您的验证码是 482913，5 分钟内有效，请勿泄露']), '482913')
  assert.equal(codeIn(['【银行】尾号 6411 的卡，动态密码：7720']), '7720')
  assert.equal(codeIn(['Your Google verification code is G-558201']), '558201')
  assert.equal(codeIn(['123 456 is your security code']), '123456')
  assert.equal(codeIn(['登录验证码 2024，请勿告诉他人']), '2024')
  assert.equal(codeIn(['10690000123456789', '验证码：90817，10分钟内有效']), '90817')
})

test('what is not a code is left alone', () => {
  assert.equal(codeIn(['会议改到 2026 年 12 月 10 日 14:30']), undefined)
  assert.equal(codeIn(['您尾号 6411 的卡消费 1280.00 元']), undefined)
  assert.equal(codeIn(['日历', '下午 3:00 周会 会议号 88231']), undefined)
})

/** A film as the quick eye gets it: water that ripples, a float that gently sways and, from `at` to `at + 0.8` s, is pulled down. */
function film(seconds: number, at: number, shake = 0): Buffer[] {
  const { width, height, fps } = QUICK, out: Buffer[] = []
  let seed = 7
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
  const tile = Float32Array.from({ length: 64 * 64 }, () => rnd() * 26)
  for (let i = 0; i < seconds * fps; i++) {
    const t = i / fps, b = Buffer.alloc(width * height), dx = Math.round(shake * Math.sin(t * 9)), slide = Math.round(t * 12)
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) b[y * width + x] = 90 + tile[((y + dx) & 63) * 64 + ((x + slide + dx) & 63)]!
    const fy = Math.round(120 + 1.5 * Math.sin(t * 2) + (t >= at && t < at + 0.8 ? 9 * Math.sin((t - at) / 0.8 * Math.PI * 3) : 0)) + dx
    for (let y = fy - 8; y < fy + 8; y++) for (let x = 296 + dx; x < 308 + dx; x++) b[y * width + x] = y < fy ? 60 : 235
    out.push(b)
  }
  return out
}
const BOX = [612, 405, 648, 480] as [number, number, number, number]
const fired = (frames: Buffer[]) => { const eye = new QuickEye(BOX), out: number[] = []; frames.forEach((f, i) => { if (eye.feed(f)) out.push(i / QUICK.fps) }); return out }

test('the quick eye sees the float go under, at once, and nothing else', () => {
  const at = fired(film(14, 8))
  assert.ok(at.length >= 1 && at[0]! >= 8 && at[0]! < 8.4, `fired at ${at}`)
  assert.ok(at.every(t => t >= 8 && t < 9.2), `fired at ${at}`)
})
test('ripples alone do not set it off, nor a shaking camera', () => {
  assert.deepEqual(fired(film(14, 99)), [])
  assert.deepEqual(fired(film(14, 99, 3)), [])
})

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Actions, Codes, inWords, overlap, place, steps } from '../src/act.ts'
import { type Point, Store } from '../src/store.ts'

const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
async function bench(f: (x: { store: Store; actions: Actions; asked: any[]; points: Point[]; world: { box?: [number, number, number, number]; hand: any; source: any; sees: number } }) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'bigeye-'))
  try {
    const store = new Store(dir), asked: any[] = [], points: Point[] = []
    Object.assign(store.data.settings, { hands: true, notify: false })
    const world = { box: BOX as any, hand: { ok: true }, source: { kind: 'window', value: 'com.game/7', title: '游戏' }, sees: 0.9 }
    const actions = new Actions({ store, log: () => {}, open: w => asked.push({ open: w }), hand: { ask: async q => { asked.push(q); return world.hand } }, sight: { source: () => world.source, points: () => points, picture: () => Buffer.from([1]), find: async () => world.box, sees: async () => world.sees } })
    await f({ store, actions, asked, points, world })
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
const FISH = { name: '收竿', when: '鱼漂抖动', target: '鱼漂', steps: [{ do: 'click', button: 'right' }] }

test('when the float dips it is right-clicked where it is', () => bench(async ({ actions, asked, points }) => {
  const a = actions.add({ ...FISH, quick: true })
  assert.equal(points.length, 0, 'the quick eye needs no point')
  const frames = film(14, 8)
  actions.feed(frames[0]!)
  await wait(20)
  assert.deepEqual(actions.watching()[a.id], BOX)
  for (const f of frames) actions.feed(f)
  await wait(20)
  assert.equal(asked.length, 1)
  assert.deepEqual(asked[0], { op: 'do', steps: [{ do: 'click', button: 'right', times: 1, at: [630, 442.5] }], on: { window: 'com.game/7' }, still: 0.3 })
  assert.equal(a.runs, 1)
}))

test('seen by the model: the thing is looked for, then clicked; it has worked, so it is remembered', () => bench(async ({ store, actions, asked, points }) => {
  points.push({ id: 'other', text: '有人', on: true, level: 'normal', then: { record: true, sound: '', say: false } })
  const a = actions.add({ ...FISH, check: '鱼漂不见了' })
  assert.equal(points.shift()!.then.record, false, 'an app that is acted on is not filmed')
  assert.equal(points[0]!.text, '鱼漂抖动')
  assert.equal(points[0]!.then.record, false, 'only for the action, so nothing is recorded')
  actions.seen(points[0]!.id)
  await wait(20)
  assert.equal(asked.length, 1)
  assert.equal(a.kept, false)
  await wait(2200)
  assert.equal(a.kept, true)
  assert.equal(new Store((store as any).file.replace(/\/[^/]*$/, '')).data.actions[0]!.kept, true, 'and still is after a restart')
  actions.remove(a.id)
  assert.equal(points.length, 0)
}))

test('nothing is touched unless the person allowed it, and it stops when it keeps failing', () => bench(async ({ store, actions, asked, world }) => {
  const a = actions.add({ ...FISH, gap: 1 })
  store.data.settings.hands = false
  actions.seen(a.pointId!)
  assert.equal((await actions.run(a)).ok, false)
  assert.equal(asked.length, 0)
  store.data.settings.hands = true
  world.box = undefined
  assert.deepEqual(await actions.run(a), { ok: false, why: '没看到鱼漂' })
  assert.equal(asked.length, 0)
  world.box = BOX as any
  world.source = { kind: 'url', value: 'https://x', title: 'x' }
  ;(actions as any).rest.clear()
  assert.match((await actions.run(a)).why!, /屏幕或应用窗口/)
  world.source = { kind: 'screen', value: 'Capture screen 1', title: '屏幕' }
  world.hand = { ok: false, why: '你正在用鼠标或键盘' }
  for (let i = 0; i < 8; i++) { (actions as any).rest.clear(); await actions.run(a) }
  assert.deepEqual(asked.at(-1).on, { screen: 1 })
  assert.equal(a.on, false, 'off after failing again and again')
}))

test('steps are checked, and said in words', () => {
  assert.throws(() => steps([{ do: 'shell', what: 'rm' }]))
  assert.throws(() => steps([]))
  assert.equal(inWords(steps([{ do: 'click', button: 'right' }, { do: 'wait', seconds: 2 }, { do: 'key', keys: 'space' }])), '右键点它 → 等 2 秒 → 按 space')
  assert.deepEqual(place({ kind: 'screen', value: 'Capture screen 0', title: '' }), { screen: 0 })
  assert.equal(place({ kind: 'camera', value: 'x', title: '' }), undefined)
  assert.ok(overlap([0, 0, 10, 10], [0, 0, 10, 10]) === 1 && overlap([0, 0, 10, 10], [20, 0, 30, 10]) === 0)
})

test('a code is copied once, and filled in only where that was asked for', () => bench(async ({ store }) => {
  const copied: string[] = [], asked: any[] = []
  store.data.settings.codes = 'copy'
  const codes = new Codes({ store, log: m => assert.ok(!/\d{4}/.test(m), 'the code is never logged'), copy: t => copied.push(t), hand: { ask: async q => { asked.push(q); return q.op === 'read' ? { ok: true, lines: ['验证码：482913'] } : { ok: true, filled: true, host: 'a.com' } } } })
  await codes.look(); await codes.look()
  assert.deepEqual(copied, ['482913'])
  assert.ok(asked.every(q => q.op === 'read'))
  Object.assign(store.data.settings, { codes: 'fill', codeSites: ['a.com'] })
  ;(codes as any).last = undefined
  await codes.look()
  assert.deepEqual(asked.at(-1), { op: 'fill', text: '482913', sites: ['a.com'] })
}))

test('an action belongs to the app it was made for, and comes along when that is watched again', () => bench(async ({ actions, asked, points, world }) => {
  const a = actions.add(FISH)
  assert.equal(a.where, 'window:com.game')
  // Another picture: nothing is brought, nothing is done.
  world.source = { kind: 'window', value: 'com.chat/3', title: '聊天' }
  const other: Point[] = []
  actions.bring(other)
  assert.equal(other.length, 0)
  actions.seen(a.pointId!); await wait(20)
  assert.equal(asked.length, 0)
  // The game again, in another window.
  world.source = { kind: 'window', value: 'com.game/91', title: '游戏' }
  const again: Point[] = []
  actions.bring(again)
  assert.deepEqual(again.map(p => [p.text, p.then.record]), [['鱼漂抖动', false]])
  actions.seen(again[0]!.id); await wait(20)
  assert.equal(asked.length, 1)
  assert.equal(points.length, 1)
}))
