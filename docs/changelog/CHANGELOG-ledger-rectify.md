# Admin rectify & edit ledger history

Administrators can clean up messy stock history without breaking the numbers.

## What you can do (Admin only)

On **Item detail → Change history**, each non-kit ledger line has two actions:

1. **Edit details** (pencil)  
   Change recipient, department, vendor, source, event, equipment, reference, counterparty, or notes.  
   **Quantity, type, item and stock never change.** The audit log records a field-by-field before → after.

2. **Delete entry** (trash)  
   Removes the line from history and **puts stock back** to where it was before that entry.  
   Same safety rules as before: kit lines must be corrected with a new transaction; an issue that has already been partly returned cannot be deleted until the returns are handled first; a receipt cannot be deleted if the stock has already been issued away.  
   The audit log keeps a full record of what was deleted.

## “Received on the wrong item” workflow

1. Open the item that received the stock by mistake → Change history.  
2. Delete the wrong receive (stock on that item goes back down).  
3. Open the correct item → Receive the quantity there.  

Editing details alone does not move quantity between items; that would silently rewrite history. Delete + re-receive keeps the ledger honest and every privileged action audited.

## Backend

- `PATCH /api/transactions/:id` (admin) – descriptive fields only; append-only audit action `ledger.updated`.
- Existing `DELETE /api/transactions/:id` (admin) – reverse stock via `reverseLedgerLines`, audit `ledger.deleted`.
- Existing short-window `POST /api/transactions/undo` for the person who just recorded a line is unchanged.

## Compatibility

No schema migration. Existing staff / manager flows, exports, recovered-parts register, and the 5-minute undo toast are unchanged. Kit lines could not be deleted at that time (see CHANGELOG-kit-delete.md for the change; correct with a new transaction as before).

## Review fixes (bugs found after the first version)

- **Recipient / department edits could corrupt balances.** "Who has what" is calculated per item + recipient + department, so moving one issue or return to another person left its partner behind (returns with no matching issue, wrong outstanding list). The server now refuses (409) any recipient/department change that would make a balance negative. To rename a person or department everywhere, use People / Departments management.
- **Source could be edited into/out of the recovered-parts register.** The source of a "received from department", "disposed" or "exchanged" line is now locked (400), and no other line can be turned into one. The Source field is hidden for those lines.
- **Disposal / exchange lines could not be edited at all** (the form demanded a recipient they never have). They now allow notes, reference, equipment, counterparty, event and department; recipient is hidden.
- A department-received line must keep its department.
