(function (root) {
  "use strict";

  const catalog = (typeof require === "function" && typeof module !== "undefined" && module.exports)
    ? require("./domain-catalog")
    : (root && root.RDT_CATALOG) || {};
  const MAX_LOTS = catalog.MAX_LOTS || 9;

  const LOCATION_PREFIX_PATTERN = /^(lotes?|sector(?:es)?|secci[oó]n(?:es)?|[aá]reas?)\s+(.+)$/i;
  const LOTE_COMPACT_PATTERN = /^(lotes?)(\d+[a-zA-Z]?)$/i;
  const BARE_LOT_TOKEN_PATTERN = /^(?:[a-zA-Z]?\d+[a-zA-Z]?(?:-[a-zA-Z0-9]+)?|\d+[a-zA-Z]?)$/;

  function canonicalPrefix(rawPrefix) {
    const lower = rawPrefix.toLowerCase();
    if (lower === "lotes") return "Lote";
    if (lower === "sectores") return "Sector";
    if (lower === "secciones") return "Sección";
    if (lower === "areas" || lower === "áreas") return "Área";
    return rawPrefix;
  }

  function normalizeSingularLocation(token) {
    const compact = token.match(LOTE_COMPACT_PATTERN);
    if (compact && compact[1].toLowerCase() === "lotes") {
      return `Lote ${compact[2]}`;
    }
    const match = token.match(LOCATION_PREFIX_PATTERN);
    if (!match) return token;
    const lower = match[1].toLowerCase();
    if (lower === "lotes" || lower === "sectores" || lower === "secciones" || lower === "areas" || lower === "áreas") {
      return `${canonicalPrefix(match[1])} ${match[2].trim()}`;
    }
    return token;
  }

  function locationKind(token) {
    const lower = token.trim().toLowerCase();
    if (/^(?:lotes?|l\.?)\s+\S/.test(lower) || /^(?:lotes?|l\.?)\d+/i.test(lower)) return "lote";
    if (/^sector(?:es)?\s+\S/.test(lower)) return "sector";
    if (/^secci[oó]n(?:es)?\s+\S/.test(lower)) return "seccion";
    if (/^[aá]reas?\s+\S/.test(lower)) return "area";
    return null;
  }

  function splitLocationTokens(rawLocation) {
    if (typeof rawLocation !== "string") return [];
    const raw = rawLocation.trim();
    if (!raw) return [];
    return raw
      .split(/(?:\s*[,;\r\n/]\s*|\s+(?:y|e|&|-)\s+)/i)
      .flatMap((part) => part.trim().replace(/(\S)\s+(lotes?\s*[a-zA-Z0-9])/gi, "$1\u0000$2").split("\u0000"))
      .map((part) => part.trim())
      .filter(Boolean);
  }

  function parseAssignedLots(rawLocation) {
    if (typeof rawLocation !== "string") return [];
    const raw = rawLocation.trim();
    if (!raw) return [];
    if (/^n\/?a$/i.test(raw)) return [raw];

    const hasHardSeparator = /[,;\r\n/]/.test(raw)
      || /\S\s+lotes?\s*[a-zA-Z0-9]/i.test(raw);
    const rawTokens = splitLocationTokens(raw);

    if (rawTokens.length <= 1) return [raw];

    const kinds = rawTokens.map(locationKind);
    const hasLoteKind = kinds.includes("lote");
    const hasQualifierKind = kinds.some((kind) => kind === "sector" || kind === "seccion" || kind === "area");
    if (hasLoteKind && hasQualifierKind) {
      return [raw];
    }

    const firstPrefixMatch = rawTokens[0].match(LOCATION_PREFIX_PATTERN)
      || rawTokens[0].match(LOTE_COMPACT_PATTERN);
    const firstKind = kinds[0];
    const inheritedPrefix = firstPrefixMatch ? canonicalPrefix(firstPrefixMatch[1]) : null;

    const allLookLikeLots = rawTokens.every((token, index) => {
      const kind = kinds[index];
      if (kind) return !firstKind || kind === firstKind;
      if (BARE_LOT_TOKEN_PATTERN.test(token)) return true;
      if (index > 0 && inheritedPrefix && /^[a-zA-Z0-9]{1,4}$/.test(token)) return true;
      return false;
    });

    if (!allLookLikeLots) {
      if (!hasHardSeparator) return [raw];
      const allStartWithLote = rawTokens.every((token) => locationKind(token) === "lote");
      if (!allStartWithLote) return [raw];
    }

    const resolved = rawTokens.map((token, index) => {
      if (index === 0) return normalizeSingularLocation(token);
      if (kinds[index]) return normalizeSingularLocation(token);
      if (inheritedPrefix && (BARE_LOT_TOKEN_PATTERN.test(token) || /^[a-zA-Z0-9]{1,4}$/.test(token))) {
        return `${inheritedPrefix} ${token}`;
      }
      return token;
    });

    const seen = new Set();
    const unique = [];
    for (const item of resolved) {
      const key = item.toLowerCase().replace(/\s+/g, " ");
      if (!seen.has(key)) {
        seen.add(key);
        unique.push(item);
      }
    }
    return unique.length > 0 ? unique : [raw];
  }

  function expandDetailsByLot(details, { resetPerformance = false, quantityValue = 0, hoursValue = null } = {}) {
    const expanded = [];
    for (const detail of details || []) {
      const isAbsent = detail.attendance === "AUSENTE";
      const lots = isAbsent ? [] : parseAssignedLots(detail.location);
      if (lots.length > 1) {
        for (const lot of lots) {
          expanded.push({
            ...detail,
            location: lot,
            quantity: resetPerformance ? quantityValue : (detail.quantity ?? ""),
            hours: resetPerformance ? hoursValue : (detail.hours ?? "")
          });
        }
      } else {
        expanded.push(
          resetPerformance
            ? { ...detail, quantity: quantityValue, hours: isAbsent ? (detail.hours ?? hoursValue) : hoursValue }
            : detail
        );
      }
    }
    return expanded;
  }

  function isEmpacadoraLocation(location) {
    if (typeof location !== "string") return false;
    const normalized = location
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
    return /\bempacadora\b/.test(normalized);
  }

  function splitLots(location) {
    if (typeof location !== "string") {
      throw Object.assign(new Error("La ubicación de la tarea no es válida."), { status: 400 });
    }
    const lots = location.split(/[,;\r\n]+/).map((lot) => lot.trim()).filter(Boolean);
    if (lots.length > MAX_LOTS) {
      throw Object.assign(new Error("La hoja RDT permite exportar hasta 9 lotes por tarea."), { status: 400 });
    }
    return lots;
  }

  const api = {
    splitLocationTokens,
    parseAssignedLots,
    expandDetailsByLot,
    splitLots,
    isEmpacadoraLocation
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.RDT_LOTS = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
