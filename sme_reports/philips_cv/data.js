// Read-only loads for the Philips CV Insights viewer (hhm_rpp_philips
// PLAN-PHILIPS-CV-INSIGHTS.md §11.2 item 3, §12.5 Q86). Sources:
//   - the api.philips_cv_* views (hhm_rpp_ge migrations 011 and 012, the
//     consumer contract): daily_v, codes_v, capabilities_v, coverage_v,
//     inventory_v, findings_v;
//   - identity from public.systems -> sites -> customers, as the GE viewers
//     (site_id too: the "same day at this site" mark on finding cards; it is
//     never shown);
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
// Dates come back as 'YYYY-MM-DD' strings, device times as
// 'YYYY-MM-DDTHH:MM:SS' strings (device wall clock, Q45). Finding times are
// device wall-clock times stored as UTC (012's view comment, Q85): their
// days are read zone-free (AT TIME ZONE 'UTC'), and window_end is exclusive
// (the day after the window's last day).

const { TX_MODE } = require("../ct/data");

const VIEWS = ["daily", "codes", "capabilities", "coverage", "inventory", "findings"];
const V = Object.fromEntries(VIEWS.map((k) => [k, `api.philips_cv_${k}_v`]));
const where = (systems) => (systems ? "WHERE system_id = ANY($1)" : "");
const VALUED = "metric_key IN ('pcv.temperature', 'pcv.tube_counter')";

// Philips CV/IR systems configured for EventLog.txe collection, and whether polled
const CONFIGURED = `SELECT s.id, coalesce(s.process_log, false) AS polled
    FROM public.systems s
    WHERE s.manufacturer = 'Philips' AND s.modality = 'CV/IR'
      AND EXISTS (SELECT 1 FROM config.log l WHERE l.system_id = s.id AND l.file_name = 'EventLog.txe')
      AND EXISTS (SELECT 1 FROM config.acquisition a WHERE a.system_id = s.id)`;

const SQL = {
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
  // findings (source philips_cv: the view filters it; checked again in the model)
  findings: (s) => `SELECT system_id, source, finding_key, label, category, description, customer_visible, status, severity,
      opened_at, resolved_at, to_char(data_through, 'YYYY-MM-DD') AS data_through, window_start, window_end,
      to_char((window_start AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS window_from,
      to_char((window_end AT TIME ZONE 'UTC')::date - 1, 'YYYY-MM-DD') AS window_to,
      observed, baseline, evidence
    FROM ${V.findings} v ${where(s)} ORDER BY system_id, finding_key, opened_at`,
  identity: `SELECT s.id AS system_id, s.site_id, s.model, s.cus_sys_id, si.name AS site_name, si.city, si.state, c.name AS customer_name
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
};

// Reads every dataset inside an open transaction t (verify.js reads its
// independent SQL in the same snapshot). systems: optional list (fixtures,
// verification); null = all. Returns { snapshot_at, snapshot_day, summary,
// daily, coverage, capabilities, inventory_v, findings, codes, configured
// (ids), polled (ids), identity, not_configured }.
const read_philips_cv = async (t, { systems = null } = {}) => {
  const p = systems ? [systems] : [];
  const snap = await t.one("SELECT now() AS t, to_char((now() AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS day");
  const out = { snapshot_at: snap.t, snapshot_day: snap.day };
  for (const k of ["summary", "daily", "coverage", "capabilities", "inventory_v", "findings"]) out[k] = await t.any(SQL[k](systems), p);
  out.codes = await t.any(SQL.codes);
  const cfg = await t.any(SQL.configured);
  const keep = (id) => !systems || systems.includes(id);
  out.configured = cfg.map((r) => r.id).filter(keep);
  out.polled = cfg.filter((r) => r.polled).map((r) => r.id).filter(keep);
  const known = [...new Set([...out.summary.map((r) => r.system_id), ...out.configured])].sort();
  out.identity = await t.any(SQL.identity, [known]);
  // the not-configured footer is fleet-wide only
  out.not_configured = systems ? [] : await t.any(SQL.not_configured, [cfg.map((r) => r.id)]);
  return out;
};

const load_philips_cv = (db, opts = {}) => db.tx({ mode: TX_MODE }, (t) => read_philips_cv(t, opts));

module.exports = { load_philips_cv, read_philips_cv, SQL, CONFIGURED, VIEWS };
