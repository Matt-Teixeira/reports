// Read-only loads for the Philips CV Insights viewer (hhm_rpp_philips
// PLAN-PHILIPS-CV-INSIGHTS.md §11.2 item 3). Sources:
//   - the api.philips_cv_* views (hhm_rpp_ge migration 011, the consumer
//     contract): daily_v, codes_v, capabilities_v, coverage_v, inventory_v;
//   - identity from public.systems -> sites -> customers, as the GE viewers;
//   - the fleet groups (Q63): Philips CV/IR systems in public.systems; the
//     configured ones (a config.log row for EventLog.txe and a
//     config.acquisition row); the polled ones (configured and
//     process_log = true).
// Never insight.* or log.* directly.
//
// Everything is read in ONE read-only REPEATABLE READ transaction (ct/db.js
// sessions also have default_transaction_read_only=on), so the datasets are
// a consistent snapshot while the PHILIPS_CV stage writes every 30 min.
// Every query has an ORDER BY: same snapshot, same rows in the same order.
//
// DEV ONLY, until 011 is applied on prod: with PHILIPS_CV_INLINE_VIEWS=1 each
// api.philips_cv_*_v name is replaced by its body, read from the 011
// migration file, as a subquery (still read-only, same SQL as the view).
// The real build and the fixture are meant to read the views; the inline
// form exists so the page, the fixture and verify.js can be built and
// checked before the views exist. Path override: PHILIPS_CV_011_PATH.
//
// Dates come back as 'YYYY-MM-DD' strings, device times as
// 'YYYY-MM-DDTHH:MM:SS' strings (device wall clock, Q45).

const fs = require("fs");
const path = require("path");
const { TX_MODE } = require("../ct/data");

const VIEWS = ["daily", "codes", "capabilities", "coverage", "inventory"];
const M011 = process.env.PHILIPS_CV_011_PATH
  || path.resolve(__dirname, "..", "..", "..", "hhm_rpp_ge", "migrations", "011_philips_cv_viewer_views.sql");

// The body of each CREATE VIEW api.philips_cv_<k>_v in the 011 file.
function view_bodies(text = fs.readFileSync(M011, "utf8")) {
  const out = {};
  for (const k of VIEWS) {
    const m = new RegExp(String.raw`CREATE VIEW api\.philips_cv_${k}_v AS\n([\s\S]*?);\nCOMMENT ON VIEW`).exec(text);
    if (!m) throw new Error(`philips_cv/data: no body for api.philips_cv_${k}_v in ${M011}`);
    out[k] = m[1];
  }
  return out;
}

// The FROM source of view k: the view, or (dev only) its body as a subquery.
function sources(inline = process.env.PHILIPS_CV_INLINE_VIEWS === "1") {
  const b = inline ? view_bodies() : null;
  return Object.fromEntries(VIEWS.map((k) => [k, inline ? `(${b[k]})` : `api.philips_cv_${k}_v`]));
}

const where = (systems) => (systems ? "WHERE system_id = ANY($1)" : "");
const VALUED = "metric_key IN ('pcv.temperature', 'pcv.tube_counter')";

// Philips CV/IR systems configured for EventLog.txe collection, and whether polled
const CONFIGURED = `SELECT s.id, coalesce(s.process_log, false) AS polled
    FROM public.systems s
    WHERE s.manufacturer = 'Philips' AND s.modality = 'CV/IR'
      AND EXISTS (SELECT 1 FROM config.log l WHERE l.system_id = s.id AND l.file_name = 'EventLog.txe')
      AND EXISTS (SELECT 1 FROM config.acquisition a WHERE a.system_id = s.id)`;

