import { useCallback } from 'react'
import ExportButton from '../ExportButton'

/** The descriptions shown in the Export dialog: what each file type holds for this report. */
const HINTS = {
  xlsx: 'Workbook: printable deployment, roster to type names into, gaps and notes',
  csv: 'Roster: one row per person per shift, names left blank',
  pdf: 'Printable sheet with lines to write names on',
}

/**
 * "Download sheet" for the cleaning deployment: who is stationed where, per shift, with room for names.
 * Shows nothing until there is something to hand out. The file is built in the browser from what is on screen
 * (see utils/deploymentExport.js); nothing is saved or sent. The writers are loaded only when a file is requested, so the
 * planner itself does not get any heavier.
 */
export default function DeploymentExport({ calc, plan, event, disabled = false }) {
  const ready = !!calc?.zones?.some((z) => z.active)
  const onExport = useCallback(async (fmt) => {
    try {
      const { exportDeployment } = await import('../../utils/deploymentExport')
      return await exportDeployment(fmt, { calc, plan, event })
    } catch (e) {
      console.error('Could not load the export code', e)
      return 'The export could not be loaded. Check your connection and try again.'
    }
  }, [calc, plan, event])
  if (!ready) return null
  return (
    <ExportButton
      small
      label="Download sheet"
      title="Download the cleaning deployment"
      hints={HINTS}
      disabled={disabled}
      onExport={onExport}
    />
  )
}
