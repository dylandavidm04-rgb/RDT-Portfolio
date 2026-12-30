"use strict";

const crypto = require("node:crypto");
const { promisify } = require("node:util");

const scryptAsync = promisify(crypto.scrypt);

async function hashPassword(password, salt = crypto.randomBytes(16)) {
  const derivedKey = await scryptAsync(password, salt, 64);
  return {
    salt: salt.toString("hex"),
    hash: derivedKey.toString("hex")
  };
}

async function isValidPassword(password, salt, expectedHash) {
  const actual = await scryptAsync(password, Buffer.from(salt, "hex"), 64);
  const expected = Buffer.from(expectedHash, "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

module.exports = {
  hashPassword,
  isValidPassword
};
