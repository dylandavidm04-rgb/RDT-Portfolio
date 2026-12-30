"use strict";

const {
  assertCanSend,
  assertCanStart,
  assertStatusTransition,
  expandDetailsByLot,
  parseAssignedLots,
  splitLots,
  validateReport
} = require("../../src/domain/validations");

const userByFarm = {
  Taiwan: { id: "taiwan-user", farm: "Taiwan" },
  "Tábano": { id: "tabano-user", farm: "Tábano" },
  Venecia: { id: "venecia-user", farm: "Venecia" }
};

function detail(overrides = {}) {
  return {
    workerCode: "123",
    workerName: "Trabajador de prueba",
    laborId: "desmache",
    location: "Lote 1",
    quantity: "2",
    unit: "Hectárea",
    hours: "",
    novelty: "NINGUNA",
    attendance: "PENDIENTE",
    observation: "",
    ...overrides
  };
}

function report(overrides = {}) {
  return {
    id: "report-unit-1",
    date: "2026-10-29",
    farm: "Tábano",
    company: "Agrotes",
    section: "A",
    status: "BORRADOR",
    details: [detail()],
    ...overrides
  };
}

function validate(input = report(), user = userByFarm["Tábano"], status = "BORRADOR", workers = new Set(["123"])) {
  return validateReport(input, user, status, workers);
}

describe("validación de asignación y labores", () => {
  test("acepta una asignación válida y normaliza los espacios", () => {
    const result = validate(report({
      section: "  Sector A  ",
      details: [detail({
        workerCode: " 123 ",
        workerName: " Trabajador de prueba ",
        location: " Lote 1 ",
        observation: " Nota "
      })]
    }));

    expect(result.section).toBe("Sector A");
    expect(result.details[0]).toMatchObject({
      workerCode: "123",
      workerName: "Trabajador de prueba",
      location: "Lote 1",
      observation: "Nota"
    });
  });

  test.each([
    ["código de trabajador", { workerCode: "" }],
    ["nombre de trabajador", { workerName: " " }],
    ["labor", { laborId: "" }],
    ["lote o ubicación", { location: " " }]
  ])("rechaza un %s obligatorio vacío", (_field, invalidDetail) => {
    expect(() => validate(report({ details: [detail(invalidDetail)] }))).toThrow();
  });

  test.each(["", "2026-02-30", "28-10-2026"])("rechaza la fecha inválida %s", (date) => {
    expect(() => validate(report({ date }))).toThrow("La fecha del reporte no es válida.");
  });

  test("acepta la sección vacía porque es opcional", () => {
    expect(validate(report({ section: "" })).section).toBe("");
  });

  test.each([
    ["desmache", "Hectárea", "Campo"],
    ["embolse", "Hectárea", "Campo"],
    ["repique", "Hora", "Campo"],
    ["fertilizante", "Bulto", "Campo"],
    ["nutricion-foliar", "Hectárea", "Campo"],
    ["control-malezas", "Hectárea", "Campo"],
    ["drenaje-limpieza", "Metro", "Campo"],
    ["moko-revision", "Hora", "Campo"],
    ["moko-erradicacion", "Hora", "Campo"],
    ["amarre-apuntalado", "Hectárea", "Campo"],
    ["guantelete", "Mata", "Campo"],
    ["resiembra", "Mata", "Campo"],
    ["calibracion", "Hora", "Campo"],
    ["seleccion", "Caja", "Empacadora"],
    ["clasificacion", "Caja", "Empacadora"],
    ["empaque", "Caja", "Empacadora"],
    ["tapa", "Caja", "Empacadora"],
    ["cartonero", "Caja", "Empacadora"],
    ["recepcion-barcadilla", "Hora", "Empacadora"],
    ["sello", "Caja", "Empacadora"],
    ["peso", "Caja", "Empacadora"],
    ["m-base", "Caja", "Empacadora"],
    ["aseo-orden", "Hora", "Empacadora"],
    ["mantenimiento-locativo", "Hora", "Empacadora"],
    ["otros", "Hora", "Empacadora"],
    ["porteria", "Hora", "Empacadora"]
  ])("acepta la unidad %s asociada a %s para coordinador de %s", (laborId, unit, coordinatorType) => {
    const user = { ...userByFarm["Tábano"], coordinatorType };
    expect(validate(report({ details: [detail({ laborId, unit })] }), user).details[0].unit).toBe(unit);
  });

  test("restringe Embolse exclusivamente a Campo y la rechaza para Empacadora", () => {
    const { LABORS } = require("../../src/domain/labors");
    const embolse = LABORS.find((item) => item.id === "embolse");
    expect(embolse).toMatchObject({
      id: "embolse",
      process: "Cultivo / campo",
      coordinatorType: "Campo"
    });
    const campoUser = { ...userByFarm["Tábano"], coordinatorType: "Campo" };
    const empacadoraUser = { ...userByFarm["Tábano"], coordinatorType: "Empacadora" };

    expect(
      validate(report({ details: [detail({ laborId: "embolse", unit: "Hectárea" })] }), campoUser).details[0].laborId
    ).toBe("embolse");

    expect(() =>
      validate(report({ details: [detail({ laborId: "embolse", unit: "Hectárea" })] }), empacadoraUser)
    ).toThrow('La labor "embolse" pertenece a Campo y no está disponible para coordinadores de Empacadora.');
  });

  test("rechaza una unidad permitida pero incompatible con la labor", () => {
    expect(() => validate(report({
      details: [detail({ laborId: "desmache", unit: "Hora" })]
    }))).toThrow("Revisa labor, unidad, cantidad, horas o novedad en la línea 1.");
  });

  test("acepta labores del catálogo dinámico y conserva la validación de unidad", () => {
    const laborUnits = new Map([["cosecha-caja", "Caja"]]);
    const input = report({ details: [detail({ laborId: "cosecha-caja", unit: "Caja" })] });
    const result = validateReport(input, userByFarm["Tábano"], "BORRADOR", new Set(["123"]), { laborUnits });

    expect(result.details[0].laborId).toBe("cosecha-caja");
    expect(() => validateReport(
      report({ details: [detail({ laborId: "cosecha-caja", unit: "Hora" })] }),
      userByFarm["Tábano"],
      "BORRADOR",
      new Set(["123"]),
      { laborUnits }
    )).toThrow("Revisa labor, unidad, cantidad, horas o novedad en la línea 1.");
  });

  test("admite una finca de la lista autorizada y exige el padrón cuando se solicita", () => {
    const user = { ...userByFarm["Tábano"], farms: ["Tábano", "Venecia"] };
    const input = report({
      farm: "Venecia",
      company: "Agrotes",
      details: [detail({ workerCode: "789" })]
    });
    const result = validateReport(input, user, "BORRADOR", new Set(["789"]), { enforceWorkerCodes: true });

    expect(result.farm).toBe("Venecia");
    expect(() => validateReport(input, user, "BORRADOR", new Set(), { enforceWorkerCodes: true }))
      .toThrow("El trabajador 789 no pertenece al padrón activo de esta finca.");
  });
});

