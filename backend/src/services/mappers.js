export function mapTxn(r) {
  return {
    id: r.id,
    itemId: r.item_id,
    type: r.type,
    quantity: Math.round(Number(r.quantity) * 1e8) / 1e8, // drop rounding dust (0.9999999984 -> 1)
    unitId: r.unit_id,
    unitQuantity: Number(r.unit_quantity),
    source: r.source,
    eventId: r.event_id,
    vendor: r.vendor,
    recipient: r.recipient,
    department: r.department,
    notes: r.notes,
    performedBy: r.performed_by,
    createdAt: r.created_at,
    // set only when an administrator recorded the line as of an earlier moment: when it was really entered
    recordedAt: r.recorded_at || null,
    // Kit tracing: set when the line concerns one component of a kit, and
    // parentTxnId links component lines created by a whole-kit issue/return
    // back to the kit-level line.
    componentId: r.component_id || null,
    componentName: r.component_name || null,
    parentTxnId: r.parent_txn_id || null,
    // event planner: the period this issue was tagged with (null = not stated)
    eventPhase: r.event_phase || null,
    dueDate: r.due_date || null, // "return by" date of an issue
    // recovered parts: what the part came off, the work-order / approval reference, and who handed it in / authorised it
    equipment: r.equipment || null,
    reference: r.reference || null,
    counterparty: r.counterparty || null,
    // set on lines made from Faults & Missing (they are corrected there)
    faultId: r.fault_id || null,
  }
}
