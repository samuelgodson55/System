import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import {
  parseCsv, detectDelimiter, matchHeadings, tableToImportRows, pickSheet, readImportFile,
  buildTemplateCsv, buildTemplateXlsx, IMPORT_COLUMNS, MAX_IMPORT_ROWS,
} from '../src/utils/stockImport.js'
import { readXlsx } from '../src/utils/xlsxRead.js'
import { buildXlsx } from '../src/utils/xlsx.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const asFile = (name, data) => ({ name, size: data.length, arrayBuffer: async () => (data.buffer ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) : data) })
const bytesOf = async (blob) => new Uint8Array(await blob.arrayBuffer())

test('CSV: quotes, escaped quotes, line breaks inside quotes, BOM, blank lines', () => {
  const rows = parseCsv('﻿SKU,Name,Notes\r\nA-1,"Pen, blue","He said ""hi"""\r\n\r\nA-2,Cup,"two\nlines"\r\n')
  assert.deepEqual(rows.map((r) => r.cells), [
    ['SKU', 'Name', 'Notes'],
    ['A-1', 'Pen, blue', 'He said "hi"'],
    ['A-2', 'Cup', 'two\nlines'],
  ])
  assert.deepEqual(rows.map((r) => r.row), [1, 2, 3])
})

test('CSV: the delimiter is detected (Excel in many regions writes semicolons)', () => {
  assert.equal(detectDelimiter('a,b,c\n1,2,3'), ',')
  assert.equal(detectDelimiter('a;b;c\n1;2;3'), ';')
  assert.equal(detectDelimiter('a\tb\tc'), '\t')
  assert.equal(detectDelimiter('"a,b";c;d'), ';')
  assert.deepEqual(parseCsv('SKU;Name\nA;"x;y"').map((r) => r.cells), [['SKU', 'Name'], ['A', 'x;y']])
})

test('CSV: last line without a line break, and an empty file', () => {
  assert.equal(parseCsv('a,b\n1,2').length, 2)
  assert.deepEqual(parseCsv(''), [])
})

test('headings are matched by meaning, not exact wording or order; a field is taken once', () => {
  const m = matchHeadings(['Item Code', ' ITEM NAME ', 'Qty', 'UoM', 'Min. Stock', 'Shelf', 'Notes', 'Colour', 'Quantity'])
  assert.deepEqual(m.map((c) => c.field), ['sku', 'name', 'quantity', 'unit', 'reorderLevel', 'location', 'description', null, null])
})

test('a file without a Name or SKU heading is refused with a helpful message', () => {
  const t = tableToImportRows([{ row: 1, cells: ['Foo', 'Bar'] }, { row: 2, cells: ['1', '2'] }])
  assert.match(t.problem, /Name.*SKU/)
  assert.equal(tableToImportRows([]).problem, 'The file is empty.')
  assert.match(tableToImportRows([{ row: 1, cells: ['Name'] }]).problem, /no rows/)
})

test('rows keep their spreadsheet row numbers; blank rows are dropped; unknown columns are listed', () => {
  const t = tableToImportRows([
    { row: 1, cells: ['SKU', 'Name', 'Colour'] },
    { row: 2, cells: ['A', 'Pen', 'red'] },
    { row: 3, cells: ['', '', ''] },
    { row: 7, cells: ['B', 'Cup'] },
  ])
  assert.deepEqual(t.ignored, ['Colour'])
  assert.deepEqual(t.rows, [
    { row: 2, sku: 'A', name: 'Pen' },
    { row: 7, sku: 'B', name: 'Cup' },
  ])
})

test('the CSV template is just the headings, readable back into the same fields', () => {
  const csv = buildTemplateCsv()
  assert.ok(csv.startsWith('﻿'))
  const rows = parseCsv(csv)
  assert.deepEqual(rows[0].cells, IMPORT_COLUMNS.map((c) => c.label))
  assert.equal(matchHeadings(rows[0].cells).filter((c) => c.field).length, IMPORT_COLUMNS.length)
})

