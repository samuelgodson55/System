/**
 * Minimal, dependency-free Excel (.xlsx) writer.
 *
 * An .xlsx file is a ZIP of XML parts. Everything needed for a clean report is written here
 * (a ZIP, one styles part, one or two worksheets), so no extra npm package is needed.
 *
 *   await buildXlsx({ sheets: [{ name, rows, columns?, freezeHeader?, autoFilter?, print? }] }) -> Blob
 *   print (optional, off by default so existing files are unchanged): { header?, footer? } fits the sheet to one A4 page wide,
 *   repeats the header row on every printed page and adds a page header / footer (use && for a literal &; page numbers are added to the footer).
 *
 *   validations (optional): [{ ref: 'D2:D1001', list: ['a', 'b'] | 'Lists!$A$2:$A$20', warn?: true, title?, message? }] adds drop-down lists
 *   textColumns (optional): [0, 3] formats those columns as Text, so Excel keeps "0012" instead of turning it into 12.
 *
 * Each sheet row is { cells: [...], style?: 'header' | 'body' | 'group' | 'child' | 'label' | 'title' | 'muted' }.
 * A cell is a string, a finite number, null/undefined (empty) or { v, style }.
 * Numbers are stored as real numbers (Excel can sum / sort them); everything else is stored as text,
 * so values like "0012" or "=1+1" are kept exactly as written and are never run as formulas.
 */

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const encoder = new TextEncoder()

// ---------------------------------------------------------------------------------------
// ZIP (deflate via the browser's CompressionStream when available, otherwise stored uncompressed)
// ---------------------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(bytes) {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function dosDateTime(d = new Date()) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2)
  const date = (Math.max(0, d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
  return { time, date }
}

/** Raw-deflate the bytes, or null when the browser cannot (then the file is stored uncompressed). */
async function deflateRaw(bytes) {
  if (typeof CompressionStream === 'undefined' || bytes.length < 256) return null
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'))
    return new Uint8Array(await new Response(stream).arrayBuffer())
  } catch {
    return null
  }
}

/** files: [{ name, data: Uint8Array }] -> Uint8Array holding a ZIP archive */
async function zipFiles(files) {
  const { time, date } = dosDateTime()
  const chunks = []
  const central = []
  let offset = 0
  for (const f of files) {
    const nameBytes = encoder.encode(f.name)
    const crc = crc32(f.data)
    const packed = await deflateRaw(f.data)
    // keep the compressed form only if it is actually smaller
    const body = packed && packed.length < f.data.length ? packed : f.data
    const method = body === f.data ? 0 : 8
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true)
    local.setUint16(4, 20, true) // version needed
    local.setUint16(6, 0x0800, true) // flags: UTF-8 file names
    local.setUint16(8, method, true) // 0 = stored, 8 = deflate
    local.setUint16(10, time, true)
    local.setUint16(12, date, true)
    local.setUint32(14, crc, true)
    local.setUint32(18, body.length, true) // compressed size
    local.setUint32(22, f.data.length, true) // original size
    local.setUint16(26, nameBytes.length, true)
    local.setUint16(28, 0, true)
    chunks.push(new Uint8Array(local.buffer), nameBytes, body)

    const cen = new DataView(new ArrayBuffer(46))
    cen.setUint32(0, 0x02014b50, true)
    cen.setUint16(4, 20, true) // made by
    cen.setUint16(6, 20, true) // version needed
    cen.setUint16(8, 0x0800, true)
    cen.setUint16(10, method, true)
    cen.setUint16(12, time, true)
    cen.setUint16(14, date, true)
    cen.setUint32(16, crc, true)
    cen.setUint32(20, body.length, true)
    cen.setUint32(24, f.data.length, true)
    cen.setUint16(28, nameBytes.length, true)
    cen.setUint32(42, offset, true)
    central.push(new Uint8Array(cen.buffer), nameBytes)
    offset += 30 + nameBytes.length + body.length
  }
  const centralSize = central.reduce((n, c) => n + c.length, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, files.length, true)
  end.setUint16(10, files.length, true)
  end.setUint32(12, centralSize, true)
  end.setUint32(16, offset, true)
  return concat([...chunks, ...central, new Uint8Array(end.buffer)])
}

