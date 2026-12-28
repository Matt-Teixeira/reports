// Pure model for the Philips CV Insights viewer (hhm_rpp_philips
// PLAN-PHILIPS-CV-INSIGHTS.md §11.2 items 4-8, Q59-Q67). Input: the datasets
// philips_cv/data.js loads (or a fixture). Output: the fleet groups and lists
// and one compact payload per system. No database, no clock:
// build_model(raw, { as_of }) is a pure function, so a build is
// deterministic for a given snapshot and as-of date.
//
// Days are device wall-clock days ('YYYY-MM-DD', Q45), handled as integer day
// numbers (ct/model.js helpers). Every stored device day is used, also one
// after as_of (a clock running ahead): the Philips findings rules evaluate
// every covered day (hhm_rpp_philips findings/load.js), so the page uses the
// same days, and its counts, charts, cards, bands and marks share one cutoff
// (review CV6B P2-2). as_of sets only the reporting window and the name.
//
// Most Philips rows are Information (§11.1): a quiet day still has thousands
// of rows, so a day without facts is not the signal; COVERAGE is (an export
// covers the day, fully or partly, or not at all). A "covered day" is a day
// whose coverage state is full or partial; rates divide by covered days,
// never calendar days, and a no-data day is never drawn as zero.
//
// Fleet columns (§11.2 item 4), D = the system's last data day: the newest
// day with a daily row or with coverage (a covered day without rows is a
// quiet day, which the rules also evaluate; review CV6B P2-2):
//   runs / covered day    pcv.run over D-29..D / covered days in D-29..D;
//   errors / covered day  pcv.error, the same way;
//   X-ray not possible, generator faults, remote link down (pcv.remote_link
//   dims not_connected + psa_died): sums over D-29..D;
//   null when the system never logs the metric (capabilities).
//   not exact: all history, the share of counted seconds whose
//   status is not exact (resolved, added, split, edge; Q36, Q65);
//   coverage of the last data day; clock lower bound;
//   open findings by severity (CV-4, api.philips_cv_findings_v).
// Reporting systems are ordered most attention first (Q86, GE CV's order):
// the highest open severity (not info), then the number of open findings
// that are not info, then errors per covered day, then the system id.
//
// Findings (CV-6b, Q86): stored rows, shown as cards (open first) and as
// bands on the day axis, never recomputed here. Philips findings have only
// the device wall clock (Q85): the cards show device days. A finding gets a
// "same day at this site" mark (Q72, §12.2) when another system at the same
// site (public.systems.site_id) has the same finding key opened on the same
// device day: one site event (mains power) shows as one.

const CT = require("../ct/model");
const { dnum, dstr, valid_day, PERIODS, STALE_DAYS, SEVERITIES, open_findings, finding_view } = CT;
const { finding_bands, evidence_codes } = require("../cv/model");

const DEFAULT_PERIOD = "90d";
const TOP_CODES = 10;
const ms = (t) => (t === null || t === undefined ? null : t instanceof Date ? t.getTime() : Date.parse(t));
const r1 = (x) => (x === null || x === undefined ? null : Math.round(10 * Number(x)) / 10);
const r2 = (x) => (x === null ? null : Math.round(100 * x) / 100);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sev_rank = (s) => SEVERITIES.indexOf(s);

