function requireFinancialAccess(session) {
  if (!session || typeof session.professional !== "string") throw new Error("AUTHENTICATION_REQUIRED");
  return session.professional;
}

function canAccessProfessional(session, targetProfessional, authorizedUnits = []) {
  const actor = requireFinancialAccess(session);
  if (actor === "Administrador") return true;
  return actor === targetProfessional && authorizedUnits.length > 0;
}

function canOperateCash(session, cashPermission = false) {
  requireFinancialAccess(session);
  return session.professional === "Administrador" || cashPermission === true;
}

function assertDiscountAllowed(session, discountPercent, limitPercent = 10) {
  const actor = requireFinancialAccess(session);
  if (!Number.isFinite(discountPercent) || discountPercent < 0 || discountPercent > limitPercent) throw new Error("DISCOUNT_LIMIT_EXCEEDED");
  if (actor !== "Administrador" && discountPercent > 10) throw new Error("DISCOUNT_LIMIT_EXCEEDED");
  return true;
}

module.exports = { requireFinancialAccess, canAccessProfessional, canOperateCash, assertDiscountAllowed };
