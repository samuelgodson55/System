import DateInput from '../DateInput'
import { ENTRANCES, SPACES, fmtDay } from '../../utils/activationSheet'

/** The activation sheet as a form. Controlled: `sheet` in, `onChange(nextSheet)` out. Nothing here saves anything. */

const numOnly = (v) => (v === '' ? '' : String(Math.max(0, Math.trunc(Number(v) || 0))))

function Section({ title, hint, children }) {
  return (
    <section className="card" data-testid={`sheet-section-${title.toLowerCase().replace(/[^a-z]+/g, '-')}`}>
      <div className="card-header">
        <h2 className="card-title">{title}</h2>
        {hint && <p className="text-xs text-slate-500">{hint}</p>}
      </div>
      <div className="grid gap-4 p-5 sm:grid-cols-2">{children}</div>
    </section>
  )
}
function Field({ label, hint, wide, children }) {
  return (
    <label className={`block text-sm ${wide ? 'sm:col-span-2' : ''}`}>
      <span className="mb-1 block font-medium text-slate-700">{label}{hint && <span className="font-normal text-slate-400"> {hint}</span>}</span>
      {children}
    </label>
  )
}
function Tick({ checked, onChange, children, hint }) {
  return (
    <label className="flex cursor-pointer items-start gap-2 text-sm">
      <input type="checkbox" className="mt-0.5 h-4 w-4" checked={!!checked} onChange={(e) => onChange(e.target.checked)} />
      <span><span className="font-medium text-slate-700">{children}</span>{hint && <span className="block text-xs text-slate-500">{hint}</span>}</span>
    </label>
  )
}
function Chips({ options, value, onChange, label }) {
  const on = new Set(value)
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={label}>
      {options.map((o) => {
        const checked = on.has(o.key)
        return (
          <label
            key={o.key}
            className={`relative inline-flex cursor-pointer select-none items-center rounded-full px-3 py-1 text-sm ring-1 focus-within:ring-2 focus-within:ring-primary-500 ${
              checked ? 'bg-primary-600 text-white ring-primary-600' : 'bg-white text-slate-700 ring-slate-200 hover:bg-slate-50'
            }`}
          >
            <input type="checkbox" className="sr-only" checked={checked} onChange={() => onChange(options.filter((x) => (x.key === o.key ? !checked : on.has(x.key))).map((x) => x.key))} />
            {o.label}
          </label>
        )
      })}
    </div>
  )
}
const Time = ({ value, onChange, ...rest }) => <input type="time" className="input" value={value} onChange={(e) => onChange(e.target.value)} {...rest} />