// The 17 metrics of migration 010 (codes plan §1): labels and units, written
// out here (the page reads no catalog table; §11.2 item 3).
const METRICS = {
  "pcv.error": { label: "Error log entries", unit: "" },
  "pcv.warning": { label: "Warning log entries", unit: "" },
  "pcv.event": { label: "Reviewed events", unit: "" },
  "pcv.run": { label: "X-ray runs", unit: "" },
  "pcv.exposure_run": { label: "Exposure runs", unit: "" },
  "pcv.fluoro_start": { label: "Fluoroscopy starts", unit: "" },
  "pcv.procedure": { label: "Runs by application", unit: "" },
  "pcv.xray_not_possible": { label: "X-ray not possible", unit: "" },
  "pcv.user_msg": { label: "User fault messages", unit: "" },
  "pcv.generator_fault": { label: "Generator faults", unit: "" },
  "pcv.temperature": { label: "Temperature", unit: "°C" },
  "pcv.collision": { label: "Collisions", unit: "" },
  "pcv.connectivity": { label: "Connectivity faults", unit: "" },
  "pcv.remote_link": { label: "Remote service link", unit: "" },
  "pcv.ippc": { label: "Imaging PC faults", unit: "" },
  "pcv.inventory": { label: "Inventory", unit: "" },
  "pcv.tube_counter": { label: "Tube counters", unit: "" }
};
// Panels (§11.2 item 5) and the metrics that show each one; a panel shows
// only when the system has one of its metrics (coverage: always).
const PANELS = [
  { key: "coverage", label: "Coverage and accuracy", metrics: null },
  { key: "use", label: "Use", metrics: ["pcv.run", "pcv.exposure_run", "pcv.fluoro_start", "pcv.procedure"] },
  { key: "errors", label: "Errors and warnings", metrics: ["pcv.error", "pcv.warning"] },
  { key: "codes", label: "Errors and warnings by code", metrics: ["pcv.error", "pcv.warning"] },
  { key: "events", label: "Information events", metrics: ["pcv.event"] },
  { key: "xray", label: "X-ray not possible and user messages", metrics: ["pcv.xray_not_possible", "pcv.user_msg"] },
  { key: "generator", label: "Generator", metrics: ["pcv.generator_fault", "pcv.tube_counter"] },
  { key: "detector", label: "Detector", metrics: ["pcv.temperature"] },
  { key: "mechanics", label: "Mechanics", metrics: ["pcv.collision"] },
  { key: "connectivity", label: "Connectivity and remote link", metrics: ["pcv.connectivity", "pcv.remote_link"] },
  { key: "ippc", label: "Imaging PC", metrics: ["pcv.ippc"] },
  { key: "inventory", label: "Inventory", metrics: ["pcv.inventory"] }
];
// The findings bands are drawn in the errors panel; a system without it
// (no error or warning metric) but with a finding gets this panel instead
// (review CV6B P3-3).
const FINDINGS_PANEL = { key: "findings", label: "Findings timeline" };
// Event metrics carried as one total series per day.
const EVENT_METRICS = ["pcv.error", "pcv.warning", "pcv.event", "pcv.run", "pcv.exposure_run", "pcv.fluoro_start", "pcv.procedure",
  "pcv.xray_not_possible", "pcv.user_msg", "pcv.generator_fault", "pcv.collision", "pcv.connectivity", "pcv.remote_link", "pcv.ippc"];
// Event metrics also carried per dim (stacked charts).
const DIM_METRICS = ["pcv.user_msg", "pcv.generator_fault", "pcv.collision", "pcv.connectivity", "pcv.remote_link", "pcv.ippc"];
// Code metrics carried per viewer group (Q64: events by group only).
const GROUP_METRICS = ["pcv.error", "pcv.warning", "pcv.event"];
const GROUPS = ["acquisition", "connectivity", "detector", "generator", "imaging", "mechanics", "power_io", "remote_service", "service", "software", "os", "other"];
const REMOTE_DOWN = ["not_connected", "psa_died"];
const FLEET = { runs: "pcv.run", errors: "pcv.error", xray: "pcv.xray_not_possible", generator: "pcv.generator_fault", remote: "pcv.remote_link" };

// A code's viewer group: from codes_v, else os for Windows sources, else other.
function group_of(codes, code) {
  const c = codes.get(code);
  if (c && GROUPS.includes(c.grp)) return c.grp;
  if (c) return "other";
  return /^os[:_]/.test(code) ? "os" : "other";
}

// ------------------------------------------------------------ per-system index

