"use strict";

const { LABORS } = require("../../src/domain/labors");
const {
  matchWorkerByName,
  findWorkerInTranscript,
  findWorkersInTranscript,
  findLaborInTranscript,
  extractLocation,
  parsePrerepartoTranscript
} = require("../../assets/js/voice-parser");

describe("dictado por voz en Prereparto (Labor primero, luego operativos)", () => {
  const workers = [
    { code: "101", name: "HERNANDEZ PEREZ CARLOS ARTURO" },
    { code: "102", name: "MARTINEZ GOMEZ PEDRO" },
    { code: "103", name: "RODRIGUEZ DIAZ MARIA" }
  ];

  test("identifica el código del operario automáticamente a partir del nombre o código dictado", () => {
    expect(matchWorkerByName("Carlos Hernandez", workers)?.code).toBe("101");
    expect(matchWorkerByName("Pedro Martinez", workers)?.code).toBe("102");
    expect(findWorkerInTranscript("Embolse código 103 lote 2", workers, LABORS)?.code).toBe("103");
  });

  test("reconoce labores del catálogo oficial y variantes coloquiales", () => {
    expect(findLaborInTranscript("desmachando Carlos Hernandez", LABORS)?.id).toBe("desmache");
    expect(findLaborInTranscript("fertilizar 101 y 102", LABORS)?.id).toBe("fertilizante");
    expect(findLaborInTranscript("limpieza de canales Pedro Martinez", LABORS)?.id).toBe("drenaje-limpieza");
    expect(findLaborInTranscript("erradicación de moko Maria Rodriguez", LABORS)?.id).toBe("moko-erradicacion");
    expect(findLaborInTranscript("ecokey Carlos Hernandez", LABORS)?.id).toBe("aseo-orden");
    expect(findLaborInTranscript("empaque Pedro Martinez", LABORS)?.id).toBe("empaque");
  });

  test("extrae lotes o sectores sin arrastrar nombres de operativos ni labores", () => {
    expect(extractLocation("Desmache lote 3 y 4 Carlos Hernandez", workers)).toBe("Lote 3 y 4");
    expect(extractLocation("Embolse sector B Pedro Martinez", workers)).toBe("Sector B");
  });

  test("parsea labor primero y luego un operativo por nombre o código", () => {
    const parsedByName = parsePrerepartoTranscript(
      "Desmache Pedro Martinez en lote 4",
      workers,
      LABORS
    );
    expect(parsedByName.labor?.id).toBe("desmache");
    expect(parsedByName.workers).toEqual([{ code: "102", name: "MARTINEZ GOMEZ PEDRO" }]);
    expect(parsedByName.worker).toEqual({ code: "102", name: "MARTINEZ GOMEZ PEDRO" });
    expect(parsedByName.location).toBe("Lote 4");

    const parsedByCode = parsePrerepartoTranscript(
      "Aplicación de fertilizante código 101",
      workers,
      LABORS
    );
    expect(parsedByCode.labor?.id).toBe("fertilizante");
    expect(parsedByCode.workers).toEqual([{ code: "101", name: "HERNANDEZ PEREZ CARLOS ARTURO" }]);
  });

  test("parsea labor primero y luego múltiples operativos por nombre, código o combinados", () => {
    const byNames = parsePrerepartoTranscript(
      "Desmache Carlos Hernandez, Pedro Martinez y Maria Rodriguez en lote 4",
      workers,
      LABORS
    );
    expect(byNames.labor?.id).toBe("desmache");
    expect(byNames.workers.map((w) => w.code)).toEqual(["101", "102", "103"]);
    expect(byNames.location).toBe("Lote 4");

    const byCodes = parsePrerepartoTranscript(
      "Embolse 103, 101 y 102",
      workers,
      LABORS
    );
    expect(byCodes.labor?.id).toBe("embolse");
    expect(byCodes.workers.map((w) => w.code)).toEqual(["103", "101", "102"]);

    const mixed = parsePrerepartoTranscript(
      "Calibración código 101 y Pedro Martinez lote 2",
      workers,
      LABORS
    );
    expect(mixed.labor?.id).toBe("calibracion");
    expect(mixed.workers.map((w) => w.code)).toEqual(["101", "102"]);
    expect(mixed.location).toBe("Lote 2");

    const continuousWithoutConnectors = findWorkersInTranscript(
      "Repique Carlos Hernandez Pedro Martinez",
      workers,
      LABORS
    );
    expect(continuousWithoutConnectors.map((w) => w.code)).toEqual(["101", "102"]);
  });

  test("soporta captura manual sin padrón cuando se dicta labor seguida de código y nombre", () => {
    const manualParsed = parsePrerepartoTranscript(
      "Embolse código TW-10 Juan Perez y TW-11 Ana Gomez en lote 1",
      [],
      LABORS
    );
    expect(manualParsed.labor?.id).toBe("embolse");
    expect(manualParsed.workers).toEqual([
      { code: "TW-10", name: "Juan Perez" },
      { code: "TW-11", name: "Ana Gomez" }
    ]);
    expect(manualParsed.location).toBe("Lote 1");
  });

  test("reconoce la palabra 'siguiente' para terminar una asignación y encadenar otra labor", () => {
    const singleWithNext = parsePrerepartoTranscript(
      "Desmache Carlos Hernandez y Pedro Martinez lote 4 siguiente",
      workers,
      LABORS
    );
    expect(singleWithNext.submitAfter).toBe(true);
    expect(singleWithNext.labor?.id).toBe("desmache");
    expect(singleWithNext.workers.map((w) => w.code)).toEqual(["101", "102"]);
    expect(singleWithNext.location).toBe("Lote 4");
    expect(singleWithNext.steps).toHaveLength(1);

    const chained = parsePrerepartoTranscript(
      "Desmache Carlos Hernandez lote 4 siguiente Embolse Pedro Martinez y Maria Rodriguez lote 2 siguiente",
      workers,
      LABORS
    );
    expect(chained.submitAfter).toBe(true);
    expect(chained.steps).toHaveLength(2);
    expect(chained.steps[0]).toMatchObject({
      labor: expect.objectContaining({ id: "desmache" }),
      location: "Lote 4",
      submitAfter: true
    });
    expect(chained.steps[0].workers.map((w) => w.code)).toEqual(["101"]);
    expect(chained.steps[1]).toMatchObject({
      labor: expect.objectContaining({ id: "embolse" }),
      location: "Lote 2",
      submitAfter: true
    });
    expect(chained.steps[1].workers.map((w) => w.code)).toEqual(["102", "103"]);

    const standaloneNext = parsePrerepartoTranscript("siguiente", workers, LABORS);
    expect(standaloneNext.submitAfter).toBe(true);
    expect(standaloneNext.steps).toHaveLength(1);
    expect(standaloneNext.steps[0].submitAfter).toBe(true);
  });

  test("asigna a cada operativo su propio lote cuando se dicta 'diego, lote 4, alejandro lote 3, valencia lote 5'", () => {
    const roster = [
      { code: "201", name: "DIEGO PEREZ" },
      { code: "202", name: "ALEJANDRO GOMEZ" },
      { code: "203", name: "CARLOS VALENCIA" }
    ];

    const parsed = parsePrerepartoTranscript(
      "Desmache diego, lote 4, alejandro lote 3, valencia lote 5",
      roster,
      LABORS
    );

    expect(parsed.labor?.id).toBe("desmache");
    expect(parsed.locations).toEqual(["Lote 4", "Lote 3", "Lote 5"]);
    expect(parsed.workers).toEqual([
      { code: "201", name: "DIEGO PEREZ", location: "Lote 4" },
      { code: "202", name: "ALEJANDRO GOMEZ", location: "Lote 3" },
      { code: "203", name: "CARLOS VALENCIA", location: "Lote 5" }
    ]);

    const byCodesWithNext = parsePrerepartoTranscript(
      "Embolse 201 lote 4, 202 lote 3 y 203 sector B siguiente",
      roster,
      LABORS
    );
    expect(byCodesWithNext.labor?.id).toBe("embolse");
    expect(byCodesWithNext.submitAfter).toBe(true);
    expect(byCodesWithNext.workers).toEqual([
      { code: "201", name: "DIEGO PEREZ", location: "Lote 4" },
      { code: "202", name: "ALEJANDRO GOMEZ", location: "Lote 3" },
      { code: "203", name: "CARLOS VALENCIA", location: "Sector B" }
    ]);
  });

  test("permite dictar 'Empacadora' como lote únicamente cuando el coordinador es de tipo Empacadora", () => {
    const packingLabors = [
      ...LABORS,
      { id: "empaque", name: "Empaque", unit: "Caja", coordinatorType: "Empacadora" }
    ];
    const phrases = [
      "Empaque Carlos Hernandez lote empacadora",
      "Empaque Carlos Hernandez en empacadora",
      "Empaque Carlos Hernandez en la empacadora",
      "Empaque Carlos Hernandez empacadora"
    ];

    for (const phrase of phrases) {
      const allowed = parsePrerepartoTranscript(phrase, workers, packingLabors, { coordinatorType: "Empacadora" });
      expect(allowed.labor?.id).toBe("empaque");
      expect(allowed.workers.map((w) => w.code)).toEqual(["101"]);
      expect(allowed.location).toBe("Empacadora");
      expect(allowed.rejectedEmpacadora).toBe(false);

      const denied = parsePrerepartoTranscript(phrase, workers, packingLabors, { coordinatorType: "Campo" });
      expect(denied.location).toBe("");
      expect(denied.locations).toEqual([]);
      expect(denied.rejectedEmpacadora).toBe(true);
    }

    const mixedWithSiguiente = parsePrerepartoTranscript(
      "Empaque Carlos Hernandez en la empacadora siguiente",
      workers,
      packingLabors,
      { coordinatorType: "Empacadora" }
    );
    expect(mixedWithSiguiente.submitAfter).toBe(true);
    expect(mixedWithSiguiente.location).toBe("Empacadora");
    expect(mixedWithSiguiente.workers.map((w) => w.code)).toEqual(["101"]);

    const withoutLot = parsePrerepartoTranscript(
      "Empaque Carlos Hernandez siguiente",
      workers,
      packingLabors,
      { coordinatorType: "Empacadora" }
    );
    expect(withoutLot.labor?.id).toBe("empaque");
    expect(withoutLot.workers.map((w) => w.code)).toEqual(["101"]);
    expect(withoutLot.location).toBe("");
    expect(withoutLot.locations).toEqual([]);
    expect(withoutLot.rejectedEmpacadora).toBe(false);
    expect(withoutLot.submitAfter).toBe(true);
  });

  test("excluye 'Embolse' por dictado de voz para Empacadora y la mantiene disponible para Campo", () => {
    expect(findLaborInTranscript("Embolse Carlos Hernandez", LABORS, { coordinatorType: "Campo" })?.id).toBe("embolse");
    expect(findLaborInTranscript("Embolse Carlos Hernandez", LABORS, { coordinatorType: "Empacadora" })).toBeNull();

    const denied = parsePrerepartoTranscript(
      "Embolse Pedro Martinez en lote 2 siguiente",
      workers,
      LABORS,
      { coordinatorType: "Empacadora" }
    );
    expect(denied.labor).toBeNull();
    expect(denied.rejectedLabor?.id).toBe("embolse");

    const allowed = parsePrerepartoTranscript(
      "Embolse Pedro Martinez en lote 2 siguiente",
      workers,
      LABORS,
      { coordinatorType: "Campo" }
    );
    expect(allowed.labor?.id).toBe("embolse");
    expect(allowed.rejectedLabor).toBeNull();
    expect(allowed.workers.map((w) => w.code)).toEqual(["102"]);
  });

  test("detecta códigos inválidos sin absorberlos en el lote ni descartarlos en silencio", () => {
    const mixed = parsePrerepartoTranscript(
      "Desmache 101 y 9999 lote 4 siguiente",
      workers,
      LABORS
    );
    expect(mixed.labor?.id).toBe("desmache");
    expect(mixed.workers.map((w) => w.code)).toEqual(["101"]);
    expect(mixed.unrecognizedCodes).toEqual(["9999"]);
    expect(mixed.location).toBe("Lote 4");

    const codeAfterLot = parsePrerepartoTranscript(
      "Desmache lote 4 9999",
      workers,
      LABORS
    );
    expect(codeAfterLot.location).toBe("Lote 4");
    expect(codeAfterLot.unrecognizedCodes).toEqual(["9999"]);

    const ambiguousRoster = [
      { code: "301", name: "PEREZ CARLOS" },
      { code: "302", name: "PEREZ JUAN" }
    ];
    const ambiguous = parsePrerepartoTranscript(
      "Desmache Perez lote 2",
      ambiguousRoster,
      LABORS
    );
    expect(ambiguous.workers).toEqual([]);
    expect(ambiguous.ambiguousTokens).toEqual(["perez"]);
  });

  test("reconoce labores dictadas por código explícito sin colisionar con operativos ni lotes", () => {
    const byLaborNumber = parsePrerepartoTranscript(
      "labor 17 Carlos Hernandez lote 4",
      workers,
      LABORS,
      { coordinatorType: "Campo" }
    );
    expect(byLaborNumber.labor?.id).toBe("desmache");
    expect(byLaborNumber.workers.map((w) => w.code)).toEqual(["101"]);
    expect(byLaborNumber.location).toBe("Lote 4");
    expect(byLaborNumber.unrecognizedCodes).toEqual([]);

    const byLaborCodeAndNext = parsePrerepartoTranscript(
      "labor código 17 101 lote 4 siguiente",
      workers,
      LABORS,
      { coordinatorType: "Campo" }
    );
    expect(byLaborCodeAndNext.labor?.id).toBe("desmache");
    expect(byLaborCodeAndNext.workers.map((w) => w.code)).toEqual(["101"]);
    expect(byLaborCodeAndNext.location).toBe("Lote 4");
    expect(byLaborCodeAndNext.submitAfter).toBe(true);
    expect(byLaborCodeAndNext.unrecognizedCodes).toEqual([]);

    // Código de labor 20 con lote 17 (lote 17 no debe confundirse con Desmache)
    const byCodigoDeLabor = parsePrerepartoTranscript(
      "código de labor 20 Pedro Martinez en lote 17",
      workers,
      LABORS,
      { coordinatorType: "Campo" }
    );
    expect(byCodigoDeLabor.labor?.id).toBe("fertilizante");
    expect(byCodigoDeLabor.workers.map((w) => w.code)).toEqual(["102"]);
    expect(byCodigoDeLabor.location).toBe("Lote 17");

    // Tolerancia a ceros a la izquierda en código de labor dictado
    const withLeadingZero = parsePrerepartoTranscript(
      "código de la labor 017 103 lote 2",
      workers,
      LABORS,
      { coordinatorType: "Campo" }
    );
    expect(withLeadingZero.labor?.id).toBe("desmache");
    expect(withLeadingZero.workers.map((w) => w.code)).toEqual(["103"]);
    expect(withLeadingZero.location).toBe("Lote 2");

    // Sin prefijo de labor, los números de operario y lote NO activan una labor por código
    const rosterWith17 = [...workers, { code: "17", name: "LOPEZ LUIS" }];
    const noPrefix = parsePrerepartoTranscript(
      "operario 17 lote 17",
      rosterWith17,
      LABORS,
      { coordinatorType: "Campo" }
    );
    expect(noPrefix.labor).toBeNull();
    expect(noPrefix.workers.map((w) => w.code)).toEqual(["17"]);
    expect(noPrefix.location).toBe("Lote 17");

    // Mismo número 17 en labor, operario y lote simultáneamente
    const sameNumberAllThree = parsePrerepartoTranscript(
      "labor 17 operario 17 lote 17",
      rosterWith17,
      LABORS,
      { coordinatorType: "Campo" }
    );
    expect(sameNumberAllThree.labor?.id).toBe("desmache");
    expect(sameNumberAllThree.workers.map((w) => w.code)).toEqual(["17"]);
    expect(sameNumberAllThree.location).toBe("Lote 17");

    // Rechazo por sección cuando se dicta código de Campo siendo Empacadora
    const wrongSection = parsePrerepartoTranscript(
      "labor código 17 Pedro Martinez lote 2",
      workers,
      LABORS,
      { coordinatorType: "Empacadora" }
    );
    expect(wrongSection.labor).toBeNull();
    expect(wrongSection.rejectedLabor?.id).toBe("desmache");

    // Labores transversales de novedades por alias natural y por código explícito en Campo y Empacadora
    for (const coordType of ["Campo", "Empacadora"]) {
      const vacByAlias = parsePrerepartoTranscript("vacaciones Carlos Hernandez", workers, LABORS, { coordinatorType: coordType });
      expect(vacByAlias.labor?.id).toBe("vacaciones");
      expect(vacByAlias.workers.map((w) => w.code)).toEqual(["101"]);

      const vacByCode = parsePrerepartoTranscript("labor 445 102 siguiente", workers, LABORS, { coordinatorType: coordType });
      expect(vacByCode.labor?.id).toBe("vacaciones");
      expect(vacByCode.workers.map((w) => w.code)).toEqual(["102"]);
      expect(vacByCode.submitAfter).toBe(true);

      const incapByCode = parsePrerepartoTranscript("labor código 460 Maria Rodriguez", workers, LABORS, { coordinatorType: coordType });
      expect(incapByCode.labor?.id).toBe("incap-enfermedad-gral-mayor-2-dias");
      expect(incapByCode.workers.map((w) => w.code)).toEqual(["103"]);

      const incapByAlias = parsePrerepartoTranscript("incapacidad Pedro Martinez", workers, LABORS, { coordinatorType: coordType });
      expect(incapByAlias.labor?.id).toBe("incap-enfermedad-gral-mayor-2-dias");

      const permRem = parsePrerepartoTranscript("permiso remunerado Carlos Hernandez", workers, LABORS, { coordinatorType: coordType });
      expect(permRem.labor?.id).toBe("permiso-remunerado");

      const permNoRem = parsePrerepartoTranscript("permiso no remunerado Carlos Hernandez", workers, LABORS, { coordinatorType: coordType });
      expect(permNoRem.labor?.id).toBe("permiso-no-remunerado");

      const licNoRem = parsePrerepartoTranscript("licencia no remunerada Maria Rodriguez", workers, LABORS, { coordinatorType: coordType });
      expect(licNoRem.labor?.id).toBe("licencia-no-remunerada");
    }
  });
});
