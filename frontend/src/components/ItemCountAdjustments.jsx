import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ClipboardCheck } from 'lucide-react'
import { api } from '../utils/api'
import { dayLabel, fmtVar, round } from '../utils/stockCount'

/** Stock-count adjustments made to one item (who approved, why, and the quantity before and after). Hidden when there are none. */
export default function ItemCountAdjustments({ itemId, version }) {
  const [rows, setRows] = useState([])
  useEffect(() => {
    let live = true
    api.getItemCountAdjustments(itemId).then((r) => live && setRows(r.adjustments)).catch(() => live && setRows([]))
    return () => { live = false }
  }, [itemId, version])
  if (!rows.length) return null
  return (
    <div className="card overflow-hidden">
      <div className="card-header">
        <h2 className="card-title flex items-center gap-2"><ClipboardCheck className="h-4 w-4" aria-hidden="true" /> Stock count adjustments</h2>
      </div>
      <div className="overflow-x-auto">
        <table className="table-clean table-stack w-full text-sm">
          <thead><tr><th className="text-left">Count</th><th className="text-right">Adjustment</th><th className="text-right">Before → after</th><th className="text-left">Reason</th><th className="text-left">Approved by</th></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={`${r.countId}-${i}`}>
                <td className="px-4 py-2"><Link to={`/stock-count/${r.countId}`} className="text-primary-700 hover:underline">{r.countName}</Link><p className="text-xs text-slate-400">{dayLabel(r.countDate)}</p></td>
                <td className={`px-4 py-2 text-right font-medium tabular-nums ${r.adjustment < 0 ? 'text-red-600' : 'text-blue-600'}`}>{fmtVar(r.adjustment)}{r.unit ? ` ${r.unit}` : ''}</td>
                <td className="px-4 py-2 text-right tabular-nums text-slate-600">{round(r.before)} → {round(r.after)}{r.unit ? ` ${r.unit}` : ''}</td>
                <td className="px-4 py-2">{r.reasonLabel}{r.note ? <span className="text-slate-500"> – {r.note}</span> : null}</td>
                <td className="px-4 py-2 text-slate-600">{r.approvedBy}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