function index_system(raw, system_id) {
  const mine = (rows) => rows.filter((r) => r.system_id === system_id);
  const cells = new Map(); // metric -> dim -> day -> n
  const vals = new Map(); // valued metric -> dim -> day -> { min, max, sum, n, last }
  const daynums = new Set();
  for (const c of mine(raw.daily)) {
    const d = dnum(c.day);
    daynums.add(d);
    if (!cells.has(c.m)) cells.set(c.m, new Map());
    const byDim = cells.get(c.m);
    if (!byDim.has(c.dim)) byDim.set(c.dim, new Map());
    byDim.get(c.dim).set(d, (byDim.get(c.dim).get(d) || 0) + Number(c.n));
    if (c.vmin !== null && c.vmin !== undefined) {
      if (!vals.has(c.m)) vals.set(c.m, new Map());
      const vd = vals.get(c.m);
      if (!vd.has(c.dim)) vd.set(c.dim, new Map());
      vd.get(c.dim).set(d, { min: Number(c.vmin), max: Number(c.vmax), sum: Number(c.vsum), n: Number(c.n), last: Number(c.vlast) });
    }
  }
  const cov = new Map(); // day -> coverage row
  for (const r of mine(raw.coverage)) cov.set(dnum(r.day), r);
  const days = [...daynums].sort((a, b) => a - b);
  const cdays = [...cov.keys()].sort((a, b) => a - b);
  const covered_last = cdays.filter((d) => cov.get(d).state !== "no_data").pop();
  return {
    system_id, cells, vals, cov,
    caps: new Set(mine(raw.capabilities).map((c) => c.metric_key)),
    inventory: mine(raw.inventory_v),
    findings: mine(raw.findings || []).filter((f) => f.source === "philips_cv"),
    first_day: Math.min(days.length ? days[0] : Infinity, cdays.length ? cdays[0] : Infinity),
    // null without a daily row: the system is not on the page (as before)
    last_day: days.length ? Math.max(days[days.length - 1], covered_last ?? -Infinity) : null
  };
}

const covered = (ix, d) => { const r = ix.cov.get(d); return !!r && r.state !== "no_data"; };
const covered_days = (ix, a, b) => { let n = 0; for (let d = a; d <= b; d++) if (covered(ix, d)) n++; return n; };
function event_sum(ix, m, a, b, dimPred = null) {
  const byDim = ix.cells.get(m);
  if (!byDim) return 0;
  let s = 0;
  for (const [dim, byDay] of byDim) {
    if (dimPred && !dimPred(dim)) continue;
    for (const [d, n] of byDay) if (d >= a && d <= b) s += n;
  }
  return s;
}

// ----------------------------------------------------------- fleet columns

function per_covered(ix, m, D) {
  if (!ix.caps.has(m)) return null;
  const n = event_sum(ix, m, D - 29, D), cd = covered_days(ix, D - 29, D);
  return { n, covered_days: cd, per_day: cd ? r2(n / cd) : null };
}
function sum_30d(ix, m, D, dimPred = null) { return ix.caps.has(m) ? event_sum(ix, m, D - 29, D, dimPred) : null; }
// Seconds per status over all coverage days.
function accuracy(ix) {
  const t = { exact: 0, resolved: 0, added: 0, split: 0, edge: 0 };
  for (const r of ix.cov.values()) {
    t.exact += r.n_exact; t.resolved += r.n_resolved; t.added += r.n_added; t.split += r.n_split; t.edge += r.n_edge;
  }
  const ne = t.resolved + t.added + t.split + t.edge, all = ne + t.exact;
  return { ...t, not_exact: ne, total: all, pct: all ? Math.round((10000 * ne) / all) / 100 : null };
}
// ahead_min: the summary row's SQL value (whole minutes, may be <= 0).
function clock_ahead(ahead_min) {
  if (ahead_min === null || ahead_min === undefined) return null;
  const m = Number(ahead_min);
  return Number.isInteger(m) && m >= 1 ? m : null;
}

