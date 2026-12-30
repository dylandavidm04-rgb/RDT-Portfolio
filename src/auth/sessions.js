"use strict";

const crypto = require("node:crypto");
const net = require("node:net");

const SESSION_DURATION_MS = 8 * 60 * 60 * 1000;

function getTrustedProxyHops() {
  const raw = String(process.env.TRUST_PROXY || "").trim().toLowerCase();
  if (raw === "true") return 1;
  if (/^\d+$/.test(raw)) return Number.parseInt(raw, 10);
  return 0;
}

function normalizeIpCandidate(value) {
  if (typeof value !== "string") return "";
  let candidate = value.trim();
  if (candidate.startsWith("[") && candidate.endsWith("]")) {
    candidate = candidate.slice(1, -1);
  }
  return net.isIP(candidate) ? candidate : "";
}

function extractIpFromAttemptKey(attemptKey) {
  if (typeof attemptKey !== "string" || !attemptKey) return "unknown";
  if (attemptKey.startsWith("[")) {
    try {
      const parsed = JSON.parse(attemptKey);
      if (Array.isArray(parsed) && typeof parsed[0] === "string" && parsed[0]) {
        return parsed[0];
      }
    } catch {
      const closeBracket = attemptKey.indexOf("]:");
      if (closeBracket > 1) return attemptKey.slice(1, closeBracket);
    }
  }
  const lastColon = attemptKey.lastIndexOf(":");
  if (lastColon > 0) return attemptKey.slice(0, lastColon);
  return attemptKey;
}

function isSecureRequest(request) {
  if (process.env.NODE_ENV === "production") return true;
  if (request?.socket?.encrypted) return true;
  if (getTrustedProxyHops() > 0 && request) {
    const protoHeader = request.headers?.["x-forwarded-proto"];
    if (typeof protoHeader === "string") {
      const firstProto = protoHeader.split(",")[0].trim().toLowerCase();
      if (firstProto === "https") return true;
    }
  }
  return false;
}

function extractSessionToken(request) {
  const token = (request.headers.cookie || "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith("rdt_session="))
    ?.slice("rdt_session=".length);
  return token && /^[a-f0-9]{64}$/.test(token) ? token : null;
}

function createSessionService(pool, options = {}) {
  const maxLoginAttempts = options.maxLoginAttempts || 10;
  const loginWindowMs = options.loginWindowMs || 15 * 60 * 1000;
  const loginAttempts = new Map();

  function cookieOptions(request) {
    const secureFlag = isSecureRequest(request) ? "; Secure" : "";
    return `Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(SESSION_DURATION_MS / 1000)}${secureFlag}`;
  }

  function setSessionCookie(response, token, request) {
    response.setHeader("Set-Cookie", `rdt_session=${token}; ${cookieOptions(request)}`);
  }

  function clearSessionCookie(response, request) {
    const secureFlag = isSecureRequest(request) ? "; Secure" : "";
    response.setHeader("Set-Cookie", `rdt_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secureFlag}`);
  }

  async function requestUser(request) {
    const token = extractSessionToken(request);
    if (!token) return null;
    const result = await pool.query(`
      SELECT u.id, u.username, u.name, u.farm, u.role,
        u.coordinator_type AS "coordinatorType",
        COALESCE(
          (SELECT array_agg(cf.farm ORDER BY cf.farm)
             FROM coordinator_farms cf WHERE cf.user_id = u.id),
          CASE WHEN u.farm IS NULL THEN ARRAY[]::text[] ELSE ARRAY[u.farm] END
        ) AS farms
      FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > $2
    `, [crypto.createHash("sha256").update(token).digest("hex"), Date.now()]);
    return result.rows[0] || null;
  }

  async function readUser(id) {
    const result = await pool.query(`
      SELECT u.id, u.username, u.name, u.farm, u.role,
        u.coordinator_type AS "coordinatorType",
        COALESCE(
          (SELECT array_agg(cf.farm ORDER BY cf.farm)
             FROM coordinator_farms cf WHERE cf.user_id = u.id),
          CASE WHEN u.farm IS NULL THEN ARRAY[]::text[] ELSE ARRAY[u.farm] END
        ) AS farms
      FROM users u WHERE u.id = $1
    `, [id]);
    return result.rows[0] || null;
  }

  async function createSession(userId) {
    const token = crypto.randomBytes(32).toString("hex");
    await pool.query(
      "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)",
      [crypto.createHash("sha256").update(token).digest("hex"), userId, Date.now() + SESSION_DURATION_MS]
    );
    await pool.query("DELETE FROM sessions WHERE expires_at <= $1", [Date.now()]);
    return token;
  }

  async function deleteSessionByRequest(request) {
    const token = extractSessionToken(request);
    if (!token) return;
    await pool.query(
      "DELETE FROM sessions WHERE token_hash = $1",
      [crypto.createHash("sha256").update(token).digest("hex")]
    );
  }

  function getClientIp(request) {
    const trustedHops = getTrustedProxyHops();
    if (trustedHops > 0) {
      const forwarded = request.headers?.["x-forwarded-for"];
      if (typeof forwarded === "string" && forwarded.trim()) {
        const hops = forwarded
          .split(",")
          .map((part) => part.trim())
          .filter(Boolean);
        if (hops.length > 0) {
          const index = Math.max(0, hops.length - trustedHops);
          const candidate = normalizeIpCandidate(hops[index]);
          if (candidate) return candidate;
        }
      }
    }
    return request.socket?.remoteAddress || "unknown";
  }

  function getLoginAttemptKey(request, username) {
    return JSON.stringify([getClientIp(request), String(username || "").toLowerCase()]);
  }

  function isEntryRateLimited(key, limit) {
    const now = Date.now();
    const entry = loginAttempts.get(key);
    if (!entry) return false;
    if (now >= entry.resetAt) {
      loginAttempts.delete(key);
      return false;
    }
    return entry.count >= limit;
  }

  function isLoginRateLimited(attemptKey) {
    const ip = extractIpFromAttemptKey(attemptKey);
    return isEntryRateLimited(attemptKey, maxLoginAttempts)
      || isEntryRateLimited(`ip:${ip}`, maxLoginAttempts * 4);
  }

  function bumpAttempt(key, now) {
    if (loginAttempts.size > 5000) {
      for (const [k, entry] of loginAttempts) {
        if (now >= entry.resetAt) loginAttempts.delete(k);
      }
      while (loginAttempts.size > 5000) {
        const oldestKey = loginAttempts.keys().next().value;
        if (oldestKey === undefined) break;
        loginAttempts.delete(oldestKey);
      }
    }
    const entry = loginAttempts.get(key);
    if (!entry || now >= entry.resetAt) {
      loginAttempts.set(key, { count: 1, resetAt: now + loginWindowMs });
    } else {
      entry.count += 1;
    }
  }

  function recordFailedLoginAttempt(attemptKey) {
    const now = Date.now();
    const ip = extractIpFromAttemptKey(attemptKey);
    bumpAttempt(attemptKey, now);
    bumpAttempt(`ip:${ip}`, now);
  }

  function clearLoginAttempts(attemptKey) {
    loginAttempts.delete(attemptKey);
  }

  return {
    setSessionCookie,
    clearSessionCookie,
    requestUser,
    readUser,
    createSession,
    deleteSessionByRequest,
    getClientIp,
    getLoginAttemptKey,
    isLoginRateLimited,
    recordFailedLoginAttempt,
    clearLoginAttempts
  };
}

module.exports = {
  SESSION_DURATION_MS,
  createSessionService,
  extractSessionToken
};