const SQL = (V) => ({
  // the newest device time per system; ahead_min: whole minutes of it after
  // the snapshot read as UTC (the clock lower bound, §11.2 item 7)
  summary: (s) => `SELECT system_id, to_char(max(last_at), 'YYYY-MM-DD"T"HH24:MI:SS') AS last_at,
      floor(extract(epoch FROM (max(last_at) - (now() AT TIME ZONE 'UTC'))) / 60)::int AS ahead_min
    FROM ${V.daily} v ${where(s)} GROUP BY system_id ORDER BY system_id`,
  daily: (s) => `SELECT system_id, to_char(local_day, 'YYYY-MM-DD') AS day, metric_key AS m, dim, n::int AS n,
      CASE WHEN ${VALUED} THEN value_min END AS vmin, CASE WHEN ${VALUED} THEN value_max END AS vmax,
      CASE WHEN ${VALUED} THEN value_sum END AS vsum, CASE WHEN ${VALUED} THEN value_last END AS vlast
    FROM ${V.daily} v ${where(s)} ORDER BY system_id, local_day, metric_key, dim`,
  coverage: (s) => `SELECT system_id, to_char(local_day, 'YYYY-MM-DD') AS day, covered_seconds::int AS covered, state,
      coalesce(n_exact, 0)::int AS n_exact, coalesce(n_resolved, 0)::int AS n_resolved, coalesce(n_added, 0)::int AS n_added,
      coalesce(n_split, 0)::int AS n_split, coalesce(n_edge, 0)::int AS n_edge
    FROM ${V.coverage} v ${where(s)} ORDER BY system_id, local_day`,
  capabilities: (s) => `SELECT system_id, metric_key, first_day, last_day, days::int AS days, n::bigint AS n
    FROM ${V.capabilities} v ${where(s)} ORDER BY system_id, metric_key`,
  inventory_v: (s) => `SELECT system_id, field, value, ordinal::int AS ordinal, first_seen, last_seen, n::bigint AS n, current
    FROM ${V.inventory} v ${where(s)} ORDER BY system_id, field, ordinal`,
  codes: `SELECT code_key AS code, category, viewer_group AS grp, error_type AS type, label, label_reviewed AS reviewed
    FROM ${V.codes} v ORDER BY code_key`,
  configured: `${CONFIGURED} ORDER BY s.id`,
  identity: `SELECT s.id AS system_id, s.model, s.cus_sys_id, si.name AS site_name, si.city, si.state, c.name AS customer_name
    FROM public.systems s
    LEFT JOIN public.sites si ON si.id = s.site_id
    LEFT JOIN public.customers c ON c.id = si.customer_id
    WHERE s.id = ANY($1) ORDER BY s.id`,
  // Philips CV/IR systems in inventory that are not configured (footer)
  not_configured: `SELECT s.id AS system_id, s.modality, s.model, si.name AS site_name, c.name AS customer_name
    FROM public.systems s
    LEFT JOIN public.sites si ON si.id = s.site_id
    LEFT JOIN public.customers c ON c.id = si.customer_id
    WHERE s.manufacturer = 'Philips' AND s.modality = 'CV/IR' AND NOT (s.id = ANY($1))
    ORDER BY s.id`
});

// Reads every dataset inside an open transaction t (verify.js reads its
// independent SQL in the same snapshot). systems: optional list (fixtures,
// verification); null = all. Returns { snapshot_at, snapshot_day, summary,
// daily, coverage, capabilities, inventory_v, codes, configured (ids), polled
// (ids), identity, not_configured }.
const read_philips_cv = async (t, { systems = null, inline } = {}) => {
  const Q = SQL(sources(inline));
  const p = systems ? [systems] : [];
  const snap = await t.one("SELECT now() AS t, to_char((now() AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS day");
  const out = { snapshot_at: snap.t, snapshot_day: snap.day };
  for (const k of ["summary", "daily", "coverage", "capabilities", "inventory_v"]) out[k] = await t.any(Q[k](systems), p);
  out.codes = await t.any(Q.codes);
  const cfg = await t.any(Q.configured);
  const keep = (id) => !systems || systems.includes(id);
  out.configured = cfg.map((r) => r.id).filter(keep);
  out.polled = cfg.filter((r) => r.polled).map((r) => r.id).filter(keep);
  const known = [...new Set([...out.summary.map((r) => r.system_id), ...out.configured])].sort();
  out.identity = await t.any(Q.identity, [known]);
  // the not-configured footer is fleet-wide only
  out.not_configured = systems ? [] : await t.any(Q.not_configured, [cfg.map((r) => r.id)]);
  return out;
};

const load_philips_cv = (db, opts = {}) => db.tx({ mode: TX_MODE }, (t) => read_philips_cv(t, opts));

module.exports = { load_philips_cv, read_philips_cv, SQL, sources, view_bodies, CONFIGURED, VIEWS, M011 };
