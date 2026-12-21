# Kits and kit pieces received from a department

**Problem.** A department often hands back only one part of a kit (e.g. the motor of a submersible pump), or a whole
replaced kit. Receive Stock offered "Department" for ordinary items only, so kits had no department record at all.

**Now.**
- On a kit, both **Complete sets** and **Replacement pieces** offer Vendor, Head Office and **Department**. Department asks
  for the department (required) plus optional equipment, work-order reference and "handed in by", exactly as for any other
  recovered part. Each line is saved with those details (Receipt history, item ledger, exports, audit).
- **Recovered Parts → Kits & pieces** (new, read-only tab): every kit / piece handed back, newest first, with department,
  equipment, reference, who handed it in, who booked it, how much of that piece (or how many sets) is in store now, and
  whether the kit is **On hold**. Searchable (kit, piece, department, equipment, reference, people, notes).
- Pieces join the kit's loose pieces and snap into complete sets when a full set exists, as before. A kit in a held
  category (e.g. "Replaced Parts") cannot be issued, whole or by piece, until an administrator releases it.

**Unchanged / by design.**
- Kits are counted in sets and pieces, so they are not part of the assessment / reissue / repair / disposal register;
  the new tab is their trail. Ordinary items work exactly as before.
- The department is tidied to the spelling already in use; over-long details are refused (same rules as ordinary items).
- "Receive again" on a department receipt of a kit piece opens Replacement pieces with the department filled in.
- No database change: the columns already existed. Older records are untouched. The new tab only reads.

**Files.** backend: `services/partsDetails.js` (`prepareKitReceipt`), `services/kits.js` (`receivePieces`, `insertTxn`),
`services/replacedParts.js` (`kitReceipts`), `routes/transactions.js` (`/kit-receive`), `routes/replacedParts.js`
(`GET /kit-receipts`); frontend: `pages/ReceiveStock.jsx`, `pages/ReplacedParts.jsx`, `utils/api.js`;
tests: `backend/test/kitReceiveDepartment.test.js`.