// ----------------------------------------------------------- per-system view

function dense(nd, d0, fill) { const a = new Array(nd).fill(0); fill((d, x) => { const i = d - d0; if (i >= 0 && i < nd) a[i] += x; }); return a; }
function period_range(p, d0, L) { return p.days === null ? [d0, L] : [Math.max(d0, L - p.days + 1), L]; }
const by_count = (x, y) => y[1] - x[1] || cmp(x[0], y[0]);

// Per period: every code of metrics ms with entries, [code, n, days, type] by
// n desc then code (type: the metric's initial, E / W / I); the top
// TOP_CODES, "other", the total and the number of codes.
function code_tables(ix, ms, d0, L) {
  const out = {};
  for (const p of PERIODS) {
    const [a, b] = period_range(p, d0, L);
    const rows = [];
    for (const m of ms) {
      const t = m === "pcv.error" ? "E" : m === "pcv.warning" ? "W" : "I";
      for (const [code, byDay] of ix.cells.get(m) || new Map()) {
        let n = 0, days = 0;
        for (const [d, x] of byDay) if (d >= a && d <= b && x > 0) { n += x; days++; }
        if (n > 0) rows.push([code, n, days, t]);
      }
    }
    rows.sort((x, y) => y[1] - x[1] || cmp(x[0], y[0]) || cmp(x[3], y[3]));
    const total = rows.reduce((s, r) => s + r[1], 0);
    const top = rows.slice(0, TOP_CODES).reduce((s, r) => s + r[1], 0);
    out[p.key] = { rows, top: Math.min(TOP_CODES, rows.length), other: total - top, total };
  }
  return out;
}
// Runs by application per period: [name, n] by n desc then name.
function proc_tables(ix, d0, L) {
  const byDim = ix.cells.get("pcv.procedure") || new Map();
  const out = {};
  for (const p of PERIODS) {
    const [a, b] = period_range(p, d0, L);
    const rows = [];
    for (const [dim, byDay] of byDim) { let n = 0; for (const [d, x] of byDay) if (d >= a && d <= b) n += x; if (n > 0) rows.push([dim, n]); }
    out[p.key] = rows.sort(by_count);
  }
  return out;
}
// Tube counters per period (Q66): per unit x counter, the latest reading in
// the period (value_last of its last day) and the increase over the period
// (that minus the lowest reading of its first day in the period).
function tube_tables(ix, d0, L) {
  const byDim = ix.vals.get("pcv.tube_counter") || new Map();
  const out = {};
  for (const p of PERIODS) {
    const [a, b] = period_range(p, d0, L);
    const rows = [];
    for (const dim of [...byDim.keys()].sort()) {
      const ds = [...byDim.get(dim).keys()].filter((d) => d >= a && d <= b).sort((x, y) => x - y);
      if (!ds.length) continue;
      const first = byDim.get(dim).get(ds[0]), last = byDim.get(dim).get(ds[ds.length - 1]);
      rows.push([dim, last.last, last.last - first.min, dstr(ds[ds.length - 1])]);
    }
    out[p.key] = rows;
  }
  return out;
}
// Inventory (Q61): serials only as ordinals ("tube 1"). A change is a serial
// first seen after the system's first serial report of either field, the
// pcv_tube_changed rule's definition (hhm_rpp_philips findings/rules.js;
// review CV6B P3-5): a generator first reported after the tube is a change.
function inventory_view(rows) {
  const by = (f) => rows.filter((r) => r.field === f).slice().sort((a, b) => a.ordinal - b.ordinal || cmp(a.value, b.value));
  const item = (r) => ({ value: r.value, first: String(r.first_seen).slice(0, 10), last: String(r.last_seen).slice(0, 10), current: !!r.current });
  const changes = [];
  const serials = [["tube_serial", "tube"], ["generator_serial", "generator"]].flatMap(([f, what]) => by(f).map((r) => ({ what, r })));
  if (serials.length) {
    const first = serials.map(({ r }) => String(r.first_seen).slice(0, 10)).sort()[0];
    for (const { what, r } of serials) if (String(r.first_seen).slice(0, 10) > first) changes.push({ what, value: r.value, day: String(r.first_seen).slice(0, 10) });
  }
  changes.sort((a, b) => cmp(a.day, b.day) || cmp(a.what, b.what) || cmp(a.value, b.value));
  return {
    tube_type: by("tube_type").map(item), sw: by("sw_version").map(item).sort((a, b) => cmp(a.first, b.first) || cmp(a.value, b.value)),
    tubes: by("tube_serial").map(item), generators: by("generator_serial").map(item), changes
  };
}

