import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

export async function temporaryDirectory(t) {
  const parent = await realpath(tmpdir())
  const directory = await mkdtemp(join(parent, 'dsh-jlink-test-'))
  t.after(async () => {
    const target = await realpath(directory)
    assert.equal(target, directory)
    assert.equal(dirname(target), parent)
    assert.match(basename(target), /^dsh-jlink-test-[\w-]{6}$/)
    await rm(target, { recursive: true })
  })
  return directory
}