describe("validación de cantidad y tiempo", () => {
  test("acepta cantidades y horas numéricas decimales", () => {
    const result = validate(report({
      details: [detail({
        quantity: 2.5,
        hours: 7.25,
        attendance: "PRESENTE"
      })]
    }), userByFarm["Tábano"], "EN_JORNADA");

    expect(result.details[0].quantity).toBe(2.5);
    expect(result.details[0].hours).toBe(7.25);
  });

  test.each([
    ["texto", "dos"],
    ["decimal con coma", "2,5"],
    ["negativo", "-1"]
  ])("rechaza una cantidad con formato %s", (_format, quantity) => {
    expect(() => validate(report({
      details: [detail({ quantity })]
    }))).toThrow("Revisa labor, unidad, cantidad, horas o novedad en la línea 1.");
  });

  test("normaliza una cantidad vacía a cero durante la asignación", () => {
    const result = validate(report({
      details: [detail({ quantity: "" })]
    }));
    expect(result.details[0].quantity).toBe(0);
  });

  test.each(["horas no numéricas", "7h", "7,5"])("rechaza %s", (hours) => {
    expect(() => validate(report({
      details: [detail({ hours, attendance: "PRESENTE" })]
    }), userByFarm["Tábano"], "EN_JORNADA")).toThrow();
  });

  test("rechaza horas negativas", () => {
    expect(() => validate(report({
      details: [detail({ hours: "-0.5", attendance: "PRESENTE" })]
    }), userByFarm["Tábano"], "EN_JORNADA")).toThrow();
  });

  test("acepta hasta 9 horas diarias y rechaza valores superiores a 9", () => {
    expect(validate(report({
      date: "2026-04-07",
      details: [detail({ hours: "9", attendance: "PRESENTE" })]
    }), userByFarm["Tábano"], "EN_JORNADA").details[0].hours).toBe(9);

    expect(() => validate(report({
      date: "2026-04-07",
      details: [detail({ hours: "9.5", attendance: "PRESENTE" })]
    }), userByFarm["Tábano"], "EN_JORNADA")).toThrow("no pueden superar 9 horas diarias");
  });

  test("en días miércoles limita a máximo 7 horas diarias (por tarea y acumuladas)", () => {
    // 2026-12-09 es miércoles
    expect(validate(report({
      date: "2026-12-09",
      details: [detail({ hours: "7", attendance: "PRESENTE" })]
    }), userByFarm["Tábano"], "EN_JORNADA").details[0].hours).toBe(7);

    expect(() => validate(report({
      date: "2026-12-09",
      details: [detail({ hours: "7.5", attendance: "PRESENTE" })]
    }), userByFarm["Tábano"], "EN_JORNADA")).toThrow("no pueden superar 7 horas diarias");

    expect(() => validate(report({
      date: "2026-12-09",
      details: [
        detail({ workerCode: "123", hours: "4", attendance: "PRESENTE" }),
        detail({ workerCode: "123", location: "Lote 2", hours: "3.5", attendance: "PRESENTE" })
      ]
    }), userByFarm["Tábano"], "EN_JORNADA")).toThrow("no pueden superar 7 horas diarias");
  });

  test("permite horas vacías durante la jornada abierta y las exige al enviar", () => {
    const activeReport = validate(report({
      details: [detail({ attendance: "PRESENTE", hours: "" })]
    }), userByFarm["Tábano"], "EN_JORNADA");

    expect(activeReport.details[0].hours).toBeNull();
    expect(() => assertCanSend(activeReport.details)).toThrow(
      "Registra las horas trabajadas de cada tarea antes de cerrar la jornada."
    );
    expect(() => assertCanSend([{ attendance: "PRESENTE", hours: 7 }])).not.toThrow();
  });

  test("no exige horas para una tarea de un trabajador ausente", () => {
    expect(() => assertCanSend([{ attendance: "AUSENTE", hours: null }])).not.toThrow();
  });

  test("rechaza más de 9 lotes al guardar EN_JORNADA o al enviar a nómina", () => {
    const tenLots = "L1, L2, L3, L4, L5, L6, L7, L8, L9, L10";
    expect(() => validate(report({
      details: [detail({ location: tenLots, attendance: "PRESENTE", hours: "8" })]
    }), userByFarm["Tábano"], "EN_JORNADA")).toThrow("hasta 9 lotes");

    expect(() => assertCanSend([{ attendance: "PRESENTE", hours: 8, location: tenLots }])).toThrow("hasta 9 lotes");
  });
});