export default function SheetForm({ sheet, onChange, events }) {
  const set = (patch) => onChange({ ...sheet, ...patch })
  const sub = (key, patch) => onChange({ ...sheet, [key]: { ...sheet[key], ...patch } })
  const spaceOptions = SPACES.map((s) => ({ key: s.key, label: s.label }))
  const entranceOptions = ENTRANCES.map((e) => ({ key: e, label: `Entrance ${e}` }))

  return (
    <div className="space-y-4">
      <Section title="Event" hint="Only what the forecast uses">
        <Field label="Event name" wide>
          <input className="input" value={sheet.title} maxLength={120} onChange={(e) => set({ title: e.target.value })} placeholder="e.g. Livespot dinner and after party" data-testid="sheet-title" />
        </Field>
        <Field label="Sheet reference" hint="(quoted in the email)"><input className="input" value={sheet.reference} maxLength={40} onChange={(e) => set({ reference: e.target.value })} placeholder="e.g. Q21" /></Field>
        <Field label="Linked event in the inventory" hint="(optional)">
          <select className="input" value={sheet.eventId} onChange={(e) => set({ eventId: e.target.value })}>
            <option value="">Not linked</option>
            {[...events].sort((a, b) => String(b.startDate || '').localeCompare(String(a.startDate || ''))).slice(0, 200).map((ev) => (
              <option key={ev.id} value={ev.id}>{ev.name}{ev.startDate ? ` (${fmtDay(String(ev.startDate).slice(0, 10))})` : ''}</option>
            ))}
          </select>
        </Field>
        <Field label="First day"><DateInput value={sheet.startDate} onChange={(e) => set({ startDate: e.target.value, mainDate: '', ...(sheet.endDate && e.target.value > sheet.endDate ? { endDate: e.target.value } : {}) })} /></Field>
        <Field label="Last day" hint="(same as first day for one day)"><DateInput value={sheet.endDate} min={sheet.startDate || undefined} onChange={(e) => set({ endDate: e.target.value, mainDate: '' })} /></Field>
        <Field label="Event starts" hint="(each day)"><Time value={sheet.startTime} onChange={(v) => set({ startTime: v })} /></Field>
        <Field label="Event ends" hint="(midnight is 12:00 AM)"><Time value={sheet.endTime} onChange={(v) => set({ endTime: v })} /></Field>
        <Field label="Expected guests per day" wide><input type="number" inputMode="numeric" min="0" className="input" value={sheet.guestsMax || sheet.guestsMin} onChange={(e) => set({ guestsMin: '', guestsMax: numOnly(e.target.value) })} data-testid="sheet-guests-max" /></Field>
      </Section>

      <Section title="Spaces and entrances">
        <div className="sm:col-span-2">
          <p className="mb-1.5 text-sm font-medium text-slate-700">Event spaces in use</p>
          <Chips options={spaceOptions} value={sheet.spaces} onChange={(v) => set({ spaces: v })} label="Event spaces in use" />
        </div>
        <Field label="Any other space" hint="(optional)" wide><input className="input" value={sheet.otherSpaces} maxLength={200} onChange={(e) => set({ otherSpaces: e.target.value })} /></Field>
        <div className="sm:col-span-2">
          <p className="mb-1.5 text-sm font-medium text-slate-700">Entrances in use</p>
          <Chips options={entranceOptions} value={sheet.entrances} onChange={(v) => set({ entrances: v })} label="Entrances in use" />
        </div>
        <Tick checked={sheet.carPark.needed} onChange={(v) => sub('carPark', { needed: v })}>Car park needed</Tick>
        <Tick checked={sheet.carPark.multilevel} onChange={(v) => sub('carPark', { multilevel: v })}>Multi-level car park</Tick>
      </Section>

      <Section title="Set-up and tear-down">
        <Field label="Set-up first day"><DateInput value={sheet.setupDate} onChange={(e) => set({ setupDate: e.target.value })} /></Field>
        <Field label="Set-up last day" hint="(blank if one day)"><DateInput value={sheet.setupEndDate} min={sheet.setupDate || undefined} onChange={(e) => set({ setupEndDate: e.target.value })} /></Field>
        <Field label="Set-up starts" hint="(each day)"><Time value={sheet.setupStart} onChange={(v) => set({ setupStart: v })} /></Field>
        <Field label="Set-up ends"><Time value={sheet.setupEnd} onChange={(v) => set({ setupEnd: v })} /></Field>
        <div className="sm:col-span-2"><Tick checked={sheet.overnightSetup} onChange={(v) => set({ overnightSetup: v })} hint="Two shifts a day, and the last one ends the next morning">Set-up runs day and night</Tick></div>
        <Field label="Tear-down date" hint="(blank if straight after)"><DateInput value={sheet.tearDown.date} onChange={(e) => sub('tearDown', { date: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Starts"><Time value={sheet.tearDown.time} onChange={(v) => sub('tearDown', { time: v })} /></Field>
          <Field label="Ends"><Time value={sheet.tearDown.endTime || ''} onChange={(v) => sub('tearDown', { endTime: v })} /></Field>
        </div>
        <div className="sm:col-span-2"><Tick checked={sheet.tearDown.immediate} onChange={(v) => sub('tearDown', { immediate: v })} hint="Leave the date and start time blank and they are worked out from when the event ends">Tear-down immediately after the event</Tick></div>
      </Section>
    </div>
  )
}
