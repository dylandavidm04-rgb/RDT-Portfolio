/**
 * Criterio unificado de normalización, búsqueda y ranking de labores (y elementos de combobox)
 * compartido por Prereparto, Administración y Nómina.
 */

/**
 * Normaliza texto para búsqueda sin tildes ni distinción de mayúsculas.
 */
export function normalizeSearchText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Elimina ceros a la izquierda en cadenas puramente numéricas (ej. "017" -> "17", "000" -> "0").
 * Devuelve "" si la cadena no es puramente numérica.
 */
export function stripLeadingZeros(value) {
  const trimmed = String(value || "").trim();
  if (!/^\d+$/.test(trimmed)) return "";
  return trimmed.replace(/^0+(?=\d)/, "");
}

/**
 * Devuelve las variantes normalizadas de un código (incluyendo variante sin ceros a la izquierda si aplica).
 */
export function getCodeVariants(rawCode) {
  const norm = normalizeSearchText(rawCode);
  if (!norm) return [];
  const variants = [norm];
  const noZeros = stripLeadingZeros(norm);
  if (noZeros && noZeros !== norm) {
    variants.push(noZeros);
  }
  return variants;
}

/**
 * Devuelve las variantes normalizadas de una consulta (incluyendo variante sin ceros si es numérica).
 */
export function getQueryVariants(rawQuery) {
  const norm = normalizeSearchText(rawQuery);
  if (!norm) return [];
  const variants = [norm];
  const noZeros = stripLeadingZeros(norm);
  if (noZeros && noZeros !== norm) {
    variants.push(noZeros);
  }
  return variants;
}

/**
 * Resuelve el código visible (externo/SAP) de una labor, con respaldo opcional al catálogo base.
 */
export function resolveLaborCode(labor, fallbackCodeLookup = null) {
  if (!labor || typeof labor !== "object") return "";
  if (labor.externalCode !== undefined && labor.externalCode !== null) {
    return String(labor.externalCode).trim();
  }
  if (labor.sapCode !== undefined && labor.sapCode !== null) {
    return String(labor.sapCode).trim();
  }
  if (typeof fallbackCodeLookup === "function") {
    return String(fallbackCodeLookup(labor) || "").trim();
  }
  return "";
}

/**
 * Construye los campos normalizados de búsqueda, presentación y ranking para una labor.
 */
export function buildLaborSearchEntry(
  labor,
  {
    includeProcess = true,
    includeSection = true,
    includeFarm = true,
    fallbackCodeLookup = null
  } = {}
) {
  const code = resolveLaborCode(labor, fallbackCodeLookup);
  const codeVariants = getCodeVariants(code);
  const idVariants = getCodeVariants(labor?.id);
  const codeKeys = [...new Set([...codeVariants, ...idVariants])];
  const name = String(labor?.name || "").trim();
  const unit = String(labor?.unit || "").trim();
  const nameKey = normalizeSearchText(name);
  const baseLabel = unit ? `${name} (${unit})` : name;
  const label = code ? `${code} — ${baseLabel}` : baseLabel;

  const exactKeys = [
    ...codeKeys,
    nameKey,
    normalizeSearchText(label),
    normalizeSearchText(baseLabel)
  ];
  for (const variant of codeVariants) {
    if (nameKey) {
      exactKeys.push(
        normalizeSearchText(`${variant} — ${name}`),
        normalizeSearchText(`${variant} - ${name}`),
        normalizeSearchText(`${variant} ${name}`)
      );
    }
  }

  const searchParts = [...codeKeys, name, unit];
  if (includeProcess && labor?.process) searchParts.push(labor.process);
  if (includeSection) searchParts.push(labor?.coordinatorType || "Ambas secciones");
  if (includeFarm && labor?.farm) searchParts.push(labor.farm);

  return {
    value: String(labor?.id || ""),
    code,
    label,
    primaryText: name,
    secondaryText: code ? `Cód. ${code} · ${unit}` : unit,
    codeKeys,
    nameKey,
    searchText: normalizeSearchText(searchParts.filter(Boolean).join(" ")),
    exactKeys: [...new Set(exactKeys.filter(Boolean))]
  };
}

/**
 * Comprueba si todos los tokens de una consulta coinciden en cualquier orden,
 * tolerando ceros a la izquierda en tokens numéricos (ej. "017" <-> "17").
 */
export function matchesSearchTokens(entry, rawQuery) {
  const normQuery = normalizeSearchText(rawQuery);
  if (!normQuery) return true;
  const tokens = normQuery.split(" ").filter(Boolean);
  const searchText = entry?.searchText || "";
  return tokens.every((token) => {
    if (searchText.includes(token)) return true;
    const noZeros = stripLeadingZeros(token);
    return Boolean(noZeros) && noZeros !== token && searchText.includes(noZeros);
  });
}

/**
 * Comprueba si la consulta coincide de forma exacta con alguna clave de la entrada
 * (tolerando ceros a la izquierda en consultas numéricas).
 */
export function matchesExactSearchKey(entry, rawQuery) {
  const queryVariants = getQueryVariants(rawQuery);
  if (queryVariants.length === 0) return false;
  const exactKeys = Array.isArray(entry?.exactKeys) ? entry.exactKeys : [];
  return queryVariants.some((variant) => exactKeys.includes(variant));
}

/**
 * Puntúa una entrada contra una consulta:
 * -1: no coincide
 *  0: coincidencia exacta de código, ID o nombre/etiqueta
 *  1: prefijo de código o ID
 *  2: prefijo de nombre (o de etiqueta)
 *  3: coincidencia parcial (todos los tokens presentes)
 */
export function scoreSearchEntry(entry, rawQuery) {
  const normQuery = normalizeSearchText(rawQuery);
  if (!normQuery) return 0;
  if (!matchesSearchTokens(entry, normQuery)) return -1;

  const queryVariants = getQueryVariants(normQuery);
  const exactKeys = Array.isArray(entry?.exactKeys) ? entry.exactKeys : [];
  const codeKeys = Array.isArray(entry?.codeKeys) ? entry.codeKeys : exactKeys;
  const nameKey = typeof entry?.nameKey === "string" ? entry.nameKey : "";
  const searchText = entry?.searchText || "";

  if (queryVariants.some((q) => exactKeys.includes(q))) return 0;
  if (queryVariants.some((q) => codeKeys.some((key) => key.startsWith(q)))) return 1;
  if (
    (nameKey && queryVariants.some((q) => nameKey.startsWith(q)))
    || queryVariants.some((q) => exactKeys.some((key) => key.startsWith(q)))
    || (!nameKey && queryVariants.some((q) => searchText.startsWith(q)))
  ) {
    return 2;
  }
  return 3;
}

/**
 * Filtra y ordena un arreglo de labores usando el criterio unificado.
 * Si la consulta está vacía, devuelve una copia preservando el orden original.
 */
export function filterAndSortLabors(labors, query, options = {}) {
  if (!Array.isArray(labors)) return [];
  const normQuery = normalizeSearchText(query);
  if (!normQuery) return labors.slice();

  const matches = [];
  for (let index = 0; index < labors.length; index += 1) {
    const labor = labors[index];
    const entry = buildLaborSearchEntry(labor, options);
    const score = scoreSearchEntry(entry, normQuery);
    if (score < 0) continue;
    matches.push({ labor, score, index });
  }
  matches.sort((a, b) => (a.score - b.score) || (a.index - b.index));
  return matches.map((match) => match.labor);
}
