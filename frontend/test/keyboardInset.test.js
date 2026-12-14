import test from 'node:test'
import assert from 'node:assert/strict'
import { keyboardInset } from '../src/utils/keyboardInset.js'

test('no keyboard: the visible area is the whole window', () => {
  assert.equal(keyboardInset({ innerHeight: 800, height: 800 }), 0)
})
test('an address bar moving (small gap) is not a keyboard', () => {
  assert.equal(keyboardInset({ innerHeight: 800, height: 740 }), 0)
})
test('a keyboard is the part of the window the visible area no longer covers', () => {
  assert.equal(keyboardInset({ innerHeight: 800, height: 500 }), 300)
  assert.equal(keyboardInset({ innerHeight: 800, height: 460, offsetTop: 40 }), 300) // page scrolled inside the visual viewport
})
test('pinch-zoom is not a keyboard; bad numbers give 0', () => {
  assert.equal(keyboardInset({ innerHeight: 800, height: 400, scale: 2 }), 0)
  assert.equal(keyboardInset({ innerHeight: NaN, height: 400 }), 0)
})
