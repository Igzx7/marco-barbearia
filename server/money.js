const MAX_SAFE_CENTS = Number.MAX_SAFE_INTEGER;

function assertCents(value, { allowZero = true } = {}) {
  if (!Number.isSafeInteger(value) || value < 0 || (!allowZero && value === 0) || value > MAX_SAFE_CENTS) {
    throw new RangeError("Valor monetário inválido em centavos.");
  }
  return value;
}

function roundDivide(numerator, denominator) {
  assertCents(numerator);
  if (!Number.isSafeInteger(denominator) || denominator <= 0) throw new RangeError("Denominador inválido.");
  return Math.floor((numerator + Math.floor(denominator / 2)) / denominator);
}

function percentage(cents, rateBps) {
  assertCents(cents);
  if (!Number.isSafeInteger(rateBps) || rateBps < 0 || rateBps > 10000) throw new RangeError("Percentual inválido.");
  return roundDivide(cents * rateBps, 10000);
}

function distribute(total, weights) {
  assertCents(total);
  if (!Array.isArray(weights) || weights.length === 0 || weights.some((weight) => !Number.isSafeInteger(weight) || weight < 0)) throw new RangeError("Pesos inválidos.");
  const weightTotal = weights.reduce((sum, weight) => sum + weight, 0);
  if (weightTotal <= 0) throw new RangeError("A soma dos pesos deve ser positiva.");
  const result = weights.map((weight) => Math.floor((total * weight) / weightTotal));
  let remainder = total - result.reduce((sum, value) => sum + value, 0);
  for (let index = 0; remainder > 0; index = (index + 1) % result.length, remainder -= 1) result[index] += 1;
  return result;
}

function commissionForItem({ netCents, rateBps, fixedCents, receivedCents = netCents }) {
  assertCents(netCents);
  assertCents(receivedCents);
  if (netCents === 0) return 0;
  const full = fixedCents == null ? percentage(netCents, rateBps) : assertCents(fixedCents);
  if (receivedCents >= netCents) return full;
  return roundDivide(full * receivedCents, netCents || 1);
}

module.exports = { MAX_SAFE_CENTS, assertCents, roundDivide, percentage, distribute, commissionForItem };
