# Faults & Missing stock lines: report and audit wording tidy

- **Ledger export overview:** "Transactions" counted the stock lines made from Faults & Missing, but "Received" and
  "Issued" left them out, so the figures did not add up. A new line, **Faults & Missing stock lines**, now shows
  them (only when there are any).
- **Audit log:** the two stock entries were named "Missing / unaccounted stock taken off" and "Found stock added back",
  yet they are also written for out-of-service faults and for repaired / replaced / recorded-in-error closes.
  They now read **Stock taken off (Faults & Missing)** and **Stock added back (Faults & Missing)**.

No database change, no change to stock behaviour. Old audit entries show the new wording automatically.

## Files
Backend: `services/exports.js`, `services/audit.js`.
