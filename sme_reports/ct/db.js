// Read-only database connection for the GE CT Insights viewer
// (hhm_rpp_ge PLAN-CT-INSIGHTS.md §16.2 item 3); the CV viewer shares it.
//
// Its own pg-promise instance, not utils/db/pg-pool: the same credentials and
// TLS as the app (PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD, and
// PG_SSLMODE + PG_SSL_PATH through utils/db/pg-ssl's buildSsl — fail closed,
// CA passed as `ca`), but every session starts with
// default_transaction_read_only=on, so the builder cannot write. open()
// checks that setting before returning and refuses otherwise.
//
// Docker port (2026-12-22): PROD read the legacy PG_HOST/PG_DB/PG_USER/PG_PW
// names and passed the CA file as ssl.cert. In this tree those legacy names
// survive only in the commented PROD-Azure block of .env, so there is
// deliberately NO fallback to them here: a missing PG* variable fails loudly
// instead of an uncommented legacy block silently aiming the viewer at Azure.
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
require("dotenv").config({ path: path.join(ROOT, ".env") });
const pgp = require("pg-promise")({ noWarnings: true });
const { buildSsl } = require(path.join(ROOT, "utils", "db", "pg-ssl"));

const SESSION = [
  "-c default_transaction_read_only=on",
  "-c statement_timeout=120000",
  "-c lock_timeout=5000",
  "-c idle_in_transaction_session_timeout=300000"
].join(" ");

const open = async ({ application_name = "ct_viewer" } = {}) => {
  for (const k of ["PGHOST", "PGDATABASE", "PGUSER"]) if (!process.env[k]) throw new Error(`ct/db: ${k} is not set (.env)`);
  const db = pgp({
    host: process.env.PGHOST,
    port: Number(process.env.PGPORT || 5432),
    database: process.env.PGDATABASE,
    user: process.env.PGUSER,
    password: process.env.PGPASSWORD,
    ssl: buildSsl(),
    application_name,
    max: 1,
    connectionTimeoutMillis: 10000,
    options: SESSION
  });
  const s = await db.one("SELECT current_setting('default_transaction_read_only') AS ro");
  if (s.ro !== "on") {
    pgp.end();
    throw new Error("ct/db: session is not read-only; refusing");
  }
  return db;
};

const close = () => pgp.end();

module.exports = { open, close, pgp };
