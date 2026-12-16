import { norm, tokenize } from './search.js'
import { hasComponents } from './kits.js'

/**
 * Search for the Inventory page, built so that typing stays cheap however many items and kit pieces
 * there are:
 *   1. `buildKitIndex(items)` lower-cases / strips accents ONCE per item list (not once per keystroke,
 *      and not once per row per render as before).
 *   2. `matchItems(index, words, pieceWords)` then only does `includes()` checks.
 *
 * Two boxes feed it:
 *   - the main search (words): an item matches on its name / SKU / category / location, or - for a kit -
 *     on one of its pieces. A kit that matched on its own is NOT opened (typing a kit's name shows the
 *     kit, not every piece in it); a kit listed only because of a piece shows just that piece.
 *   - the kit-piece search (pieceWords): only kits with a piece matching ALL the words are listed, and
 *     only those pieces are shown, with what is left in store, so "what is left of the 6 mm
 *     screwdriver?" is one search away.
 */

/** Pre-normalised text for every item and every kit piece. */
export function buildKitIndex(items) {
  const index = new Map()
  for (const item of items) {
    index.set(item.id, {
      own: norm([item.name, item.sku, item.category, item.location].filter(Boolean).join(' ')),
      pieces: hasComponents(item)
        ? item.components.map((component) => ({ component, hay: norm(component.name) }))
        : [],
    })
  }
  return index
}

const hasEvery = (hay, words) => words.every((w) => hay.includes(w))

/**
 * For every item that passes: `{ own, pieces, pieceHits }`
 *   own       - the item itself matched the main search
 *   pieces    - kit pieces to show when the kit is opened by a search (piece search wins over main search)
 *   pieceHits - how many pieces matched the kit-piece search (0 when that box is empty)
 * Items that do not pass are absent from the map. With both boxes empty every item passes.
 */
export function matchItems(index, words, pieceWords) {
  const out = new Map()
  for (const [id, entry] of index) {
    const own = words.length > 0 && hasEvery(entry.own, words)
    const mainPieces = words.length > 0 && !own ? entry.pieces.filter((p) => hasEvery(p.hay, words)) : []
    if (words.length > 0 && !own && mainPieces.length === 0) continue

    let pieces = mainPieces.map((p) => p.component)
    let pieceHits = 0
    if (pieceWords.length > 0) {
      const hits = entry.pieces.filter((p) => hasEvery(p.hay, pieceWords)).map((p) => p.component)
      if (hits.length === 0) continue
      pieces = hits
      pieceHits = hits.length
    }
    out.set(id, { own, pieces, pieceHits })
  }
  return out
}

export { tokenize }
