#!/usr/bin/env node
// Independent check of the numbers on the Philips CV Insights viewer
// (hhm_rpp_philips PLAN-PHILIPS-CV-INSIGHTS.md §11.5 "philips_cv/verify.js
// ... 0 differences against independent SQL"). Read-only: ct/db.js sessions
// have default_transaction_read_only=on, and everything runs in ONE read-only
// REPEATABLE READ transaction, so the model and the SQL see the same snapshot
// (and the same now()).
//
// The model (philips_cv/model.js) is built from the philips_cv/data.js rows
// (the api.philips_cv_* views). This file recomputes the same values from the
// insight.philips_cv_* TABLES underneath the views, config.* and public.*,
// with its own SQL, and compares them value by value:
//   1. fleet: every column of every fleet row, the group, the order of both
//      lists, the clock lower bound; the polled-without-data,
//      configured-not-polled and not-configured lists;
//   2. coverage: every system-day's state, recomputed here in JS from the raw
//      export spans (union of whole seconds; full = 86,400 s and the system
//      logged past the day), and the seconds per status from
//      insight.philips_cv_days;
//   3. series, for every system and period: the total of every event metric,
//      of every dim of the stacked metrics, and of every viewer group (the
//      group joined from insight.philips_cv_codes here);
//   4. code tables (errors + warnings, events) per period: every code, its
//      count, days and type, the order, top / other / total; runs by
//      application per period;
//   5. tube counters per period (units numbered here from the raw unit
//      hashes, which never leave this process) and temperature days;
//   6. inventory: tube / generator ordinals (numbered here from the raw
//      serial hashes), first / last day, current, changes; software versions;
//   7. code labels: every code the page lists, and every code named in a
//      finding's evidence is listed;
//   8. findings (CV-6b): the open-findings column per severity and the
//      attention order; every finding card, field by field and in order,
//      from insight.findings + insight.finding_catalog (not the view); the
//      device days of the window (here from the stored instants in JS, the
//      page reads them in SQL); the "same day at this site" mark (a self
//      join on public.systems.site_id here, a JS index in the model); the
//      finding bands on the day axis.
// Every stored device day is used, also after as_of (a clock running ahead),
// as the findings rules do; a system's last data day L is its newest day with
// a counted row or coverage (review CV6B P2-2). as_of sets only the group.
// Zero differences is a pass (exit 0); anything else exits 1.
//
// --probe plants one error of each kind in the model (after it is built from
// the same snapshot) and checks every one is caught; a probe that names a
// check must be caught by that check (review CV6B P3-7).
//
// Usage (from the repo root):
//   node sme_reports/philips_cv/verify.js [--as-of YYYY-MM-DD] [--max-diffs 20] [--probe]

const { TX_MODE } = require("../ct/data");
const { read_philips_cv } = require("./data");
const M = require("./model");
const { checker, num, PERIOD_SQL, report_lines } = require("../insights/verify_core");

