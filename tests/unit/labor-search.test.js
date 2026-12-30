"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { describe, expect, test } = require("@jest/globals");

function loadLaborSearchModule() {
  const sourcePath = path.join(__dirname, "..", "..", "assets", "js", "labor-search.js");
  const code = fs.readFileSync(sourcePath, "utf8").replace(/^export\s+function\s+/gm, "function ");
  const factory = new Function(
    `${code}\nreturn {
      normalizeSearchText,
      stripLeadingZeros,
      getCodeVariants,
      getQueryVariants,
      resolveLaborCode,
      buildLaborSearchEntry,
      matchesSearchTokens,
      matchesExactSearchKey,
      scoreSearchEntry,
      filterAndSortLabors
    };`
  );
  return factory();
}

const {
  normalizeSearchText,
  stripLeadingZeros,
  resolveLaborCode,
  buildLaborSearchEntry,
  matchesExactSearchKey,
  scoreSearchEntry,
  filterAndSortLabors
} = loadLaborSearchModule();

describe("búsqueda y ranking unificado de labores (assets/js/labor-search.js)", () => {
  const sampleLabors = [
    { id: "trampas-organicas", name: "Trampas orgánicas", unit: "Mata", process: "Sanidad", coordinatorType: "Campo", externalCode: "117" },
    { id: "mantenimiento-en-compuerta", name: "Mantenimiento en compuerta", unit: "Hora", process: "Drenaje", coordinatorType: "Campo", externalCode: "170" },
    { id: "labor-prefijo-nombre", name: "17 metros de zanja", unit: "Metro", process: "Drenaje", coordinatorType: "Campo", externalCode: "500" },
    { id: "desmache", name: "Desmache", unit: "Hectárea", process: "Cultivo / campo", coordinatorType: "Campo", externalCode: "17" },
    { id: "fertilizante", name: "Aplicación de fertilizante", unit: "Bulto", process: "Cultivo / campo", coordinatorType: "Campo", externalCode: "20" },
    { id: "aplicacion-urea-liquida", name: "Aplicación urea líquida", unit: "Hectárea", process: "Fertilización", coordinatorType: "Campo", externalCode: "25" },
    { id: "moko-revision", name: "Control de moko (revisión)", unit: "Hora", process: "Sanidad", coordinatorType: "Campo", externalCode: "121" },
    { id: "empaque", name: "Empaque", unit: "Caja", process: "Empacadora", coordinatorType: "Empacadora", externalCode: "" },
    { id: "codigo-con-cero", name: "Labor cero izquierda", unit: "Jornal", process: "Personalizadas", coordinatorType: "Campo", externalCode: "009" },
    { id: "vacaciones", name: "Vacaciones", unit: "Jornal", process: "Apoyo / otros", coordinatorType: null, externalCode: "445" },
    { id: "incap-enfermedad-gral-mayor-2-dias", name: "Incap. x enfermedad gral > a 2 días", unit: "Jornal", process: "Apoyo / otros", coordinatorType: null, externalCode: "460" }
  ];

  test("prioriza coincidencia exacta (score 0) > prefijo de código (score 1) > prefijo de nombre (score 2) > parcial (score 3)", () => {
    const ranked = filterAndSortLabors(sampleLabors, "17");
    expect(ranked.map((l) => l.id)).toEqual([
      "desmache",
      "mantenimiento-en-compuerta",
      "labor-prefijo-nombre",
      "trampas-organicas"
    ]);

    expect(scoreSearchEntry(buildLaborSearchEntry(sampleLabors[3]), "17")).toBe(0);
    expect(scoreSearchEntry(buildLaborSearchEntry(sampleLabors[1]), "17")).toBe(1);
    expect(scoreSearchEntry(buildLaborSearchEntry(sampleLabors[2]), "17")).toBe(2);
    expect(scoreSearchEntry(buildLaborSearchEntry(sampleLabors[0]), "17")).toBe(3);
  });

  test("tolera ceros a la izquierda en ambas direcciones (017 <-> 17 y 9 <-> 009)", () => {
    expect(stripLeadingZeros("017")).toBe("17");
    expect(stripLeadingZeros("000")).toBe("0");
    expect(stripLeadingZeros("A017")).toBe("");

    const rankedWithLeadingZero = filterAndSortLabors(sampleLabors, "017");
    expect(rankedWithLeadingZero[0].id).toBe("desmache");
    expect(rankedWithLeadingZero.map((l) => l.id)).toEqual([
      "desmache",
      "mantenimiento-en-compuerta",
      "labor-prefijo-nombre",
      "trampas-organicas"
    ]);

    const desmacheEntry = buildLaborSearchEntry(sampleLabors[3]);
    expect(matchesExactSearchKey(desmacheEntry, "017")).toBe(true);
    expect(matchesExactSearchKey(desmacheEntry, "17")).toBe(true);
    expect(matchesExactSearchKey(desmacheEntry, "desmache")).toBe(true);

    const zeroStoredRanked = filterAndSortLabors(sampleLabors, "9");
    expect(zeroStoredRanked[0].id).toBe("codigo-con-cero");
    expect(scoreSearchEntry(buildLaborSearchEntry(sampleLabors[8]), "9")).toBe(0);
    expect(scoreSearchEntry(buildLaborSearchEntry(sampleLabors[8]), "009")).toBe(0);
  });

  test("soporta búsqueda sin tildes, insensible a mayúsculas y multi-token en cualquier orden", () => {
    expect(normalizeSearchText("  Aplicación  Fértil  ")).toBe("aplicacion fertil");

    // Multi-token código + unidad y orden invertido
    expect(filterAndSortLabors(sampleLabors, "17 hectarea").map((l) => l.id)).toEqual(["desmache"]);
    expect(filterAndSortLabors(sampleLabors, "hectarea 017").map((l) => l.id)).toEqual(["desmache"]);
    expect(filterAndSortLabors(sampleLabors, "20 bulto").map((l) => l.id)).toEqual(["fertilizante"]);
    expect(filterAndSortLabors(sampleLabors, "moko hora").map((l) => l.id)).toEqual(["moko-revision"]);

    // Sin incluir proceso (modo combobox Prereparto), "aplicacion fert" solo coincide con Aplicación de fertilizante
    const comboResults = filterAndSortLabors(sampleLabors, "aplicacion fert", {
      includeProcess: false,
      includeSection: false,
      includeFarm: false
    });
    expect(comboResults.map((l) => l.id)).toEqual(["fertilizante"]);

    // Incluyendo proceso y sección (Admin / Nómina), coincide por proceso y sección también
    const adminResults = filterAndSortLabors(sampleLabors, "drenaje hora", {
      includeProcess: true,
      includeSection: true,
      includeFarm: true
    });
    expect(adminResults.map((l) => l.id)).toEqual(["mantenimiento-en-compuerta"]);
    expect(filterAndSortLabors(sampleLabors, "empacadora caja").map((l) => l.id)).toEqual(["empaque"]);
    expect(filterAndSortLabors(sampleLabors, "0445").map((l) => l.id)).toEqual(["vacaciones"]);
    expect(filterAndSortLabors(sampleLabors, "vacaciones 445").map((l) => l.id)).toEqual(["vacaciones"]);
    expect(filterAndSortLabors(sampleLabors, "460 incap").map((l) => l.id)).toEqual(["incap-enfermedad-gral-mayor-2-dias"]);
    expect(filterAndSortLabors(sampleLabors, "ambas secciones").map((l) => l.id)).toEqual([
      "vacaciones",
      "incap-enfermedad-gral-mayor-2-dias"
    ]);
  });

  test("resuelve código priorizando externalCode y respaldando con sapCode o catálogo base", () => {
    expect(resolveLaborCode({ id: "desmache", externalCode: "917", sapCode: "17" })).toBe("917");
    expect(resolveLaborCode({ id: "desmache", sapCode: "17" })).toBe("17");
    expect(resolveLaborCode({ id: "empaque", externalCode: "" }, () => "999")).toBe("");
    expect(resolveLaborCode({ id: "desmache" }, (l) => (l.id === "desmache" ? "17" : ""))).toBe("17");
  });

  test("conserva el orden original cuando la consulta está vacía", () => {
    const result = filterAndSortLabors(sampleLabors, "   ");
    expect(result.map((l) => l.id)).toEqual(sampleLabors.map((l) => l.id));
  });
});
