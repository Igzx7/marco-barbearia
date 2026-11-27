const { randomUUID } = require("node:crypto");

function recordAudit(database, event) {
  if (!event || !event.actorId || !event.action || !event.entityType || !event.entityId) throw new Error("AUDIT_FIELDS_REQUIRED");
  const operationId = event.operationId || randomUUID();
  database.prepare(`INSERT INTO financial_audit_events
    (id, operation_id, actor_id, actor_role, unit_id, action, entity_type, entity_id, before_hash, after_hash, reason, correlation_id, created_at)
    VALUES (@id, @operationId, @actorId, @actorRole, @unitId, @action, @entityType, @entityId, @beforeHash, @afterHash, @reason, @correlationId, @createdAt)`)
    .run({ id: randomUUID(), operationId, actorId: event.actorId, actorRole: event.actorRole || "UNKNOWN", unitId: event.unitId || null,
      action: event.action, entityType: event.entityType, entityId: event.entityId, beforeHash: event.beforeHash || null,
      afterHash: event.afterHash || null, reason: event.reason || null, correlationId: event.correlationId || null, createdAt: event.createdAt || new Date().toISOString() });
  return operationId;
}

module.exports = { recordAudit };
