"use strict";

const { PassThrough } = require("node:stream");
const ExcelJS = require("exceljs");
const {
  buildRdtWorkbook,
  buildDailyRdtWorkbook,
  buildConsolidatedPayrollWorkbook,
  streamConsolidatedPayrollWorkbook,
  sanitizeExcelText,
  BD_SOURCE_COLS,
  RDT_SHEET_NAMES,
  EXTRA_MANUAL_ROWS
} = require("../../excel-export");
const { handlePayrollRoutes } = require("../../src/routes/payroll");

function sampleReport(overrides = {}) {
  return {
    id: "rep-excel-1",
    date: "2026-11-13",
    farm: "Tábano",
    company: "Agrotes",
    section: "Campo",
    coordinator: "Coordinador Tábano",
    status: "ENVIADO",
    details: [
      {
        workerCode: "8013",
        workerName: "NEGRETE DORIA EDGAR DARIO",
        laborId: "desmache",
        location: "Lote 9, Lote 10",
        quantity: 6.53,
        unit: "Hectárea",
        hours: 9,
        attendance: "PRESENTE",
        novelty: "NINGUNA",
        observation: "Sin novedad"
      },
      {
        workerCode: "8062",
        workerName: "LEDESMA MOSQUERA PEDRO",
        laborId: "repique",
        location: "Lote 13",
        quantity: 25,
        unit: "Hora",
        hours: 4.5,
        attendance: "PRESENTE",
        novelty: "NINGUNA",
        observation: ""
      },
      {
        workerCode: "8013",
        workerName: "NEGRETE DORIA EDGAR DARIO",
        laborId: "embolse",
        location: "Lote 9",
        quantity: 0,
        unit: "Hectárea",
        hours: 0,
        attendance: "AUSENTE",
        novelty: "AUSENCIA",
        observation: "Ausente"
      }
    ],
    ...overrides
  };
}