describe("validación de asistencia y novedades", () => {
  test("permite confirmar asistencia mientras la asignación sigue pendiente de iniciar", () => {
    expect(validate(report({
      details: [detail({ attendance: "PRESENTE" })]
    }), userByFarm["Tábano"], "BORRADOR").details[0].attendance).toBe("PRESENTE");
  });

  test.each(["PENDIENTE", "PRESENTE", "AUSENTE"])("acepta el estado %s cuando es coherente", (attendance) => {
    const novelty = attendance === "AUSENTE" ? "AUSENCIA" : "NINGUNA";
    const quantity = attendance === "AUSENTE" ? "0" : "2";
    const hours = attendance === "AUSENTE" ? "0" : "";
    expect(validate(report({
      details: [detail({ attendance, novelty, quantity, hours })]
    }), userByFarm["Tábano"], "EN_JORNADA").details[0].attendance).toBe(attendance);
  });

  test("rechaza un estado de asistencia inválido", () => {
    expect(() => validate(report({
      details: [detail({ attendance: "DESCONOCIDA" })]
    }), userByFarm["Tábano"], "EN_JORNADA")).toThrow();
  });

  test("trata un estado vacío como pendiente por compatibilidad", () => {
    expect(validate(report({
      details: [detail({ attendance: "" })]
    }), userByFarm["Tábano"], "EN_JORNADA").details[0].attendance).toBe("PENDIENTE");
  });

  test.each(["AUSENCIA", "INCAPACIDAD", "PERMISO"])(
    "acepta la novedad %s con asistencia ausente",
    (novelty) => {
      expect(validate(report({
        details: [detail({ attendance: "AUSENTE", novelty, quantity: "0", hours: "0" })]
      }), userByFarm["Tábano"], "EN_JORNADA").details[0].novelty).toBe(novelty);
    }
  );

  test.each(["AUSENCIA", "INCAPACIDAD", "PERMISO"])(
    "requiere asistencia ausente cuando la novedad es %s",
    (novelty) => {
      for (const attendance of ["PRESENTE", "PENDIENTE"]) {
        expect(() => validate(report({
          details: [detail({ attendance, novelty })]
        }), userByFarm["Tábano"], "EN_JORNADA")).toThrow();
      }
    }
  );

  test("rechaza asistencia ausente sin una novedad que la explique", () => {
    expect(() => validate(report({
      details: [detail({ attendance: "AUSENTE", novelty: "NINGUNA", quantity: "0", hours: "0" })]
    }), userByFarm["Tábano"], "EN_JORNADA")).toThrow();
  });
});

