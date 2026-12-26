import { describe, expect, it } from 'vitest'
import { dueState } from '../src/shared/due'
import { extractMentions, normalizeUsername } from '../src/shared/mentions'
import { parseMiroUrl } from '../src/shared/miro'
import { stageForListTitle, STANDARD_STAGES } from '../src/shared/stages'
import { encodeBmp, sketchBmp } from '../src/server/util/bmp'
import { imageSize, sniffImageType } from '../src/server/util/imageSize'
import { hashPassword, verifyPassword } from '../src/server/auth'

describe('mentions', () => {
  it('finds usernames and ignores email addresses', () => {
    expect(extractMentions('Ask @riley and @Sam.Patel, not a@b.com')).toEqual(['riley', 'sam.patel'])
    expect(extractMentions('mail me at quinn@example.com')).toEqual([])
    expect(normalizeUsername('NORTH\\Avery.Chen@example.com')).toBe('avery.chen')
  })
})

describe('stages', () => {
  it('recognizes the program lists, including the common misspelling', () => {
    expect(STANDARD_STAGES).toEqual([
      'Assumptions and Requirements',
      'Collateral',
      'To Do',
      'WIP',
      'Ready for Review',
      'Done',
    ])
    expect(stageForListTitle('Colleteral')).toBe('collateral')
    expect(stageForListTitle('Done 🎉')).toBe('done')
    expect(stageForListTitle('IN progress')).toBe('wip')
    expect(stageForListTitle('Blank Column')).toBeNull()
  })
})

describe('miro links', () => {
  it('builds the documented live-embed url and rejects other hosts', () => {
    const link = parseMiroUrl('https://miro.com/app/board/uXjVSampleDemo0=/?moveToWidget=3074457350000000001')
    expect(link?.boardId).toBe('uXjVSampleDemo0=')
    expect(link?.embedUrl).toBe('https://miro.com/app/live-embed/uXjVSampleDemo0=/?autoplay=true&moveToWidget=3074457350000000001')
    expect(parseMiroUrl('https://example.com/app/board/abc')).toBeNull()
    expect(parseMiroUrl('http://miro.com/app/board/abc')).toBeNull()
  })
})

describe('due state', () => {
  it('classifies complete, overdue, and soon', () => {
    const now = Date.parse('2026-06-01T12:00:00.000Z')
    expect(dueState(null, false, now)).toBe('none')
    expect(dueState('2026-06-01T10:00:00.000Z', true, now)).toBe('complete')
    expect(dueState('2026-06-01T10:00:00.000Z', false, now)).toBe('overdue')
    expect(dueState('2026-06-02T10:00:00.000Z', false, now)).toBe('soon')
    expect(dueState('2026-06-08T10:00:00.000Z', false, now)).toBe('later')
  })
})

describe('images and passwords', () => {
  it('sniffs a generated bitmap', () => {
    const bmp = sketchBmp('spruce')
    expect(sniffImageType(bmp)).toBe('bmp')
    expect(imageSize(bmp)).toEqual({ width: 480, height: 270 })
    const tiny = encodeBmp(2, 2, () => [1, 2, 3])
    expect(imageSize(tiny)).toEqual({ width: 2, height: 2 })
  })

  it('verifies a scrypt hash and rejects a wrong password', () => {
    const hash = hashPassword('correct horse battery')
    expect(hash.startsWith('scrypt$')).toBe(true)
    expect(verifyPassword('correct horse battery', hash)).toBe(true)
    expect(verifyPassword('nope', hash)).toBe(false)
    expect(verifyPassword('correct horse battery', 'scrypt$1$1$1$aaaa$bbbb')).toBe(false)
  })
})
