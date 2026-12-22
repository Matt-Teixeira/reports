// db/pg-ssl.js — the fleet's TLS options for node-postgres, from PG_SSLMODE
// and PG_SSL_PATH. Its own module so a second, purpose-built connection (the
// read-only GE CT/CV Insights viewers, sme_reports/ct/db.js) uses exactly the
// same rules as utils/db/pg-pool.js without requiring it — requiring pg-pool
// would build the app's pool as a side effect.
"use strict";

const fs = require("fs");
const path = require("path");

function buildSsl() {
  const mode = (process.env.PG_SSLMODE || "disable").toLowerCase();

  if (mode === "disable") return false; // local Docker

  if (mode === "require") {
    // Encrypted, no CA verification (easy path if system trust is fine)
    return { rejectUnauthorized: false };
  }

  // verify-ca / verify-full — FAIL CLOSED: a verify mode without a readable CA
  // is a configuration error, never a silent downgrade to an unverified
  // connection (that would turn a typo into an unauthenticated TLS session).
  if (mode === "verify-ca" || mode === "verify-full") {
    const caPath = process.env.PG_SSL_PATH;
    if (!caPath) {
      throw new Error(`[pg] PG_SSLMODE=${mode} requires PG_SSL_PATH to be set`);
    }
    const resolved = path.isAbsolute(caPath) ? caPath : path.resolve(process.cwd(), caPath);
    // readFileSync throws if the path is missing/unreadable — exactly what we want.
    return { ca: fs.readFileSync(resolved, "utf8"), rejectUnauthorized: true };
  }

  throw new Error(`[pg] unknown PG_SSLMODE '${mode}' (use disable | require | verify-ca | verify-full)`);
}

module.exports = { buildSsl };
