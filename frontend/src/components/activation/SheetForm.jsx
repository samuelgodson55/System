import { Plus, Trash2 } from 'lucide-react'
import DateInput from '../DateInput'
import { ENTRANCES, SECURITY_TEAMS, SPACES, fmtDay } from '../../utils/activationSheet'
import { addDays } from '../../utils/eventPlanner'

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
  const multiDay = sheet.startDate && sheet.endDate && sheet.endDate > sheet.startDate
  const days = []
  if (multiDay) for (let d = sheet.startDate, n = 0; d <= sheet.endDate && n < 15; d = addDays(d, 1), n += 1) days.push(d)

  const addWindow = () => onChange({ ...sheet, power: [...sheet.power, { date: sheet.mainDate || sheet.startDate || '', spaces: [], on: '', off: '' }] })
  const setWindow = (i, patch) => onChange({ ...sheet, power: sheet.power.map((p, j) => (j === i ? { ...p, ...patch } : p)) })
  const dropWindow = (i) => onChange({ ...sheet, power: sheet.power.filter((_, j) => j !== i) })
  const spaceOptions = SPACES.map((s) => ({ key: s.key, label: s.label }))
  const teamOptions = SECURITY_TEAMS.map((t) => ({ key: t.key, label: t.label }))
  const entranceOptions = ENTRANCES.map((e) => ({ key: e, label: `Entrance ${e}` }))
  const seats = (Number(sheet.tables.round) || 0) * (Number(sheet.tables.seatsPerRound) || 10)

  return (
    <div className="space-y-4">
      <Section title="Event" hint="As written on the activation sheet">
        <Field label="Event name" wide>
          <input className="input" value={sheet.title} maxLength={120} onChange={(e) => set({ title: e.target.value })} placeholder="e.g. Livespot dinner and after party" data-testid="sheet-title" />
        </Field>
        <Field label="Sheet reference" hint="(optional)"><input className="input" value={sheet.reference} maxLength={40} onChange={(e) => set({ reference: e.target.value })} placeholder="e.g. Q21" /></Field>
        <Field label="Type of event"><input className="input" value={sheet.eventType} maxLength={80} onChange={(e) => set({ eventType: e.target.value })} placeholder="e.g. Dinner and after party" /></Field>
        <Field label="Linked event in the inventory" hint="(optional)" wide>
          <select className="input" value={sheet.eventId} onChange={(e) => set({ eventId: e.target.value })}>
            <option value="">Not linked</option>
            {[...events].sort((a, b) => String(b.startDate || '').localeCompare(String(a.startDate || ''))).slice(0, 200).map((ev) => (
              <option key={ev.id} value={ev.id}>{ev.name}{ev.startDate ? ` (${fmtDay(String(ev.startDate).slice(0, 10))})` : ''}</option>
            ))}
          </select>
        </Field>
        <Field label="First day"><DateInput value={sheet.startDate} onChange={(e) => set({ startDate: e.target.value, ...(sheet.endDate && e.target.value > sheet.endDate ? { endDate: e.target.value } : {}) })} /></Field>
        <Field label="Last day" hint="(same as first day for one day)"><DateInput value={sheet.endDate} min={sheet.startDate || undefined} onChange={(e) => set({ endDate: e.target.value })} /></Field>
        {multiDay && (
          <Field label="Which day is the main event?" hint="(the times below apply to it)" wide>
            <select className="input" value={sheet.mainDate} onChange={(e) => set({ mainDate: e.target.value })} data-testid="sheet-main-day">
              <option value="">Choose the day…</option>
              {days.map((d) => <option key={d} value={d}>{fmtDay(d)}</option>)}
            </select>
          </Field>
        )}
        <Field label="Event starts"><Time value={sheet.startTime} onChange={(v) => set({ startTime: v })} /></Field>
        <Field label="Event ends" hint="(midnight is 12:00 AM / 00:00, noon is 12:00 PM)"><Time value={sheet.endTime} onChange={(v) => set({ endTime: v })} /></Field>
        <Field label="Expected guests: lowest"><input type="number" inputMode="numeric" min="0" className="input" value={sheet.guestsMin} onChange={(e) => set({ guestsMin: numOnly(e.target.value) })} /></Field>
        <Field label="Expected guests: highest"><input type="number" inputMode="numeric" min="0" className="input" value={sheet.guestsMax} onChange={(e) => set({ guestsMax: numOnly(e.target.value) })} data-testid="sheet-guests-max" /></Field>
        <Field label="Cars expected"><input type="number" inputMode="numeric" min="0" className="input" value={sheet.cars} onChange={(e) => set({ cars: numOnly(e.target.value) })} /></Field>
        <div className="space-y-2 self-end pb-1">
          <Tick checked={sheet.carPark.needed} onChange={(v) => sub('carPark', { needed: v })}>Car park needed</Tick>
          <Tick checked={sheet.carPark.multilevel} onChange={(v) => sub('carPark', { multilevel: v })}>Multi-level car park</Tick>
          <Tick checked={sheet.carPark.generator} onChange={(v) => sub('carPark', { generator: v })}>Car park needs a generator</Tick>
        </div>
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
      </Section>

      <Section title="Call times and power" hint="General times apply to every space in use; add a window where a space or day differs">
        <Field label="Facility staff call time"><Time value={sheet.staffCall} onChange={(v) => set({ staffCall: v })} /></Field>
        <div className="hidden sm:block" />
        <Field label="Power on"><Time value={sheet.powerOn} onChange={(v) => set({ powerOn: v })} /></Field>
        <Field label="Power off" hint="(midnight is 12:00 AM / 00:00)"><Time value={sheet.powerOff} onChange={(v) => set({ powerOff: v })} /></Field>
        <div className="space-y-2 sm:col-span-2" data-testid="sheet-power-windows">
          <p className="text-sm font-medium text-slate-700">Power windows by day and space <span className="font-normal text-slate-400">(e.g. “10th: Exhibition 1, 11:00 to 19:00”)</span></p>
          {sheet.power.map((p, i) => (
            <div key={i} className="rounded-lg border border-slate-200 p-3">
              <div className="grid gap-3 sm:grid-cols-[1fr_8rem_8rem_auto] sm:items-end">
                <Field label="Date"><DateInput value={p.date} onChange={(e) => setWindow(i, { date: e.target.value })} /></Field>
                <Field label="On"><Time value={p.on} onChange={(v) => setWindow(i, { on: v })} aria-label={`Window ${i + 1} on`} /></Field>
                <Field label="Off"><Time value={p.off} onChange={(v) => setWindow(i, { off: v })} aria-label={`Window ${i + 1} off`} /></Field>
                <button type="button" className="btn-ghost btn-sm" onClick={() => dropWindow(i)} aria-label={`Remove power window ${i + 1}`}><Trash2 className="h-4 w-4" /></button>
              </div>
              <div className="mt-2"><Chips options={spaceOptions} value={p.spaces} onChange={(v) => setWindow(i, { spaces: v })} label={`Spaces for power window ${i + 1}`} /></div>
            </div>
          ))}
          <button type="button" className="btn-secondary btn-sm" onClick={addWindow}><Plus className="h-4 w-4" /> Add a power window</button>
        </div>
      </Section>

      <Section title="Set-up and tear-down">
        <Field label="Set-up date"><DateInput value={sheet.setupDate} onChange={(e) => set({ setupDate: e.target.value })} /></Field>
        <div className="self-end pb-2"><Tick checked={sheet.overnightSetup} onChange={(v) => set({ overnightSetup: v })} hint="Crew work through the night; it ends the next morning">Overnight set-up</Tick></div>
        <Field label="Set-up starts" hint="(optional)"><Time value={sheet.setupStart} onChange={(v) => set({ setupStart: v })} /></Field>
        <Field label="Set-up ends" hint="(optional)"><Time value={sheet.setupEnd} onChange={(v) => set({ setupEnd: v })} /></Field>
        <Field label="Tear-down date" hint="(blank if straight after the event)"><DateInput value={sheet.tearDown.date} onChange={(e) => sub('tearDown', { date: e.target.value })} /></Field>
        <Field label="Tear-down time"><Time value={sheet.tearDown.time} onChange={(v) => sub('tearDown', { time: v })} /></Field>
        <div className="sm:col-span-2"><Tick checked={sheet.tearDown.immediate} onChange={(v) => sub('tearDown', { immediate: v })} hint="Leave the date and time blank and it is worked out from when the event ends">Tear-down immediately after the event</Tick></div>
      </Section>

      <Section title="Security">
        <Field label="Security call time"><Time value={sheet.security.call} onChange={(v) => sub('security', { call: v })} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Briefing date"><DateInput value={sheet.security.briefingDate} onChange={(e) => sub('security', { briefingDate: e.target.value })} /></Field>
          <Field label="Briefing time"><Time value={sheet.security.briefingTime} onChange={(v) => sub('security', { briefingTime: v })} /></Field>
        </div>
        <div className="sm:col-span-2">
          <p className="mb-1.5 text-sm font-medium text-slate-700">Security teams</p>
          <Chips options={teamOptions} value={sheet.security.teams} onChange={(v) => sub('security', { teams: v })} label="Security teams" />
        </div>
        <Field label="Any other team" hint="(optional)"><input className="input" value={sheet.security.other} maxLength={120} onChange={(e) => sub('security', { other: e.target.value })} /></Field>
        <div className="space-y-2 self-end pb-1">
          <Tick checked={sheet.security.layoutRequired} onChange={(v) => sub('security', { layoutRequired: v })}>Layout and postings diagram required</Tick>
          <Tick checked={sheet.security.layoutSent} onChange={(v) => sub('security', { layoutSent: v })}>Diagram has been sent</Tick>
        </div>
      </Section>

      <Section title="Technical services, tables and chairs">
        <Field label="Lights and sound by">
          <select className="input" value={sheet.technical.provider} onChange={(e) => sub('technical', { provider: e.target.value })}>
            <option value="">Not stated</option>
            <option value="zmirage">Zmirage</option>
            <option value="third-party">A third party</option>
          </select>
        </Field>
        <Field label="Third-party company or contact" hint="(if a third party)"><input className="input" value={sheet.technical.vendor} maxLength={120} onChange={(e) => sub('technical', { vendor: e.target.value })} /></Field>
        <Field label="Round tables"><input type="number" inputMode="numeric" min="0" className="input" value={sheet.tables.round} onChange={(e) => sub('tables', { round: numOnly(e.target.value) })} /></Field>
        <Field label="Seats per round table"><input type="number" inputMode="numeric" min="1" className="input" value={sheet.tables.seatsPerRound} onChange={(e) => sub('tables', { seatsPerRound: numOnly(e.target.value) })} /></Field>
        <Field label="Rectangular tables"><input type="number" inputMode="numeric" min="0" className="input" value={sheet.tables.rect} onChange={(e) => sub('tables', { rect: numOnly(e.target.value) })} /></Field>
        <p className="self-end pb-2 text-xs text-slate-500">{seats > 0 ? `Round tables seat about ${seats.toLocaleString('en')}.` : ''}</p>
        <Field label="Chairs from">
          <select className="input" value={sheet.chairs.source} onChange={(e) => sub('chairs', { source: e.target.value })}>
            <option value="">Not stated</option>
            <option value="ours">Ours</option>
            <option value="third-party">A third party</option>
          </select>
        </Field>
        <Field label="Number of chairs"><input type="number" inputMode="numeric" min="0" className="input" value={sheet.chairs.qty} onChange={(e) => sub('chairs', { qty: numOnly(e.target.value) })} /></Field>
      </Section>

      <Section title="Contact, sign-off and notes">
        <Field label="Customer service contact"><input className="input" value={sheet.contactName} maxLength={80} onChange={(e) => set({ contactName: e.target.value })} placeholder="e.g. Ife / Somto" /></Field>
        <Field label="Contact phone"><input className="input" inputMode="tel" value={sheet.contactPhone} maxLength={40} onChange={(e) => set({ contactPhone: e.target.value })} /></Field>
        <Field label="Authorised by"><input className="input" value={sheet.authorisedBy} maxLength={80} onChange={(e) => set({ authorisedBy: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Authorised on"><DateInput value={sheet.authorisedDate} onChange={(e) => set({ authorisedDate: e.target.value })} /></Field>
          <Field label="At"><Time value={sheet.authorisedTime} onChange={(v) => set({ authorisedTime: v })} /></Field>
        </div>
        <Field label="Notes" hint="(anything else the team should know)" wide>
          <textarea className="input min-h-[5rem]" value={sheet.notes} maxLength={1500} onChange={(e) => set({ notes: e.target.value })} />
        </Field>
      </Section>
    </div>
  )
}
