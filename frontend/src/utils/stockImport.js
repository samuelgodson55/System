/**
 * Bulk stock import – everything the browser does BEFORE the server is asked to check the file:
 *
 *   - the downloadable TEMPLATE (Excel with instructions + drop-downs, or a plain CSV),
 *   - reading an uploaded .xlsx / .csv into rows,
 *   - matching the file's column headings to the fields the server expects (forgiving about wording and order).
 *
 * The server (backend/src/services/stockImport.js) does the real validation; nothing here is trusted for that.
 * Pure functions where possible so they can be tested without a browser (see test/stockImport.test.js).
 */
import { buildXlsx } from './xlsx.js'
import { readXlsx } from './xlsxRead.js'

export const MAX_IMPORT_ROWS = 1000
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024

/** The template's columns, in order. `key` is what the server receives. */
export const IMPORT_COLUMNS = [
  { key: 'sku', label: 'SKU', required: false, width: 16,
    help: 'Your own item code. Leave blank to have one generated (e.g. CLN-004). A SKU that already exists is recognised as that item.',
    example: 'CLN-010' },
  { key: 'name', label: 'Name', required: true, width: 34,
    help: 'What the item is called. Required for a new item.', example: 'Floor mop' },
  { key: 'category', label: 'Category', required: true, width: 20,
    help: 'Group the item belongs to. A category that does not exist yet is created for you. Required for a new item.', example: 'Cleaning' },
  { key: 'unit', label: 'Unit', required: false, width: 14,
    help: 'What the quantity is counted in. Use a unit name or abbreviation from the Lists sheet. Blank = the base unit (Piece).', example: 'Piece' },
  { key: 'quantity', label: 'Quantity', required: false, width: 12,
    help: 'Stock in hand, as a number (12 or 12.5). Blank = 0.', example: 24 },
  { key: 'reorderLevel', label: 'Reorder level', required: false, width: 15,
    help: 'The "low stock" warning appears at or below this number. Blank = 0.', example: 5 },
  { key: 'location', label: 'Location', required: false, width: 20, help: 'Where it is kept (shelf, room, store).', example: 'Store A, shelf 3' },
  { key: 'description', label: 'Description', required: false, width: 36, help: 'Any extra detail.', example: 'Cotton head, 120 cm handle' },
  { key: 'type', label: 'Type', required: false, width: 14,
    help: '"consumable" (used up – the default) or "reusable" (issued and returned). Kits are added on the Inventory page.', example: 'consumable' },
]

// ---- matching headings to fields -------------------------------------------------------------------------------------------

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')

const ALIASES = {
  sku: ['sku', 'itemcode', 'code', 'itemsku', 'productcode', 'partnumber', 'partno', 'itemno', 'itemnumber', 'stockcode', 'barcode'],
  name: ['name', 'itemname', 'item', 'product', 'productname', 'itemtitle', 'title'],
  category: ['category', 'itemcategory', 'group', 'itemgroup', 'productcategory', 'class'],
  unit: ['unit', 'uom', 'unitofmeasure', 'unitofmeasurement', 'units', 'baseunit', 'measure'],
  quantity: ['quantity', 'qty', 'stock', 'instock', 'onhand', 'stockonhand', 'quantityonhand', 'quantityinstock', 'currentstock',
    'openingstock', 'openingquantity', 'openingbalance', 'availablequantity', 'availableqty', 'available'],
  reorderLevel: ['reorderlevel', 'reorder', 'reorderpoint', 'reorderqty', 'minstock', 'minimumstock', 'minimum', 'minqty', 'minlevel',
    'minimumlevel', 'lowstock', 'lowstocklevel', 'safetystock'],
  location: ['location', 'storagelocation', 'shelf', 'bin', 'store', 'room', 'place'],
  description: ['description', 'itemdescription', 'details', 'notes', 'note', 'remarks', 'comment', 'comments'],
  type: ['type', 'itemtype', 'kind'],
}
const FIELD_BY_ALIAS = new Map()
for (const [field, list] of Object.entries(ALIASES)) for (const a of list) FIELD_BY_ALIAS.set(a, field)

/** Which field each column holds: [{ index, heading, field | null }]. A field is only taken by its first column. */
export function matchHeadings(headings) {
  const taken = new Set()
  return headings.map((h, index) => {
    const heading = String(h ?? '').trim()
    const field = FIELD_BY_ALIAS.get(norm(heading)) || null
    if (field && !taken.has(field)) {
      taken.add(field)
      return { index, heading, field }
    }
    return { index, heading, field: null }
  })
}

/**
 * Turn a table (array of { row, cells }) into import rows. The first non-empty row is the heading row.
 * Returns { rows, matched, ignored, problem } – `problem` is a message when the file cannot be used at all.
 */
