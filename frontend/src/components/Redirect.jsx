import { Navigate, useLocation, useParams } from 'react-router-dom'

/**
 * In-app redirect that keeps the ?query and #hash and fills :params, e.g.
 *   <Route path="items/:id" element={<Redirect to="/inventory/:id" />} />
 * `replace` so the old address does not stay in the Back-button history.
 */
export default function Redirect({ to }) {
  const params = useParams()
  const { search, hash } = useLocation()
  const target = to.replace(/:(\w+)/g, (_, k) => encodeURIComponent(params[k] ?? ''))
  return <Navigate to={`${target}${search}${hash}`} replace />
}
