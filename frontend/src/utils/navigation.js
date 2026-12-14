/**
 * Navigation helpers: one place that knows the app's routes, how to build a login redirect, and
 * (most importantly) how to make sure a "send me back to…" target can never leave this app.
 */

export const LOGIN_PATH = '/login'

/**
 * Route table. Drives the page titles, breadcrumbs, the Back-button fallback and the 403 guard,
 * so a new screen only has to be listed here once.
 *   path      react-router style pattern
 *   title     what the browser tab / screen reader announces
 *   parent    pattern of the screen "above" this one (breadcrumbs, Back fallback)
 */
export const ROUTES = [
  { path: '/', title: 'Dashboard' },
  { path: '/inventory', title: 'Inventory', parent: '/' },
  { path: '/inventory/:id', title: 'Item', parent: '/inventory' },
  { path: '/receive', title: 'Receive Stock', parent: '/', stockOperatorOnly: true },
  { path: '/issue', title: 'Issue Stock', parent: '/', stockOperatorOnly: true },
  { path: '/daily-issues', title: 'Daily Issues', parent: '/' },
  { path: '/return', title: 'Return Stock', parent: '/', stockOperatorOnly: true },
  { path: '/units', title: 'Units', parent: '/', hideFromManager: true },
  { path: '/events', title: 'Events', parent: '/' },
  { path: '/events/:id', title: 'Event', parent: '/events' },
  { path: '/planner', title: 'Event Planner', parent: '/', hideFromManager: true },
  { path: '/activation', title: 'Activation Sheets', parent: '/', hideFromManager: true },
  { path: '/activity', title: 'Activity', parent: '/' },
  { path: '/faults', title: 'Faults & Missing', parent: '/' },
  { path: '/recovered-parts', title: 'Recovered Parts', parent: '/' },
  { path: '/stock-count', title: 'Stock Count', parent: '/' },
  { path: '/stock-count/:id', title: 'Stock Count', parent: '/stock-count' },
  { path: '/exports', title: 'Reports & Exports', parent: '/' },
  { path: '/department-history', title: 'Department History', parent: '/exports' },
  { path: '/backups', title: 'Backups', parent: '/', adminOnly: true },
  { path: '/sites', title: 'Sites', parent: '/', adminOnly: true },
  { path: '/users', title: 'Users', parent: '/', adminOnly: true },
  { path: '/audit-log', title: 'Audit Log', parent: '/', adminOnly: true },
  { path: '/settings', title: 'Settings', parent: '/', adminOnly: true },
  { path: '/profile', title: 'My Profile', parent: '/' },
]

/** Old / guessable addresses that should land on the real screen (kept permanently as in-app redirects). */
export const LEGACY_REDIRECTS = [
  ['/dashboard', '/'],
  ['/home', '/'],
  ['/index.html', '/'],
  ['/items', '/inventory'],
  ['/items/:id', '/inventory/:id'],
  ['/stock', '/inventory'],
  ['/stock/receive', '/receive'],
  ['/stock/issue', '/issue'],
  ['/stock/return', '/return'],
  ['/receive-stock', '/receive'],
  ['/issue-stock', '/issue'],
  ['/return-stock', '/return'],
  ['/daily', '/daily-issues'],
  ['/reports', '/exports'],
  ['/export', '/exports'],
  ['/department', '/department-history'],
  ['/dept-history', '/department-history'],
  ['/departments', '/department-history'],
  ['/backup', '/backups'],
  ['/stocktake', '/stock-count'],
  ['/stock-take', '/stock-count'],
  ['/count', '/stock-count'],
  ['/faulty', '/faults'],
  ['/faulty-items', '/faults'],
  ['/replaced-parts', '/recovered-parts'], // the feature's former name (bookmarks, links already shared)
  ['/replaced', '/recovered-parts'],
  ['/recovered', '/recovered-parts'],
  ['/recovered-part', '/recovered-parts'],
  ['/replaced-part', '/recovered-parts'],
  ['/account', '/profile'],
  ['/me', '/profile'],
  ['/user', '/users'],
  ['/audit', '/audit-log'],
  ['/audit-trail', '/audit-log'],
  ['/site', '/sites'],
  ['/event', '/events'],
  ['/event/:id', '/events/:id'],
]

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const patternToRegExp = (pattern) =>
  new RegExp('^' + pattern.split('/').map((seg) => (seg.startsWith(':') ? '[^/]+' : escapeRe(seg))).join('/') + '/?$')

const compiled = ROUTES.map((r) => ({ ...r, re: patternToRegExp(r.path) }))

/** The route entry a pathname belongs to, or null for an unknown address. */
export function matchRoute(pathname) {
  return compiled.find((r) => r.re.test(pathname)) || null
}

/** The address one level up (used by Back when there is no in-app history, e.g. a link opened in a new tab). */
export function parentPath(pathname, params = {}) {
  const route = matchRoute(pathname)
  if (!route || !route.parent) return '/'
  return route.parent.replace(/:(\w+)/g, (_, k) => params[k] ?? '')
}

/** Breadcrumb trail for a pathname: [{ label, to }] ending with the current screen (to = null). */
export function breadcrumbsFor(pathname, currentLabel) {
  const trail = []
  let route = matchRoute(pathname)
  if (!route) return trail
  trail.unshift({ label: currentLabel || route.title, to: null })
  while (route?.parent) {
    const parent = compiled.find((r) => r.path === route.parent)
    if (!parent) break
    trail.unshift({ label: parent.title, to: parent.path })
    route = parent
  }
  return trail
}

/**
 * Accepts a redirect target ONLY if it is a path inside this app.
 * Rejects absolute URLs, protocol-relative (//evil.com), backslash tricks (/\evil.com), control
 * characters, javascript: / data: schemes, the login page itself (would loop) and the API.
 * Anything doubtful falls back to `fallback`. This is what stops "open redirect" phishing links like
 * /login?next=https://evil.example.
 */
export function safeInternalPath(raw, fallback = '/') {
  if (typeof raw !== 'string') return fallback
  const value = raw.trim()
  if (!value || value.length > 2000) return fallback
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return fallback
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return fallback
  try {
    const base = window.location.origin
    const url = new URL(value, base)
    if (url.origin !== base) return fallback
    if (url.pathname === LOGIN_PATH || url.pathname.startsWith(`${LOGIN_PATH}/`)) return fallback
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return fallback
    return `${url.pathname}${url.search}${url.hash}`
  } catch {
    return fallback
  }
}

/** "/inventory?lowStock=1#x" for a react-router location object. */
export const pathOf = (loc) => `${loc.pathname}${loc.search || ''}${loc.hash || ''}`

/** Login address that remembers where the person was going. */
export function loginUrl(target, reason) {
  const params = new URLSearchParams()
  const safe = safeInternalPath(target, '/')
  if (safe !== '/') params.set('next', safe)
  if (reason) params.set('reason', reason)
  const q = params.toString()
  return q ? `${LOGIN_PATH}?${q}` : LOGIN_PATH
}
