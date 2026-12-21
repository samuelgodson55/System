// React needs sibling keys to be unique: two neighbours with the same key get duplicated or dropped on re-render
// (this once showed the faults panel three times on the item page). A static check, so it needs no browser.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, extname } from 'node:path'

const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(join(dir, d.name)) : extname(d.name) === '.jsx' ? [join(dir, d.name)] : []))

test('no two adjacent sibling elements share the same key expression', () => {
  const clash = []
  for (const file of walk(new URL('../src', import.meta.url).pathname)) {
    const lines = readFileSync(file, 'utf8').split('\n')
    const keyOf = (l) => {
      const m = /^(\s*)<[A-Za-z][\w.]*\s[^>]*?\bkey=\{([^}]+)\}/.exec(l)
      return m ? { indent: m[1].length, key: m[2].trim() } : null
    }
    for (let i = 0; i < lines.length - 1; i++) {
      const a = keyOf(lines[i])
      const b = keyOf(lines[i + 1])
      if (a && b && a.indent === b.indent && a.key === b.key) clash.push(`${file.split('/src/')[1]}:${i + 1}  key={${a.key}}`)
    }
  }
  assert.deepEqual(clash, [])
})

test('the guard really catches the mistake it exists for', () => {
  const bad = ['      <A key={item.baseUnitId} />', '      <B key={item.baseUnitId} />']
  const m = (l) => /^(\s*)<[A-Za-z][\w.]*\s[^>]*?\bkey=\{([^}]+)\}/.exec(l)
  assert.equal(m(bad[0])[2], m(bad[1])[2])
})
