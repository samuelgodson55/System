import { Link } from 'react-router-dom'

/** An item's name, linking to its page. Back returns to the same filtered list. */
export default function ItemLink({ id, children, className = '' }) {
  return (
    <Link to={`/inventory/${id}`} className={`rounded hover:text-primary-700 hover:underline ${className}`}>
      {children}
    </Link>
  )
}
