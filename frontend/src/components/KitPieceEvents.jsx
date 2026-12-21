import { PackageOpen, PackageCheck } from 'lucide-react'
import { formatDateTime } from '../utils/format'
import { pieceEventTitle, pieceEventReason } from '../utils/kits'
import { RowsSkeleton } from './Skeleton'
import Pagination from './Pagination'

/**
 * "Sets opened & repacked" for a kit page.
 *
 * Opening a set (its pieces become loose) and repacking loose pieces into complete sets do not issue, return or receive
 * anything, so they have no line in the history table. The server keeps them separately and this card shows them:
 *  - all pieces: one line per operation
 *  - one piece:  that piece's own lines ("2 became loose", "1 no longer loose")
 * Read only; it changes nothing and the history table above does not depend on it.
 */
export default function KitPieceEvents({ data, pieceLabel, page, pageSize, onPageChange }) {
  const { events, total, loading, error } = data
  const pages = Math.max(1, Math.ceil(total / pageSize))
  return (
    <div id="piece-events" className="card scroll-mt-4">
      <div className="border-b border-slate-100 px-5 py-4">
        <h2 className="font-semibold">
          Sets opened &amp; repacked{pieceLabel ? <span className="font-normal text-slate-500"> · {pieceLabel}</span> : null}
        </h2>
        <p className="mt-0.5 text-xs text-slate-500">
          Opening a set or repacking loose pieces issues nothing, so it has no line in the history above. It is recorded here
          so you can see why a piece moved between “in a set” and “loose”.
        </p>
      </div>
      {error ? (
        <p role="alert" className="px-5 py-8 text-center text-sm text-red-600">{error}</p>
      ) : events.length === 0 && loading ? (
        <RowsSkeleton rows={3} label="Loading opened and repacked sets" />
      ) : events.length === 0 ? (
        <p className="px-5 py-8 text-center text-sm text-slate-400">
          Nothing recorded yet. Sets opened or repacked from now on are listed here; earlier ones were not recorded.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="table-stack w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3 font-medium">Date</th>
                <th className="px-4 py-3 font-medium">What happened</th>
                <th className="px-4 py-3 font-medium">Why</th>
                <th className="px-4 py-3 font-medium">By</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {events.map((e) => (
                <tr key={e.id} className="hover:bg-slate-50">
                  <td className="whitespace-nowrap px-4 py-3 text-slate-500">{formatDateTime(e.createdAt)}</td>
                  <td className="px-4 py-3">
                    <span className="inline-flex items-center gap-2">
                      {e.kind === 'opened'
                        ? <PackageOpen className="h-4 w-4 text-amber-600" aria-hidden="true" />
                        : <PackageCheck className="h-4 w-4 text-emerald-600" aria-hidden="true" />}
                      <span>{pieceEventTitle(e)}</span>
                    </span>
                  </td>
                  <td className="px-4 py-3 text-slate-600">{pieceEventReason(e) || '–'}</td>
                  <td className="px-4 py-3 text-slate-600">{e.performedBy || '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {total > pageSize && (
        <div className="px-5 pb-4">
          <Pagination page={page} totalPages={pages} onPageChange={onPageChange} />
        </div>
      )}
    </div>
  )
}