export function tableToImportRows(table) {
  const list = (table || []).filter((r) => r && Array.isArray(r.cells) && r.cells.some((c) => String(c ?? '').trim() !== ''))
  if (!list.length) return { rows: [], matched: [], ignored: [], problem: 'The file is empty.' }
  const [head, ...body] = list
  const cols = matchHeadings(head.cells)
  const matched = cols.filter((c) => c.field)
  const fields = new Set(matched.map((c) => c.field))
  const ignored = cols.filter((c) => !c.field && c.heading).map((c) => c.heading)
  if (!fields.has('name') && !fields.has('sku')) {
    return {
      rows: [], matched, ignored,
      problem: 'Could not find a "Name" or "SKU" column in the first row. Download the template to see the expected columns.',
    }
  }
  const rows = []
  for (const r of body) {
    const out = { row: r.row }
    for (const c of matched) out[c.field] = String(r.cells[c.index] ?? '').trim()
    rows.push(out)
  }
  return { rows, matched, ignored, problem: rows.length ? '' : 'The file has headings but no rows below them.' }
}

// ---- CSV -------------------------------------------------------------------------------------------------------------------

/** Pick , ; or tab from the first line (Excel in many regions saves CSV with semicolons). */
export function detectDelimiter(text) {
  const firstLine = text.split(/\r\n|\n|\r/, 1)[0] || ''
  let best = ','
  let bestCount = 0
  for (const d of [',', ';', '\t']) {
    let inQuotes = false
    let count = 0
    for (const ch of firstLine) {
      if (ch === '"') inQuotes = !inQuotes
      else if (ch === d && !inQuotes) count++
    }
    if (count > bestCount) {
      best = d
      bestCount = count
    }
  }
  return best
}

/** RFC-4180 style parser: quoted fields, "" escapes, line breaks inside quotes. Returns [{ row, cells }]. */
export function parseCsv(text, delimiter = detectDelimiter(text)) {
  const src = text.replace(/^﻿/, '')
  const rows = []
  let cells = []
  let field = ''
  let inQuotes = false
  let any = false
  const endField = () => {
    cells.push(field)
    field = ''
  }
  const endRow = () => {
    endField()
    if (any || cells.length > 1) rows.push({ row: rows.length + 1, cells })
    cells = []
    any = false
  }
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"'
          i++
        } else inQuotes = false
      } else field += ch
      continue
    }
    if (ch === '"' && field === '') {
      inQuotes = true
      any = true
    } else if (ch === delimiter) {
      endField()
      any = true
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      endRow()
    } else {
      field += ch
      any = true
    }
  }
  if (field !== '' || cells.length || any) endRow()
  return rows
}

/** Quote one CSV field when it needs it. */
const csvField = (v) => {
  const s = String(v ?? '')
  return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

// ---- reading an uploaded file ------------------------------------------------------------------------------------------------

function decodeText(buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    // Excel on Windows saves "CSV" in the ANSI code page, not UTF-8
    return new TextDecoder('windows-1252').decode(buffer)
  }
}

/** Sheet to use: the one called Stock/Items/Import when there is one, else the first with a Name/SKU heading, else the first. */
export function pickSheet(sheets) {
  const preferred = sheets.find((s) => /^(stock|items?|import|inventory|data)$/i.test(s.name.trim()))
  if (preferred && preferred.rows.length) return preferred
  const usable = sheets.find((s) => s.rows[0] && matchHeadings(s.rows[0].cells).some((c) => c.field === 'name' || c.field === 'sku'))
  return usable || sheets[0]
}

/** Read a File chosen in the browser. Resolves { rows, matched, ignored, problem, fileName }; rejects with a readable Error. */
export async function readImportFile(file) {
  if (!file) throw new Error('Choose a file first')
  if (file.size > MAX_IMPORT_BYTES) throw new Error('That file is too large (5 MB at most). Split it into smaller files.')
  const lower = file.name.toLowerCase()
  const buffer = await file.arrayBuffer()
  let table
  if (lower.endsWith('.xlsx') || lower.endsWith('.xlsm')) {
    try {
      table = pickSheet(await readXlsx(buffer)).rows
    } catch (e) {
      throw new Error(e?.message || 'Could not read that Excel file')
    }
  } else if (lower.endsWith('.csv') || lower.endsWith('.txt') || lower.endsWith('.tsv')) {
    table = parseCsv(decodeText(buffer))
  } else if (lower.endsWith('.xls')) {
    throw new Error('Old Excel (.xls) files are not supported. In Excel choose Save As → Excel Workbook (.xlsx), or CSV.')
  } else {
    throw new Error('Choose an Excel (.xlsx) or CSV (.csv) file.')
  }
  const parsed = tableToImportRows(table)
  if (parsed.rows.length > MAX_IMPORT_ROWS) {
    parsed.problem = `The file has ${parsed.rows.length} rows; at most ${MAX_IMPORT_ROWS} can be imported at once. Split it into smaller files.`
  }
  return { ...parsed, fileName: file.name }
}

// ---- the template ----------------------------------------------------------------------------------------------------------------