describe("exportación Excel estilo referencia (excel-export.js)", () => {
  test("construye la hoja RDT con cabecera, colores, fórmulas, notas, pie de página y bloques UDP de referencia", async () => {
    const buffer = await buildRdtWorkbook(sampleReport());
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);

    // Exactamente las 10 hojas en el orden exacto de los archivos de referencia
    expect(workbook.worksheets.map((ws) => ws.name)).toEqual(RDT_SHEET_NAMES);

    const sheet = workbook.getWorksheet("RDT");
    expect(sheet).toBeDefined();

    // Vista congelada en A / fila 11, sin columnas E/F ocultas
    expect(sheet.views[0]).toMatchObject({ state: "frozen", xSplit: 1, ySplit: 11 });
    expect(sheet.getColumn(5).hidden).toBeFalsy();
    expect(sheet.getColumn(6).hidden).toBeFalsy();

    // Pie de página de firmas
    expect(sheet.headerFooter.oddFooter).toContain("Elaboro");
    expect(sheet.headerFooter.oddFooter).toContain("Administrador");
    expect(sheet.headerFooter.oddFooter).toContain("Sistemas");

    // Bloque de cabecera
    expect(sheet.getCell("B2").value).toBe("VIERNES 13 NOVIEMBRE");
    expect(sheet.getCell("B2").isMerged).toBe(true);
    expect(sheet.getCell("F2").value).toBe("RDT DIGITAL\nREPORTE DIARIO DE TRABAJO");
    expect(sheet.getCell("D4").value).toBe("008");
    expect(sheet.getCell("D4").fill.fgColor.argb).toBe("FFCCFFFF");
    expect(sheet.getCell("D5").value.formula).toContain("VLOOKUP(D4,Fincas!");
    expect(sheet.getCell("D5").value.result).toBe("Tábano");
    expect(sheet.getCell("D5").isMerged).toBe(true);
    expect(sheet.getCell("D6").fill.fgColor.argb).toBe("FFFFFF99");
    expect(sheet.getCell("D7").value).toBe(20261113);
    expect(sheet.getCell("D7").fill.fgColor.argb).toBe("FFFFFF99");
    expect(sheet.getCell("E7").value).toBe("Documento");
    expect(sheet.getCell("F7").value).toBe(19);
    expect(sheet.getCell("F7").fill.fgColor.argb).toBe("FFC0C0C0");
    expect(sheet.getCell("D8").value).toBe(2026);
    expect(sheet.getCell("D9").value).toBe(46);
    expect(sheet.getCell("I9").fill.fgColor.argb).toBe("FFCCFFFF");

    expect(sheet.getCell("M2").value.formula).toContain("VLOOKUP(L2,Archivo!");
    expect(sheet.getCell("M2").value.result).toBe("Agrotes");
    expect(sheet.getCell("L4").value).toBe(1);
    expect(sheet.getCell("M4").value.formula).toContain("VLOOKUP(L4,Usuarios!");
    expect(sheet.getCell("M4").value.result).toBe("Coordinador Tábano");
    expect(sheet.getCell("M6").value.result).toBe("Campo");
    expect(sheet.getCell("M8").value.result).toBe("Enviado a nómina");

    // Fila 10 (UDP) y Fila 11 (encabezados)
    expect(sheet.getCell("O10").value).toBe("UDP 1");
    expect(sheet.getCell("O10").fill.fgColor.argb).toBe("FFCCFFFF");
    expect(sheet.getCell("AA10").value).toBe("UDP 4");
    expect(sheet.getCell("AA10").fill.fgColor.argb).toBe("FF808080");
    expect(sheet.getCell("AE10").value).toBe("UDP 5");
    expect(sheet.getCell("AE10").fill.fgColor.argb).toBe("FF000000");

    // A11 incluye las 50 filas adicionales para llenado manual (19 + 50 = 69)
    expect(sheet.getCell("A11").value).toEqual({ formula: `COUNT(A12:A${19 + EXTRA_MANUAL_ROWS})`, result: 3 });
    expect(sheet.getCell("D11").value).toBe("Nombre del Trabajador");
    expect(sheet.getCell("D11").isMerged).toBe(true);
    expect(sheet.getCell("B11").fill.fgColor.argb).toBe("FFCCFFFF");
    expect(sheet.getCell("AA11").fill.fgColor.argb).toBe("FF000000");
    expect(sheet.getCell("AE11").fill.fgColor.argb).toBe("FF808080");
    expect(sheet.getCell("AY11").fill.fgColor.argb).toBe("FF000000");
    expect(sheet.getCell("AZ11").fill.fgColor.argb).toBe("FFFFFF00");
    expect(sheet.getCell("BA11").value).toBe("Unidad");
    expect(sheet.getCell("BA11").fill.fgColor.argb).toBe("FFCCFFFF");

    // Filas de detalle con fórmulas nativas (VLOOKUP, IF, SUM de áreas)
    expect(sheet.getCell("A12").value).toBe(1);
    expect(sheet.getCell("C12").value).toBe("8013");
    expect(sheet.getCell("C12").fill.fgColor.argb).toBe("FFCCFFFF");
    expect(sheet.getCell("D12").value.formula).toContain("VLOOKUP(C12,Lista_Trabaja!");
    expect(sheet.getCell("D12").value.result).toBe("NEGRETE DORIA EDGAR DARIO");
    expect(sheet.getCell("D12").isMerged).toBe(true);
    expect(sheet.getCell("D12").alignment.horizontal).toBe("center");
    expect(sheet.getCell("D12").fill?.fgColor?.argb).toBeUndefined();
    expect(sheet.getCell("G12").value).toBe(9);
    expect(sheet.getCell("G12").fill.fgColor.argb).toBe("FFCCFFFF");
    expect(sheet.getCell("H12").value).toEqual({ formula: 'IF(G12="","",G12)', result: 9 });
    expect(sheet.getCell("I12").value).toEqual({ formula: 'IF(C12="","",$D$4)', result: "008" });
    expect(sheet.getCell("J12").value).toBe("17");
    expect(sheet.getCell("J12").fill.fgColor.argb).toBe("FFCCFFFF");
    expect(sheet.getCell("K12").value.formula).toContain("VLOOKUP(J12,Lista_Labores!");
    expect(sheet.getCell("K12").value.result).toBe("Desmache");
    expect(sheet.getCell("L12").value).toBe(6.53);
    expect(sheet.getCell("L12").fill.fgColor.argb).toBe("FFCCFFFF");
    expect(sheet.getCell("O12").value).toBe("Lote 9");
    expect(sheet.getCell("O12").border.left.style).toBe("thin");
    expect(sheet.getCell("P12").value).toBeNull();
    expect(sheet.getCell("S12").value).toBe("Lote 10");
    expect(sheet.getCell("P13").value).toBe(25);
    expect(sheet.getCell("L13").value.formula).toContain("SUM(P13,T13,X13,AB13,AF13,AJ13,AN13,AR13,AV13)");
    expect(sheet.getCell("L13").value.result).toBe(25);
    expect(sheet.getCell("AY12").value).toBe("Sin novedad");
    expect(sheet.getCell("BA12").value).toBe("Hectárea");
    expect(sheet.getCell("BB12").value).toBe("Presente");
    expect(sheet.getCell("BC12").value).toBe("Ninguna");

    // Fórmulas de validación en AZ (OK, Revisar Valor, Reporte debe ser mayor de 0)
    expect(sheet.getCell("AZ12").value).toEqual({
      formula: 'IF(L12="","",IF(L12>20,"Revisar Valor",IF(L12>0,"OK","Reporte debe ser mayor de 0")))',
      result: "OK"
    });
    expect(sheet.getCell("AZ12").font.size).toBe(10);
    expect(sheet.getCell("AZ12").font.color.argb).toBe("FFFF0000");
    expect(sheet.getCell("AZ12").font.bold).toBe(true);
    expect(sheet.getCell("AZ12").alignment.horizontal).toBe("left");
    expect(sheet.getCell("AZ13").value.result).toBe("Revisar Valor");
    expect(sheet.getCell("AZ19").value.result).toBe("Reporte debe ser mayor de 0");
    expect(sheet.pageSetup.printArea).toBe("A1:BC19");

    // 50 filas adicionales vacías preformateadas con fórmulas protegidas (20..69)
    expect(sheet.getCell("A20").value.formula).toBe('IF(C20="","",COUNTA($C$12:C20))');
    expect(sheet.getCell("D20").value.formula).toContain("VLOOKUP(C20,Lista_Trabaja!");
    expect(sheet.getCell("H20").value.formula).toBe('IF(G20="","",G20)');
    expect(sheet.getCell("I20").value.formula).toBe('IF(C20="","",$D$4)');
    expect(sheet.getCell("K20").value.formula).toContain("VLOOKUP(J20,Lista_Labores!");
    expect(sheet.getCell("L20").value.formula).toContain("SUM(P20,T20,X20,AB20,AF20,AJ20,AN20,AR20,AV20)");
    expect(sheet.getCell("AZ20").value.formula).toContain('IF(L20="",""');
    expect(sheet.getCell("AZ69").value.formula).toContain('IF(L69="",""');
  });

  test("genera BD, Analisis, Control Horas -- Areas y Detalle Labor con fórmulas cubriendo las 50 filas manuales", async () => {
    const buffer = await buildRdtWorkbook(sampleReport());
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);

    // BD (fila 2..59 refleja RDT!12..69)
    const bd = workbook.getWorksheet("BD");
    expect(bd).toBeDefined();
    expect(bd.getCell("A2").value).toEqual({ formula: 'IF(RDT!A12="","",RDT!A12)', result: 1 });
    expect(bd.getCell("C2").value).toEqual({ formula: 'IF(RDT!C12="","",RDT!C12)', result: "8013" });
    expect(bd.getCell("J2").value).toEqual({ formula: 'IF(RDT!L12="","",RDT!L12)', result: 6.53 });
    expect(bd.getCell("J59").value.formula).toBe('IF(RDT!L69="","",RDT!L69)');

    // Analisis
    const analisis = workbook.getWorksheet("Analisis");
    expect(analisis).toBeDefined();
    expect(analisis.getCell("B1").value).toBe("CONTEO TRABAJADORES RDT");
    expect(analisis.getCell("K1").value).toBe("BASE DE DATOS TRABAJADORES");
    expect(analisis.getCell("T1").value).toBe("VERIFICACIÓN");
    expect(analisis.getCell("B6").value).toBe("Código Trabajador");
    expect(analisis.getCell("C6").value).toBe("Nombre del Trabajador");
    expect(analisis.getCell("B7").value).toBe("8013");
    expect(analisis.getCell("B8").value).toBe("8062");
    expect(analisis.getCell("B9").value).toBe("Total trabajadores");
    expect(analisis.getCell("C9").value).toEqual({ formula: "COUNTA(B7:B8)", result: 2 });
    expect(analisis.getCell("T7").value.formula).toContain("BD!$C$2:$D$59");

    // Control Horas -- Areas (referencia a BD hasta fila 59)
    const summary = workbook.getWorksheet("Control Horas -- Areas");
    expect(summary).toBeDefined();
    expect(summary.getCell("B1").value).toBe("RESUMEN LABORES");
    expect(summary.getCell("E1").value).toBe("CONTEO DE HORAS");
    expect(summary.getCell("B6").value).toBe("Nombre Labor");
    expect(summary.getCell("C6").value).toBe("Total");
    expect(summary.getCell("E6").value).toBe("Código Trabajador");
    expect(summary.getCell("F6").value).toBe("Nombre del Trabajador");
    expect(summary.getCell("G6").value).toBe("Horas Labor");
    expect(summary.getCell("H6").value).toBe("Horas Jornada");

    expect(summary.getCell("B7").value).toBe("Desmache");
    expect(summary.getCell("C7").value).toEqual({
      formula: "SUMIF(BD!$I$2:$I$59,B7,BD!$J$2:$J$59)",
      result: 6.53
    });
    expect(summary.getCell("B10").value).toBe("Total general");
    expect(summary.getCell("C10").value).toEqual({ formula: "SUM(C7:C9)", result: 31.53 });

    expect(summary.getCell("E7").value).toBe("8013");
    expect(summary.getCell("F7").value.result).toBe("NEGRETE DORIA EDGAR DARIO");
    expect(summary.getCell("G7").value).toEqual({
      formula: "SUMIF(BD!$C$2:$C$59,E7,BD!$F$2:$F$59)",
      result: 9
    });
    expect(summary.getCell("H7").value).toEqual({
      formula: "SUMIF(BD!$C$2:$C$59,E7,BD!$E$2:$E$59)",
      result: 9
    });
    expect(summary.getCell("E8").value).toBe("8062");
    expect(summary.getCell("F8").value.result).toBe("LEDESMA MOSQUERA PEDRO");
    expect(summary.getCell("G8").value.result).toBe(4.5);
    expect(summary.getCell("E9").value).toBe("Total general");
    expect(summary.getCell("G9").value).toEqual({ formula: "SUM(G7:G8)", result: 13.5 });

    // Detalle Labor
    const detalle = workbook.getWorksheet("Detalle Labor");
    expect(detalle).toBeDefined();
    expect(detalle.getCell("B1").value).toBe("RESUMEN LABORES");
    expect(detalle.getCell("B6").value).toBe("Código Trabajador");
    expect(detalle.getCell("B7").value).toBe("8013");
    expect(detalle.getCell("D7").value.formula).toContain("SUMIF(BD!$C$2:$C$59,B7,BD!$J$2:$J$59)");
    expect(detalle.getCell("D7").value.result).toBe(6.53);
    expect(detalle.getCell("B9").value).toBe("Total general");
    expect(detalle.getCell("D9").value).toEqual({ formula: "SUM(D7:D8)", result: 31.53 });
  });

  test("maneja reportes sin detalles dejando 50 filas manuales y sin fórmulas de rango inválidas en las 10 hojas", async () => {
    const buffer = await buildRdtWorkbook(sampleReport({ details: [] }));
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);

    expect(workbook.worksheets.map((ws) => ws.name)).toEqual(RDT_SHEET_NAMES);
    const rdt = workbook.getWorksheet("RDT");
    const analisis = workbook.getWorksheet("Analisis");
    const summary = workbook.getWorksheet("Control Horas -- Areas");
    const detalle = workbook.getWorksheet("Detalle Labor");

    expect(rdt.getCell("A11").value.formula).toBe(`COUNT(A12:A${11 + EXTRA_MANUAL_ROWS})`);
    expect(rdt.getCell("A11").value.result ?? 0).toBe(0);
    expect(rdt.getCell("AZ12").value.formula).toContain('IF(L12="",""');
    expect(analisis.getCell("B7").value).toBe("Total trabajadores");
    expect(analisis.getCell("C7").value).toBe(0);
    expect(summary.getCell("B7").value).toBe("Total general");
    expect(summary.getCell("C7").value).toBe(0);
    expect(summary.getCell("E7").value).toBe("Total general");
    expect(summary.getCell("G7").value).toBe(0);
    expect(summary.getCell("H7").value).toBe(0);
    expect(detalle.getCell("B7").value).toBe("Total general");
    expect(detalle.getCell("D7").value).toBe(0);
  });

  test("aplica umbral >10 en Validación de Reportes para Gaira y >20 para Tábano, Taiwan y Venecia", async () => {
    const gairaReport = sampleReport({
      farm: "Gaira",
      details: [
        {
          workerCode: "1128",
          workerName: "OSWALDO ESCOBAR",
          laborId: "desmache",
          location: "Lote 3",
          quantity: 12,
          unit: "Hectárea",
          hours: 8,
          attendance: "PRESENTE",
          novelty: "NINGUNA",
          observation: ""
        }
      ]
    });
    const wbGaira = new ExcelJS.Workbook();
    await wbGaira.xlsx.load(await buildRdtWorkbook(gairaReport, { farmSettings: { externalCode: "001", documentCode: 19 } }));
    const rdtGaira = wbGaira.getWorksheet("RDT");
    expect(rdtGaira.getCell("AZ12").value).toEqual({
      formula: 'IF(L12="","",IF(L12>10,"Revisar Valor",IF(L12>0,"OK","Reporte debe ser mayor de 0")))',
      result: "Revisar Valor"
    });
    expect(rdtGaira.getCell("AZ13").value.formula).toContain("L13>10");

    const taiwanReport = sampleReport({
      farm: "Taiwan",
      details: [{ ...gairaReport.details[0], quantity: 12 }]
    });
    const wbTaiwan = new ExcelJS.Workbook();
    await wbTaiwan.xlsx.load(await buildRdtWorkbook(taiwanReport));
    expect(wbTaiwan.getWorksheet("RDT").getCell("AZ12").value).toEqual({
      formula: 'IF(L12="","",IF(L12>20,"Revisar Valor",IF(L12>0,"OK","Reporte debe ser mayor de 0")))',
      result: "OK"
    });
  });

  test("incluye periodCode, farmSettings, códigos externos, Valor Unidad y Porcentaje Recargo cuando están definidos", async () => {
    const report = sampleReport({
      farm: "Taiwan",
      periodCode: "2026111",
      details: [
        {
          workerCode: "9001",
          workerName: "TRABAJADOR TAIWAN",
          laborId: "embolse",
          location: "Lote 1",
          quantity: 10,
          unit: "Hectárea",
          hours: 8,
          attendance: "PRESENTE",
          novelty: "NINGUNA",
          observation: "",
          externalLaborCode: "EXT-EMB-01",
          unitValue: 2500,
          surchargePct: 25
        }
      ]
    });
    const buffer = await buildRdtWorkbook(report, {
      farmSettings: { externalCode: "009", documentCode: 21 }
    });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    const sheet = workbook.getWorksheet("RDT");
    expect(sheet.getCell("D4").value).toBe("009");
    expect(sheet.getCell("D6").value).toBe("2026111");
    expect(sheet.getCell("F7").value).toBe(21);
    expect(sheet.getCell("I12").value).toEqual({ formula: 'IF(C12="","",$D$4)', result: "009" });
    expect(sheet.getCell("J12").value).toBe("EXT-EMB-01");
    expect(sheet.getCell("M12").value).toBe(2500);
    expect(sheet.getCell("N12").value).toBe(25);
  });

  test("buildConsolidatedPayrollWorkbook genera las 3 hojas con totales y fórmulas", async () => {
    const buffer = await buildConsolidatedPayrollWorkbook({
      farm: "Tábano",
      company: "Agrotes",
      periodCode: "2026111",
      startDate: "2026-11-01",
      endDate: "2026-11-15",
      farmSettings: { externalCode: "008", documentCode: 19 },
      labors: [
        { id: "desmache", name: "Desmache", externalCode: "17", unitValue: 1000, surchargePct: 0 }
      ],
      reports: [
        sampleReport({
          date: "2026-11-13",
          details: [
            {
              workerCode: "8013",
              workerName: "NEGRETE DORIA EDGAR DARIO",
              laborId: "desmache",
              location: "Lote 9",
              quantity: 5,
              unit: "Hectárea",
              hours: 8,
              attendance: "PRESENTE",
              novelty: "NINGUNA",
              observation: "",
              unitValue: 1000,
              surchargePct: 10
            }
          ]
        })
      ]
    });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    expect(workbook.getWorksheet("RDT Consolidado")).toBeDefined();
    expect(workbook.getWorksheet("Nómina Trabajadores")).toBeDefined();
    expect(workbook.getWorksheet("Resumen Labores")).toBeDefined();
    const s2 = workbook.getWorksheet("Nómina Trabajadores");
    expect(s2.getCell("A4").value).toBe("8013");
    expect(s2.getCell("G4").value).toBe(5500);
  });

  test("buildConsolidatedPayrollWorkbook no cuenta días ausentes como días trabajados y agrupa ausencias por fecha", async () => {
    const buffer = await buildConsolidatedPayrollWorkbook({
      farm: "Tábano",
      company: "Agrotes",
      periodCode: "2026111",
      startDate: "2026-11-01",
      endDate: "2026-11-15",
      reports: [
        sampleReport({
          date: "2026-11-02",
          details: [
            {
              workerCode: "8013",
              workerName: "Trabajador Uno",
              laborId: "desmache",
              location: "Lote 1",
              quantity: 0,
              unit: "Hectárea",
              hours: 0,
              attendance: "AUSENTE",
              novelty: "AUSENCIA",
              observation: ""
            },
            {
              workerCode: "8013",
              workerName: "Trabajador Uno",
              laborId: "repique",
              location: "Lote 2",
              quantity: 0,
              unit: "Hora",
              hours: 0,
              attendance: "AUSENTE",
              novelty: "AUSENCIA",
              observation: ""
            }
          ]
        })
      ]
    });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    const s2 = workbook.getWorksheet("Nómina Trabajadores");
    expect(s2.getCell("C4").value).toBe(0); // Días Trabajados
    expect(s2.getCell("F4").value).toBe(1); // Ausencias únicas por fecha
  });

  test("buildDailyRdtWorkbook unifica Campo y Empacadora del día en 4 hojas preservando filas, orden y fórmulas", async () => {
    const campoReport = sampleReport({
      id: "rep-day-campo",
      date: "2026-11-18",
      farm: "Tábano",
      company: "Agrotes",
      section: "Campo",
      coordinatorType: "Campo",
      coordinator: "Coord Campo",
      periodCode: "2026112",
      updatedAt: "2026-11-18T17:00:00.000Z",
      details: [
        {
          workerCode: "8013",
          workerName: "NEGRETE DORIA EDGAR DARIO",
          laborId: "desmache",
          location: "Lote 9",
          quantity: 5,
          unit: "Hectárea",
          hours: 4,
          attendance: "PRESENTE",
          novelty: "NINGUNA",
          observation: "=cmd|' /C calc'!A0",
          externalLaborCode: "EXT-17",
          unitValue: 2500,
          surchargePct: 10
        },
        {
          workerCode: "8099",
          workerName: "AUSENTE CAMPO",
          laborId: "embolse",
          location: "Lote 10",
          quantity: 0,
          unit: "Hectárea",
          hours: 0,
          attendance: "AUSENTE",
          novelty: "AUSENCIA",
          observation: "Falta justificada"
        }
      ]
    });

    const empacadoraReport = sampleReport({
      id: "rep-day-emp",
      date: "2026-11-18",
      farm: "Tábano",
      company: "Agrotes",
      section: "Empacadora",
      coordinatorType: "Empacadora",
      coordinator: "Coord Empacadora",
      periodCode: "2026112",
      updatedAt: "2026-11-18T16:00:00.000Z",
      details: [
        {
          workerCode: "8013",
          workerName: "NEGRETE DORIA EDGAR DARIO",
          laborId: "empaque",
          location: "Empacadora",
          quantity: 12,
          unit: "Caja",
          hours: 4,
          attendance: "PRESENTE",
          novelty: "NINGUNA",
          observation: "Turno tarde",
          unitValue: 1200,
          surchargePct: 0
        },
        {
          workerCode: "8062",
          workerName: "LEDESMA MOSQUERA PEDRO",
          laborId: "empaque",
          location: "Empacadora",
          quantity: 18,
          unit: "Caja",
          hours: 8,
          attendance: "PRESENTE",
          novelty: "NINGUNA",
          observation: ""
        }
      ]
    });

    // Pasamos Empacadora primero para confirmar que Campo queda primero en el libro
    const buffer = await buildDailyRdtWorkbook([empacadoraReport, campoReport], {
      farmSettings: { externalCode: "008", documentCode: 22 },
      labors: [
        { id: "desmache", name: "Desmache", externalCode: "17", unitValue: 2000, surchargePct: 0 },
        { id: "embolse", name: "Embolse", externalCode: "18", unitValue: 1800, surchargePct: 0 },
        { id: "empaque", name: "Empaque", externalCode: "99", unitValue: 1500, surchargePct: 5 }
      ]
    });

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);

    expect(workbook.worksheets.map((ws) => ws.name)).toEqual(RDT_SHEET_NAMES);

    const rdt = workbook.getWorksheet("RDT");
    expect(rdt.getCell("D4").value).toBe("008");
    expect(rdt.getCell("D6").value).toBe("2026112");
    expect(rdt.getCell("F7").value).toBe(22);
    expect(rdt.getCell("M4").value.result).toBe("Coord Campo / Coord Empacadora");
    expect(rdt.getCell("M6").value.result).toBe("Campo + Empacadora");
    expect(rdt.getCell("M8").value.result).toBe("Enviado a nómina");
    expect(rdt.getCell("A11").value).toEqual({ formula: `COUNT(A12:A${20 + EXTRA_MANUAL_ROWS})`, result: 4 });
    expect(rdt.pageSetup.printArea).toBe("A1:BC20");

    // Orden: primero presentes (Campo -> Empacadora en filas 12..14), luego 5 filas en blanco (15..19), al final AUSENTE (fila 20)
    expect(rdt.getCell("C12").value).toBe("8013");
    expect(rdt.getCell("K12").value.result).toBe("Desmache");
    expect(rdt.getCell("J12").value).toBe("EXT-17");
    expect(rdt.getCell("M12").value).toBe(2500);
    expect(rdt.getCell("N12").value).toBe(10);
    expect(rdt.getCell("AY12").value).toBe("'=cmd|' /C calc'!A0");

    expect(rdt.getCell("C13").value).toBe("8013");
    expect(rdt.getCell("K13").value.result).toBe("Empaque");
    expect(rdt.getCell("J13").value).toBe("99");
    expect(rdt.getCell("M13").value).toBe(1200);
    expect(rdt.getCell("N13").value).toBe(0);

    expect(rdt.getCell("C14").value).toBe("8062");
    expect(rdt.getCell("K14").value.result).toBe("Empaque");
    expect(rdt.getCell("M14").value).toBe(1500);
    expect(rdt.getCell("N14").value).toBe(5);

    for (let blankRow = 15; blankRow <= 19; blankRow += 1) {
      expect(rdt.getRow(blankRow).height).toBe(13.5);
      expect(rdt.getCell(blankRow, 1).value.formula).toBe(`IF(C${blankRow}="","",COUNTA($C$12:C${blankRow}))`);
      expect(rdt.getCell(blankRow, 1).value.result ?? "").toBe("");
      expect(rdt.getCell(blankRow, 1).border.right.style).toBe("thin");
      expect(rdt.getCell(blankRow, 3).value).toBeNull();
      expect(rdt.getCell(blankRow, 3).fill.fgColor.argb).toBe("FFCCFFFF");
      expect(rdt.getCell(blankRow, 4).isMerged).toBe(true);
      expect(rdt.getCell(blankRow, 52).value.formula).toContain(`IF(L${blankRow}="",""`);
      expect(rdt.getCell(blankRow, 52).value.result ?? "").toBe("");
    }

    expect(rdt.getCell("A20").value).toBe(4);
    expect(rdt.getCell("C20").value).toBe("8099");
    expect(rdt.getCell("BB20").value).toBe("Ausente");

    // Analisis: 3 trabajadores únicos (8013 no se duplica)
    const analisis = workbook.getWorksheet("Analisis");
    expect(analisis.getCell("C10").value).toEqual({ formula: "COUNTA(B7:B9)", result: 3 });

    // Control Horas -- Areas: suma de unidades por labor y horas acumuladas por trabajador (8013 = 4 + 4 = 8)
    const control = workbook.getWorksheet("Control Horas -- Areas");
    expect(control.getCell("B7").value).toBe("Desmache");
    expect(control.getCell("C7").value).toEqual({ formula: "SUMIF(BD!$I$2:$I$60,B7,BD!$J$2:$J$60)", result: 5 });
    expect(control.getCell("B8").value).toBe("Empaque");
    expect(control.getCell("C8").value).toEqual({ formula: "SUMIF(BD!$I$2:$I$60,B8,BD!$J$2:$J$60)", result: 30 });
    expect(control.getCell("C10").value).toEqual({ formula: "SUM(C7:C9)", result: 35 });

    expect(control.getCell("E7").value).toBe("8013");
    expect(control.getCell("F7").value.result).toBe("NEGRETE DORIA EDGAR DARIO");
    expect(control.getCell("G7").value).toEqual({ formula: "SUMIF(BD!$C$2:$C$60,E7,BD!$F$2:$F$60)", result: 8 });
    expect(control.getCell("G10").value).toEqual({ formula: "SUM(G7:G9)", result: 16 });

    // Detalle Labor: unidades acumuladas por código de trabajador (8013 = 5 + 12 = 17)
    const detalle = workbook.getWorksheet("Detalle Labor");
    expect(detalle.getCell("B7").value).toBe("8013");
    expect(detalle.getCell("D7").value.formula).toContain("SUMIF(BD!$C$2:$C$60,B7,BD!$J$2:$J$60)");
    expect(detalle.getCell("D7").value.result).toBe(17);
    expect(detalle.getCell("D10").value).toEqual({ formula: "SUM(D7:D9)", result: 35 });
  });

  test("separa ausentes al final con exactamente 5 filas en blanco cuando están intercalados", async () => {
    const interleaved = sampleReport({
      details: [
        {
          workerCode: "101",
          workerName: "AUSENTE UNO",
          laborId: "desmache",
          location: "Lote 1",
          quantity: 0,
          unit: "Hectárea",
          hours: 0,
          attendance: "AUSENTE",
          novelty: "AUSENCIA",
          observation: ""
        },
        {
          workerCode: "102",
          workerName: "PRESENTE UNO",
          laborId: "desmache",
          location: "Lote 2",
          quantity: 5,
          unit: "Hectárea",
          hours: 8,
          attendance: "PRESENTE",
          novelty: "NINGUNA",
          observation: ""
        },
        {
          workerCode: "103",
          workerName: "AUSENTE DOS",
          laborId: "embolse",
          location: "Lote 3",
          quantity: 0,
          unit: "Hectárea",
          hours: 0,
          attendance: "AUSENTE",
          novelty: "INCAPACIDAD",
          observation: ""
        },
        {
          workerCode: "104",
          workerName: "PENDIENTE UNO",
          laborId: "repique",
          location: "Lote 4",
          quantity: 3,
          unit: "Hora",
          hours: 4,
          attendance: "PENDIENTE",
          novelty: "NINGUNA",
          observation: ""
        }
      ]
    });

    const buffer = await buildRdtWorkbook(interleaved);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);

    const rdt = workbook.getWorksheet("RDT");
    // Filas 12-13: no ausentes en orden relativo (102, 104)
    expect(rdt.getCell("A12").value).toBe(1);
    expect(rdt.getCell("C12").value).toBe("102");
    expect(rdt.getCell("A13").value).toBe(2);
    expect(rdt.getCell("C13").value).toBe("104");

    // Filas 14-18: exactamente 5 filas de separación con el mismo diseño de tabla y fórmulas vacías seguras
    for (let r = 14; r <= 18; r += 1) {
      expect(rdt.getRow(r).height).toBe(13.5);
      expect(rdt.getCell(r, 1).value.formula).toBe(`IF(C${r}="","",COUNTA($C$12:C${r}))`);
      expect(rdt.getCell(r, 1).value.result ?? "").toBe("");
      expect(rdt.getCell(r, 1).border.right.style).toBe("thin");
      expect(rdt.getCell(r, 2).value).toBeNull();
      expect(rdt.getCell(r, 2).border.left.style).toBe("thin");
      expect(rdt.getCell(r, 3).value).toBeNull();
      expect(rdt.getCell(r, 3).fill.fgColor.argb).toBe("FFCCFFFF");
      expect(rdt.getCell(r, 4).isMerged).toBe(true);
      expect(rdt.getCell(r, 4).value.formula).toContain(`VLOOKUP(C${r},Lista_Trabaja!`);
      expect(rdt.getCell(r, 4).value.result ?? "").toBe("");
      expect(rdt.getCell(r, 7).value).toBeNull();
      expect(rdt.getCell(r, 7).fill.fgColor.argb).toBe("FFCCFFFF");
      expect(rdt.getCell(r, 8).value.formula).toBe(`IF(G${r}="","",G${r})`);
      expect(rdt.getCell(r, 8).value.result ?? "").toBe("");
      expect(rdt.getCell(r, 9).value.formula).toBe(`IF(C${r}="","",$D$4)`);
      expect(rdt.getCell(r, 10).value).toBeNull();
      expect(rdt.getCell(r, 10).fill.fgColor.argb).toBe("FFCCFFFF");
      expect(rdt.getCell(r, 11).value.formula).toContain(`VLOOKUP(J${r},Lista_Labores!`);
      expect(rdt.getCell(r, 11).value.result ?? "").toBe("");
      expect(rdt.getCell(r, 12).fill.fgColor.argb).toBe("FFCCFFFF");
      expect(rdt.getCell(r, 12).value.formula).toContain(`SUM(P${r},T${r},X${r},AB${r},AF${r},AJ${r},AN${r},AR${r},AV${r})`);
      expect(rdt.getCell(r, 12).value.result ?? "").toBe("");
      expect(rdt.getCell(r, 52).value.formula).toContain(`IF(L${r}="",""`);
      expect(rdt.getCell(r, 52).value.result ?? "").toBe("");
      expect(rdt.getCell(r, 52).border.right.style).toBe("thin");
      expect(rdt.getCell(r, 55).border.bottom.style).toBe("thin");
    }

    // Filas 19-20: ausentes en orden relativo (101, 103)
    expect(rdt.getCell("A19").value).toBe(3);
    expect(rdt.getCell("C19").value).toBe("101");
    expect(rdt.getCell("BB19").value).toBe("Ausente");
    expect(rdt.getCell("A20").value).toBe(4);
    expect(rdt.getCell("C20").value).toBe("103");
    expect(rdt.getCell("BB20").value).toBe("Ausente");

    // Fórmulas, printArea y pie de firmas
    expect(rdt.getCell("A11").value).toEqual({ formula: `COUNT(A12:A${20 + EXTRA_MANUAL_ROWS})`, result: 4 });
    expect(rdt.pageSetup.printArea).toBe("A1:BC20");
    expect(rdt.headerFooter.oddFooter).toContain("Elaboro");
    expect(rdt.headerFooter.oddFooter).toContain("Administrador");
    expect(rdt.headerFooter.oddFooter).toContain("Sistemas");

    const analisis = workbook.getWorksheet("Analisis");
    expect(analisis.getCell("C11").value).toEqual({ formula: "COUNTA(B7:B10)", result: 4 });

    const control = workbook.getWorksheet("Control Horas -- Areas");
    expect(control.getCell("C7").value).toEqual({ formula: "SUMIF(BD!$I$2:$I$60,B7,BD!$J$2:$J$60)", result: 5 });
    expect(control.getCell("C10").value).toEqual({ formula: "SUM(C7:C9)", result: 8 });
    expect(control.getCell("G11").value).toEqual({ formula: "SUM(G7:G10)", result: 12 });

    const detalle = workbook.getWorksheet("Detalle Labor");
    expect(detalle.getCell("D7").value.formula).toContain("SUMIF(BD!$C$2:$C$60,B7,BD!$J$2:$J$60)");
    expect(detalle.getCell("D7").value.result).toBe(5);
    expect(detalle.getCell("D11").value).toEqual({ formula: "SUM(D7:D10)", result: 8 });
  });

  test("no agrega filas en blanco si no hay ausentes ni si todos son ausentes", async () => {
    const onlyPresent = sampleReport({
      details: [
        {
          workerCode: "201",
          workerName: "PRESENTE A",
          laborId: "desmache",
          location: "Lote 1",
          quantity: 4,
          unit: "Hectárea",
          hours: 8,
          attendance: "PRESENTE",
          novelty: "NINGUNA",
          observation: ""
        },
        {
          workerCode: "202",
          workerName: "PRESENTE B",
          laborId: "repique",
          location: "Lote 2",
          quantity: 6,
          unit: "Hora",
          hours: 6,
          attendance: "PRESENTE",
          novelty: "NINGUNA",
          observation: ""
        }
      ]
    });
    const wbPresent = new ExcelJS.Workbook();
    await wbPresent.xlsx.load(await buildRdtWorkbook(onlyPresent));
    const rdtPresent = wbPresent.getWorksheet("RDT");
    expect(rdtPresent.getCell("A11").value).toEqual({ formula: `COUNT(A12:A${13 + EXTRA_MANUAL_ROWS})`, result: 2 });
    expect(rdtPresent.getCell("C12").value).toBe("201");
    expect(rdtPresent.getCell("C13").value).toBe("202");
    expect(rdtPresent.getCell("C14").value).toBeNull();
    expect(rdtPresent.pageSetup.printArea).toBe("A1:BC13");

    const onlyAbsent = sampleReport({
      details: [
        {
          workerCode: "301",
          workerName: "AUSENTE A",
          laborId: "desmache",
          location: "Lote 1",
          quantity: 0,
          unit: "Hectárea",
          hours: 0,
          attendance: "AUSENTE",
          novelty: "AUSENCIA",
          observation: ""
        },
        {
          workerCode: "302",
          workerName: "AUSENTE B",
          laborId: "embolse",
          location: "Lote 2",
          quantity: 0,
          unit: "Hectárea",
          hours: 0,
          attendance: "AUSENTE",
          novelty: "PERMISO",
          observation: ""
        }
      ]
    });
    const wbAbsent = new ExcelJS.Workbook();
    await wbAbsent.xlsx.load(await buildRdtWorkbook(onlyAbsent));
    const rdtAbsent = wbAbsent.getWorksheet("RDT");
    expect(rdtAbsent.getCell("A11").value).toEqual({ formula: `COUNT(A12:A${13 + EXTRA_MANUAL_ROWS})`, result: 2 });
    expect(rdtAbsent.getCell("C12").value).toBe("301");
    expect(rdtAbsent.getCell("C13").value).toBe("302");
    expect(rdtAbsent.getCell("BB12").value).toBe("Ausente");
    expect(rdtAbsent.getCell("BB13").value).toBe("Ausente");
    expect(rdtAbsent.pageSetup.printArea).toBe("A1:BC13");
  });

  test("sanitizeExcelText neutraliza prefijos peligrosos con espacios, tabulaciones o saltos de línea y sanitiza unit y encabezados de fecha", async () => {
    expect(sanitizeExcelText("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(sanitizeExcelText("  =1+1")).toBe("'  =1+1");
    expect(sanitizeExcelText("\t+cmd|' /C calc'!A0")).toBe("'\t+cmd|' /C calc'!A0");
    expect(sanitizeExcelText("\r\n@SUM(1,2)")).toBe("'\r\n@SUM(1,2)");
    expect(sanitizeExcelText(" \n -10")).toBe("' \n -10");
    expect(sanitizeExcelText("Hectárea")).toBe("Hectárea");
    expect(sanitizeExcelText(null)).toBe("");
    expect(sanitizeExcelText(undefined)).toBe("");

    const buffer = await buildRdtWorkbook(sampleReport({
      details: [
        {
          workerCode: "  =100",
          workerName: "\t+NOMBRE PELIGROSO",
          laborId: "desmache",
          location: "\n@Lote 1",
          quantity: 2,
          unit: "  =Hectárea",
          hours: 4,
          attendance: "PRESENTE",
          novelty: "NINGUNA",
          observation: "\r-nota"
        }
      ]
    }));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const rdt = wb.getWorksheet("RDT");
    expect(rdt.getCell("C12").value).toBe("'  =100");
    expect(rdt.getCell("D12").value.result).toBe("'\t+NOMBRE PELIGROSO");
    expect(rdt.getCell("O12").value).toBe("'@Lote 1");
    expect(rdt.getCell("AY12").value).toBe("'\n-nota");
    expect(rdt.getCell("BA12").value).toBe("'  =Hectárea");

    const consBuf = await buildConsolidatedPayrollWorkbook({
      farm: "Tábano",
      company: "Agrotes",
      periodCode: "  =2026111",
      startDate: " =2026-11-01",
      endDate: "\t+2026-11-15",
      reports: [
        sampleReport({
          date: "\n@2026-11-13",
          details: [
            {
              workerCode: "8013",
              workerName: "TRABAJADOR",
              laborId: "desmache",
              location: "Lote 1",
              quantity: 1,
              unit: "\r=Caja",
              hours: 2,
              attendance: "PRESENTE",
              novelty: "NINGUNA",
              observation: ""
            }
          ]
        })
      ]
    });
    const consWb = new ExcelJS.Workbook();
    await consWb.xlsx.load(consBuf);
    const s1 = consWb.getWorksheet("RDT Consolidado");
    const s3 = consWb.getWorksheet("Resumen Labores");
    expect(s1.getCell("E2").value).toBe("'  =2026111");
    expect(s1.getCell("H2").value).toBe("' =2026-11-01");
    expect(s1.getCell("K2").value).toBe("'\t+2026-11-15");
    expect(s1.getCell("B7").value).toBe("'\n@2026-11-13");
    expect(s1.getCell("J7").value).toBe("'\n=Caja");
    expect(s3.getCell("D4").value).toBe("'\n=Caja");
  });

  test("buildRdtWorkbook valida report.date y protege conversiones numéricas con Number.isFinite", async () => {
    expect(() => buildRdtWorkbook(null)).toThrow(/reporte válido/i);
    expect(() => buildRdtWorkbook(sampleReport({ date: "" }))).toThrow(/fecha de reporte inválida/i);
    expect(() => buildRdtWorkbook(sampleReport({ date: "2026-02-31" }))).toThrow(/fecha de reporte inválida/i);
    expect(() => buildRdtWorkbook(sampleReport({ date: "13/11/2026" }))).toThrow(/fecha de reporte inválida/i);

    const buffer = await buildRdtWorkbook(sampleReport({
      details: [
        {
          workerCode: "501",
          workerName: "CASO NUMERICO",
          laborId: "desmache",
          location: "Lote 1",
          quantity: "Infinity",
          unit: "Hectárea",
          hours: "abc",
          attendance: "PRESENTE",
          novelty: "NINGUNA",
          observation: "",
          unitValue: Infinity,
          surchargePct: NaN
        }
      ]
    }), { farmSettings: { externalCode: "008", documentCode: NaN } });

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const rdt = wb.getWorksheet("RDT");
    expect(rdt.getCell("F7").value).toBe(19);
    expect(rdt.getCell("G12").value).toBeNull();
    expect(rdt.getCell("L12").value).toBe(0);
    expect(rdt.getCell("M12").value).toBeNull();
    expect(rdt.getCell("N12").value).toBeNull();
    expect(rdt.getCell("AZ12").value.result).toBe("Reporte debe ser mayor de 0");

    const consBuf = await buildConsolidatedPayrollWorkbook({
      farm: "Tábano",
      startDate: "2026-11-01",
      endDate: "2026-11-15",
      reports: [
        sampleReport({
          details: [
            {
              workerCode: "501",
              workerName: "CASO NUMERICO",
              laborId: "desmache",
              location: "Lote 1",
              quantity: Infinity,
              unit: "Hectárea",
              hours: -Infinity,
              attendance: "PRESENTE",
              novelty: "NINGUNA",
              observation: "",
              unitValue: "no-num",
              surchargePct: Infinity
            }
          ]
        })
      ]
    });
    const consWb = new ExcelJS.Workbook();
    await consWb.xlsx.load(consBuf);
    const s1 = consWb.getWorksheet("RDT Consolidado");
    expect(s1.getCell("F7").value).toBeNull();
    expect(s1.getCell("K7").value).toBe(0);
    expect(s1.getCell("L7").value).toBeNull();
    expect(s1.getCell("M7").value).toBeNull();
    expect(s1.getCell("N7").value).toBeNull();
  });

  test("extiende BD_SOURCE_COLS y encabezados de hoja BD a los 9 bloques de lotes", async () => {
    expect(BD_SOURCE_COLS).toHaveLength(48);
    expect(BD_SOURCE_COLS.slice(-12)).toEqual([
      "AM", "AN", "AO", "AP",
      "AQ", "AR", "AS", "AT",
      "AU", "AV", "AW", "AX"
    ]);

    const nineLots = Array.from({ length: 9 }, (_, i) => `Lote ${i + 1}`).join(", ");
    const buffer = await buildRdtWorkbook(sampleReport({
      details: [
        {
          workerCode: "701",
          workerName: "NUEVE LOTES",
          laborId: "desmache",
          location: nineLots,
          quantity: 9,
          unit: "Hectárea",
          hours: 8,
          attendance: "PRESENTE",
          novelty: "NINGUNA",
          observation: ""
        }
      ]
    }));

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const bd = wb.getWorksheet("BD");
    expect(bd.getCell(1, 13).value).toBe("Lote Nro");
    expect(bd.getCell(1, 37).value).toBe("Lote Nro"); // Bloque 7 (AM -> BD col AK)
    expect(bd.getCell(1, 41).value).toBe("Lote Nro"); // Bloque 8 (AQ -> BD col AO)
    expect(bd.getCell(1, 45).value).toBe("Lote Nro"); // Bloque 9 (AU -> BD col AS)
    expect(bd.getCell(1, 48).value).toBe("Semanas Atrazo"); // Col AV

    expect(bd.getCell(2, 37).value).toEqual({ formula: 'IF(RDT!AM12="","",RDT!AM12)', result: "Lote 7" });
    expect(bd.getCell(2, 41).value).toEqual({ formula: 'IF(RDT!AQ12="","",RDT!AQ12)', result: "Lote 8" });
    expect(bd.getCell(2, 45).value).toEqual({ formula: 'IF(RDT!AU12="","",RDT!AU12)', result: "Lote 9" });
    expect(bd.getCell(2, 48).value.formula).toBe('IF(RDT!AX12="","",RDT!AX12)');
  });

  test("Control Horas -- Areas agrupa y suma por código de trabajador evitando colisiones por homónimos", async () => {
    const buffer = await buildRdtWorkbook(sampleReport({
      details: [
        {
          workerCode: "1001",
          workerName: "PEREZ GOMEZ JUAN",
          laborId: "desmache",
          location: "Lote 1",
          quantity: 4,
          unit: "Hectárea",
          hours: 5,
          attendance: "PRESENTE",
          novelty: "NINGUNA",
          observation: ""
        },
        {
          workerCode: "1002",
          workerName: "PEREZ GOMEZ JUAN",
          laborId: "desmache",
          location: "Lote 2",
          quantity: 6,
          unit: "Hectárea",
          hours: 7,
          attendance: "PRESENTE",
          novelty: "NINGUNA",
          observation: ""
        },
        {
          workerCode: "1001",
          workerName: "PEREZ GOMEZ JUAN",
          laborId: "repique",
          location: "Lote 3",
          quantity: 2,
          unit: "Hora",
          hours: 3,
          attendance: "PRESENTE",
          novelty: "NINGUNA",
          observation: ""
        }
      ]
    }));

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const control = wb.getWorksheet("Control Horas -- Areas");

    expect(control.getCell("E6").value).toBe("Código Trabajador");
    expect(control.getCell("F6").value).toBe("Nombre del Trabajador");
    expect(control.getCell("G6").value).toBe("Horas Labor");
    expect(control.getCell("H6").value).toBe("Horas Jornada");

    expect(control.getCell("E7").value).toBe("1001");
    expect(control.getCell("F7").value.result).toBe("PEREZ GOMEZ JUAN");
    expect(control.getCell("G7").value).toEqual({ formula: "SUMIF(BD!$C$2:$C$54,E7,BD!$F$2:$F$54)", result: 8 });
    expect(control.getCell("H7").value).toEqual({ formula: "SUMIF(BD!$C$2:$C$54,E7,BD!$E$2:$E$54)", result: 8 });

    expect(control.getCell("E8").value).toBe("1002");
    expect(control.getCell("F8").value.result).toBe("PEREZ GOMEZ JUAN");
    expect(control.getCell("G8").value).toEqual({ formula: "SUMIF(BD!$C$2:$C$54,E8,BD!$F$2:$F$54)", result: 7 });
    expect(control.getCell("H8").value).toEqual({ formula: "SUMIF(BD!$C$2:$C$54,E8,BD!$E$2:$E$54)", result: 7 });

    expect(control.getCell("E9").value).toBe("Total general");
    expect(control.getCell("G9").value).toEqual({ formula: "SUM(G7:G8)", result: 15 });
    expect(control.getCell("H9").value).toEqual({ formula: "SUM(H7:H8)", result: 15 });
  });

  test("streamConsolidatedPayrollWorkbook transmite el XLSX directo a un stream de salida", async () => {
    const out = new PassThrough();
    const chunks = [];
    const done = new Promise((resolve, reject) => {
      out.on("data", (chunk) => chunks.push(chunk));
      out.on("end", () => resolve(Buffer.concat(chunks)));
      out.on("error", reject);
    });

    await streamConsolidatedPayrollWorkbook({
      farm: "Tábano",
      company: "Agrotes",
      periodCode: "2026111",
      startDate: "2026-11-01",
      endDate: "2026-11-15",
      reports: [sampleReport()],
      labors: [{ id: "desmache", name: "Desmache", externalCode: "17", unitValue: 1000, surchargePct: 0 }]
    }, out);

    const buffer = await done;
    expect(buffer.length).toBeGreaterThan(0);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    expect(wb.worksheets.map((ws) => ws.name)).toEqual([
      "RDT Consolidado",
      "Nómina Trabajadores",
      "Resumen Labores"
    ]);
  });

  test("/api/payroll/consolidated/export acota el rango a máximo 93 días y hace streaming al response", async () => {
    const createMockResponse = () => {
      const stream = new PassThrough();
      const chunks = [];
      let statusCode = null;
      let headers = null;
      stream.writeHead = (code, hdrs) => {
        statusCode = code;
        headers = hdrs;
      };
      const done = new Promise((resolve, reject) => {
        stream.on("data", (c) => chunks.push(c));
        stream.on("end", () => resolve(Buffer.concat(chunks)));
        stream.on("error", reject);
      });
      return {
        response: stream,
        get statusCode() { return statusCode; },
        get headers() { return headers; },
        bodyBuffer: () => done
      };
    };

    const user = { id: "u-alm", role: "ALMACENISTA", farm: "Tábano" };
    const createMockPool = (periodRow = null) => {
      const queries = [];
      return {
        queries,
        async query(sql) {
          queries.push(sql);
          if (sql.includes("FROM farms WHERE name = $1 AND is_active = TRUE")) {
            return { rowCount: 1, rows: [{ "?column?": 1 }] };
          }
          if (sql.includes("FROM payroll_periods")) {
            return periodRow ? { rowCount: 1, rows: [periodRow] } : { rowCount: 0, rows: [] };
          }
          if (sql.includes("FROM farm_settings")) {
            return { rowCount: 0, rows: [] };
          }
          if (sql.includes("SELECT company FROM farms")) {
            return { rowCount: 1, rows: [{ company: "Agrotes" }] };
          }
          return { rowCount: 0, rows: [] };
        }
      };
    };

    // 94 días (2026-01-01 a 2026-04-04) -> 400 sin consultar reportes
    const poolOver = createMockPool();
    const resOver = createMockResponse();
    await handlePayrollRoutes(
      { method: "GET" },
      resOver.response,
      new URL("http://localhost/api/payroll/consolidated/export?startDate=2026-01-01&endDate=2026-04-04"),
      user,
      poolOver
    );
    expect(resOver.statusCode).toBe(400);
    expect(JSON.parse((await resOver.bodyBuffer()).toString("utf8")).error).toContain("93 días");
    expect(poolOver.queries.some((q) => q.includes("FROM reports"))).toBe(false);

    // Período existente con > 93 días -> 400 antes de abrir stream Excel
    const poolPeriodOver = createMockPool({
      id: "per-huge",
      farm: "Tábano",
      periodCode: "2026-Q1Q2",
      startDate: "2026-01-01",
      endDate: "2026-06-30",
      status: "ABIERTO",
      closedAt: null
    });
    const resPeriodOver = createMockResponse();
    await handlePayrollRoutes(
      { method: "GET" },
      resPeriodOver.response,
      new URL("http://localhost/api/payroll/consolidated/export?periodId=per-huge"),
      user,
      poolPeriodOver
    );
    expect(resPeriodOver.statusCode).toBe(400);
    expect(JSON.parse((await resPeriodOver.bodyBuffer()).toString("utf8")).error).toContain("93 días");

    // 93 días exactos (2026-01-01 a 2026-04-03) -> 200 y stream XLSX válido
    const poolExact = createMockPool();
    const resExact = createMockResponse();
    await handlePayrollRoutes(
      { method: "GET" },
      resExact.response,
      new URL("http://localhost/api/payroll/consolidated/export?startDate=2026-01-01&endDate=2026-04-03"),
      user,
      poolExact
    );
    expect(resExact.statusCode).toBe(200);
    expect(resExact.headers["Content-Type"]).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    const exactBuf = await resExact.bodyBuffer();
    const exactWb = new ExcelJS.Workbook();
    await exactWb.xlsx.load(exactBuf);
    expect(exactWb.getWorksheet("RDT Consolidado")).toBeDefined();
  });

  test("exporta ausentes con códigos SAP de vacaciones (445) e incapacidad (460) tras 5 filas de separación con cantidad 0 y horas 0", async () => {
    const buffer = await buildRdtWorkbook(sampleReport({
      details: [
        {
          workerCode: "101",
          workerName: "OPERARIO PRESENTE",
          laborId: "desmache",
          location: "Lote 04",
          quantity: 3,
          unit: "Hectárea",
          hours: 8,
          novelty: "NINGUNA",
          attendance: "PRESENTE",
          observation: ""
        },
        {
          workerCode: "102",
          workerName: "OPERARIO VACACIONES",
          laborId: "vacaciones",
          location: "N/A",
          quantity: 0,
          unit: "Jornal",
          hours: null,
          novelty: "PERMISO",
          attendance: "AUSENTE",
          observation: ""
        },
        {
          workerCode: "103",
          workerName: "OPERARIO INCAPACIDAD",
          laborId: "incap-enfermedad-gral-mayor-2-dias",
          location: "Lote 04",
          quantity: 0,
          unit: "Jornal",
          hours: 0,
          novelty: "INCAPACIDAD",
          attendance: "AUSENTE",
          observation: "Tarea reasignada a OPERARIO PRESENTE (101)."
        }
      ]
    }));

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const rdt = wb.getWorksheet("RDT");
    const bd = wb.getWorksheet("BD");
    const listaLabores = wb.getWorksheet("Lista_Labores");

    // Fila 12: presente (Desmache cód. 17)
    expect(rdt.getCell("C12").value).toBe("101");
    expect(rdt.getCell("J12").value).toBe("17");

    // Filas 13..17: 5 filas en blanco de separación
    for (let r = 13; r <= 17; r += 1) {
      expect(rdt.getCell(`C${r}`).value).toBeNull();
    }

    // Fila 18: ausente Vacaciones (cód. 445, qty=0, hours=0)
    expect(rdt.getCell("C18").value).toBe("102");
    expect(rdt.getCell("J18").value).toBe("445");
    expect(rdt.getCell("K18").value.result).toBe("Vacaciones");
    expect(rdt.getCell("G18").value).toBe(0);
    expect(rdt.getCell("L18").value).toBe(0);
    expect(rdt.getCell("BB18").value).toBe("Ausente");
    expect(rdt.getCell("BC18").value).toBe("Permiso");

    // Fila 19: ausente Incapacidad (cód. 460, qty=0, hours=0)
    expect(rdt.getCell("C19").value).toBe("103");
    expect(rdt.getCell("J19").value).toBe("460");
    expect(rdt.getCell("K19").value.result).toBe("Incap. x enfermedad gral > a 2 días");
    expect(rdt.getCell("G19").value).toBe(0);
    expect(rdt.getCell("L19").value).toBe(0);
    expect(rdt.getCell("BB19").value).toBe("Ausente");
    expect(rdt.getCell("BC19").value).toBe("Incapacidad");

    // BD refleja los códigos SAP 445 y 460 en las filas correspondientes (rdtRow - 10)
    expect(bd.getCell("H8").value.result).toBe("445");
    expect(bd.getCell("H9").value.result).toBe("460");

    // Lista_Labores incluye 445 y 460
    const catalogCodes = [];
    for (let r = 2; r <= listaLabores.rowCount; r += 1) {
      catalogCodes.push(listaLabores.getCell(r, 1).value);
    }
    expect(catalogCodes).toContain("445");
    expect(catalogCodes).toContain("460");
  });

  test("exporta tareas de Empacadora con location vacío escribiendo Unidades a pagar en L y dejando UDP 1..9 vacías", async () => {
    const empReport = sampleReport({
      id: "rep-emp-empty-lot",
      section: "Empacadora",
      coordinatorType: "Empacadora",
      coordinator: "Coordinador Empacadora Tábano",
      details: [
        {
          workerCode: "8013",
          workerName: "NEGRETE DORIA EDGAR DARIO",
          laborId: "empaque",
          location: "",
          quantity: 18,
          unit: "Caja",
          hours: 8,
          attendance: "PRESENTE",
          novelty: "NINGUNA",
          observation: "Turno completo",
          unitValue: 1500,
          surchargePct: 0
        }
      ]
    });

    const buffer = await buildRdtWorkbook(empReport, {
      labors: [{ id: "empaque", name: "Empaque", externalCode: "30", unitValue: 1500, surchargePct: 0 }]
    });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);

    const rdt = wb.getWorksheet("RDT");
    expect(rdt.getCell("C12").value).toBe("8013");
    expect(rdt.getCell("L12").value).toBe(18);
    expect(rdt.getCell("O12").value).toBeNull();
    expect(rdt.getCell("P12").value).toBeNull();
    expect(rdt.getCell("S12").value).toBeNull();
    expect(rdt.getCell("AZ12").value).toEqual({
      formula: 'IF(L12="","",IF(L12>20,"Revisar Valor",IF(L12>0,"OK","Reporte debe ser mayor de 0")))',
      result: "OK"
    });

    const bd = wb.getWorksheet("BD");
    expect(bd.getCell("J2").value).toEqual({ formula: 'IF(RDT!L12="","",RDT!L12)', result: 18 });
    expect(bd.getCell("M2").value.result ?? "").toBe("");
    expect(bd.getCell("N2").value.result ?? "").toBe("");

    const control = wb.getWorksheet("Control Horas -- Areas");
    expect(control.getCell("B7").value).toBe("Empaque");
    expect(control.getCell("C7").value.result).toBe(18);
    expect(control.getCell("G7").value.result).toBe(8);

    // También funciona en buildDailyRdtWorkbook y buildConsolidatedPayrollWorkbook
    const campoReport = sampleReport({
      id: "rep-campo-day",
      section: "Campo",
      coordinatorType: "Campo",
      details: [
        {
          workerCode: "8062",
          workerName: "LEDESMA MOSQUERA PEDRO",
          laborId: "desmache",
          location: "Lote 04",
          quantity: 5,
          unit: "Hectárea",
          hours: 8,
          attendance: "PRESENTE",
          novelty: "NINGUNA",
          observation: ""
        }
      ]
    });
    const dailyBuf = await buildDailyRdtWorkbook([empReport, campoReport], {
      labors: [
        { id: "desmache", name: "Desmache", externalCode: "17", unitValue: 2000, surchargePct: 0 },
        { id: "empaque", name: "Empaque", externalCode: "30", unitValue: 1500, surchargePct: 0 }
      ]
    });
    const dailyWb = new ExcelJS.Workbook();
    await dailyWb.xlsx.load(dailyBuf);
    const dailyRdt = dailyWb.getWorksheet("RDT");
    // Fila 12: Campo (con Lote 04 en O12 y P12=5), Fila 13: Empacadora (sin lote, L13=18, O13/P13 vacías)
    expect(dailyRdt.getCell("O12").value).toBe("Lote 04");
    expect(dailyRdt.getCell("P12").value).toBe(5);
    expect(dailyRdt.getCell("L13").value).toBe(18);
    expect(dailyRdt.getCell("O13").value).toBeNull();
    expect(dailyRdt.getCell("P13").value).toBeNull();

    const consBuf = await buildConsolidatedPayrollWorkbook({
      farm: "Tábano",
      company: "Agrotes",
      periodCode: "2026111",
      startDate: "2026-11-01",
      endDate: "2026-11-15",
      labors: [{ id: "empaque", name: "Empaque", externalCode: "30", unitValue: 1500, surchargePct: 0 }],
      reports: [empReport]
    });
    const consWb = new ExcelJS.Workbook();
    await consWb.xlsx.load(consBuf);
    const s1 = consWb.getWorksheet("RDT Consolidado");
    expect(s1.getCell("K7").value).toBe(18);
    expect(s1.getCell("O7").value ?? "").toBe("");
    expect(s1.getCell("N7").value.result).toBe(27000);
  });

  test("exporta RDT y consolidado para un operario presente con dos labores (8 h + 0 h) sin duplicar horas y liquidando unidades normalmente", async () => {
    const multiTaskReport = sampleReport({
      id: "rep-zero-hours-extra-task",
      date: "2026-11-17",
      details: [
        {
          workerCode: "8013",
          workerName: "NEGRETE DORIA EDGAR DARIO",
          laborId: "desmache",
          location: "Lote 1",
          quantity: 5,
          unit: "Hectárea",
          hours: 8,
          attendance: "PRESENTE",
          novelty: "NINGUNA",
          observation: "Labor principal",
          unitValue: 2000,
          surchargePct: 0
        },
        {
          workerCode: "8013",
          workerName: "NEGRETE DORIA EDGAR DARIO",
          laborId: "fertilizante",
          location: "Lote 2",
          quantity: 12,
          unit: "Bulto",
          hours: 0,
          attendance: "PRESENTE",
          novelty: "NINGUNA",
          observation: "Labor adicional en misma jornada",
          unitValue: 1500,
          surchargePct: 10
        },
        {
          workerCode: "8062",
          workerName: "LEDESMA MOSQUERA PEDRO",
          laborId: "desmache",
          location: "Lote 3",
          quantity: 0,
          unit: "Hectárea",
          hours: 0,
          attendance: "AUSENTE",
          novelty: "AUSENCIA",
          observation: "No asistió"
        }
      ]
    });

    const labors = [
      { id: "desmache", name: "Desmache", externalCode: "17", unitValue: 2000, surchargePct: 0 },
      { id: "fertilizante", name: "Aplicación de fertilizante", externalCode: "20", unitValue: 1500, surchargePct: 10 }
    ];

    const rdtBuf = await buildRdtWorkbook(multiTaskReport, { labors });
    const rdtWb = new ExcelJS.Workbook();
    await rdtWb.xlsx.load(rdtBuf);

    const rdt = rdtWb.getWorksheet("RDT");
    // Ambas tareas presentes van en la sección activa (filas 12 y 13), ausente tras 5 filas en blanco (fila 19)
    expect(rdt.getCell("C12").value).toBe("8013");
    expect(rdt.getCell("G12").value).toBe(8);
    expect(rdt.getCell("H12").value).toEqual({ formula: 'IF(G12="","",G12)', result: 8 });
    expect(rdt.getCell("L12").value.result).toBe(5);
    expect(rdt.getCell("BB12").value).toBe("Presente");

    expect(rdt.getCell("C13").value).toBe("8013");
    expect(rdt.getCell("G13").value).toBe(0);
    expect(rdt.getCell("H13").value.formula).toBe('IF(G13="","",G13)');
    expect(rdt.getCell("H13").value.result ?? 0).toBe(0);
    expect(rdt.getCell("L13").value.result).toBe(12);
    expect(rdt.getCell("P13").value).toBe(12);
    expect(rdt.getCell("AZ13").value.result).toBe("OK");
    expect(rdt.getCell("BB13").value).toBe("Presente");

    for (let blankRow = 14; blankRow <= 18; blankRow += 1) {
      expect(rdt.getCell(blankRow, 3).value).toBeNull();
    }
    expect(rdt.getCell("C19").value).toBe("8062");
    expect(rdt.getCell("BB19").value).toBe("Ausente");

    // BD conserva 0 numérico (no vacío) en la segunda fila (fila 3 de BD)
    const bd = rdtWb.getWorksheet("BD");
    expect(bd.getCell("E3").value.formula).toBe('IF(RDT!G13="","",RDT!G13)');
    expect(bd.getCell("E3").value.result ?? 0).toBe(0);
    expect(bd.getCell("F3").value.formula).toBe('IF(RDT!H13="","",RDT!H13)');
    expect(bd.getCell("F3").value.result ?? 0).toBe(0);
    expect(bd.getCell("J3").value).toEqual({ formula: 'IF(RDT!L13="","",RDT!L13)', result: 12 });

    // Control Horas -- Areas: 8013 suma exactamente 8 + 0 = 8 h sin duplicarse
    const control = rdtWb.getWorksheet("Control Horas -- Areas");
    expect(control.getCell("B7").value).toBe("Desmache");
    expect(control.getCell("C7").value.result).toBe(5);
    expect(control.getCell("B8").value).toBe("Aplicación de fertilizante");
    expect(control.getCell("C8").value.result).toBe(12);
    expect(control.getCell("C9").value.result).toBe(17);

    expect(control.getCell("E7").value).toBe("8013");
    expect(control.getCell("G7").value.result).toBe(8);
    expect(control.getCell("H7").value.result).toBe(8);
    expect(control.getCell("E8").value).toBe("8062");
    expect(control.getCell("G8").value.result ?? 0).toBe(0);
    expect(control.getCell("G9").value.result).toBe(8);

    // Detalle Labor: suma de unidades para 8013 = 5 + 12 = 17
    const detalle = rdtWb.getWorksheet("Detalle Labor");
    expect(detalle.getCell("B7").value).toBe("8013");
    expect(detalle.getCell("D7").value.result).toBe(17);

    // Consolidado Nómina: liquida 5*2000 = 10000 y 12*1500*1.10 = 19800 -> total 29800, 8 h, 1 día trabajado
    const consBuf = await buildConsolidatedPayrollWorkbook({
      farm: "Tábano",
      company: "Agrotes",
      periodCode: "2026112",
      startDate: "2026-11-16",
      endDate: "2026-11-30",
      labors,
      reports: [multiTaskReport]
    });
    const consWb = new ExcelJS.Workbook();
    await consWb.xlsx.load(consBuf);

    const s1 = consWb.getWorksheet("RDT Consolidado");
    expect(s1.getCell("D7").value).toBe("8013");
    expect(s1.getCell("F7").value).toBe(8);
    expect(s1.getCell("K7").value).toBe(5);
    expect(s1.getCell("N7").value.result).toBe(10000);

    expect(s1.getCell("D8").value).toBe("8013");
    expect(s1.getCell("F8").value).toBe(0);
    expect(s1.getCell("K8").value).toBe(12);
    expect(s1.getCell("N8").value.result).toBe(19800);
    expect(s1.getCell("P8").value).toBe("Presente");

    const s2 = consWb.getWorksheet("Nómina Trabajadores");
    // Orden alfabético por workerName: LEDESMA (fila 4), NEGRETE (fila 5)
    expect(s2.getCell("A5").value).toBe("8013");
    expect(s2.getCell("C5").value).toBe(1); // Días Trabajados (sin duplicar)
    expect(s2.getCell("D5").value).toBe(8); // Total Horas = 8 + 0
    expect(s2.getCell("E5").value).toBe(17); // Total Unidades = 5 + 12
    expect(s2.getCell("F5").value).toBe(0); // Ausencias
    expect(s2.getCell("G5").value).toBe(29800);

    const s3 = consWb.getWorksheet("Resumen Labores");
    expect(s3.getCell("B4").value).toBe("Aplicación de fertilizante");
    expect(s3.getCell("E4").value).toBe(12);
    expect(s3.getCell("F4").value).toBe(0);
    expect(s3.getCell("G4").value).toBe(19800);
    expect(s3.getCell("B5").value).toBe("Desmache");
    expect(s3.getCell("E5").value).toBe(5);
    expect(s3.getCell("F5").value).toBe(8);
    expect(s3.getCell("G5").value).toBe(10000);
  });
});
