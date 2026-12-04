/**
 * Skeleton loaders: grey placeholder shapes in the layout of what is about to appear, instead of a
 * spinner on an empty page. The page keeps its shape (nothing jumps when the data arrives) and feels
 * quicker. Screen readers hear one "Loading…" instead of a pile of empty boxes; people who prefer
 * reduced motion get still shapes (motion-reduce).
 *
 *   <Skeleton className="h-4 w-32" />          one bar / box
 *   <SkeletonList rows={6} />                    a card with list rows
 *   <SkeletonTable rows={8} cols={5} />          a table
 *   <PageSkeleton variant="list|table|detail|form|dashboard" />   a whole screen
 */

export function Skeleton({ className = '', rounded = 'rounded' }) {
  return <div aria-hidden="true" className={`animate-pulse bg-slate-200/80 motion-reduce:animate-none ${rounded} ${className}`} />
}

/** Wraps placeholder content: one polite "Loading…" for assistive technology, and marks the region busy. */
export function SkeletonRegion({ label = 'Loading', className = '', children }) {
  return (
    <div role="status" aria-busy="true" aria-live="polite" className={className}>
      <span className="sr-only">{label}…</span>
      {children}
    </div>
  )
}

// a few fixed widths so rows look natural rather than like a barcode (no randomness: no re-render flicker)
const WIDTHS = ['w-3/4', 'w-2/3', 'w-5/6', 'w-1/2', 'w-4/5', 'w-3/5']

export function SkeletonList({ rows = 5, className = '' }) {
  return (
    <div className={`divide-y divide-slate-100 ${className}`}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center justify-between gap-4 px-5 py-3.5">
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className={`h-4 ${WIDTHS[i % WIDTHS.length]}`} />
            <Skeleton className="h-3 w-1/3" />
          </div>
          <Skeleton className="h-4 w-14 shrink-0" />
        </div>
      ))}
    </div>
  )
}

export function SkeletonTable({ rows = 6, cols = 5, className = '' }) {
  return (
    <div className={className}>
      <div className="flex gap-4 border-b border-slate-200 bg-slate-50 px-5 py-3">
        {Array.from({ length: cols }, (_, c) => (
          <Skeleton key={c} className="h-3 flex-1" />
        ))}
      </div>
      <div className="divide-y divide-slate-100">
        {Array.from({ length: rows }, (_, r) => (
          <div key={r} className="flex gap-4 px-5 py-3.5">
            {Array.from({ length: cols }, (_, c) => (
              <Skeleton key={c} className={`h-4 flex-1 ${c === 0 ? WIDTHS[r % WIDTHS.length] : ''}`} />
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

function Heading({ withAction = true }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="space-y-2">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
      {withAction && <Skeleton className="h-9 w-28" rounded="rounded-lg" />}
    </div>
  )
}

const Card = ({ children, className = '' }) => <div className={`card overflow-hidden ${className}`}>{children}</div>

/** A whole screen's worth of placeholders. `variant` picks the layout that matches the real page. */
export function PageSkeleton({ variant = 'list', label = 'Loading', className = '' }) {
  let body
  if (variant === 'dashboard') {
    body = (
      <>
        <Heading withAction={false} />
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <Card key={i} className="space-y-3 p-5">
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-8 w-16" />
            </Card>
          ))}
        </div>
        <div className="grid gap-6 lg:grid-cols-2">
          <Card><SkeletonList rows={5} /></Card>
          <Card><SkeletonList rows={5} /></Card>
        </div>
      </>
    )
  } else if (variant === 'detail') {
    body = (
      <>
        <Heading />
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <Card key={i} className="space-y-3 p-5">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="h-7 w-20" />
            </Card>
          ))}
        </div>
        <Card><SkeletonTable rows={6} cols={5} /></Card>
      </>
    )
  } else if (variant === 'form') {
    body = (
      <>
        <Heading withAction={false} />
        <Card className="space-y-5 p-5">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="space-y-2">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-10 w-full" rounded="rounded-lg" />
            </div>
          ))}
          <Skeleton className="h-10 w-full" rounded="rounded-lg" />
        </Card>
      </>
    )
  } else if (variant === 'table') {
    body = (
      <>
        <Heading />
        <Skeleton className="h-10 w-full max-w-md" rounded="rounded-lg" />
        <Card><SkeletonTable rows={8} cols={5} /></Card>
      </>
    )
  } else {
    body = (
      <>
        <Heading />
        <Skeleton className="h-10 w-full max-w-md" rounded="rounded-lg" />
        <Card><SkeletonList rows={8} /></Card>
      </>
    )
  }
  return (
    <SkeletonRegion label={label} className={`space-y-6 ${className}`}>
      {body}
    </SkeletonRegion>
  )
}

/** Where a spinner used to sit inside a card / table body while its rows load. */
export function RowsSkeleton({ rows = 5, label = 'Loading' }) {
  return (
    <SkeletonRegion label={label}>
      <SkeletonList rows={rows} />
    </SkeletonRegion>
  )
}

/** The whole app frame (menu + page) while the first sign-in check runs. */
export function AppShellSkeleton() {
  return (
    <SkeletonRegion label="Loading" className="flex min-h-screen bg-slate-50">
      <div className="hidden w-64 shrink-0 space-y-3 border-r border-slate-200 bg-white p-4 lg:block">
        <Skeleton className="mb-6 h-8 w-40" />
        {Array.from({ length: 8 }, (_, i) => (
          <Skeleton key={i} className="h-8 w-full" rounded="rounded-lg" />
        ))}
      </div>
      <div className="flex-1 p-4 lg:p-6">
        <PageSkeleton variant="dashboard" label="Loading" />
      </div>
    </SkeletonRegion>
  )
}
