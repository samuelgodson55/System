// Run with: npm test   (Node's built-in runner)
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'
import { buildXlsx } from '../src/utils/xlsx.js'
import { buildDeployment, buildDeploymentDays } from '../src/utils/deploymentSheet.js'
import { buildDeploymentWorkbook } from '../src/utils/deploymentWorkbook.js'

const F = JSON.parse(readFileSync(new URL('./fixtures/deploymentCalcs.json', import.meta.url), 'utf8'))
const event = { name: 'Gala Night', date: '2026-12-12', venue: 'Main Bowl', startTime: '15:00', endTime: '22:00', attendance: 3000 }

/** Reads the parts of an .xlsx (a ZIP) by walking its central directory: no packages needed. */
async function unzip(blob) {
  const buf = Buffer.from(await blob.arrayBuffer())
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  const count = buf.readUInt16LE(end + 10)
  let p = buf.readUInt32LE(end + 16)
  const files = {}
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50)
    const method = buf.readUInt16LE(p + 10)
    const csize = buf.readUInt32LE(p + 20)
    const nlen = buf.readUInt16LE(p + 28)
    const elen = buf.readUInt16LE(p + 30)
    const clen = buf.readUInt16LE(p + 32)
    const off = buf.readUInt32LE(p + 42)
    const name = buf.toString('utf8', p + 46, p + 46 + nlen)
    const lnlen = buf.readUInt16LE(off + 26)
    const lelen = buf.readUInt16LE(off + 28)
    const raw = buf.subarray(off + 30 + lnlen + lelen, off + 30 + lnlen + lelen + csize)
    files[name] = (method === 8 ? inflateRawSync(raw) : raw).toString('utf8')
    p += 46 + nlen + elen + clen
  }
  return files
}

test('Excel files that do not ask for print setup are exactly as before (no sheetPr, plain landscape, no print titles)', async () => {
  const files = await unzip(await buildXlsx({ sheets: [{ name: 'Data', rows: [{ style: 'header', cells: ['A', 'B'] }, { style: 'body', cells: ['x', 1] }], freezeHeader: true, autoFilter: true }] }))
  const sheet = files['xl/worksheets/sheet1.xml']
  assert.ok(!sheet.includes('sheetPr'))
  assert.ok(!sheet.includes('headerFooter'))
  assert.ok(sheet.includes('<pageSetup orientation="landscape"/>'))
  assert.ok(!files['xl/workbook.xml'].includes('Print_Titles'))
  assert.ok(files['xl/workbook.xml'].includes('_xlnm._FilterDatabase')) // the existing filter name is untouched
})

test('print setup: one page wide on A4, header row repeated, header and footer with page numbers, ampersands escaped', async () => {
  const files = await unzip(await buildXlsx({ sheets: [{ name: 'Sheet A', rows: [{ cells: ['t'] }, { style: 'header', cells: ['A'] }, { cells: ['v'] }], print: { header: 'Gala & Co <1>', footer: 'IFS · WSC' } }] }))
  const sheet = files['xl/worksheets/sheet1.xml']
  assert.ok(sheet.indexOf('<sheetPr>') < sheet.indexOf('<dimension')) // schema order: sheetPr first
  assert.ok(sheet.includes('<pageSetUpPr fitToPage="1"/>'))
  assert.ok(sheet.includes('<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>'))
  assert.ok(sheet.indexOf('<pageSetup') < sheet.indexOf('<headerFooter>'))
  assert.ok(sheet.includes('<oddHeader>&amp;LGala &amp;&amp; Co &lt;1&gt;</oddHeader>'))
  assert.ok(sheet.includes('<oddFooter>&amp;LIFS · WSC&amp;RPage &amp;P of &amp;N</oddFooter>'))
  assert.ok(files['xl/workbook.xml'].includes(`<definedName name="_xlnm.Print_Titles" localSheetId="0">'Sheet A'!$2:$2</definedName>`)) // the header is row 2 here
})

