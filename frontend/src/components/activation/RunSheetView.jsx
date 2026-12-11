import { ArrowLeft, Calculator, Copy, Mail, Pencil, Printer } from 'lucide-react'
import { copyRich, copyText, mailtoLink } from '../../utils/eventPlanner'
import { buildRunSheet } from '../../utils/activationSheet'
import { toast } from '../../utils/toast'
import Issues from './Issues'

// Auto-opens the print dialog in the new window. If the browser blocks scripts there, the person just presses Ctrl+P.
const PRINT_SCRIPT = '<script>window.addEventListener("load",function(){setTimeout(function(){try{window.print()}catch(e){}},300)})<\/script>'

/** What happens when, per day, with the open points. Printable, pastes into Outlook, and hands the sheet to the Event Planner. */
export default function RunSheetView({ sheet, issues, onBack, onEdit, onPlanner }) {
  const run = buildRunSheet(sheet, issues)

  const print = () => {
    const url = URL.createObjectURL(new Blob([run.page.replace('</body>', `${PRINT_SCRIPT}</body>`)], { type: 'text/html' }))
    const w = window.open(url, '_blank')
    if (!w) toast.error('The print window was blocked. Allow pop-ups for this site and try again.')
    setTimeout(() => URL.revokeObjectURL(url), 120000)
  }
  const copyOutlook = async () => ((await copyRich(run.html, run.text)) ? toast.success('Copied. Paste it into the email.') : toast.error('Could not copy. Use "Copy plain text" instead.'))
  const copyPlain = async () => ((await copyText(run.text)) ? toast.success('Copied as plain text.') : toast.error('Could not copy.'))

  return (
    <div className="space-y-4" data-testid="run-sheet">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-ghost btn-sm" onClick={onBack}><ArrowLeft className="h-4 w-4" /> All sheets</button>
        <button type="button" className="btn-secondary btn-sm" onClick={onEdit}><Pencil className="h-4 w-4" /> Edit the sheet</button>
        <span className="flex-1" />
        <button type="button" className="btn-primary btn-sm" onClick={print}><Printer className="h-4 w-4" /> Print / save as PDF</button>
        <button type="button" className="btn-secondary btn-sm" onClick={copyOutlook}><Copy className="h-4 w-4" /> Copy for Outlook</button>
        <button type="button" className="btn-secondary btn-sm" onClick={copyPlain}>Copy plain text</button>
        <a className="btn-secondary btn-sm" href={mailtoLink(run.title, run.text)}><Mail className="h-4 w-4" /> Open in mail app</a>
        <button type="button" className="btn-secondary btn-sm" onClick={onPlanner} data-testid="send-to-planner"><Calculator className="h-4 w-4" /> Plan this in the Event Planner</button>
      </div>
      <div className="card overflow-x-auto p-4">
        {/* the run sheet HTML escapes every piece of user text (see buildRunSheet), so it is safe to show as markup */}
        <div dangerouslySetInnerHTML={{ __html: run.html }} />
      </div>
      <div className="card p-4">
        <h2 className="card-title mb-3">Checks on this sheet</h2>
        <Issues issues={issues} />
      </div>
    </div>
  )
}
