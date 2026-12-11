import { MapPin, Pencil, Wand2 } from 'lucide-react'

/**
 * "Locations in use": tick the spaces an event will use. Which duty posts (and so how many cleaners) those need
 * comes from the site's cleaning plan. Optional: the planner works the same without ticking anything.
 */
export default function EventLocations({ plan, selected, onChange, venueText, onSuggest, suggesting, note, canEdit, onEdit }) {
  const on = new Set(selected)
  const toggle = (id) => onChange(plan.locations.filter((l) => (l.id === id ? !on.has(id) : on.has(l.id))).map((l) => l.id))
  return (
    <fieldset className="sm:col-span-2" data-testid="planner-locations">
      <legend className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-medium text-slate-700">
        <span className="inline-flex items-center gap-1.5"><MapPin className="h-4 w-4 text-primary-600" /> Locations in use <span className="font-normal text-slate-400">(optional)</span></span>
        <span className="flex flex-wrap items-center gap-x-3 text-xs font-normal">
          <button type="button" className="text-primary-600 hover:underline" onClick={() => onChange(plan.locations.map((l) => l.id))}>Select all</button>
          <button type="button" className="text-primary-600 hover:underline disabled:text-slate-400 disabled:no-underline" disabled={!selected.length} onClick={() => onChange([])}>Clear</button>
          {venueText.trim() && (
            <button type="button" className="inline-flex items-center gap-1 text-primary-600 hover:underline disabled:text-slate-400" disabled={suggesting} onClick={onSuggest}>
              <Wand2 className="h-3 w-3" /> {suggesting ? 'Looking…' : 'Tick from the venue text'}
            </button>
          )}
          {canEdit && (
            <button type="button" className="inline-flex items-center gap-1 text-slate-500 hover:text-primary-600 hover:underline" onClick={onEdit}>
              <Pencil className="h-3 w-3" /> Edit event locations
            </button>
          )}
        </span>
      </legend>
      <p className="mb-2 text-xs text-slate-500">
        Tick the spaces this event will use and the planner works out the cleaning team from the site’s cleaning plan. Entrances, restrooms and lifts follow the places you tick, so tick the entrances the event uses too.
      </p>
      <div className="flex flex-wrap gap-1.5">
        {plan.locations.map((l) => {
          const checked = on.has(l.id)
          return (
            <label
              key={l.id}
              title={l.note || undefined}
              className={`relative inline-flex cursor-pointer select-none items-center rounded-full px-3 py-1 text-sm ring-1 focus-within:ring-2 focus-within:ring-primary-500 ${
                checked ? 'bg-primary-600 text-white ring-primary-600' : 'bg-white text-slate-700 ring-slate-200 hover:bg-slate-50'
              }`}
            >
              <input type="checkbox" className="sr-only" checked={checked} onChange={() => toggle(l.id)} />
              {l.name}
            </label>
          )
        })}
      </div>
      {note && <p className="mt-2 text-xs text-amber-700" role="status">{note}</p>}
    </fieldset>
  )
}
