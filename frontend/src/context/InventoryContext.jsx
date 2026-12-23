import { createContext, useContext, useState, useCallback, useEffect, useMemo, useRef } from 'react'
import { api, setUnitsEpoch } from '../utils/api'
import { UNITS_CHANGED_EVENT } from '../utils/unitsEpoch'
import { useAuth } from './AuthContext'
import { useSite } from './SiteContext'
import { moveStock, insertAt, patchRecord, unpatchRecord, pick, changedKeys } from '../utils/optimistic'

const InventoryContext = createContext(null)

const ITEM_PAGE = 500

/** Load every item, page by page, so nothing is silently cut off at the page size. */
async function fetchAllItems() {
  const first = await api.getItems({ limit: ITEM_PAGE, page: 1 })
  if (Array.isArray(first)) return first
  const all = [...(first.items || [])]
  const pages = Math.ceil((first.total || 0) / ITEM_PAGE)
  if (pages > 1) {
    const rest = await Promise.all(
      Array.from({ length: pages - 1 }, (_, k) => api.getItems({ limit: ITEM_PAGE, page: k + 2 }))
    )
    for (const r of rest) all.push(...(r.items || []))
  }
  return all
}

export function InventoryProvider({ children }) {
  const { user } = useAuth()
  // the account id, not the user object: the background /auth/me re-read replaces the object with an equal one,
  // which used to trigger a second full load of items, units, events and categories on every page load
  const userId = user?.id || ''
  const { ready: siteReady, siteKey } = useSite()
  const [items, setItems] = useState([])
  const [units, setUnits] = useState([])
  const [events, setEvents] = useState([])
  const [serverCategories, setServerCategories] = useState([])
  const [categoryRecords, setCategoryRecords] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  // a slow answer for the site just left must never overwrite the one now shown
  const loadId = useRef(0)

  // Always-current copies for the optimistic helpers (they must read the latest lists, not a stale closure)
  const itemsRef = useRef(items)
  const unitsRef = useRef(units)
  const eventsRef = useRef(events)
  itemsRef.current = items
  unitsRef.current = units
  eventsRef.current = events
  const siteKeyRef = useRef(siteKey)
  siteKeyRef.current = siteKey

  // Saves running in the background. Drives the "Saving…" pill and the leave-page warning.
  const [pendingWrites, setPendingWrites] = useState(0)
  const pendingRef = useRef(0)
  // Items whose predicted figures should be replaced by the server's. Re-read only once NOTHING else is
  // in flight, so an early answer cannot overwrite the prediction of a save that is still running.
  const dirtyRef = useRef(new Set())
  const flushRef = useRef(() => {})
  const track = useCallback(async (fn) => {
    pendingRef.current += 1
    setPendingWrites(pendingRef.current)
    try {
      return await fn()
    } finally {
      pendingRef.current -= 1
      setPendingWrites(pendingRef.current)
      if (pendingRef.current === 0) flushRef.current() // the last save finished: sync what was predicted
    }
  }, [])
  useEffect(() => {
    if (!pendingWrites) return undefined
    // closing the tab while a change is still being sent would lose it: ask first
    const warn = (e) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [pendingWrites])

  const refresh = useCallback(async () => {
    if (!userId) {
      setUnitsEpoch(null)
      setItems([])
      setUnits([])
      setEvents([])
      setServerCategories([])
      setCategoryRecords([])
      setLoading(false)
      return
    }
    // wait until the working site is known (an admin's saved choice), so the wrong site never flashes
    if (!siteReady) {
      setLoading(true)
      return
    }
    const mine = ++loadId.current
    setLoading(true)
    setError(null)
    try {
      // The units version is read BEFORE the data: if an item is converted in between, this screen holds an older version than its
      // data, which can only cause one extra "reload" prompt, never a change written in the wrong unit. An older server (no
      // such answer) simply leaves the check off.
      const epoch = await api.getUnitsEpoch().then((r) => r?.epoch ?? null).catch(() => null)
      if (mine !== loadId.current) return
      const [itemsRes, unitsRes, eventsRes, catsRes] = await Promise.all([
        fetchAllItems(),
        api.getUnits(),
        api.getEvents(),
        api.getCategoryList().catch(() => []),
      ])
      if (mine !== loadId.current) return
      setUnitsEpoch(epoch)
      setItems(itemsRes)
      setCategoryRecords(catsRes)
      setServerCategories(catsRes.map((c) => c.name))
      setUnits(unitsRes)
      setEvents(eventsRes)
    } catch (e) {
      if (mine !== loadId.current) return
      console.error(e)
      setError(e.message)
    } finally {
      if (mine === loadId.current) setLoading(false)
    }
    // siteKey: switching site reloads everything for the new site
  }, [userId, siteReady, siteKey])

  // Switching site: drop the previous site's stock and events straight away rather than showing them while loading
  useEffect(() => {
    setItems([])
    setEvents([])
  }, [siteKey])

  useEffect(() => {
    refresh()
  }, [refresh])

  // A change was refused because an administrator converted an item to another unit after this screen was loaded:
  // reload everything (and with it the new units version). Several refused saves at once cause a single reload.
  useEffect(() => {
    if (!userId) return undefined
    let timer
    const onUnitsChanged = () => {
      clearTimeout(timer)
      timer = setTimeout(() => refresh(), 250)
    }
    window.addEventListener(UNITS_CHANGED_EVENT, onUnitsChanged)
    return () => {
      clearTimeout(timer)
      window.removeEventListener(UNITS_CHANGED_EVENT, onUnitsChanged)
    }
  }, [userId, refresh])

  // Every category in use (from the server's full list plus anything just created/edited)
  const categories = useMemo(() => {
    const seen = new Map()
    for (const c of [...serverCategories, ...items.map((i) => i.category)]) {
      const t = (c || '').trim()
      if (t && !seen.has(t.toLowerCase())) seen.set(t.toLowerCase(), t)
    }
    return [...seen.values()].sort((a, b) => a.localeCompare(b))
  }, [serverCategories, items])

  // Re-read categories and items after a category was renamed / merged / removed, without the
  // full-page loading state (a rename changes the category text on many items at once).
  const refreshCategories = useCallback(async () => {
    const [all, cats] = await Promise.all([fetchAllItems(), api.getCategoryList()])
    setItems(all)
    setCategoryRecords(cats)
    setServerCategories(cats.map((c) => c.name))
  }, [])

  // Units
  const addUnit = useCallback(async (unit) => {
    const created = await api.createUnit(unit)
    setUnits((prev) => [...prev, created])
    return created
  }, [])

  // Edit: the new values show at once; the server's answer replaces them, a refusal puts the old ones back.
  const updateUnit = useCallback(
    async (id, updates) => {
      const site = siteKeyRef.current
      const current = unitsRef.current.find((u) => u.id === id)
      const keys = current ? changedKeys(current, updates) : []
      const before = current ? pick(current, keys) : {}
      const applied = pick(updates, keys)
      if (keys.length) setUnits((prev) => patchRecord(prev, id, applied))
      try {
        const updated = await track(() => api.updateUnit(id, updates))
        if (site === siteKeyRef.current) setUnits((prev) => prev.map((u) => (u.id === id ? updated : u)))
        return updated
      } catch (e) {
        if (keys.length && site === siteKeyRef.current) setUnits((prev) => unpatchRecord(prev, id, before, applied))
        throw e
      }
    },
    [track]
  )

  // Delete: gone at once (and dropped from the items that offered it); restored if the server refuses.
  const deleteUnit = useCallback(
    async (id) => {
      const site = siteKeyRef.current
      const index = unitsRef.current.findIndex((u) => u.id === id)
      const removed = unitsRef.current[index]
      const affected = new Map(
        itemsRef.current.filter((i) => (i.unitIds || []).includes(id)).map((i) => [i.id, i.unitIds])
      )
      if (removed) {
        setUnits((prev) => prev.filter((u) => u.id !== id))
        setItems((prev) => prev.map((i) => (affected.has(i.id) ? { ...i, unitIds: i.unitIds.filter((u) => u !== id) } : i)))
      }
      try {
        await track(() => api.deleteUnit(id))
        // (the server drops the unit from every item that offered it - already shown above)
        if (!removed && site === siteKeyRef.current) setUnits((prev) => prev.filter((u) => u.id !== id))
      } catch (e) {
        if (removed && site === siteKeyRef.current) {
          setUnits((prev) => (prev.some((u) => u.id === id) ? prev : insertAt(prev, removed, index)))
          setItems((prev) => prev.map((i) => (affected.has(i.id) ? { ...i, unitIds: affected.get(i.id) } : i)))
        }
        throw e
      }
    },
    [track]
  )

  // Events
  const addEvent = useCallback(async (event) => {
    const created = await api.createEvent(event)
    setEvents((prev) => [...prev, created])
    return created
  }, [])

  // Re-read just the events (one small request), e.g. after the Event Planner records set-up / tear-down times, so the
  // issue forms' Period suggestion sees them without a page reload. Quietly ignored if it fails or the site changed.
  const refreshEvents = useCallback(async () => {
    const site = siteKeyRef.current
    try {
      const fresh = await api.getEvents()
      if (site === siteKeyRef.current) setEvents(fresh)
    } catch (e) {
      console.error(e)
    }
  }, [])

  const updateEvent = useCallback(
    async (id, updates) => {
      const site = siteKeyRef.current
      const current = eventsRef.current.find((e) => e.id === id)
      const keys = current ? changedKeys(current, updates) : []
      const before = current ? pick(current, keys) : {}
      const applied = pick(updates, keys)
      if (keys.length) setEvents((prev) => patchRecord(prev, id, applied))
      try {
        const updated = await track(() => api.updateEvent(id, updates))
        if (site === siteKeyRef.current) setEvents((prev) => prev.map((e) => (e.id === id ? updated : e)))
        return updated
      } catch (e) {
        if (keys.length && site === siteKeyRef.current) setEvents((prev) => unpatchRecord(prev, id, before, applied))
        throw e
      }
    },
    [track]
  )

  const deleteEvent = useCallback(
    async (id) => {
      const site = siteKeyRef.current
      const index = eventsRef.current.findIndex((e) => e.id === id)
      const removed = eventsRef.current[index]
      if (removed) setEvents((prev) => prev.filter((e) => e.id !== id))
      try {
        await track(() => api.deleteEvent(id))
        if (!removed && site === siteKeyRef.current) setEvents((prev) => prev.filter((e) => e.id !== id))
      } catch (e) {
        if (removed && site === siteKeyRef.current) {
          setEvents((prev) => (prev.some((x) => x.id === id) ? prev : insertAt(prev, removed, index)))
        }
        throw e
      }
    },
    [track]
  )

  // Items
  const addItem = useCallback(async (item) => {
    const created = await api.createItem(item)
    setItems((prev) => [...prev, created])
    return created
  }, [])

  const updateItem = useCallback(async (id, updates) => {
    const updated = await api.updateItem(id, updates)
    setItems((prev) => prev.map((i) => (i.id === id ? updated : i)))
    return updated
  }, [])

  // Issue hold: only the hold fields come back changed, so the item is replaced with the server's fresh copy.
  const setItemIssueHold = useCallback(async (id, mode, reason) => {
    const updated = await api.setItemIssueHold(id, mode, reason)
    setItems((prev) => prev.map((i) => (i.id === id ? updated : i)))
    return updated
  }, [])

  // A category hold changes what every item in it inherits, so items are re-read along with the category list.
  const setCategoryIssueHold = useCallback(async (id, held, reason) => {
    const out = await api.setCategoryIssueHold(id, held, reason)
    const [all, cats] = await Promise.all([fetchAllItems(), api.getCategoryList()])
    setItems(all)
    setCategoryRecords(cats)
    setServerCategories(cats.map((c) => c.name))
    return out
  }, [])

  // List screens remove the row at once and bring it back if the server refuses (e.g. still issued out).
  // A screen that is showing this very item passes { optimistic: false } so it does not flash "not found"
  // while it waits for the answer.
  const deleteItem = useCallback(
    async (id, { optimistic = true } = {}) => {
      const site = siteKeyRef.current
      const index = itemsRef.current.findIndex((i) => i.id === id)
      const removed = itemsRef.current[index]
      const early = optimistic && !!removed
      if (early) setItems((prev) => prev.filter((i) => i.id !== id))
      try {
        await track(() => api.deleteItem(id))
        if (!early && site === siteKeyRef.current) setItems((prev) => prev.filter((i) => i.id !== id))
      } catch (e) {
        if (early && site === siteKeyRef.current) {
          setItems((prev) => (prev.some((i) => i.id === id) ? prev : insertAt(prev, removed, index)))
        }
        throw e
      }
    },
    [track]
  )

  // Re-read a single item (stock, outstanding, kit pieces) instead of the whole list
  const refreshItem = useCallback(async (id) => {
    const site = siteKeyRef.current
    const fresh = await api.getItem(id)
    if (site !== siteKeyRef.current) return fresh // the person switched site meanwhile: not this site's item
    setItems((prev) => (prev.some((i) => i.id === id) ? prev.map((i) => (i.id === id ? fresh : i)) : [...prev, fresh]))
    return fresh
  }, [])

  flushRef.current = () => {
    if (pendingRef.current > 0 || !dirtyRef.current.size) return
    const ids = [...dirtyRef.current]
    dirtyRef.current.clear()
    for (const id of ids) refreshItem(id).catch((e) => console.error('Could not re-read item after saving', e))
  }

  // Transactions are not kept in memory (the ledger can grow without limit): pages that
  // show history ask the server for just the rows they need.
  //
  // The new stock figure shows the moment the line is sent (plain items only: a kit's counts depend on
  // its pieces, so those wait for the server). When the server confirms, the call returns straight away
  // and the item is re-read in the background, so the screen no longer waits for a second round trip.
  // A refusal takes the predicted change back out. A request that never got an answer (network / time-out)
  // may or may not have been saved: the prediction is removed and the item re-read to show the real figure.
  const addTransaction = useCallback(
    async (txn) => {
      const site = siteKeyRef.current
      const item = itemsRef.current.find((i) => i.id === txn.itemId)
      const qty = Number(txn.quantity)
      const predict =
        !!item && item.itemType !== 'kit' && ['receive', 'issue', 'return'].includes(txn.type) && Number.isFinite(qty) && qty > 0
      if (predict) setItems((prev) => prev.map((i) => (i.id === txn.itemId ? moveStock(i, txn.type, qty) : i)))
      // The rollback and the "re-read this item" mark both happen BEFORE this save counts as finished: the
      // re-read (see flushRef) then runs once, after the last running save, and always sees the rolled-back
      // list (a late rollback would be applied on top of the server's figures and double-count).
      // A definite refusal needs no re-read; a request that got no answer may have been saved, so it does.
      return track(async () => {
        try {
          const saved = await api.createTransaction(txn)
          dirtyRef.current.add(txn.itemId) // the server's own figures replace the prediction
          return saved
        } catch (e) {
          if (predict && site === siteKeyRef.current) {
            setItems((prev) => prev.map((i) => (i.id === txn.itemId ? moveStock(i, txn.type, qty, -1) : i)))
          }
          if (!e.status) dirtyRef.current.add(txn.itemId)
          throw e
        }
      })
    },
    [refreshItem, track]
  )

  // "Undo" for the notice shown after a save. `predictions` ([{ itemId, type, quantity }], plain items only) take the
  // stock figure back at once; the server's own figures replace them when it answers, and a refusal (for example
  // "already returned") puts the prediction back. Without predictions the affected items are simply re-read.
  const undoTransactions = useCallback(
    async (ids, { predictions = [], itemIds = [] } = {}) => {
      const site = siteKeyRef.current
      const preds = predictions.filter((p) => Number.isFinite(Number(p.quantity)) && Number(p.quantity) > 0)
      const apply = (list, sign) =>
        list.map((i) => {
          let next = i
          for (const p of preds) if (p.itemId === i.id && i.itemType !== 'kit') next = moveStock(next, p.type, Number(p.quantity), sign)
          return next
        })
      if (preds.length) setItems((prev) => apply(prev, -1))
      return track(async () => {
        try {
          const res = await api.undoTransactions(ids)
          for (const id of new Set([...preds.map((p) => p.itemId), ...itemIds, ...(res.itemIds || [])])) dirtyRef.current.add(id)
          return res
        } catch (e) {
          if (preds.length && site === siteKeyRef.current) setItems((prev) => apply(prev, +1))
          if (!e.status) for (const id of new Set([...preds.map((p) => p.itemId), ...itemIds])) dirtyRef.current.add(id)
          throw e
        }
      })
    },
    [track]
  )

  // Re-read after a save that has already succeeded. A failure here must not be reported as a failed save:
  // the person would enter it again (issuing the stock twice) and would not be offered "Undo".
  const reloadAfterSave = useCallback(
    (id) => refreshItem(id).catch((e) => console.error('Saved, but could not re-read the item', e)),
    [refreshItem]
  )

  // Kit operations touch several ledger rows and one item's stock counters
  const withItemReload = useCallback(
    (fn) => async (d) => {
      const result = await fn(d)
      if (d?.itemId) await reloadAfterSave(d.itemId)
      return result
    },
    [reloadAfterSave]
  )

  const issueKit = useCallback((d) => withItemReload(api.issueKit)(d), [withItemReload])
  const returnKit = useCallback((d) => withItemReload(api.returnKit)(d), [withItemReload])
  const receiveKitPieces = useCallback((d) => withItemReload(api.receiveKitPieces)(d), [withItemReload])
  const returnBatch = useCallback(
    async (d) => {
      const result = await api.returnBatch(d)
      await Promise.all((result.returned || []).map((r) => reloadAfterSave(r.itemId)))
      return result
    },
    [reloadAfterSave]
  )
  const repackKit = useCallback(
    async (id, n) => {
      const result = await api.repackKit(id, n)
      await reloadAfterSave(id)
      return result
    },
    [reloadAfterSave]
  )

  // Deleting a ledger line changes stock, so re-read the item it belonged to
  const deleteTransaction = useCallback(
    async (id, itemId) => {
      const result = await api.deleteTransaction(id) // null for one plain line; { deletedIds } when a kit entry went with its pieces
      if (itemId) await reloadAfterSave(itemId)
      return result
    },
    [reloadAfterSave]
  )

  // Re-read every item quietly (no full-page spinner): used after a bulk issue / receive,
  // which can change the stock of many items at once
  const reloadItems = useCallback(async () => {
    setItems(await fetchAllItems())
  }, [])

  const unitsById = useMemo(() => new Map(units.map((u) => [u.id, u])), [units])
  const getUnit = useCallback((unitId) => unitsById.get(unitId), [unitsById])

  // Base units in ONE `unitId` for this item (items can override a unit's default factor)
  const unitFactor = useCallback(
    (unitId, item) => {
      if (item?.unitFactors && item.unitFactors[unitId] != null) return item.unitFactors[unitId]
      const unit = unitsById.get(unitId)
      return unit ? unit.conversionFactor : 1
    },
    [unitsById]
  )

  const convertToBase = useCallback(
    (quantity, unitId, item) => Math.round(quantity * unitFactor(unitId, item) * 1e10) / 1e10, // 10 decimals: 1 piece = 1/48 pack
    [unitFactor]
  )

  const convertFromBase = useCallback(
    (baseQuantity, unitId, item) => baseQuantity / unitFactor(unitId, item),
    [unitFactor]
  )

  const value = useMemo(
    () => ({
      items,
      units,
      events,
      categories,
      categoryRecords,
      refreshCategories,
      loading,
      error,
      pendingWrites,
      refresh,
      addUnit,
      updateUnit,
      deleteUnit,
      addEvent,
      updateEvent,
      refreshEvents,
      deleteEvent,
      addItem,
      updateItem,
      setItemIssueHold,
      setCategoryIssueHold,
      deleteItem,
      addTransaction,
      undoTransactions,
      issueKit,
      returnKit,
      returnBatch,
      receiveKitPieces,
      repackKit,
      deleteTransaction,
      refreshItem,
      reloadItems,
      unitFactor,
      getUnit,
      convertToBase,
      convertFromBase,
    }),
    [
      items,
      units,
      events,
      categories,
      categoryRecords,
      refreshCategories,
      loading,
      error,
      pendingWrites,
      refresh,
      addUnit,
      updateUnit,
      deleteUnit,
      addEvent,
      updateEvent,
      refreshEvents,
      deleteEvent,
      addItem,
      updateItem,
      setItemIssueHold,
      setCategoryIssueHold,
      deleteItem,
      addTransaction,
      undoTransactions,
      issueKit,
      returnKit,
      returnBatch,
      receiveKitPieces,
      repackKit,
      deleteTransaction,
      refreshItem,
      reloadItems,
      unitFactor,
      getUnit,
      convertToBase,
      convertFromBase,
    ]
  )

  return <InventoryContext.Provider value={value}>{children}</InventoryContext.Provider>
}

export function useInventory() {
  const ctx = useContext(InventoryContext)
  if (!ctx) throw new Error('useInventory must be used within InventoryProvider')
  return ctx
}