function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let pos = 0
  for (const p of parts) {
    out.set(p, pos)
    pos += p.length
  }
  return out
}

// ---------------------------------------------------------------------------------------
// XML helpers
// ---------------------------------------------------------------------------------------

// characters XML 1.0 cannot contain (control codes, lone surrogates) would make Excel report a corrupt file
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g
const MAX_CELL_CHARS = 32000 // Excel's hard limit is 32,767

/** Drop control characters and unpaired surrogates (no regex lookbehind: older Safari lacks it). */
function cleanXml(value) {
  let s = String(value).replace(CONTROL_CHARS, '')
  if (/[\uD800-\uDFFF]/.test(s)) {
    let out = ''
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i)
      if (c >= 0xd800 && c <= 0xdbff) {
        const n = s.charCodeAt(i + 1)
        if (n >= 0xdc00 && n <= 0xdfff) {
          out += s[i] + s[i + 1]
          i++
        }
      } else if (c < 0xdc00 || c > 0xdfff) {
        out += s[i]
      }
    }
    s = out
  }
  return s
}

const esc = (v) =>
  cleanXml(v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

/** 0 -> A, 25 -> Z, 26 -> AA … */
export function columnName(index) {
  let n = index + 1
  let s = ''
  while (n > 0) {
    const r = (n - 1) % 26
    s = String.fromCharCode(65 + r) + s
    n = Math.floor((n - 1) / 26)
  }
  return s
}

/** Excel sheet names: max 31 chars, none of  \ / ? * [ ] :  and not blank. */
export function safeSheetName(name, fallback = 'Sheet1') {
  const cleaned = cleanXml(name ?? '')
    .replace(/[\\/?*[\]:]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^'+|'+$/g, '')
    .trim()
    .slice(0, 31)
    .trim()
  return cleaned || fallback
}

// ---------------------------------------------------------------------------------------
// Styles. Index = position in cellXfs below.
// ---------------------------------------------------------------------------------------

const STYLE = { default: 0, header: 1, body: 2, bodyNum: 3, group: 4, groupNum: 5, child: 6, childNum: 7, label: 8, title: 9, muted: 10, value: 11 }
// Appended after every other style so no existing index moves: a column whose cells are formatted as Text (number format 49).
const TEXT_COLUMN_XF = 28

// Highlight colours (appended after the original styles, so every existing style index is unchanged).
// 'good' | 'warn' | 'bad' | 'info' = a coloured cell (bold); 'row-good' ... = a coloured row (regular weight).
const TONE_ORDER = ['good', 'warn', 'bad', 'info']
const TONE_FILL = ['FFDCFCE7', 'FFFEF3C7', 'FFFEE2E2', 'FFDBEAFE']
const TONE_TEXT = ['FF166534', 'FF92400E', 'FF991B1B', 'FF1E40AF']
const TONE_FONT_BASE = 5 // fonts 5-8 bold, 9-12 regular
const TONE_FILL_BASE = 4 // fills 4-7
const TONE_XF_BASE = 12 // xfs 12-19 bold (text, number per tone), 20-27 regular

const toneFonts = [true, false]
  .flatMap((bold) => TONE_TEXT.map((rgb) => `<font>${bold ? '<b/>' : ''}<sz val="11"/><color rgb="${rgb}"/><name val="Calibri"/><family val="2"/></font>`))
  .join('\n')
const toneFills = TONE_FILL.map((rgb) => `<fill><patternFill patternType="solid"><fgColor rgb="${rgb}"/><bgColor indexed="64"/></patternFill></fill>`).join('\n')
const toneXfs = [0, 1]
  .flatMap((variant) =>
    TONE_ORDER.flatMap((_, t) => [
      `<xf numFmtId="0" fontId="${TONE_FONT_BASE + variant * 4 + t}" fillId="${TONE_FILL_BASE + t}" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>`,
      `<xf numFmtId="0" fontId="${TONE_FONT_BASE + variant * 4 + t}" fillId="${TONE_FILL_BASE + t}" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>`,
    ])
  )
  .join('\n')

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="13">
<font><sz val="11"/><color rgb="FF1E293B"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="11"/><color rgb="FF1E293B"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="14"/><color rgb="FF1E293B"/><name val="Calibri"/><family val="2"/></font>
<font><sz val="10"/><color rgb="FF64748B"/><name val="Calibri"/><family val="2"/></font>
<font><sz val="11"/><color rgb="FF475569"/><name val="Calibri"/><family val="2"/></font>
${toneFonts}
</fonts>
<fills count="8">
<fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFF8FAFC"/><bgColor indexed="64"/></patternFill></fill>
${toneFills}
</fills>
<borders count="2">
<border><left/><right/><top/><bottom/><diagonal/></border>
<border><left style="thin"><color rgb="FFDDDDDD"/></left><right style="thin"><color rgb="FFDDDDDD"/></right><top style="thin"><color rgb="FFDDDDDD"/></top><bottom style="thin"><color rgb="FFDDDDDD"/></bottom><diagonal/></border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="29">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>
<xf numFmtId="0" fontId="1" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
<xf numFmtId="0" fontId="1" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>
<xf numFmtId="0" fontId="4" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
<xf numFmtId="0" fontId="4" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="top"/></xf>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>
${toneXfs}
<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`

/** Style index for a cell, from the row's style and whether the value is a number. */
function styleFor(rowStyle, isNumber) {
  // highlight tones: 'good' / 'warn' / 'bad' / 'info' (cell, bold) and 'row-good' ... (row, regular weight)
  const tone = String(rowStyle || '').replace(/^row-/, '')
  const toneIdx = TONE_ORDER.indexOf(tone)
  if (toneIdx >= 0) {
    const regular = String(rowStyle).startsWith('row-')
    return TONE_XF_BASE + (regular ? 8 : 0) + toneIdx * 2 + (isNumber ? 1 : 0)
  }
  switch (rowStyle) {
    case 'header': return STYLE.header
    case 'group': return isNumber ? STYLE.groupNum : STYLE.group
    case 'child': return isNumber ? STYLE.childNum : STYLE.child
    case 'label': return STYLE.label
    case 'title': return STYLE.title
    case 'muted': return STYLE.muted
    case 'value': return STYLE.value
    case 'body': return isNumber ? STYLE.bodyNum : STYLE.body
    default: return STYLE.default
  }
}

// ---------------------------------------------------------------------------------------
// Worksheet
// ---------------------------------------------------------------------------------------

const isNum = (v) => typeof v === 'number' && Number.isFinite(v)

function cellXml(ref, raw, rowStyle) {
  let v = raw
  let style = null
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    v = raw.v
    style = raw.style ?? null
  }
  if (v == null || v === '') {
    // an empty cell still carries its style so borders / fills stay continuous
    const s = styleFor(style || rowStyle, false)
    return s ? `<c r="${ref}" s="${s}"/>` : ''
  }
  if (typeof v === 'boolean') v = v ? 'Yes' : 'No'
  if (v instanceof Date) v = Number.isNaN(v.getTime()) ? '' : v.toISOString()
  const s = styleFor(style || rowStyle, isNum(v))
  const sAttr = s ? ` s="${s}"` : ''
  if (isNum(v)) return `<c r="${ref}"${sAttr}><v>${v}</v></c>`
  const text = String(v).slice(0, MAX_CELL_CHARS)
  return `<c r="${ref}"${sAttr} t="inlineStr"><is><t xml:space="preserve">${esc(text)}</t></is></c>`
}

/** Column widths (in characters) from the longest line in each column, kept within sensible bounds. */
function autoWidths(rows, colCount, { min = 8, max = 60 } = {}) {
  const w = new Array(colCount).fill(min)
  const sample = rows.length > 2000 ? rows.slice(0, 2000) : rows // plenty to size columns, keeps big exports quick
  for (const r of sample) {
    for (let c = 0; c < colCount; c++) {
      const cell = r.cells[c]
      const v = cell && typeof cell === 'object' && !Array.isArray(cell) ? cell.v : cell
      if (v == null) continue
      const longest = String(v).split(/\r?\n/).reduce((n, line) => Math.max(n, line.length), 0)
      w[c] = Math.max(w[c], Math.min(max, longest + 2))
    }
  }
  return w
}

/** Text for an Excel page header / footer: an ampersand starts a code there, so a literal one is doubled; kept short. */
const hfText = (v) => cleanXml(v ?? '').replace(/[\r\n]+/g, ' ').replace(/&/g, '&&').slice(0, 120)

/**
 * <dataValidations> for drop-down lists. `list` is an array of choices (written inline; Excel allows ~255 characters in
 * all) or a range such as 'Lists!$A$2:$A$30'. `warn` lets people type something else after a warning instead of blocking it.
 */
function validationsXml(list) {
  if (!Array.isArray(list) || !list.length) return ''
  const items = list
    .map((v) => {
      if (!v || !v.ref || !v.list) return ''
      let formula
      if (Array.isArray(v.list)) {
        const joined = v.list.map((x) => cleanXml(x).replace(/[",]/g, ' ').trim()).filter(Boolean).join(',')
        if (!joined || joined.length > 250) return '' // too long for an inline list: skip it rather than corrupt the file
        formula = `"${joined}"`
      } else {
        formula = String(v.list)
      }
      const attrs = [
        'type="list"',
        v.warn ? 'errorStyle="warning"' : '',
        'allowBlank="1"',
        'showInputMessage="1"',
        'showErrorMessage="1"',
        v.title ? `errorTitle="${esc(String(v.title).slice(0, 32))}"` : '',
        v.message ? `error="${esc(String(v.message).slice(0, 255))}"` : '',
        `sqref="${esc(v.ref)}"`,
      ].filter(Boolean)
      return `<dataValidation ${attrs.join(' ')}><formula1>${esc(formula)}</formula1></dataValidation>`
    })
    .filter(Boolean)
  return items.length ? `<dataValidations count="${items.length}">${items.join('')}</dataValidations>` : ''
}

function sheetXml(sheet) {
  const rows = sheet.rows || []
  const colCount = rows.reduce((n, r) => Math.max(n, r.cells.length), 0) || 1
  const widths = sheet.columns || autoWidths(rows, colCount, sheet.widthRange)
  const out = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">']
  if (sheet.print) out.push('<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>') // must come before <dimension>

  const headerRowIdx = sheet.freezeHeader ? rows.findIndex((r) => r.style === 'header') : -1
  out.push(`<dimension ref="A1:${columnName(colCount - 1)}${Math.max(rows.length, 1)}"/>`)
  out.push('<sheetViews><sheetView workbookViewId="0"' + (sheet.showGridLines === false ? ' showGridLines="0"' : '') + '>')
  if (headerRowIdx >= 0) {
    const ySplit = headerRowIdx + 1
    out.push(`<pane ySplit="${ySplit}" topLeftCell="A${ySplit + 1}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft"/>`)
  }
  out.push('</sheetView></sheetViews>')
  out.push('<sheetFormatPr defaultRowHeight="15"/>')
  const textCols = new Set(Array.isArray(sheet.textColumns) ? sheet.textColumns : [])
  out.push(
    '<cols>' +
      widths
        .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.round(w * 100) / 100}" customWidth="1"${textCols.has(i) ? ` style="${TEXT_COLUMN_XF}"` : ''}/>`)
        .join('') +
      '</cols>'
  )

  out.push('<sheetData>')
  rows.forEach((row, ri) => {
    const r = ri + 1
    const cells = row.cells.map((c, ci) => cellXml(`${columnName(ci)}${r}`, c, row.style)).join('')
    out.push(`<row r="${r}">${cells}</row>`)
  })
  out.push('</sheetData>')

  if (sheet.autoFilter && headerRowIdx >= 0 && rows.length > headerRowIdx + 1) {
    out.push(`<autoFilter ref="A${headerRowIdx + 1}:${columnName(colCount - 1)}${rows.length}"/>`)
  }
  const validations = validationsXml(sheet.validations)
  if (validations) out.push(validations)
  out.push('<pageMargins left="0.5" right="0.5" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>')
  if (sheet.print) {
    // A4 (paperSize 9), landscape, one page wide however many pages tall
    out.push('<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>')
    const head = hfText(sheet.print.header)
    const foot = hfText(sheet.print.footer)
    out.push(`<headerFooter>${head ? `<oddHeader>${esc(`&L${head}`)}</oddHeader>` : ''}<oddFooter>${esc(`&L${foot}&RPage &P of &N`)}</oddFooter></headerFooter>`)
  } else {
    out.push('<pageSetup orientation="landscape"/>')
  }
  out.push('</worksheet>')
  return out.join('')
}

