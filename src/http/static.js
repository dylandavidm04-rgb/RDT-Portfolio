"use strict";

const fs = require("node:fs");
const path = require("node:path");

const CONTENT_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".avif": "image/avif",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp"
};

const UNSAFE_RAW_PATH = /\\|%5c|\0|%00|\.\.|%2e%2e/i;
const UNSAFE_DECODED_PATH = /\\|%5c|\0|\.\./i;

function isContainedIn(targetPath, baseDir) {
  const relative = path.relative(baseDir, targetPath);
  return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function createStaticHandler(rootDir) {
  const root = path.resolve(rootDir);
  const assetsRoot = path.resolve(root, "assets");

  function sendText(response, status, message) {
    if (response.headersSent || response.writableEnded) return;
    response.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
    response.end(message);
  }

  return async function serveStatic(request, response, url) {
    const rawRequestPath = typeof request.url === "string"
      ? request.url.split(/[?#]/, 1)[0]
      : "";
    if (UNSAFE_RAW_PATH.test(rawRequestPath) || UNSAFE_RAW_PATH.test(url.pathname)) {
      return sendText(response, 400, "Ruta no válida.");
    }

    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return sendText(response, 400, "Ruta no válida.");
    }
    if (!pathname.startsWith("/") || UNSAFE_DECODED_PATH.test(pathname)) {
      return sendText(response, 400, "Ruta no válida.");
    }

    const relativePath = pathname === "/" ? "index.html" : pathname.slice(1);
    const segments = relativePath.split("/");
    if (segments.some((segment) => !segment || segment.startsWith("."))) {
      return sendText(response, 400, "Ruta no válida.");
    }

    const isAsset = relativePath.startsWith("assets/");
    const isPublicFile = relativePath === "index.html"
      || relativePath === "service-worker.js"
      || /^assets\/(css|js)\/(?:[\w.-]+\/)*[\w.-]+\.(css|js)$/.test(relativePath)
      || /^assets\/img\/[\w.-]+\.(avif|png|webp)$/.test(relativePath);
    const baseDir = isAsset ? assetsRoot : root;
    const filePath = path.resolve(root, relativePath);
    if (!isPublicFile || !isContainedIn(filePath, baseDir)) {
      return sendText(response, 404, "No encontrado.");
    }

    let realFilePath;
    try {
      const stats = await fs.promises.stat(filePath);
      if (!stats.isFile()) {
        return sendText(response, 404, "No encontrado.");
      }
      const [realBaseDir, resolvedFilePath] = await Promise.all([
        fs.promises.realpath(baseDir),
        fs.promises.realpath(filePath)
      ]);
      if (!isContainedIn(resolvedFilePath, realBaseDir)) {
        return sendText(response, 404, "No encontrado.");
      }
      realFilePath = resolvedFilePath;
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") {
        return sendText(response, 404, "No encontrado.");
      }
      return sendText(response, 500, "Error interno al leer el archivo.");
    }

    const ext = path.extname(realFilePath).toLowerCase();
    const headers = {
      "Content-Type": CONTENT_TYPES[ext] || "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "same-origin"
    };
    if (relativePath === "index.html") {
      headers["Content-Security-Policy"] = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
    }
    if (relativePath === "index.html" || relativePath === "service-worker.js" || ext === ".css" || ext === ".js") {
      headers["Cache-Control"] = "no-cache";
    }
    if (request.method === "HEAD") {
      response.writeHead(200, headers);
      return response.end();
    }

    const stream = fs.createReadStream(realFilePath);
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      response.off("close", cleanup);
      response.off("aborted", cleanup);
      stream.off("end", cleanup);
      stream.off("close", cleanup);
      if (!stream.destroyed) stream.destroy();
    };
    response.once("close", cleanup);
    response.once("aborted", cleanup);
    stream.once("end", cleanup);
    stream.once("close", cleanup);
    stream.on("error", (error) => {
      cleanup();
      if (!response.headersSent) {
        const status = error.code === "ENOENT" ? 404 : 500;
        sendText(response, status, status === 404 ? "No encontrado." : "Error interno al leer el archivo.");
      } else if (!response.destroyed) {
        response.destroy(error);
      }
    });
    stream.once("open", () => {
      if (cleaned || response.destroyed || response.writableEnded) {
        cleanup();
        return;
      }
      response.writeHead(200, headers);
      stream.pipe(response);
    });
  };
}

module.exports = {
  CONTENT_TYPES,
  createStaticHandler
};
