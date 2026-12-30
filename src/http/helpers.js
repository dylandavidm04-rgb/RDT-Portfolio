"use strict";

const MAX_BODY_BYTES = 1024 * 1024;

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function json(response, status, value, extraHeaders = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    ...extraHeaders
  });
  response.end(JSON.stringify(value));
}

async function readJson(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw httpError(413, "El cuerpo de la solicitud es demasiado grande.");
    }
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Se esperaba un objeto JSON.");
    }
    return value;
  } catch {
    throw httpError(400, "El cuerpo debe ser JSON válido.");
  }
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function isSameOriginUrl(rawValue, host) {
  if (typeof rawValue !== "string" || !rawValue.trim() || !host) return false;
  let parsed;
  try {
    parsed = new URL(rawValue);
  } catch {
    return false;
  }
  return parsed.host === host && ["http:", "https:"].includes(parsed.protocol);
}

function validateOrigin(request) {
  const fetchSite = typeof request.headers["sec-fetch-site"] === "string"
    ? request.headers["sec-fetch-site"].trim().toLowerCase()
    : "";
  if (fetchSite === "cross-site") return false;
  if (SAFE_METHODS.has(request.method)) return true;

  const host = request.headers.host;
  const originHeader = request.headers.origin;
  if (typeof originHeader === "string" && originHeader.trim()) {
    return isSameOriginUrl(originHeader, host);
  }
  const refererHeader = request.headers.referer;
  if (typeof refererHeader === "string" && refererHeader.trim()) {
    return isSameOriginUrl(refererHeader, host);
  }
  return false;
}

function validateJsonContentType(request) {
  if (SAFE_METHODS.has(request.method)) return true;
  const contentType = request.headers["content-type"];
  if (typeof contentType !== "string") return false;
  const mimeType = contentType.split(";", 1)[0].trim().toLowerCase();
  return mimeType === "application/json";
}

/**
 * Decodifica un parámetro de ruta URL de forma segura, devolviendo HTTP 400 si
 * el percent-encoding es inválido.
 */
function decodeRouteParam(value) {
  try {
    return decodeURIComponent(value).trim();
  } catch {
    throw httpError(400, "Parámetro de ruta no válido.");
  }
}

module.exports = {
  MAX_BODY_BYTES,
  decodeRouteParam,
  httpError,
  json,
  readJson,
  validateJsonContentType,
  validateOrigin
};
