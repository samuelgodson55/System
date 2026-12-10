/**
 * Who may do what. This mirrors backend/src/services/accounts.js, which is the real enforcement:
 * the server answers 403 whatever the screen shows. These helpers only decide what to SHOW, so keep the
 * two files in step.
 *
 *   admin    everything
 *   manager  views everything (all sites, reports), approves stock counts, holds / releases issuing.
 *            Does not issue, receive, return, count, add or edit records, or manage users, sites, backups.
 *            The Units and Event Planner screens are not shown to managers (they are set-up / planning tools).
 *   Only administrators read the audit log (backend services/audit.js canViewAudit).
 *   staff    day-to-day work at ONE assigned site; cannot edit or delete records.
 */
export const isAdmin = (role) => role === 'admin'
export const isManagerOrAdmin = (role) => role === 'admin' || role === 'manager'
export const canOperateStock = (role) => role === 'admin' || role === 'staff'
export const canSwitchSites = (role) => role === 'admin' || role === 'manager'

export const canViewAudit = isAdmin

/** Is this navigation / route entry visible to the role? (entries may carry adminOnly / stockOperatorOnly / hideFromManager) */
export const canSeeRoute = (entry, role) =>
  (!entry.adminOnly || isAdmin(role)) &&
  (!entry.stockOperatorOnly || canOperateStock(role)) &&
  (!entry.hideFromManager || role !== 'manager')
