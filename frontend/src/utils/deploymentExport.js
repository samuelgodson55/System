/**
 * Event Planner: download the cleaning deployment (who is stationed where) as Excel, PDF or CSV.
 *
 * Every format is built from the same model (utils/deploymentSheet.js), so the figures in the files are the figures on the
 * screen, and every writer reuses the app's own export code (branding, file names, spreadsheet-formula protection, the
 * report overview), so these files look and behave like the rest of the app's exports.
 *
 *   Excel  a workbook (see deploymentWorkbook.js): the printable Deployment sheet, a Roster to type names into, Gaps & notes
 *          (only when there is something to say) and Report info
 *   PDF    the printable deployment sheet, with "1. ____" lines under each shift to write names on
 *   CSV    the roster: one row per person per shift, the shape rostering tools and spreadsheets import
 *
 * This file only reads what it is given and writes a file in the browser. It never touches the server or any data.
 */
import { format } from 'date-fns'
import { downloadBlob, exportToCSV, exportToPDF, safeFileName } from './export'
import { getBrandingSnapshot } from './branding'
import { buildDeploymentWorkbook } from './deploymentWorkbook'
import { buildDeployment, deploymentTable, rosterTable } from './deploymentSheet'

const FAILED = 'The file could not be created. Please try another file type.'
/**
 * Writes the chosen file type. Resolves true when the download has started, or a sentence to show (an export dialog keeps
 * itself open and shows a returned sentence). `fmt` is 'xlsx' | 'csv' | 'pdf', as the Export dialog sends it.
 */
export async function exportDeployment(fmt, { calc, plan, event }) {
  let model
  try {
    model = buildDeployment({ calc, plan, event })
  } catch (e) {
    console.error('Deployment sheet failed', e)
    return FAILED
  }
  if (!model) return 'There is nothing to export yet: tick at least one location that has duty posts.'

  const title = model.date ? `${model.title} (${model.date})` : model.title
  try {
    if (fmt === 'csv') {
      const { records } = rosterTable(model)
      exportToCSV(records, model.fileBase, { title, summary: model.summary, filters: model.filters })
      return true
    }
    if (fmt === 'pdf') {
      const t = deploymentTable(model, { names: 'lines' })
      const ok = await exportToPDF(title, t.headers, t.rows, model.fileBase, {
        summary: model.summary, filters: model.filters,
        rowKinds: t.rowKinds.map((k) => (k === 'group' ? 'group' : null)), // posts read as normal text; zones and totals stand out
        highlights: t.highlights || undefined,
      })
      return ok ? true : FAILED
    }
    if (fmt === 'xlsx') {
      const { companyName, siteLocation } = getBrandingSnapshot()
      const blob = await buildDeploymentWorkbook(model, { company: companyName, site: siteLocation })
      downloadBlob(blob, `${safeFileName(model.fileBase)}_${format(new Date(), 'yyyy-MM-dd')}.xlsx`)
      return true
    }
    return 'That file type is not available here.'
  } catch (e) {
    console.error('Deployment export failed', e)
    return FAILED
  }
}