test('the Excel template reads back: Stock sheet first with all headings, plus Instructions and Lists', async () => {
  const blob = await buildTemplateXlsx({
    units: [{ name: 'Piece', abbreviation: 'pc' }, { name: 'Litre', abbreviation: 'L' }],
    categories: ['Cleaning', 'Stationery'],
  })
  const bytes = await bytesOf(blob)
  assert.equal(bytes[0], 0x50) // a ZIP
  const sheets = await readXlsx(bytes)
  assert.deepEqual(sheets.map((s) => s.name), ['Stock', 'Instructions', 'Lists'])
  assert.deepEqual(sheets[0].rows.map((r) => r.cells), [IMPORT_COLUMNS.map((c) => c.label)]) // no sample rows to import by accident
  assert.equal(pickSheet(sheets).name, 'Stock')
  const lists = sheets[2].rows.map((r) => r.cells)
  assert.deepEqual(lists[1].slice(0, 2), ['Piece', 'pc'])
  assert.equal(lists[2][3], 'Stationery')
  // the file a person gets can be imported straight back (header only = "no rows" message, not a crash)
  const parsed = tableToImportRows(pickSheet(sheets).rows)
  assert.match(parsed.problem, /no rows/)
})

/** Raw text of one part of a .xlsx, read with node:zlib (independent of the app's own reader). */
async function partText(bytes, name) {
  const { inflateRawSync } = await import('node:zlib')
  const buf = Buffer.from(bytes)
  let eocd = buf.length - 22
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--
  let pos = buf.readUInt32LE(eocd + 16)
  for (let n = buf.readUInt16LE(eocd + 10); n > 0; n--) {
    const method = buf.readUInt16LE(pos + 10)
    const comp = buf.readUInt32LE(pos + 20)
    const nameLen = buf.readUInt16LE(pos + 28)
    const extra = buf.readUInt16LE(pos + 30)
    const comment = buf.readUInt16LE(pos + 32)
    const local = buf.readUInt32LE(pos + 42)
    if (buf.toString('utf8', pos + 46, pos + 46 + nameLen) === name) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
      const data = buf.subarray(start, start + comp)
      return (method === 8 ? inflateRawSync(data) : data).toString('utf8')
    }
    pos += 46 + nameLen + extra + comment
  }
  throw new Error(`no part ${name}`)
}

test('the template has the Unit and Type drop-downs and a text-formatted SKU column', async () => {
  const bytes = await bytesOf(await buildTemplateXlsx({ units: [{ name: 'Piece', abbreviation: 'pc' }, { name: 'Litre', abbreviation: 'L' }], categories: [] }))
  const xml = await partText(bytes, 'xl/worksheets/sheet1.xml')
  assert.match(xml, /<dataValidations count="2">/)
  assert.match(xml, /sqref="D2:D1001"[^>]*><formula1>Lists!\$A\$2:\$A\$3<\/formula1>/) // Unit -> the Lists sheet
  assert.match(xml, /sqref="I2:I1001"[^>]*><formula1>&quot;consumable,reusable&quot;<\/formula1>/) // Type
  assert.match(xml, /<col min="1" max="1" width="16" customWidth="1" style="28"\/>/) // SKU column is Text
  assert.ok(xml.indexOf('</sheetData>') < xml.indexOf('<dataValidations') && xml.indexOf('<dataValidations') < xml.indexOf('<pageMargins'))
  // every part is well-formed enough that Excel will open it: balanced tags in the parts we touched
  const styles = await partText(bytes, 'xl/styles.xml')
  assert.match(styles, /<cellXfs count="29">/)
  assert.equal((styles.match(/<xf /g) || []).length - 1, 29) // 29 cell formats (+1 in cellStyleXfs)
})

test('existing exports are unaffected: no validations, no text columns unless asked for', async () => {
  const bytes = await bytesOf(await buildXlsx({ sheets: [{ name: 'A', rows: [{ style: 'header', cells: ['x'] }, { cells: ['y'] }] }] }))
  const xml = await partText(bytes, 'xl/worksheets/sheet1.xml')
  assert.ok(!xml.includes('dataValidation'))
  assert.ok(!xml.includes('style="28"'))
})