// ---------------------------------------------------------------------------------------
// Workbook
// ---------------------------------------------------------------------------------------

/** @returns {Promise<Blob>} an .xlsx file */
export async function buildXlsx({ sheets, title = '', creator = '' }) {
  if (!sheets?.length) throw new Error('A workbook needs at least one sheet')
  const used = new Set()
  const named = sheets.map((s, i) => {
    let name = safeSheetName(s.name, `Sheet${i + 1}`)
    let n = 2
    while (used.has(name.toLowerCase())) {
      const suffix = ` (${n++})`
      name = safeSheetName(name.slice(0, 31 - suffix.length)) + suffix
    }
    used.add(name.toLowerCase())
    return { ...s, name }
  })

  // autoFilter needs a defined name so Excel keeps the filter buttons
  const definedNames = []
  named.forEach((s, i) => {
    if (!s.autoFilter) return
    const headerIdx = (s.rows || []).findIndex((r) => r.style === 'header')
    const colCount = (s.rows || []).reduce((n, r) => Math.max(n, r.cells.length), 0) || 1
    if (headerIdx < 0 || s.rows.length <= headerIdx + 1) return
    const q = `'${s.name.replace(/'/g, "''")}'`
    definedNames.push(
      `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${esc(q)}!$A$${headerIdx + 1}:$${columnName(colCount - 1)}$${s.rows.length}</definedName>`
    )
  })

  // the header row repeats on every printed page of a sheet that asked for print setup
  named.forEach((s, i) => {
    if (!s.print) return
    const headerIdx = (s.rows || []).findIndex((r) => r.style === 'header')
    if (headerIdx < 0) return
    const q = `'${s.name.replace(/'/g, "''")}'`
    definedNames.push(`<definedName name="_xlnm.Print_Titles" localSheetId="${i}">${esc(q)}!$${headerIdx + 1}:$${headerIdx + 1}</definedName>`)
  })

  const files = []
  const add = (name, text) => files.push({ name, data: encoder.encode(text) })

  add(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${named
      .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
      .join('')}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`
  )
  add(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`
  )
  add(
    'docProps/core.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(title)}</dc:title><dc:creator>${esc(creator || 'Inventory')}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</dcterms:created></cp:coreProperties>`
  )
  add(
    'docProps/app.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Microsoft Excel</Application></Properties>`
  )
  add(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView activeTab="0"/></bookViews><sheets>${named
      .map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
      .join('')}</sheets>${definedNames.length ? `<definedNames>${definedNames.join('')}</definedNames>` : ''}</workbook>`
  )
  add(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${named
      .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
      .join('')}<Relationship Id="rId${named.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`
  )
  add('xl/styles.xml', STYLES_XML)
  named.forEach((s, i) => add(`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)))

  return new Blob([await zipFiles(files)], { type: XLSX_MIME })
}

export { XLSX_MIME }
