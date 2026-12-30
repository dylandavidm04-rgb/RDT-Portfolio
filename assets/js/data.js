/* Catálogo confirmado para el piloto según la validación de nómina. */
(function (root) {
  "use strict";

  const catalog = root.RDT_CATALOG;
  if (!catalog) {
    throw new Error("RDT_CATALOG debe cargarse antes de data.js");
  }

  root.RDT_DATA = {
    novedades: catalog.NOVELTIES.map((item) => ({ ...item })),
    labors: catalog.LABORS.map(({ id, process, name, unit, coordinatorType, sapCode }) => ({
      id,
      process,
      name,
      unit,
      coordinatorType,
      ...(sapCode ? { sapCode } : {})
    })),
    units: catalog.UNITS.slice()
  };
})(typeof window !== "undefined" ? window : globalThis);
