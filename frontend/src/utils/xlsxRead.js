/**
 * Minimal, dependency-free Excel (.xlsx) READER – the counterpart of utils/xlsx.js (the writer).
 *
 *   await readXlsx(arrayBuffer) -> [{ name, rows: [{ row, cells: ['text', ...] }] }]   (every sheet, in workbook order)
 *
 * Only what a stock list needs: cell VALUES as text (shared strings, inline strings, numbers, booleans, cached
 * formula results). Styles, dates-as-serials, merged cells etc. are not interpreted. `row` is the spreadsheet row
 * number, so a problem can be reported as "row 14". Empty trailing cells are trimmed; empty rows are kept out.
 *
 * Needs DecompressionStream ('deflate-raw'), present in every browser that can run the app and in Node 18+.
 * Safe against hostile files: the archive is parsed through its central directory, each part is size-capped, and
 * nothing is evaluated.
 */

const decoder = new TextDecoder('utf-8')
const MAX_PART_BYTES = 40 * 1024 * 1024 // a spreadsheet part larger than this once unpacked is not a stock list

export class XlsxError extends Error {}

// ---- ZIP ------------------------------------------------------------------------------------------------------------

function listEntries(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // end-of-central-directory record: last 22+ bytes (a comment of up to 65535 bytes may follow it)
  let eocd = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new XlsxError('This is not an Excel (.xlsx) file')
  const count = view.getUint16(eocd + 10, true)
  let pos = view.getUint32(eocd + 16, true)
  const entries = new Map()
  for (let n = 0; n < count; n++) {
    if (pos + 46 > bytes.length || view.getUint32(pos, true) !== 0x02014b50) throw new XlsxError('The Excel file is damaged')
    const method = view.getUint16(pos + 10, true)
    const compSize = view.getUint32(pos + 20, true)
    const nameLen = view.getUint16(pos + 28, true)
    const extraLen = view.getUint16(pos + 30, true)
    const commentLen = view.getUint16(pos + 32, true)
    const localOffset = view.getUint32(pos + 42, true)
    const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen))
    entries.set(name, { method, compSize, localOffset })
    pos += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

async function inflateRaw(data) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  const reader = stream.getReader()
  const chunks = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > MAX_PART_BYTES) {
      await reader.cancel()
      throw new XlsxError('The Excel file is too large to read')
    }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.length
  }
  return out
}

async function readPart(bytes, entries, name) {
  const e = entries.get(name)
  if (!e) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const o = e.localOffset
  if (o + 30 > bytes.length || view.getUint32(o, true) !== 0x04034b50) throw new XlsxError('The Excel file is damaged')
  const start = o + 30 + view.getUint16(o + 26, true) + view.getUint16(o + 28, true)
  const raw = bytes.subarray(start, start + e.compSize)
  let data
  if (e.method === 0) data = raw
  else if (e.method === 8) data = await inflateRaw(raw)
  else throw new XlsxError('The Excel file uses a compression this reader does not support')
  return decoder.decode(data)
}

// ---- XML (regex based: the parts of a worksheet are regular and nothing here is evaluated) ----------------------------------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const unescapeXml = (s) =>
  s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      try {
        return String.fromCodePoint(code)
      } catch {
        return ''
      }
    }
    return ENTITIES[e]
  })

/** Text of every <t> inside `xml` (rich text is several runs; phonetic hints <rPh> are not part of the text). */
function textOf(xml) {
  const cleaned = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '')
  let out = ''
  for (const m of cleaned.matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)) out += m[1] ?? ''
  return unescapeXml(out)
}

function readSharedStrings(xml) {
  if (!xml) return []
  const list = []
  for (const m of xml.matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)) list.push(m[1] ? textOf(m[1]) : '')
  return list
}

const colIndex = (letters) => {
  let n = 0
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

function numberText(v) {
  const n = Number(v)
  if (!Number.isFinite(n)) return v
  // Excel stores 0.1 + 0.2 style noise; 15 significant digits is what Excel itself displays
  return String(Number(n.toPrecision(15)))
}

function parseSheet(xml, shared) {
  const rows = []
  let autoRow = 0
  for (const rm of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    autoRow++
    const rNum = /\br="(\d+)"/.exec(rm[1])
    const rowNumber = rNum ? Number(rNum[1]) : autoRow
    autoRow = rowNumber
    if (!rm[2]) continue
    const cells = []
    let autoCol = -1
    for (const cm of rm[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1]
      const ref = /\br="([A-Z]+)\d+"/.exec(attrs)
      const col = ref ? colIndex(ref[1]) : autoCol + 1
      autoCol = col
      if (col > 200) continue // nothing a stock list needs
      const body = cm[2] || ''
      const type = (/\bt="([^"]*)"/.exec(attrs) || [])[1] || 'n'
      let value = ''
      if (type === 'inlineStr') value = textOf(body)
      else {
        const v = /<v\b[^>]*?>([\s\S]*?)<\/v>/.exec(body)
        if (v) {
          const raw = unescapeXml(v[1])
          if (type === 's') value = shared[Number(raw)] ?? ''
          else if (type === 'b') value = raw === '1' ? 'TRUE' : 'FALSE'
          else if (type === 'n') value = numberText(raw)
          else value = raw // 'str' (formula text), 'e' (error text), 'd'
        }
      }
      cells[col] = value
    }
    // dense array, trailing blanks trimmed
    const dense = Array.from(cells, (c) => c ?? '')
    while (dense.length && dense[dense.length - 1].trim?.() === '') dense.pop()
    if (dense.some((c) => String(c).trim() !== '')) rows.push({ row: rowNumber, cells: dense })
  }
  return rows
}

/** @param {ArrayBuffer | Uint8Array} input */
export async function readXlsx(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  if (bytes.length < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new XlsxError('This is not an Excel (.xlsx) file')
  const entries = listEntries(bytes)
  if (!entries.has('xl/workbook.xml')) throw new XlsxError('This is not an Excel (.xlsx) workbook')

  const workbook = await readPart(bytes, entries, 'xl/workbook.xml')
  const rels = (await readPart(bytes, entries, 'xl/_rels/workbook.xml.rels')) || ''
  const shared = readSharedStrings(await readPart(bytes, entries, 'xl/sharedStrings.xml'))

  const targets = new Map()
  for (const m of rels.matchAll(/<Relationship\b([^>]*?)\/?>/g)) {
    const id = /\bId="([^"]*)"/.exec(m[1])
    const target = /\bTarget="([^"]*)"/.exec(m[1])
    if (id && target) targets.set(id[1], target[1])
  }

  const sheets = []
  let index = 0
  for (const m of workbook.matchAll(/<sheet\b([^>]*?)\/?>/g)) {
    index++
    const name = /\bname="([^"]*)"/.exec(m[1])
    const rid = /\br:id="([^"]*)"/.exec(m[1]) || /\bid="([^"]*)"/.exec(m[1])
    const state = /\bstate="([^"]*)"/.exec(m[1])
    if (state && state[1] !== 'visible') continue // hidden helper sheets are not the data
    let target = rid ? targets.get(rid[1]) : null
    if (!target) target = `worksheets/sheet${index}.xml`
    const path = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`
    const xml = await readPart(bytes, entries, path)
    if (xml === null) continue
    sheets.push({ name: name ? unescapeXml(name[1]) : `Sheet${index}`, rows: parseSheet(xml, shared) })
  }
  if (!sheets.length) throw new XlsxError('The Excel file has no sheets to read')
  return sheets
}
