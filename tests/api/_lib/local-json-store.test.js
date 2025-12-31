// @ts-check
import { describe, expect, it, vi } from 'vitest'
import { writeTextFile } from '../../../api/_lib/local-json-store.js'

describe('api/_lib/local-json-store.js', () => {
  it('tags ENOSPC write failures as disk-full while preserving the thrown error', async () => {
    const warn = vi.fn()
    const enospc = Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })

    await expect(
      writeTextFile('/tmp/local-json-store-enospc.json', '{}', {
        logger: { warn },
        mkdirImpl: vi.fn(async () => {}),
        writeFileImpl: vi.fn(async () => {
          throw enospc
        }),
        renameImpl: vi.fn(async () => {}),
        unlinkImpl: vi.fn(async () => {}),
      })
    ).rejects.toMatchObject({
      code: 'ENOSPC',
      isDiskFull: true,
      diskFull: true,
      storageFailureReason: 'disk-full',
      localWritePath: '/tmp/local-json-store-enospc.json',
    })
    expect(warn).toHaveBeenCalled()
  })
})
