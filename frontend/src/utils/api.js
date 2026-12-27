import { UNITS_CHANGED_EVENT, isUnitsChanged, adoptEpoch } from './unitsEpoch'
import { saveOnce } from './saveOnce'
const API_BASE = import.meta.env.VITE_API_URL || '/api'

// A rejected login token ends the session. The app (AuthContext) listens for this event, signs out in place
// and the router sends the person to the login page WITH the address they were on, so after signing in they
// continue where they were. (A hard page reload used to throw that address - and any unsaved work - away.)
export const SESSION_EXPIRED_EVENT = 'inventory:session-expired'
function expireSession() {
  const had = !!localStorage.getItem('inventory_token')
  localStorage.removeItem('inventory_token')
  localStorage.removeItem('inventory_user')
  if (had) window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT))
}

function getToken() {
  return localStorage.getItem('inventory_token')
}

// The site an ADMIN is working in. Sent on every request as X-Site-Id; the server ignores it for staff,
// who always work in the site assigned to their account. SiteContext keeps it up to date.
const SITE_KEY = 'inventory_site'
export const getActiveSiteId = () => {
  try {
    return localStorage.getItem(SITE_KEY) || ''
  } catch {
    return ''
  }
}
export const setActiveSiteId = (id) => {
  try {
    if (id) localStorage.setItem(SITE_KEY, id)
    else localStorage.removeItem(SITE_KEY)
  } catch {
    /* storage unavailable: the server falls back to the default site */
  }
}

// The units version this screen was loaded with. Sent with every change so a screen that predates an administrator's unit
// conversion is stopped (and reloaded) instead of writing numbers in the old unit. null = not known, nothing is sent.
let unitsEpoch = null
export const setUnitsEpoch = (v) => { unitsEpoch = v === undefined || v === null ? null : String(v) }
export const getUnitsEpochSent = () => unitsEpoch
/** Called with the version the server returns after THIS browser converted an item. */
export function adoptUnitsEpoch(incoming) {
  const r = adoptEpoch(unitsEpoch, incoming)
  unitsEpoch = r.epoch
  if (r.reload && typeof window !== 'undefined') window.dispatchEvent(new Event(UNITS_CHANGED_EVENT))
}

const siteHeader = () => {
  const id = getActiveSiteId()
  return id ? { 'X-Site-Id': id } : {}
}

// A request that never answers (server down, network dropped) must not leave a button spinning forever.
// Backups, restores and exports legitimately take minutes, so they get a longer allowance.
const DEFAULT_TIMEOUT_MS = 60_000
const LONG_TIMEOUT_MS = 5 * 60_000
const isLongPath = (path) => path.startsWith('/backups') || path.startsWith('/exports') || path.startsWith('/stock-import')

async function request(path, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...siteHeader(),
    ...options.headers,
  }
  const token = getToken()
  if (token) headers.Authorization = `Bearer ${token}`
  // every change says which units version this screen was loaded with (reads and sign-in do not need it)
  const method = String(options.method || 'GET').toUpperCase()
  if (unitsEpoch !== null && method !== 'GET' && method !== 'HEAD' && !path.startsWith('/auth/')) headers['X-Units-Epoch'] = unitsEpoch

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), isLongPath(path) ? LONG_TIMEOUT_MS : DEFAULT_TIMEOUT_MS)
  let res
  try {
    res = await fetch(`${API_BASE}${path}`, { ...options, headers, signal: controller.signal })
  } catch (e) {
    if (e?.name === 'AbortError') throw new Error('The server took too long to answer. Check your connection and try again.')
    throw new Error('Cannot reach the server. Check your connection and try again.')
  } finally {
    clearTimeout(timer)
  }

  if (res.status === 204) return null

  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    // Session expired / token rejected: sign out instead of failing every request
    if (res.status === 401 && !path.startsWith('/auth/login')) expireSession()
    // this screen predates an administrator's unit conversion: have the app reload its data (the caller still shows the message)
    if (isUnitsChanged(res.status, data) && typeof window !== 'undefined') window.dispatchEvent(new Event(UNITS_CHANGED_EVENT))
    const err = new Error(data.error || res.statusText || 'Request failed')
    err.status = res.status
    // machine-readable details (e.g. code 'RECIPIENT_EXISTS' + the existing record) for callers that offer a merge
    err.code = data.code
    err.data = data
    throw err
  }
  return data
}

