import test from 'node:test'
import assert from 'node:assert/strict'
import { canonName, sortedKey, boundedDistance, findDuplicateGroups } from '../src/services/duplicateNames.js'

const p = (id, name) => ({ id, name })
const names = (groups) => groups.map((g) => g.people.map((x) => x.id).sort())

test('canonName ignores case, accents, punctuation and spacing', () => {
  assert.equal(canonName("  José  O'Brien "), 'jose obrien')
  assert.equal(sortedKey('Smith,  John'), 'john smith')
})

test('boundedDistance stops early and counts typos', () => {
  assert.equal(boundedDistance('abc', 'abc', 1), 0)
  assert.equal(boundedDistance('abcdef', 'abcdxf', 1), 1)
  assert.ok(boundedDistance('abcdef', 'uvwxyz', 1) > 1)
  assert.ok(boundedDistance('abc', 'abcdefgh', 2) > 2)
})

test('finds case, spacing, word-order and one-typo duplicates', () => {
  const groups = findDuplicateGroups([
    p(1, 'John Smith'), p(2, 'john  smith'), p(3, 'Smith John'),
    p(4, 'Abdulazeez Isyahu'), p(5, 'Abdulazeez Isyahuu'),
    p(6, 'Samuel Godson'),
  ])
  assert.deepEqual(names(groups), [[1, 2, 3], [4, 5]])
  assert.equal(groups[0].reason, 'Same name, written differently')
  assert.equal(groups[1].reason, 'Spelled almost the same')
})

test('short or clearly different names are not suggested', () => {
  const groups = findDuplicateGroups([p(1, 'Ann Lee'), p(2, 'Ann Lea'), p(3, 'Peter Okafor'), p(4, 'Paul Okafor')])
  assert.deepEqual(groups, [])
})

test('chains join into one group', () => {
  const groups = findDuplicateGroups([p(1, 'Emmanuel Okonkwo'), p(2, 'Emmanuel Okonkwoo'), p(3, 'Emmanuell Okonkwoo')])
  assert.deepEqual(names(groups), [[1, 2, 3]])
})

test('names that differ only in their numbers are not duplicates', () => {
  assert.deepEqual(findDuplicateGroups([p(1, 'Security Team Alpha 1'), p(2, 'Security Team Alpha 2'), p(3, 'Gate Guard 10'), p(4, 'Gate Guard 12')]), [])
})

test('substitution typos are found', () => {
  assert.deepEqual(names(findDuplicateGroups([p(1, 'Chinedu Okonkwo'), p(2, 'Chinedu Okonkwa'), p(3, 'Chinedu Okonkwoo')])), [[1, 2, 3]])
})

test('stays fast with thousands of people', () => {
  const many = Array.from({ length: 6000 }, (_, i) => p(i, `Person${i * 37 % 6000} Surname${i % 97} Place`))
  const start = performance.now()
  findDuplicateGroups(many)
  assert.ok(performance.now() - start < 2000, 'took too long')
})