/** Plain-CSV template: just the headings (Excel opens it with the right columns; a UTF-8 mark keeps accents intact). */
export function buildTemplateCsv() {
  return `﻿${IMPORT_COLUMNS.map((c) => csvField(c.label)).join(',')}\r\n`
}

/**
 * The Excel template: a "Stock" sheet to fill in (drop-downs for Unit and Type, SKU kept as text), an "Instructions" sheet
 * with a worked example, and a "Lists" sheet with the units and categories this site really has.
 *   units       [{ name, abbreviation }]    categories [name]
 */
export async function buildTemplateXlsx({ units = [], categories = [] } = {}) {
  const lastRow = MAX_IMPORT_ROWS + 1
  const unitNames = units.map((u) => u.name).filter(Boolean)
  const colLetter = (k) => IMPORT_COLUMNS.findIndex((c) => c.key === k)
  const unitCol = String.fromCharCode(65 + colLetter('unit'))
  const typeCol = String.fromCharCode(65 + colLetter('type'))

  const stock = {
    name: 'Stock',
    freezeHeader: true,
    columns: IMPORT_COLUMNS.map((c) => c.width),
    textColumns: [IMPORT_COLUMNS.findIndex((c) => c.key === 'sku')],
    rows: [{ style: 'header', cells: IMPORT_COLUMNS.map((c) => c.label) }],
    validations: [
      // a range on the Lists sheet has no length limit (an inline list does); typing an abbreviation instead only warns
      ...(unitNames.length
        ? [{ ref: `${unitCol}2:${unitCol}${lastRow}`, list: `Lists!$A$2:$A$${unitNames.length + 1}`, warn: true,
             title: 'Unit', message: 'That is not in the Lists sheet. A unit name or abbreviation that exists in the app is fine.' }]
        : []),
      { ref: `${typeCol}2:${typeCol}${lastRow}`, list: ['consumable', 'reusable'], title: 'Type', message: 'Use consumable or reusable.' },
    ],
  }

  const instructions = {
    name: 'Instructions',
    showGridLines: false,
    columns: [18, 11, 70, 28],
    rows: [
      { style: 'title', cells: ['Import stock – how to fill in this file'] },
      { cells: [] },
      { style: 'label', cells: ['1.  Fill in the "Stock" sheet: one item per row, starting on row 2. Keep the headings on row 1.'] },
      { style: 'label', cells: ['2.  Only Name and Category are needed for a new item. Everything else is optional.'] },
      { style: 'label', cells: ['3.  Save the file, then on the Inventory page choose Import stock and pick it. You see a preview first; nothing is saved until you confirm.'] },
      { style: 'label', cells: ['4.  If any row has a problem, nothing is saved: fix the rows listed in the preview and choose the file again.'] },
      { cells: [] },
      { style: 'header', cells: ['Column', 'Required?', 'What to enter', 'Example'] },
      ...IMPORT_COLUMNS.map((c) => ({ style: 'body', cells: [c.label, c.required ? 'Yes (new items)' : 'No', c.help, c.example] })),
      { cells: [] },
      { style: 'label', cells: ['Good to know'] },
      { style: 'body', cells: ['', '', 'Existing items are never overwritten. A row whose SKU is already in your inventory is skipped – or, if you choose "Also add the quantity to existing items" in the import window, its quantity is received as new stock (and recorded in the stock history).', ''] },
      { style: 'body', cells: ['', '', 'Without a SKU, an item whose name already exists is refused (so importing the same file twice cannot create duplicates). Put the SKU in the file to add stock to an existing item.', ''] },
      { style: 'body', cells: ['', '', 'Up to 1,000 rows per file. Numbers only in Quantity and Reorder level (no units or text such as "12 boxes").', ''] },
      { cells: [] },
      { style: 'label', cells: ['Example rows (do not copy these into the Stock sheet unless you want them)'] },
      { style: 'header', cells: IMPORT_COLUMNS.slice(0, 4).map((c) => c.label) },
      { style: 'body', cells: ['CLN-010', 'Floor mop', 'Cleaning', 'Piece'] },
      { style: 'body', cells: ['', 'Hand soap 500ml', 'Cleaning', 'Piece'] },
    ],
  }

  const listRows = Math.max(unitNames.length, categories.length, 2)
  const lists = {
    name: 'Lists',
    columns: [24, 14, 4, 30, 4, 14],
    rows: [
      { style: 'header', cells: ['Unit name', 'Abbreviation', '', 'Existing categories', '', 'Type'] },
      ...Array.from({ length: listRows }, (_, i) => ({
        style: 'body',
        cells: [units[i]?.name ?? '', units[i]?.abbreviation ?? '', '', categories[i] ?? '', '', ['consumable', 'reusable'][i] ?? ''],
      })),
    ],
  }

  return buildXlsx({ sheets: [stock, instructions, lists], title: 'Stock import template', creator: 'Inventory' })
}
