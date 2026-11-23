import { expect, test } from 'vitest'
import { countUploaded, hasFiles } from '.'

test('only a drag that carries files opens the drop zone', () => {
  expect(hasFiles(['Files'])).toBe(true)
  expect(hasFiles(['text/plain', 'Files'])).toBe(true)
  expect(hasFiles(['text/plain', 'text/uri-list'])).toBe(false)
  expect(hasFiles([])).toBe(false)
  expect(hasFiles(undefined)).toBe(false)
})

test('an upload is counted as new files and files seen before', () => {
  expect(countUploaded([{ existing: false }, { existing: true }, { existing: false }])).toEqual({ fresh: 2, known: 1 })
  expect(countUploaded([])).toEqual({ fresh: 0, known: 0 })
})