function system_view(ix, codes) {
  const L = ix.last_day, d0 = ix.first_day, nd = L - d0 + 1;
  const has = (m) => ix.caps.has(m);
  let data = "", cov = "";
  const ex = new Array(nd).fill(0), ne = new Array(nd).fill(0), lb = new Array(nd).fill(0);
  for (let i = 0; i < nd; i++) {
    const r = ix.cov.get(d0 + i);
    data += r && r.state !== "no_data" ? "1" : "0";
    cov += !r ? "-" : r.state === "full" ? "f" : r.state === "partial" ? "p" : "n";
    if (r) { ex[i] = r.n_exact; ne[i] = r.n_resolved + r.n_added + r.n_split + r.n_edge; lb[i] = r.n_split + r.n_edge; }
  }
  const ev = {}, dims = {}, grp = {};
  for (const m of EVENT_METRICS) {
    if (!has(m)) continue;
    const byDim = ix.cells.get(m) || new Map();
    ev[m] = dense(nd, d0, (add) => { for (const byDay of byDim.values()) for (const [d, x] of byDay) add(d, x); });
  }
  for (const m of DIM_METRICS) {
    if (!has(m)) continue;
    const byDim = ix.cells.get(m) || new Map();
    dims[m] = {};
    for (const dim of [...byDim.keys()].sort()) dims[m][dim] = dense(nd, d0, (add) => { for (const [d, x] of byDim.get(dim)) add(d, x); });
  }
  for (const m of GROUP_METRICS) {
    if (!has(m)) continue;
    const byDim = ix.cells.get(m) || new Map();
    const g = {};
    for (const [code, byDay] of byDim) {
      const k = group_of(codes, code);
      if (!g[k]) g[k] = new Array(nd).fill(0);
      for (const [d, x] of byDay) { const i = d - d0; if (i >= 0 && i < nd) g[k][i] += x; }
    }
    grp[m] = Object.fromEntries(GROUPS.filter((k) => g[k]).map((k) => [k, g[k]]));
  }
  const temp = {};
  if (has("pcv.temperature")) {
    const vd = ix.vals.get("pcv.temperature") || new Map();
    for (const dim of [...vd.keys()].sort()) {
      temp[dim] = [...vd.get(dim).entries()].sort((a, b) => a[0] - b[0]).filter(([d]) => d >= d0 && d <= L)
        .map(([d, v]) => [d - d0, r1(v.min), r1(v.max), r1(v.sum / v.n)]);
    }
  }
  return {
    system_id: ix.system_id, d0: dstr(d0), nd, data, cov, ex, ne, lb,
    labels: Object.fromEntries([...ix.caps].sort().filter((m) => METRICS[m]).map((m) => [m, METRICS[m]])),
    panels: PANELS.filter((p) => p.metrics === null || p.metrics.some(has)).map((p) => p.key),
    ev, dims, grp, temp,
    codes: has("pcv.error") || has("pcv.warning") ? code_tables(ix, ["pcv.error", "pcv.warning"].filter(has), d0, L) : null,
    events: has("pcv.event") ? code_tables(ix, ["pcv.event"], d0, L) : null,
    procs: has("pcv.procedure") ? proc_tables(ix, d0, L) : null,
    tubes: has("pcv.tube_counter") ? tube_tables(ix, d0, L) : null,
    inv: inventory_view(ix.inventory)
  };
}

