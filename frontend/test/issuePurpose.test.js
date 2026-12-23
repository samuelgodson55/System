import { test } from 'node:test'
import assert from 'node:assert/strict'
import { purposeText } from '../src/utils/issuePurpose.js'

test('site use, whatever event details are left over', () => {
  assert.equal(purposeText('site', 'Gala', 'setup'), 'site use')
})

test('an event, with and without its period', () => {
  assert.equal(purposeText('event', 'Gala'), 'event: Gala')
  assert.match(purposeText('event', 'Gala', 'setup'), /^event: Gala \(.+\)$/)
  assert.equal(purposeText('event', undefined, ''), 'an event')
})
