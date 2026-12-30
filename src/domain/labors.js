"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { LABORS } = require("../../assets/js/domain-catalog");

const MAX_LABOR_UNIT_VALUE = 99_999_999.9999;

function normalizeRatesObject(rawRates) {
  if (rawRates instanceof Map) {
    const map = new Map();
    for (const [rawKey, rawVal] of rawRates.entries()) {
      const key = typeof rawKey === "string" ? rawKey.trim() : "";
      if (!key || rawVal === null || rawVal === undefined) continue;
      if (typeof rawVal !== "number" || !Number.isFinite(rawVal) || rawVal < 0 || rawVal > MAX_LABOR_UNIT_VALUE) {
        throw new Error(`Tarifa inválida para la labor "${key}" en el archivo de tarifas.`);
      }
      map.set(key, rawVal);
    }
    return map;
  }
  if (!rawRates || typeof rawRates !== "object" || Array.isArray(rawRates)) {
    throw new Error("El archivo de tarifas de labores debe ser un objeto JSON { [laborId]: valor }.");
  }
  const map = new Map();
  for (const [rawKey, rawVal] of Object.entries(rawRates)) {
    const key = rawKey.trim();
    if (!key || rawVal === null || rawVal === undefined) continue;
    if (typeof rawVal !== "number" || !Number.isFinite(rawVal) || rawVal < 0 || rawVal > MAX_LABOR_UNIT_VALUE) {
      throw new Error(`Tarifa inválida para la labor "${key}" en el archivo de tarifas.`);
    }
    map.set(key, rawVal);
  }
  return map;
}

function loadLaborRates(options = {}, rootDir = path.resolve(__dirname, "../..")) {
  if (options.laborRatesMap instanceof Map) {
    return normalizeRatesObject(options.laborRatesMap);
  }
  if (options.laborRates !== undefined && options.laborRates !== null) {
    return normalizeRatesObject(options.laborRates);
  }
  const explicitRatesPath = options.laborRatesPath || process.env.RDT_LABOR_RATES_PATH;
  const ratesPath = explicitRatesPath || path.join(rootDir, "data", "labor-rates.json");
  if (!fs.existsSync(ratesPath)) {
    if (explicitRatesPath) {
      throw new Error(`No se encontró el archivo de tarifas de labores (${ratesPath}).`);
    }
    return new Map();
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(ratesPath, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new Error(`No se pudo leer el archivo de tarifas de labores (${ratesPath}).`, { cause: error });
  }
  return normalizeRatesObject(parsed);
}

module.exports = {
  LABORS,
  MAX_LABOR_UNIT_VALUE,
  loadLaborRates
};
