(function (root) {
  "use strict";

  function normalizeText(value) {
    return String(value || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-zA-Z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toLocaleLowerCase("es");
  }

  const LABOR_ALIASES = [
    { match: /\b(?:desmache|desmaches|desmachar|desmachando)\b/i, id: "desmache" },
    { match: /\b(?:embolse|embolses|embolsar|embolsando)\b/i, id: "embolse" },
    { match: /\b(?:repique|repicar|repicando)\b/i, id: "repique" },
    { match: /\b(?:aplicacion de fertilizante|fertilizante|fertilizacion|fertilizar|abono|abonar|abonada)\b/i, id: "fertilizante" },
    { match: /\b(?:nutricion foliar|foliar)\b/i, id: "nutricion-foliar" },
    { match: /\b(?:control de malezas|maleza|malezas|plateo|guadana|macheteada)\b/i, id: "control-malezas" },
    { match: /\b(?:drenaje limpieza|drenaje|drenajes|limpieza de canales|canales)\b/i, id: "drenaje-limpieza" },
    { match: /\b(?:control de moko erradicacion|moko erradicacion|erradicacion de moko|erradicar moko)\b/i, id: "moko-erradicacion" },
    { match: /\b(?:control de moko revision|moko revision|revision de moko|revisar moko|control de moko|moko)\b/i, id: "moko-revision" },
    { match: /\b(?:amarre apuntalado|amarre|apuntalado|apuntalamiento|apuntalar)\b/i, id: "amarre-apuntalado" },
    { match: /\b(?:guantelete)\b/i, id: "guantelete" },
    { match: /\b(?:resiembra|resembrar|siembra|sembrar)\b/i, id: "resiembra" },
    { match: /\b(?:calibracion|calibrar)\b/i, id: "calibracion" },
    { match: /\b(?:seleccion|seleccionar|seleccionando)\b/i, id: "seleccion" },
    { match: /\b(?:clasificacion|clasificar|clasificando)\b/i, id: "clasificacion" },
    { match: /\b(?:empaque|empacar|empacando)\b/i, id: "empaque" },
    { match: /\b(?:tapa|tapar|tapando)\b/i, id: "tapa" },
    { match: /\b(?:cartonero|carton)\b/i, id: "cartonero" },
    { match: /\b(?:recepcion en barcadilla|barcadilla|barquilla)\b/i, id: "recepcion-barcadilla" },
    { match: /\b(?:sello|sellar|sellado)\b/i, id: "sello" },
    { match: /\b(?:peso|pesar|pesaje)\b/i, id: "peso" },
    { match: /\b(?:m\.?\s*base|base|mesa base)\b/i, id: "m-base" },
    { match: /\b(?:ecokey|aseo y orden|aseo|limpieza general)\b/i, id: "aseo-orden" },
    { match: /\b(?:locativo|mantenimiento locativo|mantenimiento)\b/i, id: "mantenimiento-locativo" },
    { match: /\b(?:otros)\b/i, id: "otros" },
    { match: /\b(?:porteria)\b/i, id: "porteria" },
    { match: /\b(?:ausencia no justificada|ausencia injustificada|a\.?\s*n\.?\s*j\.?)\b/i, id: "ausencia-no-justificada-anj" },
    { match: /\b(?:licencia no remunerada|licencia sin sueldo)\b/i, id: "licencia-no-remunerada" },
    { match: /\b(?:permiso no remunerado|permiso sin sueldo)\b/i, id: "permiso-no-remunerado" },
    { match: /\b(?:permiso sindical)\b/i, id: "permiso-sindical-prom-ano" },
    { match: /\b(?:permiso remunerado|permiso pago)\b/i, id: "permiso-remunerado" },
    { match: /\b(?:vacaciones|vacacion)\b/i, id: "vacaciones" },
    { match: /\b(?:incapacidad por accidente de trabajo|incapacidad accidente laboral|incapacidad accidente de trabajo|accidente de trabajo|accidente laboral)\b/i, id: "incap-accidente-trabajo" },
    { match: /\b(?:dos primeros dias de incapacidad|dos primeros dias incapacidad|incapacidad dos primeros dias|incapacidad menor a dos dias|incapacidad corta)\b/i, id: "dos-primeros-dias-incap-enfermedad-general" },
    { match: /\b(?:incapacidad por enfermedad general|incapacidad enfermedad general|incapacidad mayor a dos dias|incapacidad medica|incapacidad)\b/i, id: "incap-enfermedad-gral-mayor-2-dias" },
    { match: /\b(?:comite de prima)\b/i, id: "comite-de-prima" },
    { match: /\b(?:reunion comite obrero|comite obrero)\b/i, id: "reunion-comite-obrero" },
    { match: /\b(?:evento sindical)\b/i, id: "evento-sindical" }
  ];

  const STOP_WORDS = new Set([
    "de", "del", "la", "las", "los", "el", "y", "e", "en", "para", "por", "con", "a", "al",
    "labor", "actividad", "operario", "operarios", "operativo", "operativos",
    "trabajador", "trabajadores", "asignar", "asigna", "asignado", "asignados",
    "codigo", "codigos", "siguiente"
  ]);

  function escapeRegex(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function matchWorkerByName(queryName, workers) {
    if (!queryName || !Array.isArray(workers) || !workers.length) return null;
    const target = normalizeText(queryName);
    if (!target) return null;

    const exact = workers.find((worker) => normalizeText(worker.name) === target);
    if (exact) return exact;

    const queryTokens = target.split(/\s+/).filter((token) => token.length > 1 && !STOP_WORDS.has(token));
    if (!queryTokens.length) return null;

    let bestWorker = null;
    let bestScore = -1;
    let matchesWithSameScore = 0;

    for (const worker of workers) {
      const workerClean = normalizeText(worker.name);
      if (!workerClean) continue;
      const workerTokens = workerClean.split(/\s+/).filter((token) => token.length > 1 && !STOP_WORDS.has(token));

      let matchedTokens = 0;
      for (const qTok of queryTokens) {
        if (workerTokens.some((wTok) => (
          wTok === qTok
          || (wTok.length > 4 && qTok.length > 4 && (wTok.startsWith(qTok) || qTok.startsWith(wTok)))
        ))) {
          matchedTokens += 1;
        }
      }

      if (matchedTokens > 0) {
        const coverage = matchedTokens / queryTokens.length;
        const workerCoverage = matchedTokens / workerTokens.length;
        const score = (coverage * 0.7 + workerCoverage * 0.3) * 100 + (coverage === 1 ? 50 : 0);

        if (score > bestScore) {
          bestScore = score;
          bestWorker = worker;
          matchesWithSameScore = 1;
        } else if (Math.abs(score - bestScore) < 0.01) {
          matchesWithSameScore += 1;
        }
      }
    }

    if (bestWorker && bestScore >= 60 && matchesWithSameScore === 1) {
      return bestWorker;
    }
    return null;
  }

  function normalizeKeepDelimiters(value) {
    return String(value || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-zA-Z0-9,;_\-\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  const EXPLICIT_LABOR_CODE_REGEX = /\b(?:(?:codigo|cod)\s+(?:de\s+(?:la\s+)?)?labor|labor(?:\s+(?:codigo|cod|numero|nro|no))?)\s+([a-z0-9][a-z0-9_-]{0,29})\b/gi;

  function normalizeVoiceCodeVariants(value) {
    const clean = String(value || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .trim()
      .toLowerCase();
    if (!clean) return [];
    const variants = [clean];
    if (/^\d+$/.test(clean)) {
      const noZeros = clean.replace(/^0+(?=\d)/, "");
      if (noZeros && noZeros !== clean) variants.push(noZeros);
    }
    return variants;
  }

  function laborMatchesExplicitVoiceCode(labor, spokenCode) {
    const spokenVariants = normalizeVoiceCodeVariants(spokenCode);
    if (!spokenVariants.length) return false;
    const rawExternal = labor.externalCode !== undefined && labor.externalCode !== null
      ? labor.externalCode
      : (labor.sapCode ?? "");
    const laborVariants = [
      ...normalizeVoiceCodeVariants(rawExternal),
      ...normalizeVoiceCodeVariants(labor.id)
    ];
    return spokenVariants.some((variant) => laborVariants.includes(variant));
  }

  function collectLaborMatches(normText, candidateLabors) {
    const candidates = [];

    EXPLICIT_LABOR_CODE_REGEX.lastIndex = 0;
    let codeMatch;
    while ((codeMatch = EXPLICIT_LABOR_CODE_REGEX.exec(normText)) !== null) {
      const spokenCode = codeMatch[1];
      const matchedLabors = candidateLabors.filter((labor) => laborMatchesExplicitVoiceCode(labor, spokenCode));
      if (matchedLabors.length === 1) {
        candidates.push({
          labor: matchedLabors[0],
          index: codeMatch.index,
          endIndex: codeMatch.index + codeMatch[0].length,
          length: codeMatch[0].length
        });
      }
    }

    for (const labor of candidateLabors) {
      const cleanName = normalizeText(labor.name);
      if (cleanName) {
        const regex = new RegExp(`\\b${escapeRegex(cleanName)}\\b`, "i");
        const m = regex.exec(normText);
        if (m) {
          candidates.push({
            labor,
            index: m.index,
            endIndex: m.index + m[0].length,
            length: m[0].length
          });
        }
      }
      const cleanId = normalizeText(labor.id);
      if (cleanId && cleanId !== cleanName) {
        const regex = new RegExp(`\\b${escapeRegex(cleanId)}\\b`, "i");
        const m = regex.exec(normText);
        if (m) {
          candidates.push({
            labor,
            index: m.index,
            endIndex: m.index + m[0].length,
            length: m[0].length
          });
        }
      }
    }

    for (const alias of LABOR_ALIASES) {
      const labor = candidateLabors.find((item) => item.id === alias.id);
      if (!labor) continue;
      const m = alias.match.exec(normText);
      if (m) {
        candidates.push({
          labor,
          index: m.index,
          endIndex: m.index + m[0].length,
          length: m[0].length
        });
      }
    }

    candidates.sort((a, b) => {
      const overlaps = a.index < b.endIndex && b.index < a.endIndex;
      if (overlaps && a.length !== b.length) {
        return b.length - a.length;
      }
      if (a.index !== b.index) {
        return a.index - b.index;
      }
      return b.length - a.length;
    });

    return candidates;
  }

  function findLaborWithSpan(rawTranscript, labors, options = {}) {
    if (!rawTranscript || !Array.isArray(labors) || !labors.length) {
      return { labor: null, rejectedLabor: null, matchStart: -1, matchEnd: -1, normalizedSource: "" };
    }
    const normText = normalizeKeepDelimiters(rawTranscript);
    if (!normText) {
      return { labor: null, rejectedLabor: null, matchStart: -1, matchEnd: -1, normalizedSource: "" };
    }

    const coordinatorType = options?.coordinatorType === "Empacadora" || options?.coordinatorType === "Campo"
      ? options.coordinatorType
      : null;
    const allowedLabors = coordinatorType
      ? labors.filter((item) => !item.coordinatorType || item.coordinatorType === coordinatorType)
      : labors;

    const candidates = collectLaborMatches(normText, allowedLabors);
    if (!candidates.length) {
      const excludedLabors = coordinatorType
        ? labors.filter((item) => item.coordinatorType && item.coordinatorType !== coordinatorType)
        : [];
      const excluded = excludedLabors.length ? collectLaborMatches(normText, excludedLabors) : [];
      return {
        labor: null,
        rejectedLabor: excluded[0]?.labor || null,
        matchStart: -1,
        matchEnd: -1,
        normalizedSource: normText
      };
    }

    const winner = candidates[0];
    return {
      labor: winner.labor,
      rejectedLabor: null,
      matchStart: winner.index,
      matchEnd: winner.endIndex,
      normalizedSource: normText
    };
  }

  function findLaborInTranscript(rawTranscript, labors, options = {}) {
    return findLaborWithSpan(rawTranscript, labors, options).labor;
  }

  function formatLocationKind(rawKind) {
    const lower = String(rawKind || "").toLowerCase();
    if (lower.startsWith("lote")) return "Lote";
    if (lower.startsWith("sector")) return "Sector";
    if (lower.startsWith("secci")) return "Sección";
    return "Área";
  }

  function buildWorkerTokenSets(workers = []) {
    const workerNameTokens = new Set();
    const workerCodes = new Set();
    if (Array.isArray(workers)) {
      for (const w of workers) {
        if (w && w.code) workerCodes.add(normalizeText(w.code));
        if (w && w.name) {
          for (const tok of normalizeText(w.name).split(/\s+/)) {
            if (tok.length > 2 && !STOP_WORDS.has(tok)) workerNameTokens.add(tok);
          }
        }
      }
    }
    return { workerNameTokens, workerCodes };
  }

  const LOCATION_KEYWORD_SET = new Set([
    "lote", "lotes", "sector", "sectores", "area", "areas", "seccion", "secciones", "empacadora"
  ]);

  const LABOR_TOKEN_SET = new Set([
    "desmache", "desmaches", "desmachar", "desmachando",
    "deschante", "deschantes", "deschantar", "deshoje",
    "embolse", "embolses", "embolsar", "embolsando",
    "repique", "repicar", "fertilizante", "fertilizacion", "fertilizar", "abono", "abonar",
    "nutricion", "foliar", "maleza", "malezas", "plateo", "guadana",
    "drenaje", "drenajes", "canales", "moko", "erradicacion", "revision",
    "amarre", "apuntalado", "apuntalamiento", "guantelete", "resiembra", "siembra",
    "barcadilla", "barquilla", "calibracion", "calibrar", "aseo", "mantenimiento", "locativo",
    "seleccion", "seleccionar", "clasificacion", "clasificar", "empaque", "empacar",
    "tapa", "tapar", "cartonero", "carton", "sello", "sellar", "peso", "pesar",
    "base", "ecokey", "otros", "porteria",
    "vacaciones", "vacacion", "incapacidad", "permiso", "licencia", "remunerado",
    "remunerada", "sindical", "comite", "ausencia", "injustificada", "justificada"
  ]);

  function isFollowedByLocationKeyword(textAfter) {
    return /^\s*[,;]?\s*(?:(?:y|e)\s+)?(?:en\s+(?:el\s+|la\s+|los\s+|las\s+)?)?(?:lotes?|sector(?:es)?|[aá]reas?|secci[oó]n(?:es)?)\b/i.test(textAfter);
  }

  function scanAllLocationSpans(rawTranscript, workers = [], options = {}) {
    if (!rawTranscript || typeof rawTranscript !== "string") return [];
    const allowEmpacadora = options.coordinatorType === "Empacadora" || options.allowEmpacadora === true;
    const { workerNameTokens, workerCodes } = buildWorkerTokenSets(workers);
    const spans = [];

    const empacadoraRegex = /\b(?:(?:en\s+(?:el\s+|la\s+)?)?(?:lotes?\s+)?)?empacadora\b/gi;
    let empMatch;
    while ((empMatch = empacadoraRegex.exec(rawTranscript)) !== null) {
      spans.push({
        formatted: allowEmpacadora ? "Empacadora" : "",
        rejectedEmpacadora: !allowEmpacadora,
        start: empMatch.index,
        end: empMatch.index + empMatch[0].length
      });
    }

    const baseRegex = /\b(?:en\s+(?:el\s+|la\s+|los\s+|las\s+)?)?(lotes?|sector(?:es)?|[aá]reas?|secci[oó]n(?:es)?)\s+([a-zA-Z0-9-]+)/gi;

    let match;
    while ((match = baseRegex.exec(rawTranscript)) !== null) {
      if (normalizeText(match[2]) === "empacadora") {
        continue;
      }
      const kind = formatLocationKind(match[1]);
      let value = match[2];
      const start = match.index;
      let end = match.index + match[0].length;

      while (end < rawTranscript.length) {
        const rest = rawTranscript.slice(end);

        const conjMatch = rest.match(/^(\s*(?:,|y|-)\s*)([a-zA-Z0-9-]{1,4})\b/i);
        if (conjMatch) {
          const candidateRaw = conjMatch[2];
          const candidateNorm = normalizeText(candidateRaw);
          const afterCandidate = rest.slice(conjMatch[0].length);
          const isLikelyWorkerCode = conjMatch[1].trim() !== "-" && /^\d{3,}$/.test(candidateRaw);
          if (
            candidateNorm
            && !isLikelyWorkerCode
            && !STOP_WORDS.has(candidateNorm)
            && !LOCATION_KEYWORD_SET.has(candidateNorm)
            && !LABOR_TOKEN_SET.has(candidateNorm)
            && !workerNameTokens.has(candidateNorm)
            && !workerCodes.has(candidateNorm)
            && !isFollowedByLocationKeyword(afterCandidate)
          ) {
            value += `${conjMatch[1]}${candidateRaw}`;
            end += conjMatch[0].length;
            continue;
          }
        }

        const spaceMatch = rest.match(/^(\s+)([a-zA-Z0-9]{1,4})\b/i);
        if (spaceMatch) {
          const candidateRaw = spaceMatch[2];
          const candidateNorm = normalizeText(candidateRaw);
          const afterCandidate = rest.slice(spaceMatch[0].length);
          const isLikelyWorkerCode = /^\d{3,}$/.test(candidateRaw);
          if (
            candidateNorm
            && !isLikelyWorkerCode
            && !STOP_WORDS.has(candidateNorm)
            && !LOCATION_KEYWORD_SET.has(candidateNorm)
            && !LABOR_TOKEN_SET.has(candidateNorm)
            && !workerNameTokens.has(candidateNorm)
            && !workerCodes.has(candidateNorm)
            && !isFollowedByLocationKeyword(afterCandidate)
          ) {
            value += ` ${candidateRaw}`;
            end += spaceMatch[0].length;
            continue;
          }
        }

        break;
      }

      baseRegex.lastIndex = end;
      const cleanVal = value.trim().replace(/\s+/g, " ");
      if (cleanVal) {
        spans.push({
          formatted: `${kind} ${cleanVal}`,
          rejectedEmpacadora: false,
          start,
          end
        });
      }
    }

    spans.sort((a, b) => a.start - b.start);
    return spans;
  }

  function findAllLocationsInText(rawTranscript, workers = [], options = {}) {
    return scanAllLocationSpans(rawTranscript, workers, options).filter((loc) => Boolean(loc.formatted));
  }

  function extractLocation(rawTranscript, workers = [], options = {}) {
    const locs = findAllLocationsInText(rawTranscript, workers, options);
    return locs[0]?.formatted || "";
  }

  function stripLocationFromText(rawText, workers = [], options = {}) {
    if (!rawText) return "";
    const locs = scanAllLocationSpans(rawText, workers, options);
    if (!locs.length) return rawText;
    let out = "";
    let cursor = 0;
    for (const loc of locs) {
      if (loc.start < cursor) continue;
      out += `${rawText.slice(cursor, loc.start)} `;
      cursor = loc.end;
    }
    out += rawText.slice(cursor);
    return out;
  }

  function extractWorkersFromSegmentDetailed(segmentText, workers) {
    if (!segmentText || !Array.isArray(workers)) {
      return { workers: [], unrecognizedCodes: [], ambiguousTokens: [] };
    }

    // Modo manual (sin padrón cargado, ej. Taiwan): extraer pares "código X Nombre Apellido"
    if (workers.length === 0) {
      const manualResults = [];
      const clauses = segmentText.split(/(?:,|;|\b(?:y|e)\b)/i);
      for (const clause of clauses) {
        const cleaned = clause
          .replace(/\b(?:operarios?|operativos?|trabajador(?:es)?|para|asignar|asigna|a|siguiente)\b/gi, " ")
          .trim();
        const m = cleaned.match(/^(?:c[oó]digos?\s+)?([a-zA-Z0-9_-]*\d[a-zA-Z0-9_-]*)\s+([a-zA-ZáéíóúÁÉÍÓÚñÑ]+(?:\s+[a-zA-ZáéíóúÁÉÍÓÚñÑ]+)*)$/);
        if (m) {
          const formattedName = m[2]
            .trim()
            .split(/\s+/)
            .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
            .join(" ");
          manualResults.push({ code: m[1].trim().toUpperCase(), name: formattedName });
        }
      }
      return { workers: manualResults, unrecognizedCodes: [], ambiguousTokens: [] };
    }

    const withDelimiters = String(segmentText)
      .replace(/[,;]+/g, " | ")
      .replace(/\b(?:y|e)\b/gi, " | ");

    const rawParts = withDelimiters.split("|");
    const found = [];
    const addedCodes = new Set();
    const unrecognizedCodes = [];
    const unrecognizedCodeSet = new Set();
    const ambiguousTokens = [];
    const ambiguousTokenSet = new Set();
    let globalTokenOffset = 0;

    for (const part of rawParts) {
      const partNorm = normalizeText(part);
      if (!partNorm) continue;
      const partTokens = partNorm.split(/\s+/).filter(Boolean);
      const claimed = new Array(partTokens.length).fill(false);

      // 1. Buscar códigos exactos de operarios en este fragmento (y detectar códigos inválidos)
      for (let i = 0; i < partTokens.length; i += 1) {
        const tok = partTokens[i];
        if (STOP_WORDS.has(tok)) {
          claimed[i] = true;
          continue;
        }
        const byCode = workers.find((w) => normalizeText(w.code) === tok);
        if (byCode) {
          claimed[i] = true;
          if (!addedCodes.has(byCode.code)) {
            addedCodes.add(byCode.code);
            found.push({ worker: byCode, pos: globalTokenOffset + i });
          }
          continue;
        }
        const prevTok = i > 0 ? partTokens[i - 1] : "";
        const afterCodeKeyword = prevTok === "codigo" || prevTok === "codigos";
        const looksLikeCode = afterCodeKeyword || /^\d+$/.test(tok) || (/^[a-z0-9_-]+$/.test(tok) && /\d/.test(tok));
        if (looksLikeCode && !LOCATION_KEYWORD_SET.has(tok) && !LABOR_TOKEN_SET.has(tok)) {
          claimed[i] = true;
          if (!unrecognizedCodeSet.has(tok)) {
            unrecognizedCodeSet.add(tok);
            unrecognizedCodes.push(tok.toUpperCase());
          }
        }
      }

      // 2. Buscar uno o varios operarios por nombre/apellido en los tokens restantes del fragmento
      while (true) {
        const unclaimedIndices = [];
        for (let i = 0; i < partTokens.length; i += 1) {
          if (!claimed[i] && partTokens[i].length > 1 && !STOP_WORDS.has(partTokens[i])) {
            unclaimedIndices.push(i);
          }
        }
        if (unclaimedIndices.length === 0) break;

        let bestWorker = null;
        let bestMatchedIndices = [];
        let bestScore = -1;
        let bestFirstPos = Infinity;
        let tieCount = 0;

        for (const worker of workers) {
          if (addedCodes.has(worker.code)) continue;
          const wTokens = normalizeText(worker.name)
            .split(/\s+/)
            .filter((t) => t.length > 1 && !STOP_WORDS.has(t));
          if (!wTokens.length) continue;

          const matchedIndices = [];
          const usedWTokens = new Set();

          for (const idx of unclaimedIndices) {
            const cTok = partTokens[idx];
            const wIdx = wTokens.findIndex((wTok, k) => (
              !usedWTokens.has(k)
              && (
                wTok === cTok
                || (wTok.length > 4 && cTok.length > 4 && (wTok.startsWith(cTok) || cTok.startsWith(wTok)))
              )
            ));
            if (wIdx !== -1) {
              usedWTokens.add(wIdx);
              matchedIndices.push(idx);
            }
          }

          if (matchedIndices.length === 0) continue;

          const workerCoverage = matchedIndices.length / wTokens.length;
          const clauseCoverage = matchedIndices.length / unclaimedIndices.length;
          const qualifies = matchedIndices.length >= 2
            || (wTokens.length === 1 && matchedIndices.length === 1)
            || (unclaimedIndices.length === 1 && matchedIndices.length === 1 && partTokens[unclaimedIndices[0]].length >= 3)
            || workerCoverage >= 0.5;

          if (!qualifies) continue;

          const firstPos = matchedIndices[0];
          const score = matchedIndices.length * 100 + workerCoverage * 40 + clauseCoverage * 30;

          if (
            score > bestScore + 0.01
            || (Math.abs(score - bestScore) <= 0.01 && firstPos < bestFirstPos)
          ) {
            bestScore = score;
            bestWorker = worker;
            bestMatchedIndices = matchedIndices;
            bestFirstPos = firstPos;
            tieCount = 1;
          } else if (Math.abs(score - bestScore) <= 0.01 && firstPos === bestFirstPos) {
            tieCount += 1;
          }
        }

        if (!bestWorker) {
          break;
        }
        if (tieCount > 1 && bestMatchedIndices.length < 2) {
          const ambig = bestMatchedIndices.map((idx) => partTokens[idx]).join(" ");
          if (ambig && !ambiguousTokenSet.has(ambig)) {
            ambiguousTokenSet.add(ambig);
            ambiguousTokens.push(ambig);
          }
          break;
        }

        for (const idx of bestMatchedIndices) {
          claimed[idx] = true;
        }
        addedCodes.add(bestWorker.code);
        found.push({ worker: bestWorker, pos: globalTokenOffset + bestFirstPos });
      }

      globalTokenOffset += partTokens.length + 1;
    }

    found.sort((a, b) => a.pos - b.pos);
    return {
      workers: found.map((item) => item.worker),
      unrecognizedCodes,
      ambiguousTokens
    };
  }

  function extractWorkersFromSegment(segmentText, workers) {
    return extractWorkersFromSegmentDetailed(segmentText, workers).workers;
  }

  function mergeUniqueStrings(...lists) {
    const out = [];
    const seen = new Set();
    for (const list of lists) {
      for (const item of list || []) {
        const key = String(item).toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          out.push(item);
        }
      }
    }
    return out;
  }

  function extractWorkersWithPerLotSegmentsDetailed(textSegment, workers = [], options = {}) {
    if (!textSegment) return { workers: [], unrecognizedCodes: [], ambiguousTokens: [] };
    const spans = scanAllLocationSpans(textSegment, workers, options);
    const locs = spans.filter((loc) => Boolean(loc.formatted));
    const hasRejectedEmpacadora = spans.some((loc) => loc.rejectedEmpacadora);
    if (locs.length === 0) {
      return extractWorkersFromSegmentDetailed(
        hasRejectedEmpacadora ? stripLocationFromText(textSegment, workers, options) : textSegment,
        workers
      );
    }

    if (locs.length === 1) {
      const loc = locs[0];
      const beforeText = hasRejectedEmpacadora
        ? stripLocationFromText(textSegment.slice(0, loc.start), workers, options)
        : textSegment.slice(0, loc.start);
      const afterText = hasRejectedEmpacadora
        ? stripLocationFromText(textSegment.slice(loc.end), workers, options)
        : textSegment.slice(loc.end);
      const beforeRes = extractWorkersFromSegmentDetailed(beforeText, workers);
      const beforeCodes = new Set(beforeRes.workers.map((w) => w.code));
      const afterRes = extractWorkersFromSegmentDetailed(afterText, workers);
      const afterWorkers = afterRes.workers.filter((w) => !beforeCodes.has(w.code));

      if (beforeRes.workers.length > 0 && afterWorkers.length > 0) {
        return {
          workers: [
            ...beforeRes.workers.map((w) => ({ ...w, location: loc.formatted })),
            ...afterWorkers.map((w) => ({ ...w, location: "" }))
          ],
          unrecognizedCodes: mergeUniqueStrings(beforeRes.unrecognizedCodes, afterRes.unrecognizedCodes),
          ambiguousTokens: mergeUniqueStrings(beforeRes.ambiguousTokens, afterRes.ambiguousTokens)
        };
      }
      return extractWorkersFromSegmentDetailed(stripLocationFromText(textSegment, workers, options), workers);
    }

    // 2 o más lotes en el mismo fragmento (ej. "diego, lote 4, alejandro lote 3, valencia lote 5")
    const firstBefore = extractWorkersFromSegmentDetailed(
      stripLocationFromText(textSegment.slice(0, locs[0].start), workers, options),
      workers
    );
    const result = [];
    let unrecognizedCodes = [];
    let ambiguousTokens = [];

    if (firstBefore.workers.length > 0) {
      for (let i = 0; i < locs.length; i += 1) {
        const chunkStart = i === 0 ? 0 : locs[i - 1].end;
        const chunkEnd = locs[i].start;
        const chunkRes = extractWorkersFromSegmentDetailed(
          stripLocationFromText(textSegment.slice(chunkStart, chunkEnd), workers, options),
          workers
        );
        unrecognizedCodes = mergeUniqueStrings(unrecognizedCodes, chunkRes.unrecognizedCodes);
        ambiguousTokens = mergeUniqueStrings(ambiguousTokens, chunkRes.ambiguousTokens);
        for (const w of chunkRes.workers) {
          result.push({ ...w, location: locs[i].formatted });
        }
      }
      const trailingText = stripLocationFromText(textSegment.slice(locs[locs.length - 1].end), workers, options);
      const trailingRes = extractWorkersFromSegmentDetailed(trailingText, workers);
      unrecognizedCodes = mergeUniqueStrings(unrecognizedCodes, trailingRes.unrecognizedCodes);
      ambiguousTokens = mergeUniqueStrings(ambiguousTokens, trailingRes.ambiguousTokens);
      for (const w of trailingRes.workers) {
        result.push({ ...w, location: "" });
      }
      return { workers: result, unrecognizedCodes, ambiguousTokens };
    }

    // Orden inverso: "lote 4 diego, lote 3 alejandro"
    for (let i = 0; i < locs.length; i += 1) {
      const chunkStart = locs[i].end;
      const chunkEnd = i + 1 < locs.length ? locs[i + 1].start : textSegment.length;
      const chunkRes = extractWorkersFromSegmentDetailed(
        stripLocationFromText(textSegment.slice(chunkStart, chunkEnd), workers, options),
        workers
      );
      unrecognizedCodes = mergeUniqueStrings(unrecognizedCodes, chunkRes.unrecognizedCodes);
      ambiguousTokens = mergeUniqueStrings(ambiguousTokens, chunkRes.ambiguousTokens);
      for (const w of chunkRes.workers) {
        result.push({ ...w, location: locs[i].formatted });
      }
    }
    return { workers: result, unrecognizedCodes, ambiguousTokens };
  }

  function findWorkersInTranscriptDetailed(rawTranscript, workers = [], labors = [], options = {}) {
    if (!rawTranscript || typeof rawTranscript !== "string") {
      return { workers: [], unrecognizedCodes: [], ambiguousTokens: [] };
    }
    const { labor, matchStart, matchEnd, normalizedSource } = findLaborWithSpan(rawTranscript, labors, options);

    if (labor && matchStart !== -1) {
      const afterLabor = normalizedSource.slice(matchEnd).trim();
      if (afterLabor) {
        const afterRes = extractWorkersWithPerLotSegmentsDetailed(afterLabor, workers, options);
        if (afterRes.workers.length > 0 || afterRes.unrecognizedCodes.length > 0 || afterRes.ambiguousTokens.length > 0) {
          return afterRes;
        }
      }
      const aroundLabor = `${normalizedSource.slice(0, matchStart)} ${normalizedSource.slice(matchEnd)}`.trim();
      const aroundRes = extractWorkersWithPerLotSegmentsDetailed(aroundLabor, workers, options);
      if (aroundRes.workers.length > 0 || aroundRes.unrecognizedCodes.length > 0 || aroundRes.ambiguousTokens.length > 0) {
        return aroundRes;
      }
    }

    return extractWorkersWithPerLotSegmentsDetailed(rawTranscript, workers, options);
  }

  function findWorkersInTranscript(rawTranscript, workers = [], labors = [], options = {}) {
    return findWorkersInTranscriptDetailed(rawTranscript, workers, labors, options).workers;
  }

  function findWorkerInTranscript(rawTranscript, workers = [], labors = [], options = {}) {
    const list = findWorkersInTranscript(rawTranscript, workers, labors, options);
    return list[0] || null;
  }

  function parseSinglePrerepartoStep(stepText, workers = [], labors = [], submitAfter = false, options = {}) {
    const trimmed = String(stepText || "").trim();
    if (!trimmed) {
      return {
        labor: null,
        rejectedLabor: null,
        workers: [],
        worker: null,
        unrecognizedCodes: [],
        ambiguousTokens: [],
        location: "",
        locations: [],
        rejectedEmpacadora: false,
        submitAfter: Boolean(submitAfter)
      };
    }
    const { labor, rejectedLabor } = findLaborWithSpan(trimmed, labors, options);
    const spans = scanAllLocationSpans(trimmed, workers, options);
    const rejectedEmpacadora = spans.some((s) => s.rejectedEmpacadora);
    const allLocs = spans.filter((s) => Boolean(s.formatted)).map((l) => l.formatted);
    const location = allLocs[0] || "";
    const workersRes = findWorkersInTranscriptDetailed(trimmed, workers, labors, options);
    return {
      labor,
      rejectedLabor: rejectedLabor || null,
      workers: workersRes.workers,
      worker: workersRes.workers[0] || null,
      unrecognizedCodes: workersRes.unrecognizedCodes,
      ambiguousTokens: workersRes.ambiguousTokens,
      location,
      locations: allLocs,
      rejectedEmpacadora,
      submitAfter: Boolean(submitAfter)
    };
  }

  function parsePrerepartoTranscript(rawTranscript, workers = [], labors = [], options = {}) {
    if (!rawTranscript || typeof rawTranscript !== "string" || !rawTranscript.trim()) {
      return {
        labor: null,
        rejectedLabor: null,
        workers: [],
        worker: null,
        unrecognizedCodes: [],
        ambiguousTokens: [],
        location: "",
        locations: [],
        rejectedEmpacadora: false,
        submitAfter: false,
        steps: []
      };
    }

    const hasSiguiente = /\bsiguiente\b/i.test(rawTranscript);
    if (!hasSiguiente) {
      const single = parseSinglePrerepartoStep(rawTranscript, workers, labors, false, options);
      return {
        ...single,
        steps: [single]
      };
    }

    const rawParts = rawTranscript.split(/\bsiguiente\b/i);
    const steps = [];
    let lastKnownLabor = null;
    for (let i = 0; i < rawParts.length; i += 1) {
      const partText = rawParts[i].trim();
      const isBeforeSiguiente = i < rawParts.length - 1;
      if (isBeforeSiguiente) {
        if (partText || steps.length === 0) {
          const parsedStep = parseSinglePrerepartoStep(partText, workers, labors, true, options);
          if (parsedStep.labor) {
            lastKnownLabor = parsedStep.labor;
          } else if (parsedStep.rejectedLabor) {
            lastKnownLabor = null;
          } else if (lastKnownLabor && (parsedStep.workers.length > 0 || parsedStep.location)) {
            parsedStep.labor = lastKnownLabor;
          }
          steps.push(parsedStep);
        } else {
          steps[steps.length - 1].submitAfter = true;
        }
      } else if (partText) {
        const parsedStep = parseSinglePrerepartoStep(partText, workers, labors, false, options);
        if (parsedStep.labor) {
          lastKnownLabor = parsedStep.labor;
        } else if (parsedStep.rejectedLabor) {
          lastKnownLabor = null;
        } else if (lastKnownLabor && (parsedStep.workers.length > 0 || parsedStep.location)) {
          parsedStep.labor = lastKnownLabor;
        }
        steps.push(parsedStep);
      }
    }

    const primary = steps[0] || {
      labor: null,
      rejectedLabor: null,
      workers: [],
      worker: null,
      unrecognizedCodes: [],
      ambiguousTokens: [],
      location: "",
      locations: [],
      rejectedEmpacadora: false,
      submitAfter: true
    };
    return {
      labor: primary.labor,
      rejectedLabor: primary.rejectedLabor || steps.find((s) => s.rejectedLabor)?.rejectedLabor || null,
      workers: primary.workers,
      worker: primary.worker,
      unrecognizedCodes: mergeUniqueStrings(...steps.map((s) => s.unrecognizedCodes)),
      ambiguousTokens: mergeUniqueStrings(...steps.map((s) => s.ambiguousTokens)),
      location: primary.location,
      locations: primary.locations || [],
      rejectedEmpacadora: steps.some((s) => s.rejectedEmpacadora),
      submitAfter: steps.some((s) => s.submitAfter),
      steps
    };
  }

  const api = {
    normalizeText,
    LABOR_ALIASES,
    matchWorkerByName,
    findWorkerInTranscript,
    findWorkersInTranscript,
    findLaborInTranscript,
    findAllLocationsInText,
    extractLocation,
    parsePrerepartoTranscript
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.RDTVoiceParser = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