test('real Excel-style file (shared strings, numbers, escapes, several sheets) is read correctly', async () => {
  const buf = fs.readFileSync(path.join(here, 'fixtures', 'stock-import-sample.xlsx'))
  const sheets = await readXlsx(buf)
  assert.deepEqual(sheets.map((s) => s.name), ['Notes', 'Stock'])
  const chosen = pickSheet(sheets)
  assert.equal(chosen.name, 'Stock')
  const t = tableToImportRows(chosen.rows)
  assert.deepEqual(t.ignored, ['Whatever'])
  assert.equal(t.rows.length, 4)
  assert.deepEqual(t.rows[0], {
    row: 2, sku: '0012', name: 'Pens & <Markers>', category: 'Stationery', unit: 'Piece', quantity: '100', reorderLevel: '10',
    location: 'A1', description: 'Blue "ink"',
  })
  assert.equal(t.rows[1].row, 3) // the blank row after it keeps the numbering honest
  assert.equal(t.rows[1].name, 'Café Filter')
  assert.equal(t.rows[1].quantity, '12.5')
  assert.equal(t.rows[2].row, 5)
  assert.equal(t.rows[2].description, 'multi\nline')
  assert.equal(t.rows[3].sku, '1001') // a number typed as a SKU
})

test('a workbook written by the app itself round-trips (inline strings, numbers, header rows)', async () => {
  const blob = await buildXlsx({
    sheets: [{ name: 'Items', rows: [{ style: 'header', cells: ['SKU', 'Name', 'Qty'] }, { cells: ['A-1', 'Tom & "Jerry"', 5.5] }, { cells: ['A-2', 'Ünï', 0] }] }],
  })
  const [sheet] = await readXlsx(await bytesOf(blob))
  assert.deepEqual(sheet.rows.map((r) => r.cells), [['SKU', 'Name', 'Qty'], ['A-1', 'Tom & "Jerry"', '5.5'], ['A-2', 'Ünï', '0']])
})

test('garbage and non-Excel files give a readable error, never a crash', async () => {
  await assert.rejects(readXlsx(new Uint8Array([1, 2, 3, 4])), /not an Excel/)
  await assert.rejects(readXlsx(new TextEncoder().encode('hello,world\n1,2\n'.repeat(5))), /not an Excel/)
  const zipOnly = await bytesOf(await buildXlsx({ sheets: [{ name: 'a', rows: [{ cells: ['x'] }] }] }))
  zipOnly[zipOnly.length - 5] = 0xff // point the central directory far outside the file
  await assert.rejects(readXlsx(zipOnly))
})

test('readImportFile: csv (UTF-8 and Windows-1252), xlsx, and the refusals', async () => {
  const csv = await readImportFile(asFile('stock.csv', new TextEncoder().encode('SKU,Name,Category,Quantity\nA-1,Pen,Stationery,5\n')))
  assert.equal(csv.problem, '')
  assert.deepEqual(csv.rows, [{ row: 2, sku: 'A-1', name: 'Pen', category: 'Stationery', quantity: '5' }])

  // "Café" saved by Excel as ANSI: byte 0xE9 is not valid UTF-8
  const ansi = Uint8Array.from([...Buffer.from('SKU,Name\nA-1,Caf'), 0xe9, 0x0a])
  const ansiRead = await readImportFile(asFile('ansi.csv', ansi))
  assert.equal(ansiRead.rows[0].name, 'Café')

  const xlsx = await readImportFile(asFile('s.xlsx', fs.readFileSync(path.join(here, 'fixtures', 'stock-import-sample.xlsx'))))
  assert.equal(xlsx.rows.length, 4)
  assert.equal(xlsx.fileName, 's.xlsx')

  await assert.rejects(readImportFile(asFile('old.xls', new Uint8Array(10))), /\.xls/)
  await assert.rejects(readImportFile(asFile('pic.png', new Uint8Array(10))), /Excel \(\.xlsx\) or CSV/)
  await assert.rejects(readImportFile({ name: 'big.csv', size: 6 * 1024 * 1024, arrayBuffer: async () => new ArrayBuffer(0) }), /too large/)
  await assert.rejects(readImportFile(null), /Choose a file/)
})

test('more rows than one import allows is reported as a problem', async () => {
  const lines = ['SKU,Name,Category']
  for (let i = 0; i < MAX_IMPORT_ROWS + 1; i++) lines.push(`S${i},Item ${i},Cat`)
  const r = await readImportFile(asFile('big.csv', new TextEncoder().encode(lines.join('\n'))))
  assert.match(r.problem, /at most 1000/)
})
