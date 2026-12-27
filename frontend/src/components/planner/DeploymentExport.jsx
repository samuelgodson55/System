import { useCallback, useState } from 'react'
import ExportButton from '../ExportButton'
import { MAX_EVENT_DAYS, eventDates, prettyDate } from '../../utils/deploymentSheet'

/** The descriptions shown in the Export dialog: what each file type holds for this report. */
const HINTS = {
  xlsx: 'Workbook: printable deployment, roster to type names into, gaps and notes',
  csv: 'Roster: one row per person per shift, names left blank',
  pdf: 'Printable sheet with lines to write names on',
}

const COUNT_HINTS = {
  xlsx: 'Workbook: headcounts per duty post and shift, gaps and notes',
  csv: 'Headcounts per duty post and shift',
  pdf: 'Printable manpower breakdown, without name columns',
}
const NAMES_KEY = 'ifs.deploymentNames' // remembered on this device
const readNames = () => {
  try { return localStorage.getItem(NAMES_KEY) !== 'off' } catch { return true }
}

/**
 * "Download sheet" for the cleaning deployment: who is stationed where, per shift, with room for names.
 * Shows nothing until there is something to hand out. The file is built in the browser from what is on screen
 * (see utils/deploymentExport.js); nothing is saved or sent. The writers are loaded only when a file is requested, so the
 * planner itself does not get any heavier.
 */
export default function DeploymentExport({ calc, plan, event, disabled = false }) {
  const ready = !!calc?.zones?.some((z) => z.active)
  const days = eventDates(event?.date, event?.endDate)
  const [picked, setPicked] = useState('') // '' = every day
  const day = days.includes(picked) ? picked : '' // the event's dates may have changed since
  const [includeNames, setIncludeNames] = useState(readNames)
  const toggleNames = (on) => {
    setIncludeNames(on)
    try { localStorage.setItem(NAMES_KEY, on ? 'on' : 'off') } catch { /* not important */ }
  }
  const onExport = useCallback(async (fmt) => {
    try {
      const { exportDeployment } = await import('../../utils/deploymentExport')
      const dates = eventDates(event?.date, event?.endDate)
      return await exportDeployment(fmt, { calc, plan, event, dates: day ? [day] : dates, includeNames })
    } catch (e) {
      console.error('Could not load the export code', e)
      return 'The export could not be loaded. Check your connection and try again.'
    }
  }, [calc, plan, event, day, includeNames])
  if (!ready) return null
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {days.length > 1 && (
        <select className="input w-auto py-1 text-xs" aria-label="Days to download" value={day} onChange={(e) => setPicked(e.target.value)}>
          <option value="">{days.length === MAX_EVENT_DAYS ? `First ${days.length} days (the most per file)` : `All ${days.length} days`}</option>
          {days.map((d, i) => <option key={d} value={d}>Day {i + 1}: {prettyDate(d)}</option>)}
        </select>
      )}
      <ExportButton
        small
        label="Download sheet"
        title="Download the cleaning deployment"
        hints={includeNames ? HINTS : COUNT_HINTS}
        extra={(
          <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={includeNames} onChange={(e) => toggleNames(e.target.checked)} />
            Include name columns (to write or type names)
          </label>
        )}
        disabled={disabled}
        onExport={onExport}
      />
    </span>
  )
}
