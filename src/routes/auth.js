"use strict";

const { isValidPassword } = require("../auth/passwords");
const { json, readJson } = require("../http/helpers");

const DUMMY_SALT = "00000000000000000000000000000000";
const DUMMY_HASH = "00".repeat(64);

async function handleAuthRoutes(request, response, url, pool, sessions) {
  if (url.pathname === "/api/auth/login" && request.method === "POST") {
    const body = await readJson(request);
    const username = typeof body.username === "string" ? body.username.trim() : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (username.length > 80 || password.length > 128) {
      json(response, 401, { error: "Usuario o contraseña incorrectos." });
      return true;
    }
    const attemptKey = sessions.getLoginAttemptKey(request, username);
    if (sessions.isLoginRateLimited(attemptKey)) {
      json(response, 429, {
        error: "Demasiados intentos de inicio de sesión. Intenta de nuevo más tarde."
      });
      return true;
    }
    const accountResult = await pool.query(
      "SELECT * FROM users WHERE LOWER(username) = LOWER($1)",
      [username]
    );
    const account = accountResult.rows[0];
    const isAuthenticated = account
      ? await isValidPassword(password, account.password_salt, account.password_hash)
      : await isValidPassword(password, DUMMY_SALT, DUMMY_HASH);
    if (!account || !isAuthenticated) {
      sessions.recordFailedLoginAttempt(attemptKey);
      json(response, 401, { error: "Usuario o contraseña incorrectos." });
      return true;
    }
    sessions.clearLoginAttempts(attemptKey);

    await sessions.deleteSessionByRequest(request);
    const token = await sessions.createSession(account.id);
    sessions.setSessionCookie(response, token, request);
    json(response, 200, { user: await sessions.readUser(account.id) });
    return true;
  }

  if (url.pathname === "/api/auth/session" && request.method === "GET") {
    const user = await sessions.requestUser(request);
    json(response, 200, { user });
    return true;
  }

  if (url.pathname === "/api/auth/logout" && request.method === "POST") {
    const user = await sessions.requestUser(request);
    await sessions.deleteSessionByRequest(request);
    sessions.clearSessionCookie(response, request);
    json(response, 200, { ok: true, user: user?.id || null });
    return true;
  }

  return false;
}

module.exports = { handleAuthRoutes };
