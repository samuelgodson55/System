/**
 * The content of the welcome tour. Plain data, so wording can be changed without touching the component.
 *
 *   id      stable name
 *   icon    name of a lucide icon (resolved in components/Tour.jsx)
 *   title   short heading
 *   body    one sentence of context
 *   points  2-4 short bullets (the practical things to remember)
 *   to      optional screen the step is about: the tour offers an "Open <label>" shortcut
 *   roles   optional: only shown to these roles (default: everybody)
 *   byRole  optional: { role: { body?, points? } } wording that replaces the default for that role
 */
export const TOUR_STEPS = [
  {
    id: 'welcome',
    icon: 'Sparkles',
    title: 'Welcome',
    body: 'A one-minute walk through the app. Skip it now and replay it whenever you like.',
    points: [
      'To replay it: open the menu and tap "Take the tour", or use My profile.',
      'The tour only explains things. It never changes any stock.',
    ],
  },
  {
    id: 'navigate',
    icon: 'Compass',
    title: 'Finding your way',
    body: 'The menu groups every screen by what you are trying to do.',
    points: [
      'On a phone, tap the menu button (top left) to open it.',
      'Search finds items, events and screens from anywhere. On a keyboard press / or Ctrl+K.',
      'The Dashboard is your start page: low-stock alerts, recent activity and upcoming events.',
    ],
    to: '/',
    toLabel: 'Dashboard',
  },
  {
    id: 'inventory',
    icon: 'Package',
    title: 'Inventory',
    body: 'Every item, with what is available and what is out.',
    points: [
      'Search or filter, then tap an item name to see its full history.',
      'Items can be consumable, reusable, or a kit (a set of pieces).',
      'Use Add Item for anything new that arrives.',
    ],
    byRole: {
      manager: {
        points: [
          'Search or filter, then tap an item name to see its full history.',
          'Items can be consumable, reusable, or a kit (a set of pieces).',
          'The padlock on an item (and Categories) holds or releases issuing.',
        ],
      },
    },
    to: '/inventory',
    toLabel: 'Inventory',
  },
  {
    id: 'movements',
    icon: 'ArrowLeftRight',
    title: 'Receive, Issue, Return',
    body: 'The three everyday actions that keep the numbers right.',
    points: [
      'Receive Stock: record what arrives from a vendor or head office.',
      'Issue Stock: choose who or which department takes it. The Bulk tab handles many items at once.',
      'Return Stock: "Everything out" lists what is still outstanding, so you can tick several items from one person and return them together.',
    ],
    to: '/issue',
    toLabel: 'Issue Stock',
    roles: ['admin', 'staff'],
  },
  {
    id: 'checks',
    icon: 'ClipboardCheck',
    title: 'Stock Count, Faults & Missing Items',
    body: 'Keep the records honest.',
    points: [
      'Stock Count: count the shelf (blind by default), press Enter for the next item, then submit for review.',
      'Faults & Missing: report anything broken, missing or unaccounted for, so nobody issues it by mistake. When it is found or replaced, mark it returned. The number in the menu is how many are open.',
    ],
    byRole: {
      manager: {
        points: [
          'Stock Count: staff count the shelf and submit it. You review each difference, set a reason, and approve or send it back.',
          'Faults & Missing: report anything broken, missing or unaccounted for, so nobody issues it by mistake. When it is found or replaced, mark it returned. The number in the menu is how many are open.',
        ],
      },
    },
    to: '/stock-count',
    toLabel: 'Stock Count',
  },
  {
    id: 'events-reports',
    icon: 'Calendar',
    title: 'Events & reports',
    body: 'See what events used, and take the data out.',
    points: [
      'Events tracks stock used per event. Administrators and staff also get the Event Planner (beta), which predicts what the next one needs.',
      'Daily Issues and Department History show who took what.',
      'Reports & Exports gives CSV or PDF of inventory, low stock, stock out and the full ledger.',
    ],
    to: '/exports',
    toLabel: 'Reports & Exports',
  },
  {
    id: 'staff-limits',
    icon: 'ShieldCheck',
    title: 'What an administrator handles',
    body: 'To keep records trustworthy, a few things are admin-only.',
    points: [
      'Editing or deleting items, categories and events, and managing units.',
      'Approving stock counts (a manager or administrator does this).',
      'If you need one of these, ask your administrator.',
    ],
    roles: ['staff'],
  },
  {
    id: 'manager-tools',
    icon: 'ShieldCheck',
    title: 'Your role: manager',
    body: 'You oversee every site without changing stock yourself.',
    points: [
      'Use the site switcher in the header to look at any site. Reports and exports follow the site you pick.',
      'Approve or send back stock counts that staff submit, and hold or release issuing on items or categories.',
      'Issuing, receiving, returning, editing records and managing users are done by staff and administrators.',
    ],
    to: '/stock-count',
    toLabel: 'Stock Count',
    roles: ['manager'],
  },
  {
    id: 'admin-tools',
    icon: 'Settings',
    title: 'Administrator tools',
    body: 'The Setup section of the menu is for you.',
    points: [
      'Users: create accounts, assign each staff member to a site, reset passwords. Sites, Backups and Settings are there too.',
      'Review and approve stock counts when staff submit them.',
      'Audit Log shows every admin and manager change: who made it, when, and what it was before.',
      'Create your recovery codes under My profile. Admins have nobody above them to reset a forgotten password.',
    ],
    to: '/users',
    toLabel: 'Users',
    roles: ['admin'],
  },
  {
    id: 'done',
    icon: 'PartyPopper',
    title: "You're all set",
    body: 'That is everything you need to get started.',
    points: ['Want a refresher later? Menu → "Take the tour", or My profile → "Replay the tour".'],
  },
]

/** The steps this role should see. */
export const stepsForRole = (role) =>
  TOUR_STEPS.filter((s) => !s.roles || s.roles.includes(role)).map((s) => {
    const o = s.byRole?.[role]
    if (!o) return s
    // `to` / `toLabel` stay as they are; a role override only changes what is said
    return { ...s, ...(o.body ? { body: o.body } : {}), ...(o.points ? { points: o.points } : {}) }
  })
