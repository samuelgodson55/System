# Fix: Faults & Missing retries stuck on an old answer

- A refused attempt (e.g. "add back" with nothing to add back) was remembered for 15 minutes, so retrying the same
  request after the cause was fixed kept returning the old refusal. Refusals are no longer remembered.
- After a backup restore, a retry could answer "saved" for a record that no longer existed. A restore now clears the
  remembered answers, and a replay is only used while its record still exists.
- Stock arithmetic was re-checked (plain, pack-counted and kit items; new- and old-format backup restores): no change needed.

## Deploy
Back up first, then `docker compose up --build -d`. No database change; fully backward compatible.
