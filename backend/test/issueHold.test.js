import test from 'node:test'
import assert from 'node:assert/strict'
import { describeHold, holdMessage, readReason, MAX_REASON } from '../src/services/issueHold.js'

// Effective hold = the item's own setting, else its category's, else not held.
const row = (o) => ({ issue_hold: null, issue_held: false, cat_issue_hold: false, issue_hold_reason: null, cat_issue_hold_reason: null, ...o })

test('an item that follows a category that is not held can be issued', () => {
  const h = describeHold(row({}))
  assert.equal(h.held, false)
  assert.equal(h.mode, 'inherit')
  assert.equal(h.source, null)
})

test('an item inherits its category hold and its reason', () => {
  const h = describeHold(row({ issue_held: true, cat_issue_hold: true, cat_issue_hold_reason: 'Awaiting disposal' }))
  assert.equal(h.held, true)
  assert.equal(h.source, 'category')
  assert.equal(h.reason, 'Awaiting disposal')
  assert.equal(h.mode, 'inherit')
})

test('an item held on its own reports its own reason, even if the category has another', () => {
  const h = describeHold(row({ issue_hold: true, issue_held: true, issue_hold_reason: 'Cracked', cat_issue_hold: true, cat_issue_hold_reason: 'Other' }))
  assert.equal(h.source, 'item')
  assert.equal(h.reason, 'Cracked')
})

test('a released item is issuable even though its category is held, and keeps the release note', () => {
  const h = describeHold(row({ issue_hold: false, issue_held: false, cat_issue_hold: true, issue_hold_reason: 'Disposal ref 1042', issue_hold_by: 'Sam' }))
  assert.equal(h.held, false)
  assert.equal(h.mode, 'release')
  assert.equal(h.categoryHeld, true)
  assert.equal(h.note, 'Disposal ref 1042')
  assert.equal(h.setBy, 'Sam')
})

test('the refusal message names the item and the reason', () => {
  assert.match(holdMessage('Oil Filter', { reason: 'Awaiting disposal' }), /Oil Filter.*on hold.*Awaiting disposal/)
  assert.doesNotMatch(holdMessage('Oil Filter', { reason: null }), /\(\)/)
})

test('reasons are trimmed, tidied and bounded', () => {
  assert.equal(readReason('  too   many   spaces '), 'too many spaces')
  assert.equal(readReason('   '), null)
  assert.equal(readReason(undefined), null)
  assert.throws(() => readReason('x'.repeat(MAX_REASON + 1)), /characters or fewer/)
})