// ----------------------------------------------------------------- findings

// Open first (highest severity first), then resolved (newest first): CT's
// order. Philips times are device wall clock as UTC, so they order as days.
function finding_order(a, b) {
  if (a.status !== b.status) return a.status === "open" ? -1 : 1;
  if (a.status === "open" && a.severity !== b.severity) return sev_rank(b.severity) - sev_rank(a.severity);
  const ta = ms(a.status === "open" ? a.opened_at : a.resolved_at), tb = ms(b.status === "open" ? b.opened_at : b.resolved_at);
  return tb - ta || cmp(a.finding_key, b.finding_key);
}
// bands: by opened day, then key
function band_order(a, b) {
  return cmp((a.evidence || {}).opened_day || "", (b.evidence || {}).opened_day || "") || cmp(a.finding_key, b.finding_key);
}
// "Same day at this site": per finding, the other systems at its site with
// the same key opened on the same device day (sorted ids). site: system id
// -> site_id (null when unknown: no mark).
function site_marks(findings, site) {
  const by = new Map();
  for (const f of findings) {
    const s = site.get(f.system_id), od = (f.evidence || {}).opened_day;
    if (s === null || s === undefined || !od) continue;
    const k = `${s}|${f.finding_key}|${od}`;
    if (!by.has(k)) by.set(k, new Set());
    by.get(k).add(f.system_id);
  }
  return (f) => {
    const s = site.get(f.system_id), od = (f.evidence || {}).opened_day;
    if (s === null || s === undefined || !od) return [];
    return [...by.get(`${s}|${f.finding_key}|${od}`)].filter((x) => x !== f.system_id).sort();
  };
}
// The card's fields: CT's finding_view plus the device days (Q85) and the
// site mark.
const pcv_finding = (marks) => (f) => ({
  ...finding_view(f),
  resolved_day: (f.evidence || {}).resolved_day ?? null, window_from: f.window_from ?? null, window_to: f.window_to ?? null,
  same_site: marks(f)
});

// ------------------------------------------------------------------ model

const identity_row = (id, sid) => ({
  system_id: sid, model: id.model ?? null, customer_name: id.customer_name ?? null, site_name: id.site_name ?? null,
  city: id.city ?? null, state: id.state ?? null, cus_sys_id: id.cus_sys_id ?? null
});

