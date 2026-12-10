import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hits, nextLook, strides } from '../src/scan.ts'
import { Trigger, safe, stamp, until } from '../src/watch.ts'

/** Read a pretend film in which the thing happens at `yes`, the way Scan does. Seconds in the order looked at. */
function read(duration: number, yes: (t: number) => boolean) {
  const scores = new Map<number, number>(), order: number[] = []
  for (;;) {
    const t = nextLook(duration, [{ scores, level: 0.6 }], x => scores.has(x))
    if (t === undefined) return { scores, order }
    assert.ok(!scores.has(t), `looked twice at ${t}`)
    scores.set(t, yes(t) ? 0.9 : 0.1); order.push(t)
    assert.ok(order.length < 20000)
  }
}

test('a short film is looked at every second', () => {
  const { scores } = read(50, () => false)
  assert.equal(scores.size, 50)
})

test('the first pass is quick however long the film, and covers it evenly', () => {
  for (const d of [60, 600, 3600, 4 * 3600]) {
    const { first, last } = strides(d)
    assert.ok(d / first <= 90 && first >= last)
    assert.equal(Math.log2(first / last) % 1, 0)
  }
})

test('what the first pass sees is tracked to the second before anything else is filled in', () => {
  const inside = (t: number) => t >= 1000 && t <= 1100
  const { order, scores } = read(3600, inside)
  const { first } = strides(3600)
  const early = order.slice(0, Math.ceil(3600 / first) + 20)
  assert.ok(early.includes(1000) && early.includes(999), 'start found')
  assert.ok(early.includes(1100) && early.includes(1101), 'end found')
  assert.deepEqual(hits('p', scores, 0.6, 3600), [{ pointId: 'p', from: 1000, to: 1101, best: 0.9 }])
})

test('a brief event is found once the gaps are filled', () => {
  const { scores } = read(900, t => t === 437 || t === 438)
  assert.deepEqual(hits('p', scores, 0.6, 900).map(h => [h.from, h.to]), [[437, 439]])
})

test('a short dip does not cut a hit in two, a longer one does', () => {
  const m = new Map([[1, .9], [2, .1], [3, .9], [4, .1], [5, .1], [6, .1], [7, .9]])
  assert.deepEqual(hits('p', m, 0.6, 60).map(h => [h.from, h.to]), [[1, 4], [7, 8]])
})

test('sensitivity works on the same looks', () => {
  const m = new Map([[0, .1], [1, .5], [2, .7], [3, .85]])
  assert.equal(hits('p', m, 0.45, 60)[0]!.from, 1)
  assert.equal(hits('p', m, 0.6, 60)[0]!.from, 2)
  assert.equal(hits('p', m, 0.8, 60)[0]!.from, 3)
})

test('a trigger fires once while it lasts, and again after it has clearly ended', () => {
  const t = new Trigger()
  assert.deepEqual([.1, .7, .9, .5, .7, .1, .7, .1, .1, .7].map(x => t.feed(x, .6)), [false, true, false, false, false, false, false, false, false, true])
})

test('file names are safe', () => {
  assert.equal(safe('有人/进门:"快"?'), '有人 进门 快')
  assert.match(stamp(0), /^\d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d$/)
})

test('a recording goes on while its trigger lasts, up to ten minutes, and always gets all of its after', () => {
  const min = 60_000
  assert.equal(until(0, 0, 1 * min), 1 * min)
  assert.equal(until(0, 3 * min, 1 * min), 4 * min)
  assert.equal(until(0, 30 * min, 1 * min), 10 * min)
  assert.equal(until(0, 0, 60 * min), 60 * min)
  assert.equal(until(0, 5 * min, 60 * min), 60 * min)
})