describe("transiciones de estado de jornada", () => {
  test.each([
    ["BORRADOR", "EN_JORNADA"],
    ["EN_JORNADA", "ENVIADO"]
  ])("permite %s → %s", (currentStatus, nextStatus) => {
    expect(() => assertStatusTransition(currentStatus, nextStatus)).not.toThrow();
  });

  test.each([
    ["BORRADOR", "ENVIADO"],
    ["ENVIADO", "EN_JORNADA"],
    ["EN_JORNADA", "BORRADOR"],
    ["DESCONOCIDO", "EN_JORNADA"]
  ])("rechaza %s → %s", (currentStatus, nextStatus) => {
    expect(() => assertStatusTransition(currentStatus, nextStatus)).toThrow();
  });

  test("requiere tareas para iniciar y asistencia confirmada para enviar", () => {
    expect(() => assertCanStart([])).toThrow("Agrega al menos una tarea antes de continuar.");
    expect(() => assertCanStart([detail({ attendance: "PENDIENTE" })])).toThrow(
      "Confirma la asistencia de todos los trabajadores antes de iniciar la jornada."
    );
    expect(() => assertCanStart([detail({ attendance: "PRESENTE" })])).not.toThrow();
    expect(() => assertCanStart([detail({ attendance: "AUSENTE" })])).not.toThrow();
    expect(() => assertCanSend([{ attendance: "PENDIENTE", hours: 8 }])).toThrow(
      "Confirma la asistencia de todos los trabajadores antes de enviar a nómina."
    );
  });
});

describe("validación de finca, sociedad y trabajadores", () => {
  test.each([
    ["Tábano", "Agrotes"],
    ["Venecia", "Agrotes"],
    ["Taiwan", "Agrogaira"]
  ])("asocia %s con %s", (farm, company) => {
    const input = report({ farm, company });
    const result = validate(input, userByFarm[farm], "BORRADOR", new Set(["123"]));
    expect(result).toMatchObject({ farm, company });
  });

  test.each([
    ["Tábano", "Agrogaira"],
    ["Venecia", "Agrogaira"],
    ["Taiwan", "Agrotes"]
  ])("rechaza la sociedad incorrecta para %s", (farm, company) => {
    expect(() => validate(report({ farm, company }), userByFarm[farm])).toThrow(
      "La empresa seleccionada no corresponde a la finca del coordinador."
    );
  });

  test("rechaza un reporte de otra finca", () => {
    expect(() => validate(report({ farm: "Taiwan", company: "Agrogaira" }))).toThrow(
      "No tienes permiso para registrar reportes en esa finca."
    );
  });

  test("permite un trabajador nuevo fuera del padrón por defecto y lo rechaza si se exige padrón estricto", () => {
    const allowed = validate(report(), userByFarm["Tábano"], "BORRADOR", new Set(["456"]));
    expect(allowed.details[0].workerCode).toBe("123");

    expect(() => validateReport(
      report(),
      userByFarm["Tábano"],
      "BORRADOR",
      new Set(["456"]),
      { enforceWorkerCodes: true }
    )).toThrow(
      "El trabajador 123 no pertenece al padrón activo de esta finca."
    );
  });
});

