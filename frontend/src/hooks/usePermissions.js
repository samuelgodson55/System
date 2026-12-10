import { useMemo } from 'react'
import { useAuth } from '../context/AuthContext'
import { isAdmin, isManagerOrAdmin, canOperateStock, canSwitchSites } from '../utils/permissions'

/**
 * What the signed-in person may do, as plain booleans:
 *   isAdmin            users, sites, settings, backups, editing / deleting records
 *   canManage          admin or manager: approve stock counts, hold / release issuing
 *   canOperateStock    admin or staff: issue / receive / return, add items, events and faults, count stock
 *   canSwitchSites     admin or manager: not tied to one site
 */
export function usePermissions() {
  const { user } = useAuth()
  const role = user?.role
  return useMemo(
    () => ({
      role,
      isAdmin: isAdmin(role),
      canManage: isManagerOrAdmin(role),
      canOperateStock: canOperateStock(role),
      canSwitchSites: canSwitchSites(role),
    }),
    [role]
  )
}
