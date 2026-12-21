import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowLeft, CheckCircle2, EyeOff, RotateCcw, Send, XCircle } from 'lucide-react'
import { api } from '../utils/api'
import { usePermissions } from '../hooks/usePermissions'
import { usePageTitle } from '../hooks/usePageTitle'
import { useConfirm } from '../components/ConfirmProvider'
import { exportRowsToXLSX, exportToPDF, tableWriters } from '../utils/export'
import { highlightsForStockCount } from '../utils/highlight'
import { stockCountOverview } from '../utils/exportSummary'
import ExportButton from '../components/ExportButton'
import { toast } from '../utils/toast'
import SearchBar from '../components/SearchBar'
import { useInventory } from '../context/InventoryContext'
import { countableEquivalent } from '../utils/qtyDisplay'
import { STATUS_LABEL, STATUS_STYLE, dayLabel, fmtVar, reasonProblem, round, stockCountTable, summariseLines } from '../utils/stockCount'

const FILTERS = [
  ['all', 'All'],
  ['todo', 'Not counted'],
  ['done', 'Counted'],
  ['diff', 'Differences'],
]

const PAGE = 200 // rows drawn at once; a store with thousands of items stays fast, search and filters still look at all of them

/** Moves to the next counted-quantity box on Enter (the blur of this one saves it). */
function focusNext(e) {
  if (e.key !== 'Enter') return
  e.preventDefault()
  const inputs = [...document.querySelectorAll('input[data-count-input]:not(:disabled)')]
  const i = inputs.indexOf(e.currentTarget)
  e.currentTarget.blur()
  inputs[i + 1]?.focus()
}

/**
 * One item. It owns what is being typed, so typing only re-draws this row (not the whole sheet), and it is memoised so
 * a save elsewhere does not re-draw it either.
 */
const CountRow = memo(function CountRow({ line: l, item, units, status, hideVar, canCount, canApprove, reasons, onSave }) {
  const [draft, setDraft] = useState(undefined)
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')

  const run = async (body) => {
    setSaving(true)
    setErr('')
    const e = await onSave(l, body)
    setSaving(false)
    if (e) setErr(e)
    else setDraft(undefined)
  }

  const commit = () => {
    if (draft === undefined) return
    const text = draft.trim()
    if (text === '') {
      setDraft(undefined)
      if (l.counted !== null && status === 'open') run({ counted: null }) // emptying a box un-counts it while counting
      return
    }
    if (l.counted !== null && Number(text) === l.counted) return setDraft(undefined)
    run({ counted: text })
  }

  const editable = canCount && !!l.itemId
  // packs and pieces for items counted in packs ("19 pk 30 pc"), so a count can be matched against what is on the shelf
  const eq = (qty, opts) => (item ? countableEquivalent(qty, item, units, opts) : '')
  const typed = draft !== undefined && draft.trim() !== '' && Number.isFinite(Number(draft)) ? Number(draft) : null
  const countedEq = typed !== null ? eq(typed) : l.counted === null || l.counted === undefined ? '' : eq(l.counted)
  const systemEq = hideVar || l.systemQty === null || l.systemQty === undefined ? '' : eq(l.systemQty)
  const varianceEq = hideVar || !l.variance ? '' : eq(l.variance, { signed: true })
  const value = draft !== undefined ? draft : l.counted ?? ''
  const reviewEdit = !hideVar && l.variance && status === 'submitted' && canApprove
  // a likely typing slip (e.g. 100000 instead of 96): at least 10 units and more than half of what the system holds
  const large = !hideVar && status !== 'closed' && status !== 'cancelled' && !!l.variance && Math.abs(l.variance) >= 10 && Math.abs(l.variance) > 0.5 * Math.max(l.systemQty, 1)
  const problem = !hideVar && status === 'submitted' ? reasonProblem(l.variance, l.reason, l.note, reasons) : ''

  return (
    <tr className={l.variance ? (l.variance < 0 ? 'bg-red-50/40' : 'bg-blue-50/40') : ''}>
      <td className="px-4 py-2.5">
        {l.itemId ? <Link to={`/inventory/${l.itemId}`} className="font-medium hover:underline">{l.name}</Link> : <span className="font-medium">{l.name} <span className="text-xs text-slate-400">(deleted)</span></span>}
        <p className="text-xs text-slate-400">{l.sku}{l.category ? ` · ${l.category}` : ''}{l.countedBy ? ` · counted by ${l.countedBy}` : ''}</p>
        {l.recounted && <p className="text-xs text-amber-700">Recounted (first count {round(l.firstCounted)})</p>}
        {l.movedSince && <p className="text-xs text-amber-700">Stock moved since it was counted</p>}
        {large && <p className="text-xs text-amber-700">Large difference – recount to make sure it is not a typing slip</p>}
        {err && <p role="alert" className="text-xs text-red-600">{err}</p>}
      </td>
      <td className="px-4 py-2.5 text-slate-500">{l.unit}</td>
      {!hideVar && <td className="px-4 py-2.5 text-right tabular-nums text-slate-600">{round(l.systemQty)}{systemEq && <p className="text-xs text-slate-500">= {systemEq}</p>}</td>}
      <td className="px-4 py-2.5 text-right">
        {editable ? (
          <input
            data-count-input
            inputMode="decimal"
            className="input w-28 text-right tabular-nums"
            aria-label={`Counted quantity for ${l.name}`}
            value={value}
            disabled={saving}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={focusNext}
          />
        ) : (
          <span className="tabular-nums">{l.counted === null ? <span className="text-slate-400">Not counted</span> : round(l.counted)}</span>
        )}
        {countedEq && <p className="text-xs tabular-nums text-slate-500">= {countedEq}</p>}
      </td>
      {!hideVar && (
        <td className={`px-4 py-2.5 text-right font-medium tabular-nums ${l.variance < 0 ? 'text-red-600' : l.variance > 0 ? 'text-blue-600' : 'text-slate-400'}`}>
          {l.variance === null ? '' : l.variance === 0 ? '✓' : fmtVar(l.variance)}
          {varianceEq && <p className="text-xs font-normal">= {varianceEq}</p>}
        </td>
      )}
      {!hideVar && (
        <td className="px-4 py-2.5">
          {reviewEdit ? (
            <div className="flex min-w-[16rem] flex-col gap-1">
              <select className="input" aria-label={`Reason for ${l.name}`} value={l.reason || ''} disabled={saving} onChange={(e) => run({ reason: e.target.value })}>
                <option value="">Choose a reason…</option>
                {Object.entries(reasons)
                  .filter(([k, r]) => k === l.reason || r.sign === 0 || (l.variance < 0 ? r.sign < 0 : r.sign > 0))
                  .map(([k, r]) => <option key={k} value={k}>{r.label}</option>)}
              </select>
              <input
                key={l.note || ''}
                className="input"
                defaultValue={l.note || ''}
                maxLength={300}
                placeholder={l.reason === 'other' ? 'Explain (required)' : 'Note (optional)'}
                aria-label={`Note for ${l.name}`}
                onBlur={(e) => e.target.value.trim() !== (l.note || '') && run({ note: e.target.value })}
              />
              {problem && l.reason && <p className="text-xs text-amber-700">{problem === 'wrong direction' ? 'This reason does not fit the difference – choose another.' : problem}</p>}
            </div>
          ) : l.variance && status !== 'open' ? (
            <span className="text-slate-700">{reasons[l.reason]?.label || <span className="text-amber-700">Reason pending</span>}{l.note ? ` – ${l.note}` : ''}</span>
          ) : null}
        </td>
      )}
    </tr>
  )
})