test('print setup: a long header is shortened, a missing one is simply left out', async () => {
  const files = await unzip(await buildXlsx({ sheets: [{ name: 'S', rows: [{ style: 'header', cells: ['A'] }], print: { header: 'x'.repeat(500) } }, { name: 'T', rows: [{ style: 'header', cells: ['A'] }], print: {} }] }))
  assert.ok(files['xl/worksheets/sheet1.xml'].match(/<oddHeader>&amp;L(x+)</)[1].length <= 120)
  assert.ok(!files['xl/worksheets/sheet2.xml'].includes('<oddHeader>'))
  assert.ok(files['xl/worksheets/sheet2.xml'].includes('<oddFooter>'))
})

test('the deployment workbook has the right sheets, real numbers, and totals that match the model', async () => {
  const model = buildDeployment({ calc: F.screenshotAdjusted, plan: F.plan, event })
  const files = await unzip(await buildDeploymentWorkbook(model, { company: 'IFS', site: 'WSC National Theatre', now: new Date('2026-12-12T10:00:00') }))
  const wbxml = files['xl/workbook.xml']
  assert.deepEqual([...wbxml.matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1].replace('&amp;', '&')), ['Deployment', 'Roster', 'Gaps & notes', 'Report info'])
  const dep = files['xl/worksheets/sheet1.xml']
  assert.match(dep, /<c r="D\d+" s="\d+"><v>34<\/v><\/c>/) // the Day total is a number, not text
  assert.ok(!dep.includes('<f>')) // no formulas anywhere
  assert.ok(dep.includes('Total cleaners'))
  assert.ok(files['xl/worksheets/sheet2.xml'].includes('<autoFilter ref="A1:H73"/>')) // 72 people + header
  assert.ok(files['xl/worksheets/sheet4.xml'].includes('IFS'))
  assert.ok(files['xl/worksheets/sheet4.xml'].includes('WSC National Theatre'))
  assert.ok(files['docProps/core.xml'].includes('Cleaning deployment: Gala Night'))
  assert.ok(wbxml.includes('Print_Titles'))
})

test('the Gaps & notes sheet only exists when there is something to say', async () => {
  const names = async (calc, plan) => [...(await unzip(await buildDeploymentWorkbook(buildDeployment({ calc, plan, event })))) ['xl/workbook.xml'].matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1])
  assert.deepEqual(await names(F.fullBuilding, F.plan), ['Deployment', 'Roster', 'Report info'])
  assert.ok((await names(F.screenshotPlain, F.plan)).includes('Gaps &amp; notes')) // Entrance B is suggested
  assert.ok((await names(F.estimated, F.holeyPlan)).includes('Gaps &amp; notes'))
})

test('hostile text is stored as text and escaped, never as markup or a formula', async () => {
  const calc = JSON.parse(JSON.stringify(F.screenshotPlain))
  calc.zones[0].posts[0].name = '=1+1 <b>x</b> & "q"'
  const files = await unzip(await buildDeploymentWorkbook(buildDeployment({ calc, plan: F.plan, event: { ...event, name: '@evil' } })))
  const dep = files['xl/worksheets/sheet1.xml']
  assert.ok(dep.includes('=1+1 &lt;b&gt;x&lt;/b&gt; &amp; &quot;q&quot;'))
  assert.ok(!dep.includes('<f>') && !dep.includes('<b>x'))
  assert.ok(dep.includes('t="inlineStr"'))
})

test('a two-day event gets a Deployment sheet per day and one dated roster', async () => {
  const models = buildDeploymentDays({ calc: F.screenshotPlain, plan: F.plan, event }, ['2026-12-26', '2026-12-27'])
  const files = await unzip(await buildDeploymentWorkbook(models))
  assert.match(files['xl/workbook.xml'], /name="Deployment 26 Dec 2026"/)
  assert.match(files['xl/workbook.xml'], /name="Deployment 27 Dec 2026"/)
  assert.match(files['xl/workbook.xml'], /name="Roster"/)
})

test('without names there is no Roster sheet and no name lines', async () => {
  const model = buildDeployment({ calc: F.screenshotPlain, plan: F.plan, event })
  const files = await unzip(await buildDeploymentWorkbook(model, { includeNames: false }))
  assert.ok(!files['xl/workbook.xml'].includes('name="Roster"'))
  assert.ok(!files['xl/worksheets/sheet1.xml'].includes('____'))
})
