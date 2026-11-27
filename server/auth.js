const {
  randomBytes,
  scryptSync,
  timingSafeEqual
} = require("node:crypto");

const sessionDuration = 8 * 60 * 60 * 1000;
const bookingConfig = require("../scripts/booking-config");
const professionals = [...new Set(bookingConfig.units.flatMap((unit) => unit.professionals))];
const sessions = new Map();
const loginAttempts = new Map();
const cookieName = "marco_barbearia_session";
const secureCookie = process.env.COOKIE_SECURE === "true";

function hashPassword(password, salt) {
  return scryptSync(password, salt, 64);
}

function loadCredentials() {
  const adminPassword = process.env.ADMIN_PASSWORD;
  const barberPasswordsValue = process.env.BARBER_PASSWORDS;

  if (!adminPassword || !barberPasswordsValue) {
    throw new Error("Configure ADMIN_PASSWORD e BARBER_PASSWORDS no arquivo .env.");
  }

  let barberPasswords;
  try {
    barberPasswords = JSON.parse(barberPasswordsValue);
  } catch (error) {
    throw new Error("BARBER_PASSWORDS precisa ser um JSON com senha para cada profissional.", { cause: error });
  }

  if (!barberPasswords || typeof barberPasswords !== "object" || Array.isArray(barberPasswords)) {
    throw new Error("BARBER_PASSWORDS precisa ser um objeto JSON.");
  }
  const suppliedProfessionals = Object.keys(barberPasswords);
  if (professionals.some((name) => typeof barberPasswords[name] !== "string") ||
      suppliedProfessionals.some((name) => !professionals.includes(name))) {
    throw new Error(`BARBER_PASSWORDS precisa conter somente: ${professionals.join(", ")}.`);
  }

  const credentials = new Map([["Administrador", adminPassword]]);
  professionals.forEach((name) => credentials.set(name, barberPasswords[name]));

  for (const [name, password] of credentials) {
    if (password.length < 6) {
      throw new Error(`A senha configurada para ${name} deve ter pelo menos 6 caracteres.`);
    }
  }

  return new Map([...credentials].map(([name, password]) => {
    const salt = randomBytes(16);
    return [name, { salt, hash: hashPassword(password, salt) }];
  }));
}

const credentials = loadCredentials();
const dummySalt = randomBytes(16);
const dummyHash = hashPassword(randomBytes(32).toString("hex"), dummySalt);

function parseCookies(header = "") {
  return header.split(";").reduce((cookies, part) => {
    const separator = part.indexOf("=");
    if (separator > 0) {
      cookies.set(part.slice(0, separator).trim(), part.slice(separator + 1).trim());
    }
    return cookies;
  }, new Map());
}

function getSession(request) {
  const token = parseCookies(request.headers.cookie).get(cookieName);
  if (!token) return null;

  const session = sessions.get(token);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    sessions.delete(token);
    return null;
  }

  return { professional: session.professional };
}

function getAttemptRecord(address) {
  const now = Date.now();
  const record = loginAttempts.get(address);
  if (!record || record.resetAt <= now) {
    return { count: 0, resetAt: now + 15 * 60 * 1000 };
  }
  return record;
}

function login(address, professional, password) {
  const attempt = getAttemptRecord(address);
  if (attempt.count >= 10) return null;

  const account = credentials.get(professional);
  const salt = account ? account.salt : dummySalt;
  const expected = account ? account.hash : dummyHash;
  const provided = hashPassword(typeof password === "string" ? password : "", salt);
  const valid = timingSafeEqual(expected, provided) && Boolean(account);

  if (!valid) {
    loginAttempts.set(address, { ...attempt, count: attempt.count + 1 });
    return null;
  }

  loginAttempts.delete(address);
  const token = randomBytes(32).toString("base64url");
  sessions.set(token, {
    professional,
    expiresAt: Date.now() + sessionDuration
  });
  return token;
}

function clearSession(request) {
  const token = parseCookies(request.headers.cookie).get(cookieName);
  if (token) sessions.delete(token);
}

function sessionCookie(token, maxAge) {
  const parts = [
    `${cookieName}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${maxAge}`
  ];
  if (secureCookie) parts.push("Secure");
  return parts.join("; ");
}

module.exports = {
  clearSession,
  getSession,
  login,
  sessionCookie,
  sessionDuration
};
