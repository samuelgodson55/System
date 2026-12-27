/**
 * The database schema, as ONE idempotent script: safe to run on an empty database, on an existing one,
 * and again on every start. It only ever adds or widens things.
 *
 * It is a module (not just a script) so the backup RESTORE can run it again afterwards: a backup taken
 * before a newer feature existed would otherwise bring the old table shapes back until the next restart.
 */

// Serialises concurrent runs (e.g. two containers starting together): the lock is released when the
// script's implicit transaction ends.
const LOCK = 'SELECT pg_advisory_xact_lock(727274);\n'

export const SQL = LOCK + `
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username VARCHAR(50) UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  name VARCHAR(120) NOT NULL,
  role VARCHAR(20) NOT NULL DEFAULT 'staff' CHECK (role IN ('admin', 'manager', 'staff')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Account security (additive; existing accounts keep working exactly as before):
--  * must_change_password: set when an admin creates an account or resets a password with a temporary one
--  * token_version: bumped to sign an account out everywhere (password reset / recovery / role change)
--  * recovery_codes: one-time admin recovery codes, stored ONLY as bcrypt hashes: [{ "h": "...", "used": null | ISO time }]
-- They live on the users row on purpose: a backup from before this feature restores cleanly (no extra
-- table to block the restore) and applySchema() simply re-adds the columns afterwards.
ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery_codes JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery_codes_generated_at TIMESTAMPTZ;
-- First-run tour: set when the person finishes or skips the welcome tour (NULL = show it at next sign-in).
-- It can always be replayed from the menu / My profile; replaying does not touch this column.
ALTER TABLE users ADD COLUMN IF NOT EXISTS tour_completed_at TIMESTAMPTZ;

-- Widen the role CHECK so existing installs can store the new "manager" role.
-- The original inline CHECK on CREATE TABLE is unnamed; find and replace it safely.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'users'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%role%'
      AND pg_get_constraintdef(oid) NOT LIKE '%manager%'
  ) THEN
    EXECUTE (
      SELECT 'ALTER TABLE users DROP CONSTRAINT ' || quote_ident(conname)
      FROM pg_constraint
      WHERE conrelid = 'users'::regclass
        AND contype = 'c'
        AND pg_get_constraintdef(oid) LIKE '%role%'
        AND pg_get_constraintdef(oid) NOT LIKE '%manager%'
      LIMIT 1
    );
    ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'manager', 'staff'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS units (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(80) NOT NULL,
  abbreviation VARCHAR(20) NOT NULL,
  conversion_factor NUMERIC(12,4) NOT NULL DEFAULT 1,
  is_base BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(200) NOT NULL,
  description TEXT,
  location VARCHAR(200),
  start_date DATE,
  end_date DATE,
  status VARCHAR(20) NOT NULL DEFAULT 'upcoming'
    CHECK (status IN ('upcoming', 'active', 'completed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sku VARCHAR(50) UNIQUE NOT NULL,
  name VARCHAR(200) NOT NULL,
  description TEXT,
  category VARCHAR(100),
  quantity NUMERIC(14,4) NOT NULL DEFAULT 0,
  base_unit_id UUID REFERENCES units(id),
  reorder_level NUMERIC(14,4) NOT NULL DEFAULT 0,
  location VARCHAR(100),
  item_type VARCHAR(20) NOT NULL DEFAULT 'consumable'
    CHECK (item_type IN ('consumable', 'reusable', 'kit')),
  pieces_per_set INTEGER,
  kit_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Safe alters for existing DBs
DO $$ BEGIN
  ALTER TABLE items ADD COLUMN IF NOT EXISTS pieces_per_set INTEGER;
  ALTER TABLE items ADD COLUMN IF NOT EXISTS kit_notes TEXT;
EXCEPTION WHEN others THEN NULL;
END $$;

-- Make sure the item_type check allows 'kit'. Only rebuilt when it is missing or an older definition
-- (it used to be dropped and re-added on every start, which takes a table lock for nothing).
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'items_item_type_check' AND conrelid = 'items'::regclass
      AND pg_get_constraintdef(oid) LIKE '%kit%'
  ) THEN
    ALTER TABLE items DROP CONSTRAINT IF EXISTS items_item_type_check;
    ALTER TABLE items ADD CONSTRAINT items_item_type_check
      CHECK (item_type IN ('consumable', 'reusable', 'kit'));
  END IF;
EXCEPTION WHEN others THEN NULL;
END $$;

-- What is inside ONE set of a kit (e.g. 80-in-1: 2 x Flat screwdriver, 1 x Ratchet ...).
-- loose_quantity = pieces in store that are not inside a complete set.
CREATE TABLE IF NOT EXISTS kit_components (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kit_id UUID NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  name VARCHAR(200) NOT NULL,
  quantity_per_kit INTEGER NOT NULL DEFAULT 1 CHECK (quantity_per_kit > 0),
  loose_quantity INTEGER NOT NULL DEFAULT 0 CHECK (loose_quantity >= 0),
  notes TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_kit_components_name
  ON kit_components (kit_id, lower(name)) WHERE is_active;
CREATE INDEX IF NOT EXISTS idx_kit_components_kit ON kit_components(kit_id);

CREATE TABLE IF NOT EXISTS transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id UUID NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  type VARCHAR(20) NOT NULL CHECK (type IN ('receive', 'issue', 'return')),
  quantity NUMERIC(14,4) NOT NULL,
  unit_id UUID REFERENCES units(id),
  unit_quantity NUMERIC(14,4) NOT NULL,
  source VARCHAR(30),
  event_id UUID REFERENCES events(id) ON DELETE SET NULL,
  vendor VARCHAR(200),
  recipient VARCHAR(200),
  department VARCHAR(120),
  notes TEXT,
  performed_by VARCHAR(120),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Kit tracing: a line may concern one component of a kit, and component lines made by a
-- whole-kit issue/return point at the kit-level line.
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS component_id UUID REFERENCES kit_components(id) ON DELETE CASCADE;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS parent_txn_id UUID REFERENCES transactions(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_transactions_component ON transactions(component_id);
CREATE INDEX IF NOT EXISTS idx_transactions_parent ON transactions(parent_txn_id);

CREATE INDEX IF NOT EXISTS idx_transactions_recipient ON transactions(recipient);

-- Units of measurement an item may be received / issued / returned in (base unit is
-- always allowed). Created once; existing items are backfilled with their base unit plus
-- every unit they were already used with, so nothing that works today stops working.
-- Admins can then trim the list per item. The guard keeps a restart from re-adding units
-- that were deliberately removed.
DO $$ BEGIN
  IF to_regclass('public.item_units') IS NULL THEN
    CREATE TABLE item_units (
      item_id UUID NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      unit_id UUID NOT NULL REFERENCES units(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (item_id, unit_id)
    );
    CREATE INDEX idx_item_units_unit ON item_units(unit_id);

    INSERT INTO item_units (item_id, unit_id)
      SELECT id, base_unit_id FROM items WHERE base_unit_id IS NOT NULL
      UNION
      SELECT item_id, unit_id FROM transactions WHERE unit_id IS NOT NULL
      ON CONFLICT DO NOTHING;
  END IF;
END $$;

-- Per-item conversion: how many base units ONE of this unit is for THIS item (a box of pens
-- is not a box of screws). NULL = use the unit's default factor.
ALTER TABLE item_units ADD COLUMN IF NOT EXISTS conversion_factor NUMERIC(12,4)
  CHECK (conversion_factor IS NULL OR conversion_factor > 0);

-- Exact inverse of a per-item factor: how many of this unit make ONE of the item's base unit
-- (a pack-counted tissue item: Piece = 48, meaning 1 piece = 1/48 pack exactly). NULL = the unit
-- is converted with conversion_factor as before. Purely additive: nothing is rewritten.
ALTER TABLE item_units ADD COLUMN IF NOT EXISTS units_per_base NUMERIC(14,4)
  CHECK (units_per_base IS NULL OR units_per_base > 0);

-- Stock and ledger quantities (and per-item factors) were NUMERIC(.,4). A fraction such as
-- 1 piece = 1/48 pack (0.0208333...) cannot live in 4 decimals: it became 0.0208, so 6 packs
-- showed as 288.46 pieces and 48 pieces issued did not equal 1 pack. Widen them to 10 decimals.
-- Existing values are kept as they are (4-decimal numbers are valid 10-decimal numbers); a column
-- that is already wide enough is skipped, so a restart does nothing.
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('items', 'quantity'),
      ('transactions', 'quantity'),
      ('item_units', 'conversion_factor')
    ) AS t(tbl, col)
  LOOP
    IF COALESCE((
         SELECT numeric_scale FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = r.tbl AND column_name = r.col
       ), 10) < 10 THEN
      EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE NUMERIC(22,10)', r.tbl, r.col);
    END IF;
  END LOOP;
END $$;

-- Only one base unit may exist (stock is stored in it). Skipped, not failed, if an old
-- database already holds several; the API refuses to create more either way.
DO $$ BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS uq_units_single_base ON units (is_base) WHERE is_base;
EXCEPTION WHEN others THEN NULL;
END $$;

-- Speeds up outstanding-balance maths and per-item history as the ledger grows
CREATE INDEX IF NOT EXISTS idx_transactions_item_recipient ON transactions(item_id, recipient, department);
CREATE INDEX IF NOT EXISTS idx_transactions_created_desc ON transactions(created_at DESC);

-- Company branding (name + site location). Key/value so more settings can be added later
-- without another migration. Nothing is inserted: the app falls back to its old titles until
-- an admin sets a name, so existing installs look exactly as before after the update.
CREATE TABLE IF NOT EXISTS app_settings (
  key VARCHAR(60) PRIMARY KEY,
  value TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Faulty-item register. Purely additive: it never changes stock numbers or the ledger.
-- usability: 'usable' = still fit to issue (with the workaround noted), 'unusable' = out of service.
-- quantity_affected is in the item's base unit (sets for kits, pieces for a kit piece).
CREATE TABLE IF NOT EXISTS item_faults (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id UUID NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  component_id UUID REFERENCES kit_components(id) ON DELETE SET NULL,
  description TEXT NOT NULL,
  usability VARCHAR(20) NOT NULL DEFAULT 'usable' CHECK (usability IN ('usable', 'unusable')),
  workaround TEXT,
  quantity_affected NUMERIC(14,4) NOT NULL DEFAULT 1 CHECK (quantity_affected > 0),
  found_with VARCHAR(200),
  status VARCHAR(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  reported_by VARCHAR(120),
  reported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolution VARCHAR(30) CHECK (resolution IS NULL OR resolution IN ('repaired', 'replaced', 'written_off', 'no_fault')),
  resolution_notes TEXT,
  resolved_by VARCHAR(120),
  resolved_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_item_faults_item ON item_faults(item_id);
CREATE INDEX IF NOT EXISTS idx_item_faults_status ON item_faults(status, reported_at DESC);

-- Missing & unaccounted stock share the fault register (one page, one table). Additive only: every existing row becomes
-- kind = 'fault', so nothing about today's faults changes. None of these records ever changes stock or the ledger.
--   kind         'fault' (broken) | 'missing' (known to be gone: lost, not returned) | 'unaccounted' (a gap nobody can explain yet)
--   returned_by  who brought a missing / unaccounted piece back (set when it is found or replaced)
--   resolution   gains 'found' (turned up and went back to the store); 'replaced' / 'written_off' / 'no_fault' stay as they were
-- The resolution CHECK is unnamed on old installs, so it is found and rebuilt only when it does not yet allow 'found'.
-- A failure here is a warning, never a stop: the app (and the existing faults) keep working.
DO $$ BEGIN
  ALTER TABLE item_faults ADD COLUMN IF NOT EXISTS kind VARCHAR(20) NOT NULL DEFAULT 'fault'
    CHECK (kind IN ('fault', 'missing', 'unaccounted'));
  ALTER TABLE item_faults ADD COLUMN IF NOT EXISTS returned_by VARCHAR(200);
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'item_faults'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%resolution%' AND pg_get_constraintdef(oid) NOT LIKE '%found%'
  ) THEN
    EXECUTE (
      SELECT 'ALTER TABLE item_faults DROP CONSTRAINT ' || quote_ident(conname)
      FROM pg_constraint
      WHERE conrelid = 'item_faults'::regclass AND contype = 'c'
        AND pg_get_constraintdef(oid) LIKE '%resolution%' AND pg_get_constraintdef(oid) NOT LIKE '%found%'
      LIMIT 1
    );
    ALTER TABLE item_faults ADD CONSTRAINT item_faults_resolution_check
      CHECK (resolution IS NULL OR resolution IN ('repaired', 'replaced', 'written_off', 'no_fault', 'found'));
  END IF;
  CREATE INDEX IF NOT EXISTS idx_item_faults_kind ON item_faults (kind, status, reported_at DESC);
EXCEPTION WHEN others THEN
  RAISE WARNING 'missing / unaccounted tracking could not be added to item_faults: %', SQLERRM;
END $$;

-- Optional stock movements from the register (a tick box chosen each time; see services/faultStock.js). Additive only:
-- every existing record starts at 0 (it never moved stock) and every existing ledger line has no fault_id.
--   item_faults.stock_held      how much this record currently keeps off the shelf
--   item_faults.stock_returned  how much was added back when it was closed (so Reopen can offer to take it off again)
--   transactions.fault_id       the record a 'missing' / 'unaccounted' / 'found' line was made from (no foreign key, on
--                               purpose: restoring an older backup stays possible)
DO $$ BEGIN
  ALTER TABLE item_faults ADD COLUMN IF NOT EXISTS stock_held NUMERIC(22,10) NOT NULL DEFAULT 0;
  ALTER TABLE item_faults ADD COLUMN IF NOT EXISTS stock_returned NUMERIC(22,10) NOT NULL DEFAULT 0;
  ALTER TABLE transactions ADD COLUMN IF NOT EXISTS fault_id UUID;
  CREATE INDEX IF NOT EXISTS idx_transactions_fault ON transactions (fault_id) WHERE fault_id IS NOT NULL;
EXCEPTION WHEN others THEN
  RAISE WARNING 'register stock movements could not be set up: %', SQLERRM;
END $$;

-- Two more quantities that are measured in an item's base unit and so must be able to hold a converted value. When an
-- administrator changes what an item is counted in (10 pieces -> 0.2083 pack, see services/baseUnitChange.js), a reorder level
-- or a fault quantity needs the same 10 decimals as the stock itself. Existing values are kept exactly (a 4-decimal number is a
-- valid 10-decimal number); a column that is already wide enough is skipped, so a restart does nothing. A failure here is a
-- warning, never a stop: the app (and the unit conversion, which then rounds to 4 decimals) keeps working.
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES ('items', 'reorder_level'), ('item_faults', 'quantity_affected')) AS t(tbl, col)
  LOOP
    IF COALESCE((
         SELECT numeric_scale FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = r.tbl AND column_name = r.col
       ), 10) < 10 THEN
      EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE NUMERIC(22,10)', r.tbl, r.col);
    END IF;
  END LOOP;
EXCEPTION WHEN others THEN
  RAISE WARNING 'reorder level / fault quantity could not be widened: %', SQLERRM;
END $$;

-- Categories as real, editable records (rename / merge / remove-when-empty).
-- items.category stays plain text so every existing query, export and SKU rule keeps working;
-- this table only adds a stable list (including categories with no items yet). It starts empty
-- and is filled from the items on first use, so this statement changes no existing data.
CREATE TABLE IF NOT EXISTS categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(100) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_categories_name ON categories (lower(name));

-- Reusable recipients (people stock is issued to). transactions.recipient / department stay as
-- text on every ledger line (so balances, returns and exports are untouched); this table is the
-- pick-list. It is filled from the existing ledger on first use. department = default for the
-- next issue only.
CREATE TABLE IF NOT EXISTS recipients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(200) NOT NULL,
  department VARCHAR(120),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_recipients_name ON recipients (lower(name));
-- When a person was switched to their current department WITHOUT moving their past records: records from before
-- this moment under another department are intentional, not a mistake to repair. NULL = never (nothing changes).
ALTER TABLE recipients ADD COLUMN IF NOT EXISTS department_since TIMESTAMPTZ;
-- ---- integrity & speed (additive; nothing existing is rewritten) ----------------------------------
-- Stock can never be negative. Added only when no row breaks it today, so an install that already holds
-- a bad number keeps starting (it is skipped, not failed) and can be fixed first.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'items_quantity_nonneg' AND conrelid = 'items'::regclass)
     AND NOT EXISTS (SELECT 1 FROM items WHERE quantity < 0) THEN
    ALTER TABLE items ADD CONSTRAINT items_quantity_nonneg CHECK (quantity >= 0);
  END IF;
EXCEPTION WHEN others THEN NULL;
END $$;

-- Recipient look-ups compare lower(btrim(recipient)); without a matching index they scan the whole ledger.
CREATE INDEX IF NOT EXISTS idx_transactions_recipient_norm ON transactions (lower(btrim(recipient)));
CREATE INDEX IF NOT EXISTS idx_events_start ON events (start_date);

-- ---- multiple sites (stores / locations) -----------------------------------------------------------
-- One company, several sites. Each ITEM belongs to exactly one site, so stock, kit contents, ledger lines
-- (through their item), faults and outstanding balances are separated per site without touching any of the
-- existing stock maths. Events belong to a site too. Staff accounts are tied to one site; admins choose.
-- Categories, units and recipients stay company-wide. Everything here is additive and idempotent:
-- on an existing install ALL current data lands in one default site, so nothing changes for anybody.
CREATE TABLE IF NOT EXISTS sites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(120) NOT NULL,
  address VARCHAR(200),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_sites_name ON sites (lower(name));

-- The default site: named after the old "Site location" branding setting when there is one.
INSERT INTO sites (name)
SELECT COALESCE(
  NULLIF(left(btrim((SELECT value FROM app_settings WHERE key = 'site_location')), 120), ''),
  'Main Site'
)
WHERE NOT EXISTS (SELECT 1 FROM sites);

ALTER TABLE users ADD COLUMN IF NOT EXISTS site_id UUID REFERENCES sites(id) ON DELETE RESTRICT;
ALTER TABLE items ADD COLUMN IF NOT EXISTS site_id UUID REFERENCES sites(id) ON DELETE RESTRICT;
ALTER TABLE events ADD COLUMN IF NOT EXISTS site_id UUID REFERENCES sites(id) ON DELETE RESTRICT;

-- Backfill: everything that exists today belongs to the first (default) site. Staff are assigned to it too;
-- admins stay unassigned (they pick the site they are working in).
UPDATE items SET site_id = (SELECT id FROM sites ORDER BY created_at, id LIMIT 1) WHERE site_id IS NULL;
UPDATE events SET site_id = (SELECT id FROM sites ORDER BY created_at, id LIMIT 1) WHERE site_id IS NULL;
UPDATE users SET site_id = (SELECT id FROM sites ORDER BY created_at, id LIMIT 1) WHERE site_id IS NULL AND role = 'staff';

-- A SKU is now unique PER SITE (the same product can be stocked at several sites under the same code).
-- The new index is created before the old global constraint is dropped, inside the same transaction.
CREATE UNIQUE INDEX IF NOT EXISTS uq_items_site_sku ON items (site_id, sku);
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'items_sku_key' AND conrelid = 'items'::regclass) THEN
    ALTER TABLE items DROP CONSTRAINT items_sku_key;
  END IF;
END $$;

-- Every item and event must have a site (guarded: only once nothing is left without one).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM items WHERE site_id IS NULL) THEN
    ALTER TABLE items ALTER COLUMN site_id SET NOT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM events WHERE site_id IS NULL) THEN
    ALTER TABLE events ALTER COLUMN site_id SET NOT NULL;
  END IF;
EXCEPTION WHEN others THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_items_site_name ON items (site_id, name);
CREATE INDEX IF NOT EXISTS idx_events_site ON events (site_id);
CREATE INDEX IF NOT EXISTS idx_users_site ON users (site_id);

-- ---- index tidy-up ---------------------------------------------------------------------------------
-- Redundant indexes only slow every stock booking down (each insert/update maintains all of them):
--   idx_transactions_item      is the leading column of idx_transactions_item_recipient
--   idx_transactions_created   is covered by idx_transactions_created_desc (b-trees scan both ways)
--   idx_items_sku              is covered by uq_items_site_sku (the old global SKU rule is gone)
--   idx_items_name             is covered by idx_items_site_name
--   idx_items_site             is covered by idx_items_site_name (site_id is its leading column)
--   idx_transactions_event     is replaced by idx_transactions_event_created below
DROP INDEX IF EXISTS idx_transactions_item;
DROP INDEX IF EXISTS idx_transactions_created;
DROP INDEX IF EXISTS idx_items_sku;
DROP INDEX IF EXISTS idx_items_name;
DROP INDEX IF EXISTS idx_items_site;
DROP INDEX IF EXISTS idx_transactions_event;
DROP INDEX IF EXISTS idx_items_category; -- every category query uses lower(btrim(category)), see below
-- Category look-ups and counts compare lower(btrim(category)); item history and event logs are read newest-first.
CREATE INDEX IF NOT EXISTS idx_items_category_norm ON items (lower(btrim(category)));
CREATE INDEX IF NOT EXISTS idx_transactions_item_created ON transactions (item_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_event_created ON transactions (event_id, created_at DESC) WHERE event_id IS NOT NULL;

-- ---- event planner (beta): what each event actually needed ---------------------------------------------
-- Feeds the Event Planner's trend data. Two nullable columns on the events table and NOTHING else:
--   attendance  head-count of the event
--   crew        JSON of people provided, e.g. {"security":46,"fm":2,"hse":2,"hvac":3,"plumbing":2,"electrical":4,
--               "generator":3,"cleaners":50}  (a role that was not recorded is simply absent)
-- Deliberately NOT a new table: a table pointing at events would make restoring an older backup fail
-- (pg_dump --clean drops events, which a table that is not in that backup would still reference).
-- Wrapped so that a failure here can only disable the planner, never stop the app from starting.
DO $$ BEGIN
  ALTER TABLE events ADD COLUMN IF NOT EXISTS attendance INTEGER;
  ALTER TABLE events ADD COLUMN IF NOT EXISTS crew JSONB;
EXCEPTION WHEN others THEN NULL;
END $$;

-- ---- event planner: set-up (pre-event) and tear-down (post-event) phases ----------------------------------
-- One more nullable column, in its OWN guarded block so it can never affect the two columns above:
--   phases      JSON of the extra work periods around the event, e.g.
--               {"setup":   {"startDate":"2026-12-04","startTime":"07:00","endDate":"2026-12-04","endTime":"19:00","crew":{...}},
--                "teardown":{"startDate":"2026-12-05","startTime":"19:00","endDate":"2026-12-06","endTime":"07:00","crew":{...}}}
-- A tear-down can finish on the next calendar day (overnight), hence an explicit end date. NULL = no phases recorded,
-- which is how every existing event stays. The event-day crew stays in the crew column, unchanged.
DO $$ BEGIN
  ALTER TABLE events ADD COLUMN IF NOT EXISTS phases JSONB;
EXCEPTION WHEN others THEN NULL;
END $$;

-- ---- event planner: which period of an event stock was issued for ---------------------------------------------
-- One more nullable column, in its OWN guarded block (a failure here can only disable the tag, never stop startup):
--   event_phase  'setup' | 'event' | 'teardown', chosen (optionally) on Issue Stock when the stock goes to an event.
-- NULL = not stated, which is how every existing line stays: the planner then works out the period from the time of
-- issue, exactly as before. The CHECK is part of the column definition, so re-running this is a no-op.
DO $$ BEGIN
  ALTER TABLE transactions ADD COLUMN IF NOT EXISTS event_phase VARCHAR(10)
    CHECK (event_phase IS NULL OR event_phase IN ('setup', 'event', 'teardown'));
EXCEPTION WHEN others THEN NULL;
END $$;

-- ---- issue hold ("do not issue") ---------------------------------------------------------------------------------
-- Some stock must never be handed out by mistake (e.g. parts that were replaced and are waiting to be disposed of).
-- A hold blocks ISSUING only; receiving, returning, editing and reports are untouched. Plain additive columns, no new
-- table (so an older backup still restores cleanly and applySchema() simply re-adds them).
--   categories.issue_hold   TRUE = every item in the category is on hold (new items in it are covered automatically)
--   items.issue_hold        NULL  = follow the category (how every existing item stays, so nothing changes today)
--                           TRUE  = on hold even if the category is not
--                           FALSE = released: may be issued even though the category is on hold
--   *_reason / *_by / *_at  why, who and when of the last change
ALTER TABLE categories ADD COLUMN IF NOT EXISTS issue_hold BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE categories ADD COLUMN IF NOT EXISTS issue_hold_reason VARCHAR(300);
ALTER TABLE categories ADD COLUMN IF NOT EXISTS issue_hold_by VARCHAR(120);
ALTER TABLE categories ADD COLUMN IF NOT EXISTS issue_hold_at TIMESTAMPTZ;
ALTER TABLE items ADD COLUMN IF NOT EXISTS issue_hold BOOLEAN;
ALTER TABLE items ADD COLUMN IF NOT EXISTS issue_hold_reason VARCHAR(300);
ALTER TABLE items ADD COLUMN IF NOT EXISTS issue_hold_by VARCHAR(120);
ALTER TABLE items ADD COLUMN IF NOT EXISTS issue_hold_at TIMESTAMPTZ;
-- when a kit's pieces were last added, removed or re-counted: "Undo" refuses entries recorded before that
ALTER TABLE items ADD COLUMN IF NOT EXISTS kit_contents_changed_at TIMESTAMPTZ;

-- stock saves already booked (kit and single item), so a retry after a lost answer is not booked twice (services/saveOnce.js)
CREATE TABLE IF NOT EXISTS kit_save_requests (
  user_key    TEXT NOT NULL,
  request_id  TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  response    JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_key, request_id)
);
CREATE INDEX IF NOT EXISTS kit_save_requests_created_idx ON kit_save_requests (created_at);

-- ---- stock counts (physical count, e.g. month end) -------------------------------------------------------------------
-- A count session lists every item of a site, records what was physically counted, and - once an administrator approves -
-- posts the differences as ADJUSTMENTS with a required reason. Nothing here touches the transactions ledger (receive / issue /
-- return, outstanding balances and reports are unchanged); the audit trail lives in these two tables, which keep their own
-- copy of the item name / SKU / category / unit so a closed count still reads correctly years later.
--   status: open (counting) -> submitted (admin review: variances and reasons) -> closed (adjustments posted, locked)
--           or cancelled (nothing posted). Only ONE open/submitted count per site at a time.
--   system_qty   the in-store quantity at the moment the item was counted (a recount refreshes it). The adjustment is the
--                RELATIVE difference (counted - system_qty), so any stock movement after the count is never overwritten.
--   first_counted_qty keeps the very first count when a recount changed it.
CREATE TABLE IF NOT EXISTS stock_counts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id UUID NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  name VARCHAR(120) NOT NULL,
  count_date DATE NOT NULL,
  blind BOOLEAN NOT NULL DEFAULT TRUE,
  category VARCHAR(120),
  notes VARCHAR(500),
  status VARCHAR(12) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'submitted', 'closed', 'cancelled')),
  started_by VARCHAR(120),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  submitted_by VARCHAR(120),
  submitted_at TIMESTAMPTZ,
  closed_by VARCHAR(120),
  closed_at TIMESTAMPTZ,
  cancelled_by VARCHAR(120),
  cancelled_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_counts_one_active ON stock_counts (site_id) WHERE status IN ('open', 'submitted');
CREATE INDEX IF NOT EXISTS idx_stock_counts_site_date ON stock_counts (site_id, count_date DESC, started_at DESC);

CREATE TABLE IF NOT EXISTS stock_count_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  count_id UUID NOT NULL REFERENCES stock_counts(id) ON DELETE CASCADE,
  item_id UUID REFERENCES items(id) ON DELETE SET NULL, -- kept (with its copied name) if the item is deleted later, so the audit record survives
  item_name VARCHAR(200) NOT NULL,
  sku VARCHAR(80),
  category VARCHAR(120),
  unit VARCHAR(30),
  system_qty NUMERIC(24,10) NOT NULL,
  counted_qty NUMERIC(24,10),
  first_counted_qty NUMERIC(24,10),
  counted_by VARCHAR(120),
  counted_at TIMESTAMPTZ,
  reason VARCHAR(30),
  note VARCHAR(300),
  adjustment NUMERIC(24,10),
  qty_before NUMERIC(24,10),
  qty_after NUMERIC(24,10),
  applied_at TIMESTAMPTZ,
  UNIQUE (count_id, item_id)
);
CREATE INDEX IF NOT EXISTS idx_stock_count_lines_item ON stock_count_lines (item_id) WHERE applied_at IS NOT NULL;

-- ---- audit log: who changed what, when (admin / manager only operations) ---------------------------------------------
-- One APPEND-ONLY table. Every privileged change (users, sites, items, events, units, categories, stock-count approval,
-- issue holds, backups, settings ...) writes one row, inside the same transaction as the change itself, so the two can
-- never disagree. Rows are never updated or deleted: a trigger refuses it (even for the application's own database
-- user), and a restore keeps the rows that were written after the backup was taken (see routes/backup.js).
--   * no foreign keys on purpose: the record must outlive the user, site, item ... it describes, so the person, site and
--     the thing changed are copied in as text (actor_*, site_name, entity_label)
--   * action     machine code such as 'user.role_changed' (the list lives in services/audit.js)
--   * summary    the sentence shown on screen, written when the change happened
--   * changes    { field: { from, to } } for edits; details holds anything else worth knowing (never a secret)
CREATE TABLE IF NOT EXISTS audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  actor_id UUID,
  actor_username VARCHAR(50),
  actor_name VARCHAR(120),
  actor_role VARCHAR(20),
  action VARCHAR(60) NOT NULL,
  category VARCHAR(30) NOT NULL,
  outcome VARCHAR(10) NOT NULL DEFAULT 'success' CHECK (outcome IN ('success', 'failure')),
  entity_type VARCHAR(30),
  entity_id VARCHAR(120),
  entity_label VARCHAR(300),
  site_id UUID,
  site_name VARCHAR(120),
  summary VARCHAR(600) NOT NULL,
  changes JSONB,
  details JSONB,
  ip VARCHAR(64),
  user_agent VARCHAR(300)
);
CREATE INDEX IF NOT EXISTS idx_audit_log_time ON audit_log (occurred_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_actor ON audit_log (actor_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_category ON audit_log (category, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_entity ON audit_log (entity_type, entity_id, occurred_at DESC);

CREATE OR REPLACE FUNCTION audit_log_append_only() RETURNS trigger AS $fn$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only: % is not allowed', TG_OP USING ERRCODE = '42501';
END;
$fn$ LANGUAGE plpgsql;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'audit_log_no_update_delete' AND tgrelid = 'audit_log'::regclass) THEN
    CREATE TRIGGER audit_log_no_update_delete BEFORE UPDATE OR DELETE ON audit_log
      FOR EACH ROW EXECUTE FUNCTION audit_log_append_only();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'audit_log_no_truncate' AND tgrelid = 'audit_log'::regclass) THEN
    CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
      FOR EACH STATEMENT EXECUTE FUNCTION audit_log_append_only();
  END IF;
END $$;

-- ---- retire recipient_audit ------------------------------------------------------------------------------------------
-- The old recipient-only history table was written but never shown anywhere; audit_log replaces it. Its rows are copied
-- into audit_log (same id, so running this again - e.g. after restoring an older backup - never duplicates), then the
-- table is dropped. Rows that audit_log already recorded for the same save are not copied twice. If anything fails,
-- the table is left exactly as it was and the app still starts.
DO $$ BEGIN
  IF to_regclass('public.recipient_audit') IS NOT NULL THEN
    INSERT INTO audit_log
      (id, occurred_at, actor_name, action, category, entity_type, entity_id, entity_label, summary, changes, details)
    SELECT r.id, r.created_at, left(r.performed_by, 120),
      CASE r.action WHEN 'merge' THEN 'recipient.merged' WHEN 'department_rename' THEN 'department.renamed'
                    ELSE 'recipient.updated' END,
      'people', 'recipient', r.recipient_id::text, r.recipient_name,
      left(CASE r.action
             WHEN 'merge' THEN format('Merged "%s" into "%s"', r.old_name, r.recipient_name)
             WHEN 'department_rename' THEN format('Renamed the department "%s" to "%s" (%s)', r.old_department, r.new_department, r.recipient_name)
             ELSE format('Edited the recipient "%s"', r.recipient_name)
           END, 600),
      NULLIF(jsonb_strip_nulls(jsonb_build_object(
        'Name', CASE WHEN r.old_name IS NOT NULL THEN jsonb_build_object('from', r.old_name, 'to', r.recipient_name) END,
        'Department', CASE WHEN r.old_department IS DISTINCT FROM r.new_department AND r.new_department IS NOT NULL
                           THEN jsonb_build_object('from', r.old_department, 'to', r.new_department) END)), '{}'::jsonb),
      jsonb_build_object('ledgerLinesUpdated', r.ledger_lines_updated, 'copiedFrom', 'earlier recipient history')
    FROM recipient_audit r
    WHERE NOT EXISTS (
      SELECT 1 FROM audit_log a
      WHERE a.category = 'people' AND a.actor_id IS NOT NULL AND a.actor_name = r.performed_by
        AND a.occurred_at >= r.created_at AND a.occurred_at < r.created_at + INTERVAL '10 seconds')
    ON CONFLICT (id) DO NOTHING;
    DROP TABLE recipient_audit;
  END IF;
EXCEPTION WHEN others THEN
  RAISE WARNING 'recipient_audit was kept (could not copy it into audit_log): %', SQLERRM;
END $$;

-- ---- recovered-parts register -------------------------------------------------------------------------------------------
-- Parts that a department swaps out during a repair come back to the store and wait there until management disposes of them
-- or exchanges them with the supplier. Nothing new is needed for the stock itself (they are ordinary items, received and
-- issued through the ordinary ledger); this only adds the facts that make the waiting stock trackable. Plain additive
-- columns and NO new table, so an older backup still restores cleanly and applySchema() simply re-adds them.
--   categories.track_returns   TRUE = items in this category are recovered parts: they appear in the Recovered Parts register
--                              (pending by department / age) and can be recorded as disposed or exchanged.
--                              Set ONCE, when the column is first created, for a category already called "Replaced Parts", "Returned Parts" or "Recovered Parts"
--                              so an existing install works straight away; after that an administrator decides (a restart
--                              never switches it back on).
--   transactions.reference     work-order / job-card number of the repair (receipt) or the approval / exchange note number
--                              (disposal)
--   transactions.equipment     what the part came off (e.g. "Generator 3")
--   transactions.counterparty  who handed the part in (receipt) or who authorised / collected it (disposal)
-- A part received FROM A DEPARTMENT is an ordinary 'receive' line with source = 'department' and the department filled in.
-- A part disposed of / exchanged is an ordinary 'issue' line with source = 'disposed' / 'exchanged' and NO recipient, so it
-- never shows up as stock that is "out" with somebody, and stock still equals receipts minus issues.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'categories' AND column_name = 'track_returns'
  ) THEN
    ALTER TABLE categories ADD COLUMN track_returns BOOLEAN NOT NULL DEFAULT FALSE;
    UPDATE categories SET track_returns = TRUE
      WHERE lower(btrim(name)) IN ('replaced parts', 'replaced part', 'returned parts', 'replaced-parts', 'recovered parts', 'recovered part');
  END IF;
EXCEPTION WHEN others THEN
  RAISE WARNING 'recovered-parts tracking flag could not be added: %', SQLERRM;
END $$;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS reference VARCHAR(120);
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS equipment VARCHAR(160);
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS counterparty VARCHAR(200);
CREATE INDEX IF NOT EXISTS idx_transactions_parts_source ON transactions (source, created_at DESC)
  WHERE source IN ('department', 'disposed', 'exchanged');
-- What happens to a recovered part is decided after it arrives (reuse / repair / exchange / dispose). All additive and
-- nullable: existing rows are untouched and simply read as "awaiting assessment".
--   assessment      on a receipt: quantities per decision, e.g. {"reuse": 5, "dispose": 3}
--   source_txn_id   on an outgoing line: the receipt it took from; on a return from repair: the 'repair' line
--   from_condition  on an outgoing line: which assessed quantity it used
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS assessment JSONB;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS source_txn_id UUID;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS from_condition VARCHAR(12);
CREATE INDEX IF NOT EXISTS idx_transactions_source_txn ON transactions (source_txn_id) WHERE source_txn_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_transactions_reissued ON transactions (item_id) WHERE source = 'reissued';
-- "Out for repair" is asked for on every Recovered Parts view and by the menu badge; without this it reads the whole ledger.
CREATE INDEX IF NOT EXISTS idx_transactions_repair ON transactions (item_id) WHERE type = 'issue' AND source = 'repair';

-- Admin "effective date & time" for stock movements. Staff always record "now"; an administrator may record a movement as
-- of an earlier moment (e.g. stock issued last night, entered this morning). Every report, history and balance already
-- reads transactions.created_at, so the chosen moment IS created_at; the real moment of entry is kept in recorded_at
-- (NULL = never re-dated, created_at is the real entry time). Additive and nullable: existing rows are untouched.
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS recorded_at TIMESTAMPTZ;
-- The server sets app.effective_at (transaction-local, admins only) and this trigger stamps every ledger line written in
-- that transaction, so no INSERT site (single, bulk, kit, return) can forget it. With the setting absent it does nothing.
CREATE OR REPLACE FUNCTION transactions_effective_time() RETURNS trigger AS $fn$
DECLARE v TEXT;
BEGIN
  v := current_setting('app.effective_at', true);
  IF v IS NOT NULL AND v <> '' THEN
    NEW.recorded_at := NOW();
    NEW.created_at := v::timestamptz;
  END IF;
  RETURN NEW;
END;
$fn$ LANGUAGE plpgsql;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'transactions_effective_time_ins' AND tgrelid = 'transactions'::regclass) THEN
    CREATE TRIGGER transactions_effective_time_ins BEFORE INSERT ON transactions
      FOR EACH ROW EXECUTE PROCEDURE transactions_effective_time();
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_transactions_recorded_at ON transactions (recorded_at) WHERE recorded_at IS NOT NULL;

-- Kit piece history: when a set is OPENED (its pieces become loose) or loose pieces are REPACKED into complete sets, the
-- ledger gets no line (nothing was issued, returned or received). This append-only table records those two events, one row per
-- piece, so a piece's history can explain why it moved between "in a set" and "loose". It is purely informational: nothing in
-- stock, outstanding or report maths reads it. It deliberately has NO foreign keys: a backup made before this table existed
-- has no DROP for it, so a key into kit_components / items would stop that backup from being restored (psql cannot drop the
-- referenced table). The app removes a deleted piece's / kit's rows itself, and every read ignores rows whose piece is gone.
--   kind        'opened' | 'repacked'
--   reason      what caused it: 'issue' | 'fault' (opened) / 'return' | 'receive' | 'fault' | 'manual' (repacked)
--   sets        how many sets were opened / formed in that one operation
--   quantity    pieces of THIS piece that moved (= sets x quantity per set)
--   batch_id    shared by every piece row written by one operation, so the kit-level view can show one line per operation
CREATE TABLE IF NOT EXISTS kit_piece_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kit_id UUID NOT NULL,
  component_id UUID NOT NULL,
  kind VARCHAR(10) NOT NULL CHECK (kind IN ('opened', 'repacked')),
  reason VARCHAR(12),
  sets INTEGER NOT NULL CHECK (sets > 0),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  batch_id UUID NOT NULL,
  performed_by VARCHAR(120),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_kit_piece_events_component ON kit_piece_events (component_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_kit_piece_events_kit ON kit_piece_events (kit_id, created_at DESC);
-- The ledger lines of the save that caused the event (an issued piece, a return, a received piece), so that when an administrator
-- deletes that entry the note goes with it instead of describing something that never happened. A plain list of ids, no foreign
-- key, for the same reason as above. NULL for notes written before this column existed and for a manual "Repack" (no ledger line).
ALTER TABLE kit_piece_events ADD COLUMN IF NOT EXISTS txn_ids UUID[];
-- a database that already ran the first version of this table has the two keys: drop them (idempotent; nothing else depends on them)
DO $$
BEGIN
  ALTER TABLE kit_piece_events DROP CONSTRAINT IF EXISTS kit_piece_events_kit_id_fkey;
  ALTER TABLE kit_piece_events DROP CONSTRAINT IF EXISTS kit_piece_events_component_id_fkey;
EXCEPTION WHEN others THEN
  RAISE WARNING 'kit_piece_events keys could not be dropped: %', SQLERRM;
END $$;
-- optional "return by" date on an issue line: drives the due-soon / overdue reminders (services/dueDates.js)
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS due_date DATE;
CREATE INDEX IF NOT EXISTS idx_transactions_due ON transactions (due_date) WHERE due_date IS NOT NULL;

-- ---- event stock requests: what was asked for, to compare with what was issued -----------------------------------------
-- One nullable column on events (no new table, so an older backup still restores cleanly), in its OWN guarded block so a
-- failure here can only disable the monitor, never stop the app. Monitoring only: nothing in stock maths reads it.
--   stock_requests  {"version":1,"warnAt":80,"lines":[{"itemId","unitId","unitQuantity","note","itemName","sku"}],
--                    "updatedBy","updatedAt"}
DO $$ BEGIN
  ALTER TABLE events ADD COLUMN IF NOT EXISTS stock_requests JSONB;
EXCEPTION WHEN others THEN
  RAISE WARNING 'event stock requests column could not be added: %', SQLERRM;
END $$;
`

/** Apply the schema using a pg client or pool. */
export async function applySchema(db) {
  await db.query(SQL)
}