function qs(params = {}) {
  const clean = Object.fromEntries(
    Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '' && v !== false)
  )
  const q = new URLSearchParams(clean).toString()
  return q ? `?${q}` : ''
}

const browserTz = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/** Fetch an export as a file (authenticated) and return { blob, filename }. */
async function fetchFile(path) {
  const res = await fetch(`${API_BASE}${path}`, { headers: { Authorization: `Bearer ${getToken()}`, ...siteHeader() } })
  if (!res.ok) {
    if (res.status === 401) expireSession()
    const data = await res.json().catch(() => ({}))
    throw new Error(data.error || 'Export failed')
  }
  const cd = res.headers.get('Content-Disposition') || ''
  const m = /filename="([^"]+)"/.exec(cd)
  return { blob: await res.blob(), filename: m ? m[1] : null }
}

// stock saves carry a requestId so a retry cannot book them twice (utils/saveOnce.js)
const stockSave = (path, data) =>
  saveOnce([path, getActiveSiteId(), data.type, data.itemId, data.recipient, data.department].join('|'), JSON.stringify(data), (requestId) =>
    request(path, { method: 'POST', body: JSON.stringify({ ...data, requestId }) }))

export const api = {
  login: (username, password) =>
    request('/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) }),
  me: () => request('/auth/me'),
  setTourSeen: (seen = true) => request('/auth/tour', { method: 'PUT', body: JSON.stringify({ seen }) }),
  updateProfile: (data) =>
    request('/auth/profile', { method: 'PUT', body: JSON.stringify(data) }),

  // Admin recovery codes (one-time codes to get back in after forgetting the password)
  getRecoveryStatus: () => request('/auth/recovery-codes'),
  createRecoveryCodes: (currentPassword) =>
    request('/auth/recovery-codes', { method: 'POST', body: JSON.stringify({ currentPassword }) }),
  recoverAccount: (username, recoveryCode, newPassword) =>
    request('/auth/recover', { method: 'POST', body: JSON.stringify({ username, recoveryCode, newPassword }) }),

  // User management (admin). Every change re-confirms the acting admin's own password.
  getUsers: () => request('/users'),
  createUser: (data) => request('/users', { method: 'POST', body: JSON.stringify(data) }),
  updateUser: (id, data) => request(`/users/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  resetUserPassword: (id, data) =>
    request(`/users/${id}/reset-password`, { method: 'POST', body: JSON.stringify(data) }),
  deleteUser: (id, adminPassword) =>
    request(`/users/${id}`, { method: 'DELETE', body: JSON.stringify({ adminPassword }) }),

  // Sites (stores / locations). Staff only ever see their own; admins manage them all.
  getSites: () => request('/sites'),
  getSitesOverview: () => request('/sites/overview'),
  createSite: (data) => request('/sites', { method: 'POST', body: JSON.stringify(data) }),
  updateSite: (id, data) => request(`/sites/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteSite: (id) => request(`/sites/${id}`, { method: 'DELETE' }),

  getBranding: () => request('/settings/branding'),
  getReminderSettings: () => request('/settings/reminders'),
  updateReminderSettings: (data) => request('/settings/reminders', { method: 'PUT', body: JSON.stringify(data) }),
  updateBranding: (data) =>
    request('/settings/branding', { method: 'PUT', body: JSON.stringify(data) }),

  // qs() drops undefined / empty values (URLSearchParams would send them as the text "undefined")
  getItems: (params = {}) => request(`/items${qs(params)}`),
  getStats: () => request('/items/stats'),
  // Editable categories (name, item count); rename moves the items with it
  getCategoryList: () => request('/categories'),
  createCategory: (name) => request('/categories', { method: 'POST', body: JSON.stringify({ name }) }),
  getDuplicateCategories: () => request('/categories/duplicates'),
  mergeCategories: (data) => request('/categories/merge', { method: 'POST', body: JSON.stringify(data) }),
  renameCategory: (id, name, merge = false) =>
    request(`/categories/${id}`, { method: 'PUT', body: JSON.stringify({ name, merge }) }),
  deleteCategory: (id) => request(`/categories/${id}`, { method: 'DELETE' }),
  // Issue hold (admin): stop stock being issued until it is released, e.g. recovered parts waiting for disposal
  setCategoryIssueHold: (id, held, reason) =>
    request(`/categories/${id}/issue-hold`, { method: 'PUT', body: JSON.stringify({ held, reason }) }),

  // Recovered-parts register (admin): which categories hold parts returned by departments, pending disposal / exchange
  setCategoryTracking: (id, tracked) =>
    request(`/categories/${id}/tracking`, { method: 'PUT', body: JSON.stringify({ tracked }) }),
  // Recovered parts: what is waiting (by item / department / age), what has been cleared, and recording a disposal / exchange
  getReplacedParts: (params = {}) => request(`/replaced-parts${qs(params)}`),
  getReplacedPartsSummary: () => request('/replaced-parts/summary'),
  getReplacedPartsDepartments: () => request('/replaced-parts/departments'),
  getReplacedPartsCleared: (params = {}) => request(`/replaced-parts/cleared${qs(params)}`),
  getReplacedKitReceipts: (params = {}) => request(`/replaced-parts/kit-receipts${qs(params)}`),
  disposeReplacedParts: (data) => request('/replaced-parts/dispose', { method: 'POST', body: JSON.stringify(data) }),
  reissueReplacedParts: (data) => request('/replaced-parts/reissue', { method: 'POST', body: JSON.stringify(data) }),
  assessReplacedParts: (data) => request('/replaced-parts/assess', { method: 'POST', body: JSON.stringify(data) }),
  assessReplacedKits: (data) => request('/replaced-parts/assess-kits', { method: 'POST', body: JSON.stringify(data) }),
  reissueReplacedKits: (data) => request('/replaced-parts/reissue-kits', { method: 'POST', body: JSON.stringify(data) }),
  getReplacedPartsRepairs: () => request('/replaced-parts/repairs'),
  returnReplacedPartsRepair: (id, data) => request(`/replaced-parts/repairs/${id}/return`, { method: 'POST', body: JSON.stringify(data) }),
  completeReplacedRecords: (data) => request('/replaced-parts/complete', { method: 'POST', body: JSON.stringify(data) }),
  updateReplacedReceipt: (id, data) => request(`/replaced-parts/receipts/${id}`, { method: 'PUT', body: JSON.stringify(data) }),

  // Reusable recipients (new ones are added automatically when stock is issued)
  getRecipients: () => request('/recipients'),
  getRecipientUsage: (id) => request(`/recipients/${id}/usage`),
  getRecipientConflicts: () => request('/recipients/conflicts'),
  getDepartments: () => request('/recipients/departments'),
  getDepartmentsWithDuplicates: () => request('/recipients/departments?duplicates=1'), // { departments, duplicates }
  mergeDepartments: (data) => request('/recipients/departments/merge', { method: 'POST', body: JSON.stringify(data) }),
  renameDepartment: (data) => request('/recipients/departments/rename', { method: 'POST', body: JSON.stringify(data) }),
  getPeopleWithDuplicates: () => request('/recipients/people?duplicates=1'), // { people, duplicates }
  mergePeople: (data) => request('/recipients/merge', { method: 'POST', body: JSON.stringify(data) }),
  // Switch people to another department together with their past records (admin). Preview is read-only.
  previewDepartmentSwitch: (ids, department, applyToHistory = true) =>
    request(`/recipients/switch-preview?ids=${encodeURIComponent(ids.join(','))}&department=${encodeURIComponent(department)}&applyToHistory=${applyToHistory ? 1 : 0}`),
  switchDepartment: (data) => request('/recipients/switch-department', { method: 'POST', body: JSON.stringify(data) }),
  undoDepartmentSwitch: (data) => request('/recipients/switch-department/undo', { method: 'POST', body: JSON.stringify(data) }),
  updateRecipient: (id, data) => request(`/recipients/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  getItem: (id) => request(`/items/${id}`),
  // kit piece history that has no ledger line (set opened / loose pieces repacked) + pieces removed from the kit
  getKitPieceEvents: (id, params = {}) => request(`/items/${id}/piece-events${qs(params)}`),
  createItem: (data) => request('/items', { method: 'POST', body: JSON.stringify(data) }),
  updateItem: (id, data) => request(`/items/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  // mode: 'hold' | 'release' | 'inherit' (follow the category)
  setItemIssueHold: (id, mode, reason) =>
    request(`/items/${id}/issue-hold`, { method: 'PUT', body: JSON.stringify({ mode, reason }) }),
  // Admin: count an item that already has history in another unit; every past quantity is converted (dryRun previews it)
  getUnitsEpoch: () => request('/units/epoch'),
  changeItemBaseUnit: (id, body) => request(`/items/${id}/change-base-unit`, { method: 'POST', body: JSON.stringify(body) }),
  deleteItem: (id) => request(`/items/${id}`, { method: 'DELETE' }),

  getUnits: () => request('/units'),
  createUnit: (data) => request('/units', { method: 'POST', body: JSON.stringify(data) }),
  updateUnit: (id, data) => request(`/units/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteUnit: (id) => request(`/units/${id}`, { method: 'DELETE' }),

  getEvents: () => request('/events'),
  // One page of an event's ledger, newest first: { transactions, total, limit, offset }
  getEventTransactionsPage: (id, { limit = 15, offset = 0 } = {}) => request(`/events/${id}/transactions${qs({ limit, offset })}`),
  // What the event used per item, summed by the database over every ledger line (no row cap): { rows, issueEntries, returnEntries }
  getEventUsage: (id) => request(`/events/${id}/usage`),
  // requested vs issued (monitoring only: none of these books or blocks stock)
  getEventRequests: (id) => request(`/event-requests/${id}`),
  saveEventRequests: (id, data) => request(`/event-requests/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  getRequestAlerts: () => request('/event-requests/alerts'),
  createEvent: (data) => request('/events', { method: 'POST', body: JSON.stringify(data) }),
  updateEvent: (id, data) => request(`/events/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteEvent: (id) => request(`/events/${id}`, { method: 'DELETE' }),

  // Event Planner (beta): recorded attendance / crew per event, and the indicative forecast built from them
  getPlannerActuals: () => request('/planner/actuals'),
  savePlannerActuals: (eventId, data) => request(`/planner/events/${eventId}/actuals`, { method: 'PUT', body: JSON.stringify(data) }),
  getPlannerForecast: (params) => request(`/planner/forecast${qs(params)}`),
  // Event Planner: the site's cleaning plan (zones / duty posts) and what the locations in use need
  getCleaningPlan: () => request('/planner/cleaning-plan'),
  getCleaningPlanTemplate: () => request('/planner/cleaning-plan/template'),
  calcCleaningPlan: (params) => request(`/planner/cleaning-plan/calc${qs(params)}`),
  saveCleaningPlan: (data) => request('/planner/cleaning-plan', { method: 'PUT', body: JSON.stringify(data) }),
  deleteCleaningPlan: () => request('/planner/cleaning-plan', { method: 'DELETE' }),
  // plans people used, compared later with what the event needed (lapses)
  getCleaningLog: () => request('/planner/cleaning-log'),
  saveCleaningLog: (data) => request('/planner/cleaning-log', { method: 'POST', body: JSON.stringify(data) }),
  deleteCleaningLog: (id) => request(`/planner/cleaning-log/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  // Activation sheets (the form the event team sends before an event)
  getActivationSheets: () => request('/planner/activation-sheets'),
  createActivationSheet: (data) => request('/planner/activation-sheets', { method: 'POST', body: JSON.stringify(data) }),
  updateActivationSheet: (id, data) => request(`/planner/activation-sheets/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteActivationSheet: (id) => request(`/planner/activation-sheets/${id}`, { method: 'DELETE' }),

  getTransactions: (params = {}) => request(`/transactions${qs(params)}`),
  getOutstanding: (itemId, params = {}) => request(`/transactions/outstanding/${itemId}${qs(params)}`),
  // Return-date reminders
  getDue: (today) => request(`/transactions/due${qs({ today })}`),
  setDueDate: (ids, dueDate) => request('/transactions/due', { method: 'PATCH', body: JSON.stringify({ ids, dueDate }) }),
  // Everything that is out, across all items (Return Stock overview)
  getOutstandingOverview: (params = {}) => request(`/transactions/outstanding${qs(params)}`),
  // Book back everything one person has out for the listed items (all-or-nothing)
  returnBatch: (data) => stockSave('/transactions/return-batch', data),
  getDailyIssues: (date, tz) => {
    const q = new URLSearchParams({ date, tz }).toString()
    return request(`/transactions/daily?${q}`)
  },
  // Audit trail of admin / manager changes (administrators only). Entries are read-only.
  getAuditLog: (params = {}) => request(`/audit-log${qs({ tz: browserTz(), ...params })}`),
  getAuditMeta: () => request('/audit-log/meta'),
  // Issue/return history for a department over a period, classified by stock type
  getDepartmentHistory: (params = {}) => request(`/transactions/department-history${qs(params)}`),
  // Kits: issue whole sets or single pieces, return, receive loose pieces, repack
  issueKit: (data) => stockSave('/transactions/kit-issue', data),
  returnKit: (data) => stockSave('/transactions/kit-return', data),
  receiveKitPieces: (data) => stockSave('/transactions/kit-receive', data),
  repackKit: (id, sets) =>
    request(`/items/${id}/repack`, { method: 'POST', body: JSON.stringify({ sets }) }),
  // Bulk: many items in one all-or-nothing request (a bad line rejects the batch with err.data.lineErrors)
  bulkIssue: (data) =>
    request('/transactions/bulk-issue', { method: 'POST', body: JSON.stringify(data) }),
  bulkReceive: (data) =>
    request('/transactions/bulk-receive', { method: 'POST', body: JSON.stringify(data) }),
  // Bulk stock import from a spreadsheet: { rows, mode, dryRun?, requestId?, fileName? }. dryRun checks only (nothing is saved).
  importStock: (data) => request('/stock-import', { method: 'POST', body: JSON.stringify(data) }),
  createTransaction: (data) => stockSave('/transactions', data),
  /** Admin: edit descriptive fields on a ledger line (quantity / stock unchanged). */
  updateTransaction: (id, data) =>
    request(`/transactions/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  /** Admin: move issued / returned lines between the site and an event (stock untouched). { ids, to } or { changes } */
  reassignTransactions: (data) =>
    request('/transactions/reassign', { method: 'POST', body: JSON.stringify(data) }),
  /** Admin: the other lines that were saved together with this one (same bulk issue). */
  getTransactionBatch: (id) => request(`/transactions/${id}/batch`),
  /** Admin: delete a ledger line and reverse its effect on stock. */
  deleteTransaction: (id) => request(`/transactions/${id}`, { method: 'DELETE' }),
  // "Undo" on the notice after a save: takes back the ledger lines that save wrote (see services/undo.js)
  undoTransactions: (ids) => request('/transactions/undo', { method: 'POST', body: JSON.stringify({ ids }) }),

  listBackups: () => request('/backups'),
  createBackup: () => request('/backups', { method: 'POST' }),
  restoreBackup: (filename) =>
    request(`/backups/${encodeURIComponent(filename)}/restore`, { method: 'POST' }),
  downloadBackup: (filename) => {
    const token = getToken()
    return fetch(`${API_BASE}/backups/${encodeURIComponent(filename)}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
  },
  /**
   * Upload a .sql backup (streamed). onProgress receives 0-100.
   * The file is gzip-compressed in the browser first: hosted firewalls (Render/Cloudflare) reject a request
   * body that looks like SQL with a bare 403, and compressed bytes are also several times smaller to send.
   */
  uploadBackup: async (file, onProgress) => {
    let body = file
    let encoding = ''
    if (typeof CompressionStream !== 'undefined' && file.stream) {
      body = await new Response(file.stream().pipeThrough(new CompressionStream('gzip'))).blob()
      encoding = 'gzip'
    }
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('POST', `${API_BASE}/backups/upload`)
      xhr.timeout = LONG_TIMEOUT_MS * 2
      const token = getToken()
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`)
      xhr.setRequestHeader('Content-Type', 'application/octet-stream')
      xhr.setRequestHeader('X-Filename', encodeURIComponent(file.name))
      if (encoding) xhr.setRequestHeader('X-Upload-Encoding', encoding)
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100))
      }
      xhr.onerror = () => reject(new Error('Cannot reach the server. Check your connection and try again.'))
      xhr.ontimeout = () => reject(new Error('The upload took too long. Check your connection and try again.'))
      xhr.onload = () => {
        let data = null
        try {
          data = JSON.parse(xhr.responseText || '')
        } catch {
          /* not JSON: an error page from a proxy / firewall rather than from the API */
        }
        if (xhr.status === 401 && data) expireSession()
        if (xhr.status >= 200 && xhr.status < 300) return resolve(data || {})
        if (!data?.error) {
          return reject(
            new Error(
              xhr.status === 403
                ? 'The hosting firewall blocked this upload (403). Try again; if it keeps happening, restore with the psql command in RENDER.md.'
                : xhr.status === 413
                  ? 'The file is too large for the server.'
                  : `Upload failed (${xhr.status}).`
            )
          )
        }
        reject(new Error(data.error))
      }
      xhr.send(body)
    })
  },
  deleteBackup: (filename) =>
    request(`/backups/${encodeURIComponent(filename)}`, { method: 'DELETE' }),

  // Faulty-item register
  // Stock counts (physical count): count, review variances with a reason, then an administrator approves
  getStockCounts: () => request('/stock-counts'),
  getStockCount: (id) => request(`/stock-counts/${id}`),
  startStockCount: (data) => request('/stock-counts', { method: 'POST', body: JSON.stringify(data) }),
  saveStockCountLine: (id, itemId, data) =>
    request(`/stock-counts/${id}/lines/${itemId}`, { method: 'PUT', body: JSON.stringify(data) }),
  submitStockCount: (id, data = {}) => request(`/stock-counts/${id}/submit`, { method: 'POST', body: JSON.stringify(data) }),
  reopenStockCount: (id) => request(`/stock-counts/${id}/reopen`, { method: 'POST' }),
  closeStockCount: (id) => request(`/stock-counts/${id}/close`, { method: 'POST' }),
  cancelStockCount: (id) => request(`/stock-counts/${id}/cancel`, { method: 'POST' }),
  getItemCountAdjustments: (itemId) => request(`/stock-counts/item/${itemId}`),
  getFaults: (params = {}) => request(`/faults${qs(params)}`),
  getFaultSummary: () => request('/faults/summary'),
  reportFault: (data) => request('/faults', { method: 'POST', body: JSON.stringify(data) }),
  updateFault: (id, data) => request(`/faults/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  resolveFault: (id, data) => request(`/faults/${id}/resolve`, { method: 'POST', body: JSON.stringify(data) }),
  reopenFault: (id, data = {}) => request(`/faults/${id}/reopen`, { method: 'POST', body: JSON.stringify(data) }),
  deleteFault: (id) => request(`/faults/${id}`, { method: 'DELETE' }),

  // Exports (server-built, streamed)
  // trailing slash: safe behind proxies that redirect slash-less directory-style paths
  getExportCatalog: () => request('/exports/'),
  getExportRows: (dataset, params = {}) =>
    request(`/exports/${encodeURIComponent(dataset)}${qs({ ...params, format: 'json', tz: browserTz() })}`),
  downloadExport: (dataset, params = {}) =>
    fetchFile(`/exports/${encodeURIComponent(dataset)}${qs({ ...params, format: 'csv', tz: browserTz() })}`),
  downloadFullExport: () => fetchFile('/exports/full'),
}