// raw: the philips_cv/data.js datasets. as_of: 'YYYY-MM-DD'.
function build_model(raw, { as_of }) {
  if (!valid_day(as_of)) throw new Error(`build_model: bad as_of ${as_of}`);
  if (!valid_day(raw.snapshot_day)) throw new Error("build_model: raw.snapshot_day is required");
  if (as_of < raw.snapshot_day) throw new Error(`build_model: as_of ${as_of} is before the snapshot day ${raw.snapshot_day}; historical builds are not supported`);
  const T = dnum(as_of);
  const identity = new Map(raw.identity.map((r) => [r.system_id, r]));
  const summary = new Map(raw.summary.map((r) => [r.system_id, r]));
  const codes = new Map(raw.codes.map((c) => [c.code, c]));
  const site = new Map(raw.identity.map((r) => [r.system_id, r.site_id ?? null]));
  const marks = site_marks((raw.findings || []).filter((f) => f.source === "philips_cv"), site);
  const rows = [], views = {};
  for (const system_id of [...summary.keys()].sort()) {
    const ix = index_system(raw, system_id);
    if (ix.last_day === null) continue; // no daily row
    const L = ix.last_day;
    const s = summary.get(system_id);
    const last_cov = ix.cov.get(L);
    const row = {
      ...identity_row(identity.get(system_id) || {}, system_id),
      group: L >= T - (STALE_DAYS - 1) ? "reporting" : "not_reporting",
      last_day: dstr(L), last_at: s.last_at ?? null, last_cov: last_cov ? last_cov.state : "no_data",
      runs: per_covered(ix, FLEET.runs, L), errors: per_covered(ix, FLEET.errors, L),
      xray: sum_30d(ix, FLEET.xray, L), generator: sum_30d(ix, FLEET.generator, L),
      remote_down: sum_30d(ix, FLEET.remote, L, (d) => REMOTE_DOWN.includes(d)),
      accuracy: accuracy(ix), open: open_findings(ix), clock_ahead_min: clock_ahead(s.ahead_min)
    };
    rows.push(row);
    const sv = system_view(ix, codes);
    const bands = finding_bands(ix.findings.slice().sort(band_order), ix.first_day, L);
    if (ix.findings.length && !sv.panels.includes("errors")) sv.panels = [...sv.panels, FINDINGS_PANEL.key];
    views[system_id] = { ...sv, header: row, bands, findings: ix.findings.slice().sort(finding_order).map(pcv_finding(marks)) };
  }
  const per = (r) => (r.errors && r.errors.per_day !== null ? r.errors.per_day : -1);
  const attention = (a, b) => (sev_rank(b.open.max_severity) - sev_rank(a.open.max_severity)) || (b.open.attention - a.open.attention)
    || (per(b) - per(a)) || cmp(a.system_id, b.system_id);
  const reporting = rows.filter((r) => r.group === "reporting").sort(attention);
  const not_reporting = rows.filter((r) => r.group === "not_reporting").sort((a, b) => cmp(b.last_day, a.last_day) || cmp(a.system_id, b.system_id));
  const with_data = new Set(rows.map((r) => r.system_id));
  const configured = [...new Set(raw.configured)].sort(), polled = new Set(raw.polled);
  const polled_no_data = configured.filter((s) => polled.has(s) && !with_data.has(s)).map((s) => identity_row(identity.get(s) || {}, s));
  const not_polled = configured.filter((s) => !polled.has(s)).map((s) => ({ ...identity_row(identity.get(s) || {}, s), has_data: with_data.has(s) }));
  // code labels for every code any system view lists
  const used = new Set();
  for (const v of Object.values(views)) for (const t of [v.codes, v.events]) if (t) for (const p of PERIODS) for (const r of t[p.key].rows) used.add(r[0]);
  for (const v of Object.values(views)) for (const f of v.findings) for (const c of evidence_codes(f.evidence)) used.add(c);
  const code_index = {};
  for (const c of raw.codes.slice().sort((a, b) => cmp(a.code, b.code))) {
    if (used.has(c.code)) code_index[c.code] = { label: c.label, grp: c.grp, type: c.type ?? null, reviewed: !!c.reviewed };
  }
  const not_configured = raw.not_configured.slice().sort((a, b) => cmp(a.system_id, b.system_id));
  return {
    as_of, snapshot_day: raw.snapshot_day, snapshot_at: ms(raw.snapshot_at), periods: PERIODS, default_period: DEFAULT_PERIOD,
    reporting, not_reporting, polled_no_data, not_polled, not_configured, views, codes: code_index,
    configured: configured.length, polled: polled.size
  };
}

module.exports = {
  build_model, index_system, finding_order, band_order, site_marks, evidence_codes, per_covered, sum_30d, accuracy, clock_ahead, code_tables, proc_tables, tube_tables, inventory_view, group_of, covered_days,
  METRICS, PANELS, FINDINGS_PANEL, EVENT_METRICS, DIM_METRICS, GROUP_METRICS, GROUPS, REMOTE_DOWN, FLEET, TOP_CODES, DEFAULT_PERIOD, PERIODS, STALE_DAYS, valid_day, dnum, dstr
};