describe("separación de lotes", () => {
  test("divide por coma, punto y coma y saltos de línea, quitando espacios", () => {
    expect(splitLots(" Lote 1, Lote 2; Lote 3\r\nLote 4 ")).toEqual([
      "Lote 1", "Lote 2", "Lote 3", "Lote 4"
    ]);
  });

  test("permite hasta nueve lotes y rechaza el décimo", () => {
    expect(splitLots(Array.from({ length: 9 }, (_, index) => `Lote ${index + 1}`).join(", "))).toHaveLength(9);
    expect(() => splitLots(Array.from({ length: 10 }, (_, index) => `Lote ${index + 1}`).join(", ")))
      .toThrow("La hoja RDT permite exportar hasta 9 lotes por tarea.");
  });

  test("ignora separadores y entradas vacías sin crear lotes fantasma", () => {
    expect(splitLots("")).toEqual([]);
    expect(splitLots(" , ; \r\n ")).toEqual([]);
  });

  test.each([
    ["lote 2, lote 3", ["lote 2", "lote 3"]],
    ["lote 03, lote 04", ["lote 03", "lote 04"]],
    ["lote 2, 3", ["lote 2", "lote 3"]],
    ["lotes 2, 3 y 4", ["Lote 2", "Lote 3", "Lote 4"]],
    ["Lote 3 y 4", ["Lote 3", "Lote 4"]],
    ["lote 2 y lote 3", ["lote 2", "lote 3"]],
    ["lote 2 - lote 3", ["lote 2", "lote 3"]],
    ["lote 2 / lote 3", ["lote 2", "lote 3"]],
    ["lote 2; lote 3", ["lote 2", "lote 3"]],
    ["lote 2 lote 3", ["lote 2", "lote 3"]],
    ["lote2, lote3", ["lote2", "lote3"]],
    ["34,35,30", ["34", "35", "30"]],
    ["L1, L2", ["L1", "L2"]],
    ["Lote 3A, 3B", ["Lote 3A", "Lote 3B"]],
    ["Lote 3, sección A", ["Lote 3, sección A"]],
    ["Lote E2E 1", ["Lote E2E 1"]],
    ["Bodega y patio", ["Bodega y patio"]]
  ])("parseAssignedLots interpreta %s como %j", (input, expected) => {
    expect(parseAssignedLots(input)).toEqual(expected);
  });

  test("expandDetailsByLot divide tareas presentes con múltiples lotes y conserva ausentes sin dividir", () => {
    const expanded = expandDetailsByLot([
      detail({ workerCode: "123", location: "lote 03, lote 04", attendance: "PRESENTE", quantity: 2, hours: 8 }),
      detail({ workerCode: "456", location: "lote 2, lote 3", attendance: "AUSENTE", novelty: "AUSENCIA", quantity: 0, hours: 0 })
    ], { resetPerformance: true });

    expect(expanded).toHaveLength(3);
    expect(expanded[0]).toMatchObject({ workerCode: "123", location: "lote 03", quantity: 0, hours: null });
    expect(expanded[1]).toMatchObject({ workerCode: "123", location: "lote 04", quantity: 0, hours: null });
    expect(expanded[2]).toMatchObject({ workerCode: "456", location: "lote 2, lote 3", attendance: "AUSENTE" });
    expect(expandDetailsByLot(expanded, { resetPerformance: true })).toHaveLength(3);
  });
});

