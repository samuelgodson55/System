# Inventory System (Full Stack)

Lightweight containerized inventory manager with **React** frontend, **Express** API, and **PostgreSQL**.

## Features

- Units of measurement with conversion factors. **Each item is counted in its own base unit (pieces, litres, kg …) and chooses which units apply to it** (e.g. pens: piece / pack / carton; a folding table: piece only) – only those appear when receiving, issuing or returning it (see *Units per item* below)
- Receive stock (vendor / head office)
- **Issue stock** (recipient, department) and separate **Return stock** flow
- Return UX: the **Everything out** tab lists all stock currently out (by person or by item, searchable) with a *Return* button on every line and *Return all* per person; **Find by item** is the item → recipient lookup. See *Returning stock* below
- Item types: **consumable**, **reusable**, and **kit** (tool sets e.g. 80-in-1). A kit lists **every piece inside one set**; pieces can be issued/returned **individually** or the **whole kit** can go out with all its pieces logged (see *Kits & tool sets* below)
- **Editable categories**: rename, merge or tidy categories (Inventory → *Categories*, or *Rename / manage* in the item form) – every item in the category follows. See *Categories* below
- **Reusable recipients**: a searchable drop-down on Issue Stock; new names are added while issuing and a recipient's name can be corrected from the same screen. See *Recipients* below
- **Bulk issue & bulk receive**: the *Bulk issue* tab (Issue Stock) and *Bulk receive* tab (Receive Stock) book many items in one all-or-nothing save – search/scan or paste `SKU, qty` lines, review, confirm. See [`CHANGELOG-bulk-transactions.md`](docs/changelog/CHANGELOG-bulk-transactions.md)
- Events + stock usage per event + export (the *Stock Used* export also shows net used per period: set-up, event day, tear-down; see [`CHANGELOG-event-stock-periods.md`](docs/changelog/CHANGELOG-event-stock-periods.md))
- **Event Planner (beta)**: predicts consumables and manpower for an event from what past events used per guest (location-aware), drafts the request email, checks the plan against the stock on hand (with a shortage list) and shows which past events it is based on. See [`CHANGELOG-event-planner.md`](docs/changelog/CHANGELOG-event-planner.md)
- **Activation Sheets**: fill in the sheet the event team sends before an event, get it checked for slips ("6pm-12pm", tear-down before the event ends, tables with no chairs, parking with no attendants ...), print the run sheet and send the details to the Event Planner. No database change. See [`CHANGELOG-activation-sheets.md`](docs/changelog/CHANGELOG-activation-sheets.md)
- **Dates**: every date box shows the month spelled out (06-Dec-2026) with a calendar button, whatever the device's regional format. See [`CHANGELOG-date-input.md`](docs/changelog/CHANGELOG-date-input.md)
- **Faults, missing & unaccounted** (one page): report faulty items, items or kit pieces that went **missing**, and stock that is **unaccounted** for; when something is found or replaced, **return** it (in full or in part). Stock changes only when you tick the box for it. See [`CHANGELOG-register-stock.md`](docs/changelog/CHANGELOG-register-stock.md)
- Search, filters, pagination
- **Move issued stock between the site and an event** (admin, from the item's history): fix a wrong "site" / "event" for one line, several lines, or a whole bulk issue at once, with Undo – no deleting and re-issuing. See [`CHANGELOG-move-issued-stock.md`](docs/changelog/CHANGELOG-move-issued-stock.md)
- **Item history page** (click an item name) has **Issue**, **Edit** and **Delete** buttons at the top, so stock can be issued or the item edited (same form as on the Inventory list, including units) without going back
- **Show columns on every wide table** (item history, Daily Issues, event pages, Users, Stock Count, All sites): hide what you don't need; remembered per table, and the CSV / Excel / PDF exports follow it. See [`CHANGELOG-show-columns.md`](docs/changelog/CHANGELOG-show-columns.md)
- **Customisable inventory columns** (show Available, Issued Out and Total Qty side by side, plus reorder level, last updated, etc.); choice is remembered per browser and used by CSV/PDF export
- **Daily Issues** page: pick a date and see everything issued out that day, with per-item totals. Each table (issues, returns, totals) has its own Export button beside its Columns button, and the export dialog states exactly what the file will contain. See [`CHANGELOG-daily-issues-export-buttons.md`](docs/changelog/CHANGELOG-daily-issues-export-buttons.md)
- CSV / PDF export with date range margin
- **Reports & Exports** page plus export buttons on Dashboard, Return Stock, Events and Units: inventory, low-stock list, kit contents, stock currently out, full transaction ledger, events, stock used per event, units, users, and (admin) a complete-data JSON file (see *Exports* below)
- **First-run tour** for every new staff / admin sign-in, replayable any time (menu → *Take the tour*, or *My profile*), and a **phone-friendly layout** (stacked inventory cards, bottom-sheet dialogs). See [`CHANGELOG-mobile-and-tour.md`](docs/changelog/CHANGELOG-mobile-and-tour.md)
- Simple JWT login
- **PostgreSQL** with connection pooling (concurrent-safe stock updates via row locks)
- **Database backups** (admin): create, list, download, **restore**, delete `pg_dump` SQL files

## Quick Start (Docker / WSL Ubuntu)

```bash
cd inventory-system

# Build and start everything (Postgres + API + frontend)
docker compose up --build -d

# First start may take 1–2 minutes (migrate + seed)
docker compose logs -f backend
```

Open: **http://localhost:3000**

| Username | Password  | Role  |
|----------|-----------|-------|
| `admin`  | `admin123`| Admin |
| `staff`  | `staff123`| Staff |

Change both passwords after the first sign-in, then create an admin **recovery code** set (My profile → *Account recovery codes*).

## Deploy for free on Render

`render.yaml` + `Dockerfile.render` deploy the whole app (API, frontend, Postgres) on Render's free plan as one
web service and one database, with a generated admin password and no demo data. See **[RENDER.md](RENDER.md)**
for the steps and the free-plan limits (sleep after 15 min idle, free database expires after 30 days, ephemeral disk).

## Roles & accounts

| | Staff | Manager | Admin |
|---|---|---|---|
| View inventory, reports & exports; record faults; add events | ✅ | ✅ | ✅ |
| Issue, receive, return stock; add items; repack kits | ✅ | ❌ | ✅ |
| Start, count and submit a stock count | ✅ | ❌ | ✅ |
| Review and approve stock counts (close / reopen / cancel); put items/categories on issue hold | ❌ | ✅ | ✅ |
| Edit / delete items & events, rename categories, edit recipients, manage units | ❌ | ❌ | ✅ |
| Users, sites, **backups**, settings, full export | ❌ | ❌ | ✅ |

- **Sites:** staff are tied to **one site** and can only see and work with that site's stock, events and reports; admins and managers can switch between all sites (see *Multiple sites* below).
- **Managers** have no site of their own: like admins they pick the site in the header (the API honours `X-Site-Id` for both). They review counts that staff submit but do not take counts themselves (separation of duties). See [`CHANGELOG-manager-role.md`](docs/changelog/CHANGELOG-manager-role.md) and [`CHANGELOG-manager-role-audit.md`](docs/changelog/CHANGELOG-manager-role-audit.md).
- **Server-enforced:** these rules live in the API (`403 Admin access required`, `403 Manager or admin access required`, `403 Staff or admin access required…`), the screens just hide what a user can't do. The role is read from the database on every request, so a demotion takes effect immediately.
- **Users page (admin):** create accounts (random temporary password shown once, changed at first sign-in), change roles, reset another account's password (signs that person out everywhere), remove accounts. Every change re-asks for your own password. You can't change your own role or remove yourself, and the last admin can't be demoted or removed.
- **Forgot the admin password?** On the sign-in page choose *Forgot your password?* and enter the username, one unused **recovery code** and a new password. Codes are created in *My profile → Account recovery codes* (10 per set, shown once, stored only as hashes, each works once, a new set replaces the old one). Staff who forget their password ask an admin to reset it.
- **Worst case (no admin password and no codes left):** someone with server access can set a temporary password straight in the database (the person must change it at next sign-in, and all their sessions end):
  ```bash
  docker compose exec -T postgres psql -U inventory -d inventory <<'SQL'
  UPDATE users SET password_hash = crypt('NewTempPass1', gen_salt('bf', 10)),
         must_change_password = TRUE, token_version = token_version + 1
   WHERE username = 'admin';
  SQL
  ```
- Security-relevant actions are written to the API log as `[security] …` lines (never passwords or codes).

### Stop

```bash
docker compose down
```

### Persist data

Postgres data lives in the `pgdata` Docker volume. Backups are written to `./backups` on the host.

## Architecture

```
┌─────────────┐     /api/*      ┌─────────────┐         ┌──────────────┐
│  Frontend   │ ──────────────► │   Backend   │ ──────► │  PostgreSQL  │
│  Nginx:3000 │                 │  Express:4000│  pool   │  :5432       │
└─────────────┘                 └─────────────┘         └──────────────┘
                                       │
                                       │ pg_dump
                                       ▼
                                 ./backups/*.sql
```

## Backup (admin only)

1. Sign in as `admin`
2. Open **Backups** in the sidebar
3. Click **Create Backup**
4. Download the `.sql` file (ticked by default: a copy is downloaded automatically)

Restore from a file on your computer: **Backups → Upload & Restore**, choose the `.sql` file, confirm.
The upload is checked first (it must be a pg_dump backup of this system and may not contain psql commands),
and the current data is saved automatically as `inventory_before_restore_…` before anything is replaced.
Upload limit: 200 MB (`BACKUP_UPLOAD_MAX_MB`).

Restore manually:

```bash
psql postgresql://inventory:inventory@localhost:5432/inventory -f backups/inventory_backup_....sql
```

## Development (without full Docker stack)

### Database

```bash
docker compose up postgres -d
```

### Backend

```bash
cd backend
cp .env.example .env
# Point DATABASE_URL at localhost:
# DATABASE_URL=postgresql://inventory:inventory@localhost:5432/inventory
npm install
npm run db:migrate
npm run db:seed
npm run dev
```

### Frontend

```bash
cd frontend
npm install
# Optional: VITE_API_URL=http://localhost:4000/api
npm run dev
```

## Project layout

```
inventory-system/
├── backend/
│   ├── src/
│   │   ├── db/          # pool, migrate, seed
│   │   ├── services/    # kits, per-item units, categories, recipients, mappers
│   │   ├── middleware/  # JWT auth
│   │   ├── routes/      # auth, items, units, events, transactions, backups
│   │   └── index.js
│   ├── Dockerfile
│   └── package.json
├── frontend/            # React + Vite + Tailwind
├── backups/             # SQL dumps (host-mounted)
├── docker-compose.yml
└── README.md
```

## API overview

| Method | Path | Notes |
|--------|------|-------|
| POST | `/api/auth/login` | `{ username, password }` → token |
| PUT | `/api/auth/profile` | edit own name / username / password (current password required for the last two). A new password signs other sessions out |
| GET/POST | `/api/auth/recovery-codes` | Admin: status (`remaining`) / create a new set `{ currentPassword }` → `{ codes }` (shown once) |
| POST | `/api/auth/recover` | Public, rate-limited: `{ username, recoveryCode, newPassword }` – admin password recovery with a one-time code |
| GET/POST | `/api/users` | Admin: list / create `{ username, name, role, password?, adminPassword }` (random temporary password returned once when none is given) |
| PUT/DELETE | `/api/users/:id` | Admin: change `{ role?, name? }` / remove. Both need `adminPassword` |
| POST | `/api/users/:id/reset-password` | Admin: `{ adminPassword, newPassword? }` → `{ temporaryPassword }`; the person must change it at next sign-in |
| GET/POST | `/api/sites` | Admin: list (with counts) / create `{ name, address?, copyCatalogueFrom? }`. Staff get only their own site on `GET` |
| PUT/DELETE | `/api/sites/:id` | Admin: `{ name?, address?, isActive? }` / delete (only an empty site) |
| GET | `/api/sites/overview` | Admin: headline numbers per site |
| GET | `/api/settings/branding` | company name + site location (public) |
| PUT | `/api/settings/branding` | admin only |
| GET/POST/PUT/DELETE | `/api/items` | CRUD inventory. Each item includes `quantity` (available), `outstanding` (issued, not yet returned; reusable/kit only), `totalQuantity` (available + outstanding) and `unitIds` (units enabled for the item; the base unit is always included). `POST`/`PUT` accept `unitIds`; omit it on `PUT` to leave the selection unchanged |
| GET | `/api/categories` | Managed category list `[{ id, name, itemCount }]` (A–Z) |
| POST | `/api/categories` | `{ name }` – add a category with no items yet (re-posting an existing name is harmless) |
| PUT | `/api/categories/:id` | Admin only. `{ name, merge? }` – rename; every item follows. If the name is already another category: `409` with `code: CATEGORY_EXISTS`, resend with `merge: true` to fold this one into it |
| DELETE | `/api/categories/:id` | Admin only. Only when no item uses it (`409` otherwise) |
| GET | `/api/recipients` | Saved recipients `[{ id, name, department }]` (A–Z) |
| PUT | `/api/recipients/:id` | Admin only. `{ name?, department?, merge? }` – rename also renames them on past ledger lines; `409` with `code: RECIPIENT_EXISTS` unless `merge: true`. New recipients are created automatically by issuing (no POST) |
| GET/POST/PUT/DELETE | `/api/units` | Units (global list; which units an item may use is set per item) |
| GET/POST/PUT/DELETE | `/api/events` | Events (`PUT`/`DELETE` admin only) |
| GET | `/api/events/:id/transactions` | Event stock log |
| GET/POST | `/api/transactions` | Issue / receive / return (row-locked) |
| GET | `/api/transactions/outstanding?type=expected\|consumable\|all&groupBy=recipient\|item&search=&days=30&page=&limit=` | Everything that is out across all items, grouped for display (`groups`, `summary`). `type=expected` = reusable + kits (default); consumables are limited to issues in the last `days` days |
| GET | `/api/transactions/outstanding/:itemId` | Who has one item (balance per recipient + department; for consumables: issued minus returned, most recent first) |
| POST | `/api/transactions/return-batch` | `{ recipient, department, itemIds:[…], notes }` – book back everything one person has out for those items, all-or-nothing. Refuses consumables |
| GET | `/api/transactions/daily?date=YYYY-MM-DD&tz=Area/City` | Issues made on that calendar day (in the given time zone) |
| POST | `/api/transactions/kit-issue` | `{ itemId, mode: 'whole'\|'pieces', sets \| lines:[{componentId,quantity}], recipient, department, source, eventId, notes }` |
| POST | `/api/transactions/kit-return` | `{ itemId, sets?, lines?:[{componentId,quantity}], recipient, department, notes }` |
| POST | `/api/transactions/kit-receive` | Receive loose replacement pieces `{ itemId, lines, source, vendor, notes }` |
| POST | `/api/items/:id/repack` | Turn loose pieces back into complete sets |
| GET | `/api/exports` | Catalogue of exportable datasets (admin-only ones hidden from staff) |
| GET | `/api/exports/:dataset?format=csv\|json&from=&to=&tz=&type=&status=&itemType=&category=&search=&outType=&days=` | Datasets: `inventory`, `low-stock`, `kit-contents`, `outstanding`, `transactions`, `events`, `event-usage`, `units`, `users` (admin). CSV is streamed; `json` returns rows for PDF reports (capped at 5,000) |
| GET | `/api/exports/full` | Admin: whole database as JSON (no password hashes). Not a restore file |
| GET/POST | `/api/backups` | List / create (admin) |
| GET/DELETE | `/api/backups/:filename` | Download / delete (admin) |
| POST | `/api/backups/upload` | Upload a `.sql` backup (raw body, `X-Filename` header) (admin) |
| POST | `/api/backups/:filename/restore` | Restore (admin) |

## Multiple sites

One platform, several stores. Each site has its own stock, events, issues, returns and faults; categories, units and the
recipients list are shared.

- **Admin:** *Sites* page to add / rename / deactivate sites; a switcher in the header to work in any site; a per-site
  summary on the Dashboard. Add a site "starting from" another one to copy its item list at zero stock.
- **Staff:** assigned to one site (set on the Users page) and locked to it, enforced by the API.
- **Existing data** is placed in one default site by the automatic migration; nothing else changes until a second site exists.
- Send `X-Site-Id: <site id>` as an admin to pick the site per request (no header = default site). Staff cannot change theirs.
- A SKU is unique per site. A deactivated site is read-only. Details: [`CHANGELOG-multi-site.md`](docs/changelog/CHANGELOG-multi-site.md).

## Bulk stock import

**Inventory → Import** (staff and admins) loads many items at once from an Excel or CSV file.

1. Download the **Excel template** (Stock sheet to fill in, drop-downs for Unit and Type, an Instructions sheet and a Lists sheet with your units and categories) or the plain **CSV template**.
2. Fill it in: one item per row. Only *Name* and *Category* are required for a new item; leave *SKU* blank to have one generated.
3. Choose the file. A **preview** shows what will happen to every row; nothing is saved until you confirm.

Rules: all-or-nothing (any problem row means nothing is saved, and every problem is listed with its row number); existing items are **never overwritten**. A SKU that already exists is skipped, or, if you choose *Also add the quantity to existing items*, its quantity is received as normal stock (a ledger line, like Receive Stock → Bulk). Rows without a SKU whose name already exists are refused so re-uploading cannot create duplicates. Kits cannot be imported. Up to 1,000 rows / 5 MB per file. Each import is written to the audit log (`item.imported`).

API: `POST /api/stock-import` `{ rows, mode: 'skip' | 'receive', dryRun?, requestId?, fileName? }`. Code: `backend/src/services/stockImport.js`, `backend/src/routes/stockImport.js`, `frontend/src/components/ImportStockModal.jsx`, `frontend/src/utils/stockImport.js`, `frontend/src/utils/xlsxRead.js`.

## Units per item

Units (Piece, Pack, Carton, Dozen …) are defined once under **Units**. Because they don't all make sense for every item, each item has its own list:

- **Inventory → Add/Edit item → Units of measurement**: tick the units that apply. The base unit (Piece) is always on and can't be removed.
- **Receive / Issue / Return** only offer the item's ticked units, and the item page's *Unit Conversions* box only shows them.
- The API enforces it too: a transaction using a unit that isn't enabled for the item is rejected with `400`. Removing a unit from an item never changes its history.
- New items start with the base unit only. Kits that list their pieces are counted in sets/pieces, so the unit picker is hidden for them.
- **Upgrading an existing database:** the migration (run automatically on container start) creates the `item_units` table once and gives every existing item its base unit plus every unit it has already been used with, so nothing stops working. Trim the lists per item afterwards. Restarting never re-adds units you removed.

### Items counted in litres, kg, metres … (e.g. engine oil from a 208 L drum)

Each item is **counted in** one unit (its base unit). Most items are counted in pieces, but any unit can be used:

1. **Units** page: add the units once, e.g. *Litre (L)* and *Drum (drum)*. Leave their factors alone.
2. **Inventory → Add/Edit item**: set **Counted in** to *Litre*, tick *Drum* and enter **1 Drum = 208 L**.
3. **Receive Stock**: receive `1 Drum` → stock goes up by 208 L (the screen shows the conversion).
4. **Issue Stock**: choose *Litre* and enter `20` → stock goes down by 20 L; the screen shows what will be left (188 L). Decimals (0.5 L) are fine.

Rules: the *Counted in* unit can only be changed while the item has no stock history (the API refuses otherwise). A unit newly added to a non-piece item must have its factor entered (the API refuses it otherwise). Items counted in pieces behave exactly as before.

## Kits & tool sets

A **kit** (e.g. *80-in-1 Tool Kit*) is an item of type *Kit / Tool set* with a list of what is inside **one set** (`Flat screwdriver × 8`, `Ratchet × 1`, …). Enter the list in the item form — one line per piece, or use **Paste list** (`2 x Flat screwdriver`, `Ratchet handle`, …).

**Seeing the pieces.** On *Inventory* each kit has an arrow to expand its pieces, shown as `Flat (slotted) bit (Precision Screwdriver Set (80-in-1))` with their own *Available* / *Issued Out* counts. Searching for a piece name (e.g. "tweezers") finds it inside its kit. Each row has an issue shortcut.

**Issuing.** On *Issue Stock* pick the kit, then choose:

- **Whole kit** – N complete sets leave; one kit line plus one line for *every* piece is logged against the recipient.
- **Individual pieces** – tick just the pieces (and quantities) needed. Pieces are taken from loose stock first; if none are loose a complete set is *opened* (sets −1, its other pieces become loose pieces that are still counted).

**Returning.** On *Return Stock* the recipient list shows sets out and pieces out (including people who only borrowed a single piece). The return form has a checklist of every piece still out. If everything for the sets is back they snap back into complete sets; if something is missing the rest go to loose stock, the return is flagged *Incomplete – missing …* and the missing pieces stay outstanding against that person.

**Accounting rules**

| Quantity | Meaning |
|----------|---------|
| Kit *Available* | Complete sets in store |
| Piece *In store* | `complete sets × per-set qty + loose pieces` |
| Piece *Issued out* | Issued to recipients and not yet returned (whole-kit issues included) |

- Loose pieces can be **repacked** into complete sets from the kit's page once a full set's worth exists.
- Lost/replacement pieces can be added under *Receive Stock → Replacement pieces*.
- Contents can't be added/removed/re-quantified while sets are out (returns are checked against what was issued); names and notes can always be edited. Removing a piece that has history archives it so old records stay readable.
- A kit with **no** pieces listed behaves exactly as before (a single countable unit), so existing data keeps working. To convert one, return any outstanding sets and then add its pieces via *Edit*.
- Reports (Daily Issues, Events, Dashboard) count sets and pieces separately and never count a whole-kit issue twice.

## Inventory columns

On **Inventory**, click **Columns** to choose what the table shows:

| Column | Meaning |
|--------|---------|
| Available Qty | In stock right now |
| Issued Out | Reusable / kit items currently with recipients and not yet returned (always 0 for consumables – they are used up, not expected back) |
| Total Qty | Available + Issued Out |

The selection is stored in the browser (`localStorage`); **Reset to default** restores the original layout.

## Returning stock

**Everything out** (default tab on *Return Stock*) shows all stock currently out in one place:

- *Expected back* (reusable items and tool kits), *Consumables* (issued in the last 30 days) or *Everything*.
- *By person* or *By item*, with search over person, department, item and kit piece names.
- *Return* on a line opens the normal return form (kits open the piece checklist). *Return all* on a person books back every reusable item and kit they hold in one step (all-or-nothing); consumables are never part of it.

**Consumables can be returned.** If a pack of disposable gloves was issued and the person comes back wanting face masks instead, return the gloves (quantity, unit and a reason are recorded; the stock goes back on the shelf) and use *Issue something else to …* on the confirmation to open the Issue page with the recipient already filled in. A consumable can only be returned up to what that person was issued minus what they already returned; staff decide whether the goods are unused and fit to restock. Consumables still show *Issued Out = 0* on the inventory list.


## Recovered parts

Sidebar → **Stock → Recovered Parts**. A register of parts that departments hand back to the store but that were **never issued
from it** (for example a part taken off equipment during a repair). They are booked in with *Receive Stock → From a department*
and wait on record until management disposes of them or exchanges them with the supplier. An administrator marks which
categories hold such parts (recycle icon under Inventory → Categories). Disposals and exchanges are recorded by a manager or
administrator. See [`CHANGELOG-replaced-parts.md`](docs/changelog/CHANGELOG-replaced-parts.md) (original build) and [`CHANGELOG-recovered-parts-rename.md`](docs/changelog/CHANGELOG-recovered-parts-rename.md) (the rename) and [`CHANGELOG-recovered-parts-performance.md`](docs/changelog/CHANGELOG-recovered-parts-performance.md) (speed and the overdue badge).
Kits and kit pieces handed back by a department are listed under *Kits & pieces*, where a manager assesses them the same way (see [`CHANGELOG-recovered-kits-assessment.md`](docs/changelog/CHANGELOG-recovered-kits-assessment.md)) and staff reissue them by the same rules as other recovered parts – only what is assessed as reusable, oldest first (see [`CHANGELOG-recovered-kits-reissue.md`](docs/changelog/CHANGELOG-recovered-kits-reissue.md)).
Not to be confused with **Return Stock**, which books back items that *were* issued out.

## Profile & branding
See [`CHANGELOG-profile-branding.md`](docs/changelog/CHANGELOG-profile-branding.md). Signed-in users edit their profile from the sidebar; admins set the company name and site location under **Settings**.


## Exports

- Open **Reports & Exports** in the sidebar, or use the CSV / PDF buttons on a page.
- CSV: UTF-8 with BOM and CRLF (opens correctly in Excel), one clean header row, formulas defused (`=`, `+`, `-`, `@` prefixes), streamed from the server so the full ledger exports without a row limit. Times are in the browser's time zone.
- PDF: printable report built from the same data (first 5,000 rows; use CSV for everything).
- No database changes and no new dependencies: update by replacing the files and running `docker compose up --build -d`. Existing data, backups and the other exports are untouched.

## Faults, missing & unaccounted

Sidebar → **Faults & Missing**. One register with tabs for **Faults**, **Missing** and **Unaccounted**. Report from there or from any
item page (the *Faults, missing & unaccounted* panel); choose the kind first.

- **Fault** (broken or damaged): records what is wrong, how many are affected, who found it, and whether the item **can still be issued**.
  *Usable with fault* stays issuable and the "how to use it" note shows on Issue Stock; *Out of service* is flagged red everywhere.
  Resolve it when repaired / replaced / written off / no fault.
- **Missing** (known to be gone) and **Unaccounted** (a gap nobody can explain yet): records the item or kit piece, how many, and who had it last.
  Both show on Issue Stock so a missing piece is not counted as in the set.
- **Return it** when it is found or replaced: *Return* → Found / Replaced (back in the store), Written off, or Recorded in error.
  Part of the quantity can come back; the rest stays open. Closed records can be reopened.

These records never change stock numbers or the ledger (returning an item does not add stock; use a stock count or Edit on the item
if the quantity was lowered). Export (CSV, Excel or PDF, with date range, type, status and usability filters) from the page or from
**Reports & Exports → Faults, missing & unaccounted register**.

## Categories

A category is still just text on each item (so exports, filters and SKU prefixes behave exactly as before); the **Categories**
list on top of it makes mistakes fixable:

- **Inventory → Categories** (or **Rename / manage** next to the Category field when adding / editing an item): rename a category and all of
  its items change with it. Renaming a mistyped category to the correct existing one **merges** them (you are asked to confirm).
- Add a category before any item uses it, and remove one that no item uses. A category still in use cannot be removed.
- Capitalisation and spacing are ignored when comparing (“cleaning ” = “Cleaning”), so duplicates cannot be created by accident.
- A rename never changes quantities, SKUs, last-updated dates or the ledger.

## Recipients

- On **Issue Stock** the Recipient box is a searchable drop-down of saved recipients. Choosing one offers their usual department.
- Not on the list? Just type the name: it is added to the list when the issue is confirmed (and not if the issue fails). Typing an existing
  name in different capitalisation re-uses the saved spelling.
- **Edit name** (shown under a saved recipient) fixes a misspelling or changes their usual department. A new name is also applied to that
  person's past issue / return records, so what they still have out stays together. If the corrected name is already on the list you are
  asked to **merge** the two. Changing only the department does not alter past records.
- The ledger keeps the name as text on every line, so Return Stock, outstanding balances, daily issues and exports work as before.
- The list is built from the existing ledger the first time it is opened, so no recipient has to be re-entered.

## Keyboard shortcuts

| Keys | Where | Does |
| --- | --- | --- |
| `/` or `Ctrl+K` (`⌘K`) | anywhere | Global search: jump to any item, event or screen |
| `Enter` | in a form field | next field; in the last field, save |
| `Ctrl+Enter` (`⌘+Enter`) | in a form | save from anywhere (also from Notes) |
| `Enter` | item search on Receive / Issue / Return | choose the top match |
| `Esc` | search / dialogs | clear, then close |

See [`CHANGELOG-global-search-keyboard-flow.md`](docs/changelog/CHANGELOG-global-search-keyboard-flow.md).

## Event Planner: event locations
Admins can set up each site's event locations and cleaning plan (zones, duty posts, shifts) from Event Planner > *Set up event locations*. Planners then tick the locations an event uses to get the cleaning team. See [`CHANGELOG-event-locations-cleaning-plan.md`](docs/changelog/CHANGELOG-event-locations-cleaning-plan.md).
The result now also flags areas the plan leaves out (unticked entrances an event will use, ticked places with no duty post, teams not tied to a place), estimates them from similar areas and learns from plans that fell short. See [`CHANGELOG-planner-gaps-and-lapses.md`](docs/changelog/CHANGELOG-planner-gaps-and-lapses.md).
The deployment can be downloaded as Excel, PDF or CSV (who is stationed where, per shift, with room for names). See [`CHANGELOG-planner-deployment-export.md`](docs/changelog/CHANGELOG-planner-deployment-export.md).