// The page's definitions, written out from §11.2 (not read from the model).
const CONTRACT = {
  EVENT: ["pcv.error", "pcv.warning", "pcv.event", "pcv.run", "pcv.exposure_run", "pcv.fluoro_start", "pcv.procedure",
    "pcv.xray_not_possible", "pcv.user_msg", "pcv.generator_fault", "pcv.collision", "pcv.connectivity", "pcv.remote_link", "pcv.ippc"],
  DIMS: ["pcv.user_msg", "pcv.generator_fault", "pcv.collision", "pcv.connectivity", "pcv.remote_link", "pcv.ippc"],
  GROUPED: ["pcv.error", "pcv.warning", "pcv.event"],
  GROUPS: ["acquisition", "connectivity", "detector", "generator", "imaging", "mechanics", "power_io", "remote_service", "service", "software", "os", "other"],
  REMOTE_DOWN: ["not_connected", "psa_died"],
  TOP: 10, STALE: 7
};
const q = (xs) => xs.map((x) => `'${x}'`).join(", ");
const DAY = 864e5;
const dn = (s) => Math.round(Date.parse(`${String(s).slice(0, 10)}T00:00:00Z`) / DAY);
const ds = (n) => new Date(n * DAY).toISOString().slice(0, 10);
const r2 = (x) => Math.round(100 * x) / 100;
const r1 = (x) => (x === null || x === undefined ? null : Math.round(10 * Number(x)) / 10);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Per system: the last and first counted day, whether it logs each metric (L also takes the last covered
// day, from the spans, below). Inventory rows are not counted (the page shows them apart).
const BOUNDS_SQL = `SELECT d.system_id, to_char(max(d.local_day) FILTER (WHERE d.metric_key <> 'pcv.inventory'), 'YYYY-MM-DD') AS last_day,
    to_char(min(d.local_day) FILTER (WHERE d.metric_key <> 'pcv.inventory'), 'YYYY-MM-DD') AS first_day,
    array_agg(DISTINCT d.metric_key ORDER BY d.metric_key) AS metrics
  FROM insight.philips_cv_daily d GROUP BY d.system_id ORDER BY d.system_id`;
const SPANS_SQL = `SELECT system_id, to_char(lo, 'YYYY-MM-DD"T"HH24:MI:SS') AS lo, to_char(hi, 'YYYY-MM-DD"T"HH24:MI:SS') AS hi
  FROM insight.philips_cv_export_spans ORDER BY system_id, lo, hi`;
const DAYS_SQL = `SELECT system_id, to_char(local_day, 'YYYY-MM-DD') AS day, n_exact, n_resolved, n_added, n_split, n_edge
  FROM insight.philips_cv_days ORDER BY system_id, local_day`;
// Sums per system, metric, dim, day (counted rows; inventory is not a series).
const CELLS_SQL = `SELECT d.system_id, to_char(d.local_day, 'YYYY-MM-DD') AS day, d.metric_key AS m, d.dim, d.n::bigint AS n,
    CASE WHEN g.viewer_group IN (${q(CONTRACT.GROUPS)}) THEN g.viewer_group WHEN g.code_key IS NOT NULL THEN 'other'
         WHEN d.dim ~ '^os[:_]' THEN 'os' ELSE 'other' END AS grp
  FROM insight.philips_cv_daily d LEFT JOIN insight.philips_cv_codes g ON g.code_key = d.dim
  WHERE d.metric_key IN (${q(CONTRACT.EVENT)})
  ORDER BY 1, 2, 3, 4`;
const CLOCK_SQL = `SELECT system_id, to_char(max(last_at), 'YYYY-MM-DD"T"HH24:MI:SS') AS last_at,
    floor(extract(epoch FROM (max(last_at) - (now() AT TIME ZONE 'UTC'))) / 60)::int AS ahead_min
  FROM insight.philips_cv_daily WHERE metric_key <> 'pcv.inventory' GROUP BY system_id ORDER BY system_id`;
// Tube counters with each unit numbered here: units of a system ordered by first device time, then hash.
const TUBES_SQL = `WITH u AS (
    SELECT system_id, split_part(dim, '/', 1) AS unit, min(first_at) AS f FROM insight.philips_cv_daily WHERE metric_key = 'pcv.tube_counter' GROUP BY 1, 2),
  o AS (SELECT u.system_id, u.unit, (SELECT count(*) FROM u u2 WHERE u2.system_id = u.system_id AND (u2.f < u.f OR (u2.f = u.f AND u2.unit <= u.unit))) AS k FROM u)
  SELECT d.system_id, to_char(d.local_day, 'YYYY-MM-DD') AS day, 'unit ' || o.k || '/' || split_part(d.dim, '/', 2) AS dim, d.value_min AS vmin, d.value_last AS vlast
  FROM insight.philips_cv_daily d JOIN o ON o.system_id = d.system_id AND o.unit = split_part(d.dim, '/', 1)
  WHERE d.metric_key = 'pcv.tube_counter' ORDER BY 1, 3, 2`;
const TEMP_SQL = `SELECT system_id, to_char(local_day, 'YYYY-MM-DD') AS day, dim, value_min AS vmin, value_max AS vmax, value_sum / n AS mean
  FROM insight.philips_cv_daily WHERE metric_key = 'pcv.temperature' ORDER BY 1, 3, 2`;
// Inventory, serials numbered here (first device time, then the hash), never returned.
const INV_SQL = `WITH v AS (
    SELECT system_id, split_part(dim, '=', 1) AS field, substr(dim, strpos(dim, '=') + 1) AS val, min(first_at) AS f, max(last_at) AS l
    FROM insight.philips_cv_daily WHERE metric_key = 'pcv.inventory' GROUP BY 1, 2, 3)
  SELECT v.system_id, v.field,
    (SELECT count(*) FROM v v2 WHERE v2.system_id = v.system_id AND v2.field = v.field AND (v2.f < v.f OR (v2.f = v.f AND v2.val <= v.val)))::int AS k,
    CASE WHEN v.field IN ('tube_type', 'sw_version') THEN v.val END AS val,
    to_char(v.f, 'YYYY-MM-DD') AS first, to_char(v.l, 'YYYY-MM-DD') AS last,
    CASE WHEN v.field = 'sw_version' THEN v.l = (SELECT max(l) FROM v v3 WHERE v3.system_id = v.system_id AND v3.field = v.field)
         ELSE v.l::date = (SELECT max(l::date) FROM v v3 WHERE v3.system_id = v.system_id AND v3.field = v.field) END AS current
  FROM v ORDER BY 1, 2, 3`;
const CODES_SQL = `SELECT code_key, label, viewer_group, error_type, label_reviewed FROM insight.philips_cv_codes ORDER BY code_key`;
// Findings in the page's order: open first (highest severity, newest opened
// first), then resolved (newest resolved first); ties by key. The site mark:
// other systems at the same site with the same key opened on the same day.
const SEV_RANK = "CASE f.severity WHEN 'high' THEN 3 WHEN 'medium' THEN 2 WHEN 'low' THEN 1 ELSE 0 END";
const FINDINGS_SQL = `SELECT f.system_id, f.finding_key, c.label, c.category, c.description, c.customer_visible, f.status, f.severity, f.evidence,
    f.opened_at, f.resolved_at, to_char(f.data_through, 'YYYY-MM-DD') AS data_through, f.window_start, f.window_end, f.observed, f.baseline,
    f.evidence ->> 'opened_day' AS opened_day, f.evidence ->> 'last_trip_day' AS last_trip_day, (f.evidence ->> 'trip_days')::int AS trip_days,
    f.evidence ->> 'resolved_day' AS resolved_day,
    coalesce((SELECT array_agg(g.system_id ORDER BY g.system_id COLLATE "C") FROM insight.findings g JOIN public.systems sg ON sg.id = g.system_id
      WHERE g.source = 'philips_cv' AND g.finding_key = f.finding_key AND g.system_id <> f.system_id AND sg.site_id = s.site_id
        AND g.evidence ->> 'opened_day' = f.evidence ->> 'opened_day'), '{}') AS same_site
  FROM insight.findings f JOIN insight.finding_catalog c ON c.finding_key = f.finding_key LEFT JOIN public.systems s ON s.id = f.system_id
  WHERE f.source = 'philips_cv'
  ORDER BY f.system_id, (f.status = 'open') DESC, CASE WHEN f.status = 'open' THEN ${SEV_RANK} END DESC,
    CASE WHEN f.status = 'open' THEN f.opened_at ELSE f.resolved_at END DESC, f.finding_key COLLATE "C"`;
// Codes named anywhere in a finding's evidence (keys "code", any depth).
const EV_CODES_SQL = `SELECT DISTINCT c #>> '{}' AS code FROM insight.findings f, jsonb_path_query(f.evidence, 'strict $.**.code') c
  WHERE f.source = 'philips_cv' ORDER BY 1`;
const msOf = (t) => (t === null || t === undefined ? null : new Date(t).getTime());
const dayOfMs = (x) => (x === null ? null : ds(Math.floor(x / DAY)));
function expected_finding(r) {
  const ws = msOf(r.window_start), we = msOf(r.window_end);
  return {
    finding_key: r.finding_key, label: r.label, category: r.category, description: r.description, customer_visible: r.customer_visible,
    status: r.status, severity: r.severity, opened_at: msOf(r.opened_at), resolved_at: msOf(r.resolved_at), data_through: r.data_through,
    window_start: ws, window_end: we, observed: num(r.observed), baseline: num(r.baseline),
    opened_day: r.opened_day, last_trip_day: r.last_trip_day, trip_days: r.trip_days,
    trip: null, // no trip table (ct/model.js TRIP_FIELDS is CT's)
    evidence: r.evidence,
    resolved_day: r.resolved_day, window_from: dayOfMs(ws), window_to: we === null ? null : dayOfMs(we - DAY), // window_end is exclusive
    same_site: r.same_site
  };
}

// The lists, written with joins (data.js uses EXISTS).
const LISTS_SQL = `WITH cfg AS (
    SELECT DISTINCT s.id, coalesce(s.process_log, false) AS polled FROM public.systems s
    JOIN config.log l ON l.system_id = s.id AND l.file_name = 'EventLog.txe'
    JOIN config.acquisition a ON a.system_id = s.id
    WHERE s.manufacturer = 'Philips' AND s.modality = 'CV/IR'),
  dat AS (SELECT DISTINCT system_id FROM insight.philips_cv_daily WHERE metric_key <> 'pcv.inventory')
  SELECT 'polled_no_data' AS list, cfg.id FROM cfg LEFT JOIN dat ON dat.system_id = cfg.id WHERE cfg.polled AND dat.system_id IS NULL
  UNION ALL SELECT 'not_polled:' || (dat.system_id IS NOT NULL)::text, cfg.id FROM cfg LEFT JOIN dat ON dat.system_id = cfg.id WHERE NOT cfg.polled
  UNION ALL SELECT 'not_configured', s.id FROM public.systems s LEFT JOIN cfg ON cfg.id = s.id WHERE s.manufacturer = 'Philips' AND s.modality = 'CV/IR' AND cfg.id IS NULL
  ORDER BY 1, 2`;

// Coverage per system-day from the raw spans: union of whole seconds.
function coverage_from_spans(spans) {
  const by = new Map();
  for (const s of spans) { if (!by.has(s.system_id)) by.set(s.system_id, []); by.get(s.system_id).push([Date.parse(`${s.lo}Z`) / 1000, Date.parse(`${s.hi}Z`) / 1000]); }
  const out = new Map();
  for (const [sid, iv] of by) {
    const perDay = new Map();
    let maxHi = -Infinity;
    for (const [lo, hi] of iv) {
      maxHi = Math.max(maxHi, hi);
      for (let d = Math.floor(lo / 86400); d <= Math.floor(hi / 86400); d++) {
        const a = Math.max(lo, d * 86400), b = Math.min(hi, d * 86400 + 86399);
        if (!perDay.has(d)) perDay.set(d, []);
        perDay.get(d).push([a, b]);
      }
    }
    const days = new Map();
    for (const [d, list] of perDay) {
      list.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
      let sec = 0, ca = null, cb = null;
      for (const [a, b] of list) {
        if (cb === null || a > cb + 1) { if (cb !== null) sec += cb - ca + 1; ca = a; cb = b; } else cb = Math.max(cb, b);
      }
      sec += cb - ca + 1;
      days.set(d, sec >= 86400 && maxHi >= (d + 1) * 86400 ? "full" : "partial");
    }
    const ks = [...days.keys()];
    const lo = Math.min(...ks), hi = Math.max(...ks);
    const cal = new Map();
    for (let d = lo; d <= hi; d++) cal.set(d, days.get(d) || "no_data");
    out.set(sid, cal);
  }
  return out;
}

async function run_checks(t, { as_of = null } = {}, { mutate = null } = {}) {
  const { checks, check } = checker();
  const raw = await read_philips_cv(t);
  const AS = as_of || raw.snapshot_day;
  const model = M.build_model(raw, { as_of: AS });
  if (mutate) mutate(model);
  const T = dn(AS);
  const findings = await t.any(FINDINGS_SQL), ev_codes = await t.any(EV_CODES_SQL);
  const fby = new Map();
  for (const r of findings) { if (!fby.has(r.system_id)) fby.set(r.system_id, []); fby.get(r.system_id).push(r); }
  const [bounds, spans, days, cells, clock, tubes, temps, inv, codes, lists, periods] = [
    await t.any(BOUNDS_SQL), await t.any(SPANS_SQL), await t.any(DAYS_SQL), await t.any(CELLS_SQL), await t.any(CLOCK_SQL),
    await t.any(TUBES_SQL), await t.any(TEMP_SQL), await t.any(INV_SQL), await t.any(CODES_SQL), await t.any(LISTS_SQL),
    await t.any(`SELECT key, days FROM ${PERIOD_SQL}`)];
  const cov = coverage_from_spans(spans);
  const dayrow = new Map(days.map((r) => [`${r.system_id}|${r.day}`, r]));
  const clk = new Map(clock.map((r) => [r.system_id, r]));
  const sys = bounds.filter((b) => b.last_day).map((b) => b.system_id);
  const cellsOf = new Map();
  for (const c of cells) { if (!cellsOf.has(c.system_id)) cellsOf.set(c.system_id, []); cellsOf.get(c.system_id).push(c); }
  const fleet = check("fleet"), lst = check("lists"), cv = check("coverage"), ser = check("series"), ct = check("code tables"),
    tb = check("tubes and temperature"), iv = check("inventory"), lb = check("code labels"),
    fd = check("findings (cards, every field, in order; site marks)"), bd = check("finding bands");

  // ---- fleet and per system
  const rows = [];
  for (const b of bounds.filter((x) => x.last_day)) {
    const sid = b.system_id, cal = cov.get(sid) || new Map();
    const calc = (d) => cal.get(d) || null; // within the calendar
    const last_cov = [...cal.keys()].filter((d) => cal.get(d) !== "no_data").reduce((m, d) => Math.max(m, d), -Infinity);
    const L = Math.max(dn(b.last_day), last_cov);
    const covered = (a, z) => { let n = 0; for (let d = a; d <= z; d++) { const s = calc(d); if (s && s !== "no_data") n++; } return n; };
    const mine = cellsOf.get(sid) || [];
    const has = (m) => b.metrics.includes(m);
    const sumw = (m, a, z, pred = null) => mine.filter((c) => c.m === m && dn(c.day) >= a && dn(c.day) <= z && (!pred || pred(c))).reduce((s, c) => s + Number(c.n), 0);
    const per = (m) => { if (!has(m)) return null; const n = sumw(m, L - 29, L), cd = covered(L - 29, L); return { n, covered_days: cd, per_day: cd ? r2(n / cd) : null }; };
    // accuracy over every calendar day
    const acc = { exact: 0, resolved: 0, added: 0, split: 0, edge: 0 };
    for (const [d] of cal) {
      const r = dayrow.get(`${sid}|${ds(d)}`);
      if (r) { acc.exact += r.n_exact; acc.resolved += r.n_resolved; acc.added += r.n_added; acc.split += r.n_split; acc.edge += r.n_edge; }
    }
    const ne = acc.resolved + acc.added + acc.split + acc.edge, tot = ne + acc.exact;
    const c = clk.get(sid) || {};
    const mf = fby.get(sid) || [];
    const op = { high: 0, medium: 0, low: 0, info: 0 };
    for (const f of mf) if (f.status === "open") op[f.severity]++;
    const att = mf.filter((f) => f.status === "open" && f.severity !== "info");
    const max_sev = ["high", "medium", "low"].find((x) => att.some((f) => f.severity === x)) || null;
    const want = {
      group: L >= T - (CONTRACT.STALE - 1) ? "reporting" : "not_reporting", last_day: ds(L), last_at: c.last_at ?? null, last_cov: calc(L) || "no_data",
      runs: per("pcv.run"), errors: per("pcv.error"),
      xray: has("pcv.xray_not_possible") ? sumw("pcv.xray_not_possible", L - 29, L) : null,
      generator: has("pcv.generator_fault") ? sumw("pcv.generator_fault", L - 29, L) : null,
      remote_down: has("pcv.remote_link") ? sumw("pcv.remote_link", L - 29, L, (x) => CONTRACT.REMOTE_DOWN.includes(x.dim)) : null,
      accuracy: { ...acc, not_exact: ne, total: tot, pct: tot ? Math.round((10000 * ne) / tot) / 100 : null },
      clock_ahead_min: Number.isInteger(c.ahead_min) && c.ahead_min >= 1 ? c.ahead_min : null,
      open: { ...op, total: op.high + op.medium + op.low + op.info, attention: att.length, max_severity: max_sev }
    };
    rows.push({ system_id: sid, ...want });
    const mr = [...model.reporting, ...model.not_reporting].find((r) => r.system_id === sid);
    for (const k of Object.keys(want)) fleet(`${sid}.${k}`, mr ? mr[k] : undefined, want[k]);

    // ---- coverage strip and seconds (axis d0..L)
    const v = model.views[sid];
    const first_span = cal.size ? Math.min(...cal.keys()) : Infinity;
    const d0 = Math.min(dn(b.first_day), first_span);
    cv(`${sid}.d0`, v ? v.d0 : null, ds(d0));
    let s = "", ex = [], nx = [], lbs = [];
    for (let d = d0; d <= L; d++) {
      const st = calc(d);
      s += !st ? "-" : st === "full" ? "f" : st === "partial" ? "p" : "n";
      const r = st ? dayrow.get(`${sid}|${ds(d)}`) : null;
      ex.push(r ? r.n_exact : 0); nx.push(r ? r.n_resolved + r.n_added + r.n_split + r.n_edge : 0); lbs.push(r ? r.n_split + r.n_edge : 0);
    }
    cv(`${sid}.cov`, v ? v.cov : null, s);
    cv(`${sid}.ex`, v ? v.ex : null, ex); cv(`${sid}.ne`, v ? v.ne : null, nx); cv(`${sid}.lb`, v ? v.lb : null, lbs);

    // ---- series per period
    for (const p of periods) {
      const a = p.days === null ? d0 : Math.max(d0, L - p.days + 1);
      const inP = (c) => dn(c.day) >= a && dn(c.day) <= L;
      const msum = (arr) => (arr ? arr.slice(a - d0, L - d0 + 1).reduce((x, y) => x + y, 0) : null);
      for (const m of CONTRACT.EVENT) {
        if (!has(m)) continue;
        ser(`${sid}.${p.key}.${m}`, v && v.ev[m] ? msum(v.ev[m]) : null, sumw(m, a, L));
      }
      for (const m of CONTRACT.DIMS) {
        if (!has(m)) continue;
        const want_d = {};
        for (const c2 of mine) if (c2.m === m && inP(c2)) want_d[c2.dim] = (want_d[c2.dim] || 0) + Number(c2.n);
        const got = {};
        for (const [dim, arr] of Object.entries((v && v.dims[m]) || {})) { const x = msum(arr); if (x) got[dim] = x; }
        ser(`${sid}.${p.key}.${m}.dims`, got, want_d);
      }
      for (const m of CONTRACT.GROUPED) {
        if (!has(m)) continue;
        const want_g = {};
        for (const c2 of mine) if (c2.m === m && inP(c2)) want_g[c2.grp] = (want_g[c2.grp] || 0) + Number(c2.n);
        const got = {};
        for (const [g, arr] of Object.entries((v && v.grp[m]) || {})) { const x = msum(arr); if (x) got[g] = x; }
        ser(`${sid}.${p.key}.${m}.groups`, got, want_g);
      }
      // code tables
      const table = (ms) => {
        const acc2 = new Map();
        for (const c2 of mine) {
          if (!ms.includes(c2.m) || !inP(c2) || !(Number(c2.n) > 0)) continue;
          const t2 = c2.m === "pcv.error" ? "E" : c2.m === "pcv.warning" ? "W" : "I";
          const k = `${c2.dim}|${t2}`;
          const e = acc2.get(k) || [c2.dim, 0, 0, t2];
          e[1] += Number(c2.n); e[2]++; acc2.set(k, e);
        }
        const r = [...acc2.values()].sort((x, y) => y[1] - x[1] || cmp(x[0], y[0]) || cmp(x[3], y[3]));
        const total = r.reduce((x, y) => x + y[1], 0), top = r.slice(0, CONTRACT.TOP).reduce((x, y) => x + y[1], 0);
        return { rows: r, top: Math.min(CONTRACT.TOP, r.length), other: total - top, total };
      };
      const ew = ["pcv.error", "pcv.warning"].filter(has);
      ct(`${sid}.${p.key}.errors_warnings`, v && v.codes ? v.codes[p.key] : null, ew.length ? table(ew) : null);
      ct(`${sid}.${p.key}.events`, v && v.events ? v.events[p.key] : null, has("pcv.event") ? table(["pcv.event"]) : null);
      if (has("pcv.procedure")) {
        const pr = new Map();
        for (const c2 of mine) if (c2.m === "pcv.procedure" && inP(c2)) pr.set(c2.dim, (pr.get(c2.dim) || 0) + Number(c2.n));
        ct(`${sid}.${p.key}.procedures`, v && v.procs ? v.procs[p.key] : null, [...pr.entries()].filter((x) => x[1] > 0).sort((x, y) => y[1] - x[1] || cmp(x[0], y[0])));
      }
      // tube counters
      if (has("pcv.tube_counter")) {
        const by = new Map();
        for (const r of tubes) if (r.system_id === sid && dn(r.day) >= a && dn(r.day) <= L) { if (!by.has(r.dim)) by.set(r.dim, []); by.get(r.dim).push(r); }
        const want_t = [...by.keys()].sort().map((dim) => { const xs = by.get(dim); const f = xs[0], l = xs[xs.length - 1]; return [dim, Number(l.vlast), Number(l.vlast) - Number(f.vmin), l.day]; });
        tb(`${sid}.${p.key}.tubes`, v && v.tubes ? v.tubes[p.key] : null, want_t);
      }
    }
    // temperature days (all, within the axis)
    if (has("pcv.temperature")) {
      const want_tp = {};
      for (const r of temps) if (r.system_id === sid && dn(r.day) >= d0 && dn(r.day) <= L) (want_tp[r.dim] = want_tp[r.dim] || []).push([dn(r.day) - d0, r1(r.vmin), r1(r.vmax), r1(r.mean)]);
      tb(`${sid}.temperature`, v ? v.temp : null, want_tp);
    }
    // inventory
    const mineInv = inv.filter((r) => r.system_id === sid);
    const item = (r, value) => ({ value, first: r.first, last: r.last, current: !!r.current });
    const want_inv = {
      tube_type: mineInv.filter((r) => r.field === "tube_type").map((r) => item(r, r.val)),
      sw: mineInv.filter((r) => r.field === "sw_version").map((r) => item(r, r.val)).sort((x, y) => cmp(x.first, y.first) || cmp(x.value, y.value)),
      tubes: mineInv.filter((r) => r.field === "tube_serial").map((r) => item(r, `tube ${r.k}`)),
      generators: mineInv.filter((r) => r.field === "generator_serial").map((r) => item(r, `generator ${r.k}`)),
      changes: []
    };
    // a change: first seen after the first serial report of either field (the pcv_tube_changed rule)
    const all_serials = [...want_inv.tubes.map((x) => ["tube", x]), ...want_inv.generators.map((x) => ["generator", x])];
    const first_serial = all_serials.map(([, x]) => x.first).sort()[0];
    for (const [what, x] of all_serials) if (x.first > first_serial) want_inv.changes.push({ what, value: x.value, day: x.first });
    want_inv.changes.sort((x, y) => cmp(x.day, y.day) || cmp(x.what, y.what) || cmp(x.value, y.value));
    iv(`${sid}.inventory`, v ? v.inv : null, want_inv);

    // ---- findings: cards and bands
    // order as its own check; fields paired by identity (key, opened_at), not by position; the key set
    // too, so a dropped null field is a difference (review CV6B P3-6, P3-7)
    const wf = mf.map(expected_finding), gf = v ? v.findings : [];
    const ident = (f) => `${f.finding_key}@${f.opened_at}`;
    fd(`${sid}.order`, gf.map(ident), wf.map(ident));
    const gby = new Map(gf.map((f) => [ident(f), f])), wby = new Map(wf.map((f) => [ident(f), f]));
    for (const id of [...new Set([...gby.keys(), ...wby.keys()])].sort()) {
      const g = gby.get(id) || {}, w = wby.get(id) || {};
      fd(`${sid}.findings ${id} keys`, Object.keys(g).sort(), Object.keys(w).sort());
      for (const k of new Set([...Object.keys(g), ...Object.keys(w)])) fd(`${sid}.findings ${id}.${k}`, g[k], w[k]);
    }
    fd(`${sid}.findings data_through within the axis`, mf.filter((f) => f.data_through && dn(f.data_through) > L).map((f) => f.finding_key), []);
    const wb = mf.slice().sort((x, y) => cmp(x.opened_day || "", y.opened_day || "") || cmp(x.finding_key, y.finding_key)).map((f) => {
      if (!f.opened_day) return null;
      const od = dn(f.opened_day), ed = f.status === "open" ? L : f.resolved_day ? dn(f.resolved_day) : null;
      if (ed === null || Math.min(ed, L) < Math.max(od, d0)) return null;
      return { key: f.finding_key, label: f.label || f.finding_key, severity: f.severity, status: f.status,
        from: Math.max(od, d0) - d0, to: Math.min(ed, L) - d0, opened_day: f.opened_day, end_day: ds(ed) };
    }).filter(Boolean);
    bd(`${sid}.bands`, v ? v.bands : null, wb);
  }
  fd("findings of systems not shown", findings.filter((r) => !model.views[r.system_id]).map((r) => r.system_id), []);
  // order of the two lists
  const perd = (r) => (r.errors && r.errors.per_day !== null ? r.errors.per_day : -1);
  const rank = (x) => ["info", "low", "medium", "high"].indexOf(x);
  const attention = (a, b) => rank(b.open.max_severity) - rank(a.open.max_severity) || b.open.attention - a.open.attention || perd(b) - perd(a) || cmp(a.system_id, b.system_id);
  fleet("reporting order", model.reporting.map((r) => r.system_id), rows.filter((r) => r.group === "reporting").sort(attention).map((r) => r.system_id));
  fleet("not reporting order", model.not_reporting.map((r) => r.system_id), rows.filter((r) => r.group === "not_reporting").sort((a, b) => cmp(b.last_day, a.last_day) || cmp(a.system_id, b.system_id)).map((r) => r.system_id));
  // lists
  const L_ = (k) => lists.filter((r) => r.list === k).map((r) => r.id);
  lst("polled_no_data", model.polled_no_data.map((s) => s.system_id), L_("polled_no_data"));
  lst("not_polled", model.not_polled.map((s) => [s.system_id, s.has_data]).sort((a, b) => cmp(a[0], b[0])),
    [...L_("not_polled:true").map((s) => [s, true]), ...L_("not_polled:false").map((s) => [s, false])].sort((a, b) => cmp(a[0], b[0])));
  lst("not_configured", model.not_configured.map((s) => s.system_id), L_("not_configured"));
  // code labels
  const cmap = new Map(codes.map((c) => [c.code_key, c]));
  for (const [code, k] of Object.entries(model.codes)) {
    const c = cmap.get(code);
    lb(code, k, c ? { label: c.label, grp: c.viewer_group, type: c.error_type, reviewed: c.label_reviewed } : null);
  }
  const ec = evidence_code_check(ev_codes.map((r) => r.code), cmap, model.codes);
  lb("evidence codes in the codes catalog", ec.not_in_catalog, []);
  lb("evidence codes listed", ec.not_listed, []);
  return { checks, raw, model, as_of: AS, systems: sys.length };
}

// Codes named in finding evidence (review CV6B P3-8): those missing from the
// source catalog, and those the page does not list, reported apart.
function evidence_code_check(codes, catalog, listed) {
  return { not_in_catalog: codes.filter((c) => !catalog.has(c)), not_listed: codes.filter((c) => catalog.has(c) && !(c in listed)) };
}

// One planted error per kind, after the model is built from the same snapshot.
// A function: caught by any difference. { check, key, fn }: caught only by a
// difference in that check (whose key contains key). fn returning "n/a":
// not applicable to this snapshot.
const first = (m) => [...m.reporting, ...m.not_reporting][0];
const PROBES = {
  "fleet: errors per covered day": (m) => { first(m).errors.per_day += 0.01; },
  "fleet: last-day coverage": (m) => { const r = first(m); r.last_cov = r.last_cov === "full" ? "partial" : "full"; },
  "fleet: not-exact share": (m) => { first(m).accuracy.pct += 0.01; },
  "fleet: remote link down": (m) => { const r = [...m.reporting, ...m.not_reporting].find((x) => x.remote_down !== null); r.remote_down++; },
  "fleet: group": (m) => { const r = first(m); r.group = r.group === "reporting" ? "not_reporting" : "reporting"; },
  "fleet: clock bound": (m) => { first(m).clock_ahead_min = 5; },
  "lists: polled without data": (m) => { m.polled_no_data.pop(); },
  "coverage: a day's state": (m) => { const v = m.views[first(m).system_id]; v.cov = (v.cov[0] === "f" ? "p" : "f") + v.cov.slice(1); },
  "coverage: not-exact seconds": (m) => { const v = Object.values(m.views).find((x) => x.ne.some((y) => y > 0)); const i = v.ne.findIndex((y) => y > 0); v.ne[i]++; },
  "series: one day of runs": (m) => { const v = Object.values(m.views).find((x) => x.ev["pcv.run"]); v.ev["pcv.run"][v.nd - 1]++; },
  "series: a dim": (m) => { const v = Object.values(m.views).find((x) => x.dims["pcv.collision"]); const d = Object.keys(v.dims["pcv.collision"])[0]; v.dims["pcv.collision"][d][v.nd - 1]++; },
  "series: a group": (m) => { const v = Object.values(m.views).find((x) => x.grp["pcv.event"]); const g = Object.keys(v.grp["pcv.event"])[0]; v.grp["pcv.event"][g][v.nd - 1]++; },
  "code table: a count": (m) => { const v = Object.values(m.views).find((x) => x.codes && x.codes["30d"].rows.length); v.codes["30d"].rows[0][1]++; },
  "code table: the order": (m) => { const v = Object.values(m.views).find((x) => x.events && x.events.all.rows.length > 1); const r = v.events.all.rows; [r[0], r[1]] = [r[1], r[0]]; },
  "procedures: a count": (m) => { const v = Object.values(m.views).find((x) => x.procs && x.procs.all.length); v.procs.all[0][1]++; },
  "tubes: an increase": (m) => { const v = Object.values(m.views).find((x) => x.tubes && x.tubes.all.length); v.tubes.all[0][2]++; },
  "temperature: a mean": (m) => { const v = Object.values(m.views).find((x) => Object.keys(x.temp).length); const d = Object.keys(v.temp)[0]; v.temp[d][0][3] += 0.1; },
  "inventory: an ordinal": (m) => { const v = Object.values(m.views).find((x) => x.inv.tubes.length); v.inv.tubes[0].value = "tube 9"; },
  "inventory: a change day": (m) => { const v = Object.values(m.views).find((x) => x.inv.tubes.length); v.inv.changes.push({ what: "tube", value: "tube 9", day: "2026-01-01" }); },
  "code labels: a label": (m) => { const k = Object.keys(m.codes)[0]; m.codes[k].label += " x"; },
  "code labels: an evidence code": { check: "code labels", key: "evidence codes listed", fn: (m) => { const v = Object.values(m.views).find((x) => x.findings.some((f) => M.evidence_codes(f.evidence).some((c) => c in m.codes)));
    const c = v.findings.map((f) => M.evidence_codes(f.evidence)).flat().find((k) => k in m.codes); delete m.codes[c]; } },
  "fleet: open findings": (m) => { first(m).open.medium++; },
  "fleet: attention order": { check: "fleet", key: "reporting order", fn: (m) => { if (m.reporting.length < 2) return "n/a"; [m.reporting[0], m.reporting[1]] = [m.reporting[1], m.reporting[0]]; } },
  "findings: a field": (m) => { const v = Object.values(m.views).find((x) => x.findings.length); v.findings[0].severity = v.findings[0].severity === "low" ? "medium" : "low"; },
  "findings: a window day": (m) => { const v = Object.values(m.views).find((x) => x.findings.length); v.findings[0].window_to = "2000-01-01"; },
  "findings: the order": { check: "findings (cards, every field, in order; site marks)", key: ".order", fn: (m) => { const v = Object.values(m.views).find((x) => x.findings.length > 1); v.findings.reverse(); } },
  "findings: a dropped null field": { check: "findings (cards, every field, in order; site marks)", key: " keys", fn: (m) => {
    const f = Object.values(m.views).flatMap((x) => x.findings).find((x) => x.baseline === null); if (!f) return "n/a"; delete f.baseline; } },
  "findings: a site mark": (m) => { const v = Object.values(m.views).find((x) => x.findings.length); const f = v.findings.find((x) => x.same_site.length) || v.findings[0]; f.same_site = f.same_site.length ? [] : ["SME00000"]; },
  "bands: a band's end": (m) => { const v = Object.values(m.views).find((x) => x.bands.length); v.bands[0].to -= 1; }
};

function args(argv) {
  const o = { as_of: null, max_diffs: 20, probe: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--as-of") o.as_of = argv[++i];
    else if (a === "--max-diffs") o.max_diffs = Number(argv[++i]);
    else if (a === "--probe") o.probe = true;
    else throw new Error(`unknown argument ${a}`);
  }
  if (o.as_of !== null && !M.valid_day(o.as_of)) throw new Error(`bad --as-of ${o.as_of}`);
  return o;
}

async function main() {
  const { open, close } = require("../ct/db"); // here, so the pure helpers load without the DB module
  const o = args(process.argv.slice(2));
  const db = await open({ application_name: "philips_cv_verify" });
  const t0 = Date.now();
  try {
    if (o.probe) {
      const out = await db.tx({ mode: TX_MODE }, async (t) => {
        const res = [];
        const base = await run_checks(t, o);
        res.push(["(no mutation)", base.checks.reduce((s, c) => s + c.diffs.length, 0)]);
        for (const [name, p] of Object.entries(PROBES)) {
          const pr = typeof p === "function" ? { fn: p } : p;
          let na = false;
          const r = await run_checks(t, o, { mutate: (m) => { na = pr.fn(m) === "n/a"; } });
          if (na) { res.push([name, null]); continue; }
          const hit = r.checks.filter((c) => !pr.check || c.name === pr.check).flatMap((c) => c.diffs).filter((d) => !pr.key || d.key.includes(pr.key));
          res.push([name, hit.length]);
        }
        return res;
      });
      const missed = out.slice(1).filter((x) => x[1] === 0).map((x) => x[0]);
      const na = out.slice(1).filter((x) => x[1] === null).length;
      console.log(`Philips CV Insights verify --probe (read-only, one snapshot): ${out.length - 1} planted errors`);
      for (const [name, n] of out) console.log(`  ${name.padEnd(36)} ${n === null ? "  n/a" : String(n).padStart(5)} ${n === null ? "(not applicable to this snapshot)" : `differences${name === "(no mutation)" ? (n ? "  <- FAIL" : "") : n ? "  caught" : "  <- MISSED"}`}`);
      console.log(out[0][1] || missed.length ? `FAIL: ${missed.length} missed${out[0][1] ? `, ${out[0][1]} differences without a mutation` : ""}` : `ALL ${out.length - 1 - na} PLANTED ERRORS CAUGHT${na ? ` (${na} not applicable)` : ""}`);
      console.log(`(${((Date.now() - t0) / 1000).toFixed(1)} s)`);
      process.exitCode = out[0][1] || missed.length ? 1 : 0;
      return;
    }
    const { checks, raw, model, as_of, systems } = await db.tx({ mode: TX_MODE }, (t) => run_checks(t, o));
    const out = [];
    out.push(`Philips CV Insights verify: as of ${as_of}, snapshot ${new Date(raw.snapshot_at).toISOString()} (read-only, repeatable read)`);
    out.push(`fleet: ${systems} systems with data (${model.reporting.length} reporting, ${model.not_reporting.length} not reporting); polled without data ${model.polled_no_data.length}; configured not polled ${model.not_polled.length}; not configured ${model.not_configured.length}; code labels ${Object.keys(model.codes).length}`);
    out.push("");
    const rep = report_lines(checks, o.max_diffs);
    out.push(...rep.lines);
    out.push(`(${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    console.log(out.join("\n"));
    process.exitCode = rep.diffs ? 1 : 0;
  } finally {
    await close();
  }
}

module.exports = { run_checks, coverage_from_spans, evidence_code_check, CONTRACT, PROBES };

if (require.main === module) main().catch((e) => { console.error(e.stack || e.message); process.exitCode = 2; require("../ct/db").close(); });