describe("restricción de lote Empacadora según tipo de coordinador", () => {
  const ExcelJS = require("exceljs");
  const { buildRdtWorkbook } = require("../../excel-export");
  const { isEmpacadoraLocation } = require("../../src/domain/validations");

  test("permite asignar 'Empacadora' como lote únicamente a coordinadores de tipo Empacadora y lo exporta a Excel", async () => {
    const empacadoraUser = { ...userByFarm["Tábano"], coordinatorType: "Empacadora" };
    const validated = validate(report({
      section: "Empacadora",
      details: [detail({
        laborId: "empaque",
        unit: "Caja",
        location: "Empacadora",
        quantity: "40",
        hours: "8",
        attendance: "PRESENTE"
      })]
    }, empacadoraUser, "EN_JORNADA"), empacadoraUser, "EN_JORNADA");

    expect(validated.details[0].location).toBe("Empacadora");
    expect(parseAssignedLots(validated.details[0].location)).toEqual(["Empacadora"]);
    expect(expandDetailsByLot(validated.details)).toHaveLength(1);

    const buffer = await buildRdtWorkbook({
      date: "2026-11-20",
      farm: "Tábano",
      company: "Agrotes",
      section: "Empacadora",
      coordinator: "Coordinador Empacadora Tábano",
      status: "ENVIADO",
      details: validated.details
    });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    const sheet = workbook.getWorksheet("RDT");
    expect(sheet.getCell("O12").value).toBe("Empacadora");
  });

  test.each([
    "Empacadora",
    "empacadora",
    "Lote Empacadora",
    "En la empacadora",
    "Lote 1, Empacadora"
  ])("rechaza el lote '%s' para un coordinador de tipo Campo", (location) => {
    expect(isEmpacadoraLocation(location)).toBe(true);
    const campoUser = { ...userByFarm["Tábano"], coordinatorType: "Campo" };
    expect(() => validate(report({
      details: [detail({ location })]
    }, campoUser, "BORRADOR"), campoUser, "BORRADOR")).toThrow(
      'Solo los coordinadores de Empacadora pueden asignar "Empacadora" como lote.'
    );
  });

  test("rechaza horas acumuladas mayores a 9 diarias por trabajador entre múltiples tareas", () => {
    expect(() => validate(report({
      details: [
        detail({ workerCode: "123", laborId: "desmache", location: "Lote 1", attendance: "PRESENTE", hours: "5" }),
        detail({ workerCode: "123", laborId: "repique", unit: "Hora", location: "Lote 2", attendance: "PRESENTE", hours: "5" })
      ]
    }), userByFarm["Tábano"], "EN_JORNADA")).toThrow("horas acumuladas");
  });

  test("rechaza mezcla de Empacadora con lotes de campo en una misma tarea", () => {
    const empUser = { ...userByFarm["Tábano"], coordinatorType: "Empacadora" };
    expect(() => validate(report({
      details: [detail({ laborId: "seleccion", unit: "Caja", location: "Empacadora, Lote 04" })]
    }), empUser, "BORRADOR")).toThrow("No se puede mezclar");
    expect(() => validate(report({
      details: [detail({ laborId: "seleccion", unit: "Caja", location: "Empacadora y Lote 04" })]
    }), empUser, "BORRADOR")).toThrow("No se puede mezclar");
  });

  test("permite múltiples ubicaciones de Empacadora en una misma tarea", () => {
    const empUser = { ...userByFarm["Tábano"], coordinatorType: "Empacadora" };
    const validated = validate(report({
      details: [detail({ laborId: "seleccion", unit: "Caja", location: "Empacadora Línea 1, Empacadora Línea 2" })]
    }), empUser, "BORRADOR");
    expect(validated.details[0].location).toBe("Empacadora Línea 1, Empacadora Línea 2");
  });

  test("assertCanSend rechaza horas en 0 para trabajador PRESENTE sin otra tarea con horas > 0 y permite 0 h en tareas adicionales", () => {
    // Fila sin workerCode con hours: 0 -> sigue rechazando con mensaje de horas faltantes
    expect(() => assertCanSend([{ attendance: "PRESENTE", hours: 0, location: "Lote 1" }])).toThrow(
      "Registra las horas trabajadas de cada tarea antes de cerrar la jornada."
    );

    // Único registro presente con workerCode y hours: 0 -> rechaza
    expect(() => assertCanSend([
      { workerCode: "123", attendance: "PRESENTE", hours: 0, location: "Lote 1" }
    ])).toThrow(
      "Cada trabajador presente debe registrar horas mayores a 0 en al menos una tarea antes de cerrar la jornada."
    );

    // Múltiples tareas presentes del mismo trabajador todas en 0 (camelCase y snake_case) -> rechaza
    expect(() => assertCanSend([
      { workerCode: "123", attendance: "PRESENTE", hours: 0, location: "Lote 1" },
      { workerCode: "123", attendance: "PRESENTE", hours: 0, location: "Lote 2" }
    ])).toThrow(
      "Cada trabajador presente debe registrar horas mayores a 0 en al menos una tarea antes de cerrar la jornada."
    );
    expect(() => assertCanSend([
      { worker_code: "123", attendance: "PRESENTE", hours: 0, location: "Lote 1" },
      { worker_code: "123", attendance: "PRESENTE", hours: "0", location: "Lote 2" }
    ])).toThrow(
      "Cada trabajador presente debe registrar horas mayores a 0 en al menos una tarea antes de cerrar la jornada."
    );

    // Múltiples tareas presentes: 8 h en una y 0 h en otra -> acepta tanto camelCase como snake_case
    expect(() => assertCanSend([
      { workerCode: "123", attendance: "PRESENTE", hours: 8, location: "Lote 1" },
      { workerCode: "123", attendance: "PRESENTE", hours: 0, location: "Lote 2" }
    ])).not.toThrow();
    expect(() => assertCanSend([
      { worker_code: "123", attendance: "PRESENTE", hours: 8, location: "Lote 1" },
      { worker_code: "123", attendance: "PRESENTE", hours: 0, location: "Lote 2" }
    ])).not.toThrow();

    // Sigue rechazando horas null o "" aunque otra tarea del trabajador tenga horas > 0
    expect(() => assertCanSend([
      { workerCode: "123", attendance: "PRESENTE", hours: 8, location: "Lote 1" },
      { workerCode: "123", attendance: "PRESENTE", hours: null, location: "Lote 2" }
    ])).toThrow("Registra las horas trabajadas de cada tarea antes de cerrar la jornada.");
    expect(() => assertCanSend([
      { workerCode: "123", attendance: "PRESENTE", hours: 8, location: "Lote 1" },
      { workerCode: "123", attendance: "PRESENTE", hours: "", location: "Lote 2" }
    ])).toThrow("Registra las horas trabajadas de cada tarea antes de cerrar la jornada.");

    // validateReport conserva hours = 0 como 0 numérico (no null) para tareas presentes
    const validatedZero = validate(report({
      details: [
        detail({ workerCode: "123", laborId: "desmache", location: "Lote 1", quantity: "4", hours: "8", attendance: "PRESENTE" }),
        detail({ workerCode: "123", laborId: "fertilizante", unit: "Bulto", location: "Lote 2", quantity: "10", hours: "0", attendance: "PRESENTE" })
      ]
    }), userByFarm["Tábano"], "EN_JORNADA");
    expect(validatedZero.details[0].hours).toBe(8);
    expect(validatedZero.details[1].hours).toBe(0);
    expect(() => assertCanSend(validatedZero.details)).not.toThrow();
  });

  test("permite labores transversales de novedades y ausencias tanto para Campo como para Empacadora", () => {
    const campoUser = { ...userByFarm["Tábano"], coordinatorType: "Campo" };
    const empUser = { ...userByFarm["Tábano"], coordinatorType: "Empacadora" };
    const noveltyCases = [
      { laborId: "vacaciones", unit: "Jornal", novelty: "PERMISO", attendance: "AUSENTE", quantity: "0", hours: "0" },
      { laborId: "incap-enfermedad-gral-mayor-2-dias", unit: "Jornal", novelty: "INCAPACIDAD", attendance: "AUSENTE", quantity: "0", hours: "0" },
      { laborId: "dos-primeros-dias-incap-enfermedad-general", unit: "Jornal", novelty: "INCAPACIDAD", attendance: "AUSENTE", quantity: "0", hours: "0" },
      { laborId: "incap-accidente-trabajo", unit: "Jornal", novelty: "INCAPACIDAD", attendance: "AUSENTE", quantity: "0", hours: "0" },
      { laborId: "ausencia-no-justificada-anj", unit: "Hora", novelty: "AUSENCIA", attendance: "AUSENTE", quantity: "0", hours: "0" },
      { laborId: "licencia-no-remunerada", unit: "Hora", novelty: "PERMISO", attendance: "AUSENTE", quantity: "0", hours: "0" },
      { laborId: "permiso-no-remunerado", unit: "Hora", novelty: "PERMISO", attendance: "AUSENTE", quantity: "0", hours: "0" },
      { laborId: "permiso-remunerado", unit: "Hora", novelty: "NINGUNA", attendance: "PRESENTE", quantity: "8", hours: "8" }
    ];

    for (const user of [campoUser, empUser]) {
      for (const item of noveltyCases) {
        const draft = validate(report({
          details: [detail({ ...item, location: "N/A" })]
        }), user, "BORRADOR");
        expect(draft.details[0]).toMatchObject({
          laborId: item.laborId,
          location: "N/A",
          attendance: item.attendance,
          novelty: item.novelty
        });
        expect(() => assertCanStart(draft.details)).not.toThrow();
        expect(() => assertCanSend(draft.details)).not.toThrow();
      }
    }
  });

  test("permite location vacío, null o undefined para Empacadora en BORRADOR, EN_JORNADA y ENVIADO, pero lo rechaza en labores productivas de Campo", () => {
    const empUser = { ...userByFarm["Tábano"], coordinatorType: "Empacadora" };
    const campoUser = { ...userByFarm["Tábano"], coordinatorType: "Campo" };

    for (const rawLocation of ["", "   ", null, undefined]) {
      const draft = validate(report({
        section: "Empacadora",
        details: [detail({
          laborId: "empaque",
          unit: "Caja",
          location: rawLocation,
          quantity: "0",
          hours: "",
          attendance: "PENDIENTE"
        })]
      }), empUser, "BORRADOR");
      expect(draft.details[0].location).toBe("");

      const active = validate(report({
        section: "Empacadora",
        details: [detail({
          laborId: "empaque",
          unit: "Caja",
          location: rawLocation,
          quantity: "18",
          hours: "8",
          attendance: "PRESENTE"
        })]
      }), empUser, "EN_JORNADA");
      expect(active.details[0].location).toBe("");
      expect(expandDetailsByLot(active.details, { resetPerformance: true })).toEqual([
        expect.objectContaining({ workerCode: "123", laborId: "empaque", location: "", quantity: 0, hours: null })
      ]);

      const sent = validate(report({
        section: "Empacadora",
        details: [detail({
          laborId: "empaque",
          unit: "Caja",
          location: rawLocation,
          quantity: "18",
          hours: "8",
          attendance: "PRESENTE"
        })]
      }), empUser, "ENVIADO");
      expect(sent.details[0].location).toBe("");
      expect(() => assertCanStart(sent.details)).not.toThrow();
      expect(() => assertCanSend(sent.details)).not.toThrow();

      // Campo en labor productiva debe seguir rechazando lote vacío/nulo
      expect(() => validate(report({
        details: [detail({ laborId: "desmache", unit: "Hectárea", location: rawLocation })]
      }), campoUser, "BORRADOR")).toThrow("Revisa el campo location en la línea 1.");
    }

    // Campo sí permite lote vacío en labores transversales de novedad/ausencia
    const campoNovelty = validate(report({
      details: [detail({
        laborId: "vacaciones",
        unit: "Jornal",
        location: "",
        quantity: "0",
        hours: "0",
        novelty: "PERMISO",
        attendance: "AUSENTE"
      })]
    }), campoUser, "BORRADOR");
    expect(campoNovelty.details[0].location).toBe("");

    // Si Empacadora sí ingresa lote, conserva validaciones (<= 250 chars, <= 9 lotes, sin mezcla)
    expect(() => validate(report({
      details: [detail({ laborId: "empaque", unit: "Caja", location: "E".repeat(251) })]
    }), empUser, "BORRADOR")).toThrow("Revisa el campo location en la línea 1.");

    const tenLots = Array.from({ length: 10 }, (_, idx) => `Línea ${idx + 1}`).join(", ");
    expect(() => validate(report({
      details: [detail({ laborId: "empaque", unit: "Caja", location: tenLots, attendance: "PRESENTE", hours: "8" })]
    }), empUser, "EN_JORNADA")).toThrow("hasta 9 lotes");

    for (const validEmpLocation of ["Empacadora", "Línea 1", "Lote 04"]) {
      const ok = validate(report({
        details: [detail({ laborId: "empaque", unit: "Caja", location: validEmpLocation })]
      }), empUser, "BORRADOR");
      expect(ok.details[0].location).toBe(validEmpLocation);
    }

    const { buildAssignmentsPlan } = require("../../scripts/automate-rdt-flow");
    const sampleWorkers = [{ code: "123", name: "Uno" }, { code: "456", name: "Dos" }];
    const sampleLabors = [{ id: "empaque", name: "Empaque", unit: "Caja" }];
    const emptyPoolPlan = buildAssignmentsPlan(sampleWorkers, sampleLabors, {
      finca: "Tábano",
      tipoCoordinador: "Empacadora",
      proporcionLabores: 1,
      lotesDisponibles: { Empacadora: { "Tábano": [] } },
      camposPersonalizados: {}
    });
    expect(emptyPoolPlan.map((item) => item.location)).toEqual(["", ""]);

    const mixedOverridePlan = buildAssignmentsPlan(sampleWorkers, sampleLabors, {
      finca: "Tábano",
      tipoCoordinador: "Empacadora",
      proporcionLabores: 1,
      lotesDisponibles: { Empacadora: { "Tábano": ["Empacadora"] } },
      camposPersonalizados: { porTrabajador: { "123": { lote: "" } } }
    });
    expect(mixedOverridePlan.map((item) => item.location)).toEqual(["", "Empacadora"]);
  });
});