export default function StockCountDetail() {
  const { id } = useParams()
  const confirm = useConfirm()
  const { canManage: canApprove, canOperateStock } = usePermissions()
  const { items, units } = useInventory()
  const itemsById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])
  const [data, setData] = useState(null)
  const [reasons, setReasons] = useState({})
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')
  const [limit, setLimit] = useState(PAGE)
  usePageTitle(data?.count?.name)

  const load = useCallback(() => {
    return api
      .getStockCount(id)
      .then((r) => { setData(r); setReasons(r.reasons || {}); setError('') })
      .catch((e) => setError(e.message))
  }, [id])
  useEffect(() => { load() }, [load])

  const count = data?.count
  const lines = useMemo(() => data?.lines || [], [data])
  const status = count?.status
  const hideVar = count?.blind && status === 'open'
  // staff / admins take the count; a manager or admin adjusts it while it is in review (mirrors the server)
  const canCount = (status === 'open' && canOperateStock) || (status === 'submitted' && canApprove)
  const reviewing = status === 'submitted'
  const summary = useMemo(() => (hideVar ? null : summariseLines(lines)), [lines, hideVar])

  // Saves one line; resolves to an error message or '' – the row shows it. Only that line comes back, so this stays quick on a big count.
  const saveLine = useCallback(async (line, body) => {
    try {
      const r = await api.saveStockCountLine(id, line.itemId, body)
      setData((d) => ({ ...d, count: r.count, lines: d.lines.map((x) => (x.itemId === r.line?.itemId ? r.line : x)) }))
      return ''
    } catch (e) {
      return e.message
    }
  }, [id])

  const act = async (fn, okMessage) => {
    setBusy(true)
    setError('')
    try {
      const r = await fn()
      if (r?.lines) { setData(r); setReasons(r.reasons || reasons) } else await load()
      if (okMessage) toast.success(okMessage(r))
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const submit = async () => {
    const uncounted = count.totalLines - count.countedLines
    if (uncounted > 0) {
      const go = await confirm({
        title: `${uncounted} item${uncounted === 1 ? ' is' : 's are'} not counted`,
        message: 'Uncounted items are left exactly as they are in the system. Submit anyway?',
        confirmLabel: 'Submit anyway',
      })
      if (!go) return
    }
    act(() => api.submitStockCount(id, { allowUncounted: uncounted > 0 }), () => 'Count submitted for review.')
  }

  const missingReasons = useMemo(
    () => lines.filter((l) => reasonProblem(l.variance, l.reason, l.note, reasons)).length,
    [lines, reasons]
  )

  const close = async () => {
    const adj = lines.filter((l) => l.variance).length
    const go = await confirm({
      title: 'Approve and post adjustments?',
      message: `${adj} item${adj === 1 ? '' : 's'} will have stock adjusted to match the count. This is recorded with the reasons and cannot be undone.`,
      confirmLabel: 'Approve & post',
    })
    if (go) act(() => api.closeStockCount(id), (r) => `${r.adjusted} adjustment${r.adjusted === 1 ? '' : 's'} posted. Stock now matches the count.`)
  }

  const cancel = async () => {
    const go = await confirm({ title: 'Cancel this count?', message: 'Nothing is adjusted. The counts entered so far are kept in the history as cancelled.', confirmLabel: 'Cancel count', tone: 'danger' })
    if (go) act(() => api.cancelStockCount(id))
  }

  const shown = useMemo(() => {
    const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean)
    return lines.filter((l) => {
      if (filter === 'todo' && l.counted !== null) return false
      if (filter === 'done' && l.counted === null) return false
      if (filter === 'diff' && !l.variance) return false
      if (!words.length) return true
      const hay = `${l.name} ${l.sku || ''} ${l.category || ''}`.toLowerCase()
      return words.every((w) => hay.includes(w))
    })
  }, [lines, search, filter])

  // Same pattern as the other pages: Excel / CSV / PDF chosen in the export dialog, the same rows for all three.
  // Returns an error text (kept in the dialog) or nothing.
  const handleExport = (fmt) => {
    if (lines.length === 0) return 'There is nothing to export.'
    const { headers, objects, rows, sheet } = stockCountTable(count, lines, reasons, (l, qty, opts) => countableEquivalent(qty, itemsById.get(l.itemId), units, opts))
    const options = {
      highlights: highlightsForStockCount(headers, rows),
      summary: stockCountOverview(count, lines, { hideVariance: sheet }),
      filters: [
        `Count: ${count.name}`,
        ...(count.category ? [`Category: ${count.category}`] : []),
        ...(sheet ? ['Blind count in progress: system quantities are not shown'] : []),
      ],
    }
    const file = `${sheet ? 'count_sheet' : 'stock_count'}_${count.countDate}`
    const title = sheet ? `Count sheet — ${count.name}` : count.name
    if (fmt === 'csv') return tableWriters.csv(objects, file, { ...options, prefiltered: true, title })
    return (fmt === 'xlsx' ? exportRowsToXLSX : exportToPDF)(title, headers, rows, file, options)
  }

  if (!data) {
    return error ? <div role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div> : <div className="p-6 text-sm text-slate-500">Loading…</div>
  }

  const pct = count.totalLines ? Math.round((count.countedLines / count.totalLines) * 100) : 0
  const s = summary
  const visible = shown.slice(0, limit)

  return (
    <div className="space-y-5">
      <div className="">
        <Link to="/stock-count" className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" /> Stock counts</Link>
      </div>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="page-title">{count.name}</h1>
            <span className={`badge ${STATUS_STYLE[status]}`}>{STATUS_LABEL[status]}</span>
            {count.blind && status === 'open' && <span className="badge bg-slate-100 text-slate-600"><EyeOff className="mr-1 h-3 w-3" aria-hidden="true" /> Blind</span>}
          </div>
          <p className="mt-1 text-sm text-slate-500">
            Counted as at {dayLabel(count.countDate)} · started by {count.startedBy}
            {count.category ? ` · ${count.category} only` : ''}
            {count.closedBy ? ` · approved by ${count.closedBy}` : ''}
            {count.cancelledBy ? ` · cancelled by ${count.cancelledBy}` : ''}
          </p>
          {count.notes && <p className="mt-1 text-sm text-slate-600">{count.notes}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <ExportButton title={status === 'open' && count.blind ? 'Export count sheet' : 'Export stock count'} onExport={handleExport} />
          {status === 'open' && canOperateStock && <button className="btn-primary" onClick={submit} disabled={busy || !count.countedLines}><Send className="h-4 w-4" /> Submit for review</button>}
          {reviewing && canApprove && (
            <>
              <button className="btn-secondary" onClick={() => act(() => api.reopenStockCount(id))} disabled={busy}><RotateCcw className="h-4 w-4" /> Back to counting</button>
              <button className="btn-primary" onClick={close} disabled={busy || missingReasons > 0} title={missingReasons ? 'Every difference needs a valid reason first' : undefined}>
                <CheckCircle2 className="h-4 w-4" /> Approve &amp; post
              </button>
            </>
          )}
          {canApprove && (status === 'open' || reviewing) && <button className="btn-secondary" onClick={cancel} disabled={busy}><XCircle className="h-4 w-4" /> Cancel count</button>}
        </div>
      </div>

      {error && <div role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}

      {status === 'open' && !canOperateStock && (
        <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700">Counting is in progress. You can review and approve it once staff submit it.</div>
      )}
      {status === 'open' && canOperateStock && (
        <div className="card p-4">
          <div className="mb-1 flex justify-between text-sm"><span className="font-medium">{count.countedLines} of {count.totalLines} items counted</span><span className="text-slate-500">{pct}%</span></div>
          <div className="h-2 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><div className="h-full bg-primary-500" style={{ width: `${pct}%` }} /></div>
          <p className="mt-2 text-xs text-slate-500">Type the quantity you see in store, in the unit shown, and press Enter. Saved automatically. Items out on issue are not counted.</p>
        </div>
      )}

      {reviewing && !canApprove && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">Submitted. A manager will review the differences, add reasons and approve the adjustments.</div>
      )}
      {reviewing && canApprove && missingReasons > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {missingReasons} difference{missingReasons === 1 ? ' needs' : 's need'} a valid reason before you can approve. Recount an item first if a figure looks wrong; a line marked “stock moved” had receipts or issues after it was counted (only the difference is adjusted).
        </div>
      )}

      {s && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[
            ['Matched', s.matched, 'text-emerald-700'],
            ['Shortages', s.shortageLines, 'text-red-700'],
            ['Surpluses', s.surplusLines, 'text-blue-700'],
            ['Not counted', count.totalLines - count.countedLines, 'text-slate-700'],
          ].map(([label, v, cls]) => (
            <div key={label} className="card p-4"><p className="eyebrow">{label}</p><p className={`mt-1 text-2xl font-semibold tabular-nums ${cls}`}>{v}</p></div>
          ))}
        </div>
      )}

      {s?.byReason?.length > 0 && (
        <div className="card overflow-hidden">
          <div className="card-header"><h2 className="card-title">Differences by reason</h2></div>
          <table className="table-clean table-stack w-full text-sm">
            <thead><tr><th className="text-left">Reason</th><th className="text-right">Items</th><th className="text-right">Net quantity</th></tr></thead>
            <tbody>
              {s.byReason.map((r) => (
                <tr key={r.reason}><td className="px-4 py-2">{r.reason === 'none' ? <span className="text-amber-700">No reason yet</span> : reasons[r.reason]?.label || r.reason}</td><td className="px-4 py-2 text-right tabular-nums">{r.lines}</td><td className="px-4 py-2 text-right tabular-nums">{fmtVar(r.net)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-4 py-3">
          <div className="min-w-[14rem] flex-1"><SearchBar value={search} onChange={(v) => { setSearch(v); setLimit(PAGE) }} placeholder="Search by name, SKU or category…" /></div>
          <div className="flex gap-1" role="group" aria-label="Show">
            {FILTERS.filter(([k]) => k !== 'diff' || !hideVar).map(([k, label]) => (
              <button key={k} onClick={() => { setFilter(k); setLimit(PAGE) }} aria-pressed={filter === k} className={`rounded-lg px-3 py-1.5 text-sm ${filter === k ? 'bg-slate-800 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}>{label}</button>
            ))}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="table-clean w-full text-sm">
            <thead>
              <tr>
                <th className="text-left">Item</th>
                <th className="text-left">Unit</th>
                {!hideVar && <th className="text-right">System</th>}
                <th className="text-right">Counted</th>
                {!hideVar && <th className="text-right">Difference</th>}
                {!hideVar && <th className="text-left">Reason &amp; note</th>}
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 && <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-500">Nothing matches.</td></tr>}
              {visible.map((l) => (
                <CountRow key={l.id} line={l} item={itemsById.get(l.itemId)} units={units} status={status} hideVar={hideVar} canCount={canCount} canApprove={canApprove} reasons={reasons} onSave={saveLine} />
              ))}
            </tbody>
          </table>
        </div>
        {shown.length > visible.length && (
          <div className="border-t border-slate-100 px-4 py-3 text-center">
            <button className="btn-secondary" onClick={() => setLimit((n) => n + PAGE)}>Show more ({shown.length - visible.length} remaining)</button>
          </div>
        )}
      </div>
    </div>
  )
}
