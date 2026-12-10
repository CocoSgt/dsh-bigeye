/** Does it find a model that is already on the computer? (Sparse files stand in for it: the size is all that is looked at.) */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findWeights, WEIGHTS } from '../src/setup.ts'

const put = (dir: string, short = 0) => { mkdirSync(dir, { recursive: true }); for (const [f, n] of Object.entries(WEIGHTS)) { writeFileSync(join(dir, f), ''); truncateSync(join(dir, f), n - short) } }
const bare = async (f: (home: string) => Promise<void>) => {
  const home = mkdtempSync(join(tmpdir(), 'bigeye-')), keep = { ...process.env }
  for (const k of ['HF_HOME', 'HF_HUB_CACHE', 'MODELSCOPE_CACHE']) delete process.env[k]
  // Not the Mac's own list of files: this is about the folder made here.
  process.env.PATH = ''
  try { await f(home) } finally { Object.assign(process.env, keep); rmSync(home, { recursive: true, force: true }) }
}

test('the model is found under any name, and in the cache of another program', async () => {
  await bare(async home => { const d = join(home, 'ai', 'some model'); put(d); assert.equal(await findWeights(home), d) })
  await bare(async home => {
    // As Hugging Face keeps it: links to the files themselves.
    const real = join(home, '.blobs'), d = join(home, '.cache', 'huggingface', 'hub', 'models--x--y', 'snapshots', 'abc')
    put(real); mkdirSync(d, { recursive: true })
    for (const f of Object.keys(WEIGHTS)) symlinkSync(join(real, f), join(d, f))
    assert.equal(await findWeights(home), d)
  })
})

test('one that is not whole, or is another one, is not taken', () => bare(async home => {
  put(join(home, 'half'), 1)
  assert.equal(await findWeights(home), undefined)
}))
