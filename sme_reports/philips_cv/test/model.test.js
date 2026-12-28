// node --test sme_reports/philips_cv/test   (no DB)
// The Philips CV viewer model (hhm_rpp_philips PLAN-PHILIPS-CV-INSIGHTS.md §11.2) on small
// synthetic inputs, plus the masked prod fixture.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const M = require("../model");
const P = require("../privacy");
const { build_philips_cv_page } = require("../render");

const day = (n) => M.dstr(M.dnum("2026-11-01") + n);
// one system S1: coverage days 0..39 (day 10 no data, day 39 partial), runs and errors every covered day
function raw(extra = {}) {
  const coverage = [], daily = [];
  for (let i = 0; i < 40; i++) {
    const state = i === 10 ? "no_data" : i === 39 ? "partial" : "full";
    coverage.push({ system_id: "S1", day: day(i), covered: state === "full" ? 86400 : state === "partial" ? 3600 : 0, state,
      n_exact: state === "no_data" ? 0 : 1000, n_resolved: i === 5 ? 3 : 0, n_added: 0, n_split: i === 6 ? 2 : 0, n_edge: 0 });
    if (state === "no_data") continue;
    daily.push({ system_id: "S1", day: day(i), m: "pcv.run", dim: "", n: 10 });
    daily.push({ system_id: "S1", day: day(i), m: "pcv.error", dim: "510032770", n: 2 });
    daily.push({ system_id: "S1", day: day(i), m: "pcv.error", dim: "os:Service Control Manager", n: 1 });
    daily.push({ system_id: "S1", day: day(i), m: "pcv.remote_link", dim: i % 2 ? "not_connected" : "connected", n: 1 });
    daily.push({ system_id: "S1", day: day(i), m: "pcv.tube_counter", dim: "unit 1/UpTime", n: 1, vmin: 100 + i, vmax: 100 + i, vsum: 100 + i, vlast: 100 + i });
  }
  return {
    snapshot_day: day(40), snapshot_at: `${day(40)}T12:00:00Z`,
    summary: [{ system_id: "S1", last_at: `${day(39)}T01:00:00`, ahead_min: -300 }],
    daily, coverage,
    capabilities: ["pcv.run", "pcv.error", "pcv.remote_link", "pcv.tube_counter", "pcv.inventory"].map((m) => ({ system_id: "S1", metric_key: m })),
    inventory_v: [
      { system_id: "S1", field: "tube_serial", value: "tube 1", ordinal: 1, first_seen: `${day(0)}T08:00:00`, last_seen: `${day(20)}T08:00:00`, n: 5, current: false },
      { system_id: "S1", field: "tube_serial", value: "tube 2", ordinal: 2, first_seen: `${day(21)}T08:00:00`, last_seen: `${day(39)}T08:00:00`, n: 5, current: true },
      { system_id: "S1", field: "sw_version", value: "8.2.17", ordinal: 1, first_seen: `${day(0)}T08:00:00`, last_seen: `${day(39)}T08:00:00`, n: 5, current: true }
    ],
    codes: [{ code: "510032770", grp: "acquisition", type: "Error", label: "X-ray not possible", reviewed: true },
      { code: "os:Service Control Manager", grp: "os", type: "Error", label: "Windows: Service Control Manager", reviewed: true }],
    configured: ["S1", "S2", "S3"], polled: ["S1", "S2"],
    identity: [{ system_id: "S1", model: "Azurion" }], not_configured: [{ system_id: "S9" }],
    ...extra
  };
}

// findings (CV-6b): a stored row as api.philips_cv_findings_v gives it
const F = (sid, key, sev, status, od, extra = {}) => ({
  system_id: sid, source: "philips_cv", finding_key: key, label: key, category: "reliability", description: "d", customer_visible: false,
  status, severity: sev, opened_at: `${od}T00:00:00Z`, resolved_at: status === "open" ? null : `${extra.rd}T00:00:00Z`, data_through: day(39),
  window_start: `${od}T00:00:00Z`, window_end: `${M.dstr(M.dnum(od) + 7)}T00:00:00Z`, window_from: od, window_to: M.dstr(M.dnum(od) + 6),
  observed: 3, baseline: null, evidence: { opened_day: od, resolved_day: extra.rd ?? null, trip_days: 2, last: { day: od, top_codes: [{ code: "510032770", n: 3 }] } }, ...extra.row
});
test("fleet columns divide by covered days; no-data days count as neither data nor zero", () => {
  const m = M.build_model(raw(), { as_of: day(40) });
  const r = m.reporting[0];
  assert.strictEqual(r.last_day, day(39));
  assert.strictEqual(r.last_cov, "partial");
  // window D-29..D = days 10..39: day 10 is no data -> 29 covered days, 29 x 10 runs
  assert.deepStrictEqual(r.runs, { n: 290, covered_days: 29, per_day: 10 });
  assert.deepStrictEqual(r.errors, { n: 87, covered_days: 29, per_day: 3 });
  assert.strictEqual(r.xray, null, "not logged");
  // not_connected on odd days 11..39 = 15
  assert.strictEqual(r.remote_down, 15);
  assert.deepStrictEqual([r.accuracy.not_exact, r.accuracy.split, r.accuracy.total], [5, 2, 39005]);
  assert.strictEqual(r.accuracy.pct, 0.01);
  assert.strictEqual(r.clock_ahead_min, null);
});

test("groups: reporting within 7 device days of as_of; polled without data; configured not polled", () => {
  const m = M.build_model(raw(), { as_of: day(46) });
  assert.strictEqual(m.reporting.length, 0);
  assert.strictEqual(m.not_reporting[0].system_id, "S1");
  assert.deepStrictEqual(m.polled_no_data.map((s) => s.system_id), ["S2"]);
  assert.deepStrictEqual(m.not_polled.map((s) => [s.system_id, s.has_data]), [["S3", false]]);
  assert.strictEqual(M.build_model(raw(), { as_of: day(45) }).reporting.length, 1);
});

test("system view: coverage strip, data mask, groups, tube table, inventory change", () => {
  const v = M.build_model(raw(), { as_of: day(40) }).views.S1;
  assert.strictEqual(v.nd, 40);
  assert.strictEqual(v.cov[10], "n");
  assert.strictEqual(v.cov[39], "p");
  assert.strictEqual(v.data[10], "0");
  assert.strictEqual(v.ne[5], 3);
  assert.strictEqual(v.lb[6], 2);
  assert.deepStrictEqual(Object.keys(v.grp["pcv.error"]), ["acquisition", "os"]);
  assert.strictEqual(v.grp["pcv.error"].os[0], 1);
  assert.deepStrictEqual(v.tubes["30d"], [["unit 1/UpTime", 139, 139 - 111, day(39)]]); // days 10..39, 10 has no reading
  assert.deepStrictEqual(v.inv.changes, [{ what: "tube", value: "tube 2", day: day(21) }]);
  assert.deepStrictEqual(v.panels, ["coverage", "use", "errors", "codes", "connectivity", "generator", "inventory"].sort((a, b) => M.PANELS.findIndex((p) => p.key === a) - M.PANELS.findIndex((p) => p.key === b)));
  assert.strictEqual(v.codes["30d"].total, 87);
  assert.deepStrictEqual(v.codes["30d"].rows[0], ["510032770", 58, 29, "E"]);
});

test("every stored device day is used, as the rules do: a clock ahead, a quiet covered day; as_of before the snapshot refused", () => {
  // review CV6B P2-2: one cutoff for counts, charts, cards and bands
  const x = raw({ findings: [F("S1", "pcv_error_storm", "medium", "open", day(41))] });
  x.daily.push({ system_id: "S1", day: day(41), m: "pcv.run", dim: "", n: 99 }); // a clock ahead of the snapshot day 40
  x.coverage.push({ system_id: "S1", day: day(40), covered: 86400, state: "full", n_exact: 0, n_resolved: 0, n_added: 0, n_split: 0, n_edge: 0 });
  x.coverage.push({ system_id: "S1", day: day(41), covered: 86400, state: "full", n_exact: 10, n_resolved: 0, n_added: 0, n_split: 0, n_edge: 0 });
  x.coverage.push({ system_id: "S1", day: day(42), covered: 3600, state: "partial", n_exact: 0, n_resolved: 0, n_added: 0, n_split: 0, n_edge: 0 }); // quiet: no rows
  const m = M.build_model(x, { as_of: day(40) });
  const r = m.reporting[0], v = m.views.S1;
  assert.strictEqual(r.last_day, day(42), "the last covered day, after the last counted day");
  assert.strictEqual(v.nd, 43);
  assert.strictEqual(v.ev["pcv.run"][41], 99, "the day after as_of is drawn");
  assert.deepStrictEqual(v.bands.map((b) => [b.from, b.to]), [[41, 42]], "the band of a finding opened after as_of is drawn");
  assert.strictEqual(r.open.attention, 1);
  assert.throws(() => M.build_model(x, { as_of: day(39) }), /before the snapshot day/);
});

test("the group of a code: codes_v, else os for Windows sources, else other", () => {
  const codes = new Map([["1", { grp: "generator" }], ["2", { grp: "bogus" }]]);
  assert.strictEqual(M.group_of(codes, "1"), "generator");
  assert.strictEqual(M.group_of(codes, "2"), "other");
  assert.strictEqual(M.group_of(codes, "os_app_crash"), "os");
  assert.strictEqual(M.group_of(codes, "999"), "other");
});

test("privacy guard: serial hashes, unit hashes, inventory rows in daily, addresses are refused", () => {
  assert.deepStrictEqual(P.check(raw()), []);
  const bad = raw({ inventory_v: [{ system_id: "S1", field: "tube_serial", value: "a1b2c3d4e5", ordinal: 1 }] });
  assert.match(P.check(bad).join("\n"), /not an ordinal/);
  const bad2 = raw();
  bad2.daily.push({ system_id: "S1", day: day(1), m: "pcv.tube_counter", dim: "a1b2c3d4e5/UpTime", n: 1 });
  assert.match(P.check(bad2).join("\n"), /unit <n>/);
  const bad3 = raw({ codes: [{ code: "1", label: "peer 10.1.2.3 refused" }] });
  assert.match(P.check(bad3).join("\n"), /IPv4/);
  assert.deepStrictEqual(P.check(raw({ codes: [{ code: "1", label: "Connectivity.Dicom.Access.PEER: Association aborted" }] })), [], "a component prefix is Philips' wording");
  assert.match(P.check(raw({ inventory_v: [{ system_id: "S1", field: "host", value: "x" }] })).join("\n"), /unknown field/);
});

// two systems with data at one site (10), a third at another site (20)
function fleet3(findings) {
  const r = raw();
  const copy = (sid) => ({ daily: r.daily.map((x) => ({ ...x, system_id: sid })), coverage: r.coverage.map((x) => ({ ...x, system_id: sid })),
    capabilities: r.capabilities.map((x) => ({ ...x, system_id: sid })), summary: r.summary.map((x) => ({ ...x, system_id: sid })) });
  const s2 = copy("S2"), s3 = copy("S3");
  return raw({
    daily: [...r.daily, ...s2.daily, ...s3.daily], coverage: [...r.coverage, ...s2.coverage, ...s3.coverage],
    capabilities: [...r.capabilities, ...s2.capabilities, ...s3.capabilities], summary: [...r.summary, ...s2.summary, ...s3.summary],
    identity: [{ system_id: "S1", site_id: 10 }, { system_id: "S2", site_id: 10 }, { system_id: "S3", site_id: 20 }],
    findings
  });
}

test("findings: open counts, attention order, cards in order, device days", () => {
  const m = M.build_model(fleet3([
    F("S1", "pcv_archive_failures", "low", "open", day(30)),
    F("S2", "pcv_tube_generator_fault", "high", "open", day(31)),
    F("S2", "pcv_error_storm", "medium", "resolved", day(5), { rd: day(20) }),
    F("S3", "pcv_tube_changed", "info", "open", day(32)),
    F("S3", "pcv_error_storm", "medium", "open", day(33), { row: { source: "ge_cv" } }) // another source: never shown
  ]), { as_of: day(40) });
  assert.deepStrictEqual(m.reporting.map((r) => r.system_id), ["S2", "S1", "S3"], "high, then low, then info-only (by errors, then id)");
  assert.deepStrictEqual(m.reporting[0].open, { high: 1, medium: 0, low: 0, info: 0, total: 1, attention: 1, max_severity: "high" });
  assert.deepStrictEqual(m.reporting[2].open, { high: 0, medium: 0, low: 0, info: 1, total: 1, attention: 0, max_severity: null });
  const v2 = m.views.S2;
  assert.deepStrictEqual(v2.findings.map((f) => [f.finding_key, f.status]), [["pcv_tube_generator_fault", "open"], ["pcv_error_storm", "resolved"]]);
  assert.deepStrictEqual([v2.findings[1].resolved_day, v2.findings[1].window_from, v2.findings[1].window_to], [day(20), day(5), day(11)]);
  assert.deepStrictEqual(v2.bands.map((b) => [b.key, b.from, b.to]), [["pcv_error_storm", 5, 20], ["pcv_tube_generator_fault", 31, 39]]);
  assert.strictEqual(m.views.S3.findings.length, 1, "the ge_cv row is not shown");
  assert.ok(m.codes["510032770"], "a code named in evidence gets its label");
});

test("findings: the same-day-at-this-site mark", () => {
  const m = M.build_model(fleet3([
    F("S1", "pcv_mains_power_fault", "low", "open", day(30)),
    F("S2", "pcv_mains_power_fault", "low", "open", day(30)), // same site, key, day: marked
    F("S3", "pcv_mains_power_fault", "low", "open", day(30)), // other site: not marked
    F("S1", "pcv_archive_failures", "low", "open", day(25)),
    F("S2", "pcv_archive_failures", "low", "open", day(26)) // same site, key, another day: not marked
  ]), { as_of: day(40) });
  const mark = (sid, key) => m.views[sid].findings.find((f) => f.finding_key === key).same_site;
  assert.deepStrictEqual(mark("S1", "pcv_mains_power_fault"), ["S2"]);
  assert.deepStrictEqual(mark("S2", "pcv_mains_power_fault"), ["S1"]);
  assert.deepStrictEqual(mark("S3", "pcv_mains_power_fault"), []);
  assert.deepStrictEqual(mark("S1", "pcv_archive_failures"), []);
  // an unknown site never marks
  const raw2 = fleet3([F("S1", "pcv_mains_power_fault", "low", "open", day(30)), F("S2", "pcv_mains_power_fault", "low", "open", day(30))]);
  raw2.identity = raw2.identity.map((r) => ({ ...r, site_id: null }));
  assert.deepStrictEqual(M.build_model(raw2, { as_of: day(40) }).views.S1.findings[0].same_site, []);
});

test("findings: cards show device days, never UTC instants; the mark links systems on the page", () => {
  const { html } = build_philips_cv_page(M.build_model(fleet3([
    F("S1", "pcv_mains_power_fault", "low", "resolved", day(10), { rd: day(18) }),
    F("S2", "pcv_mains_power_fault", "low", "resolved", day(10), { rd: day(18) })
  ]), { as_of: day(40) }));
  assert.doesNotMatch(html, /Resolved \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC|\d{2}:\d{2} UTC → /);
  assert.match(html, /Resolved Nov 19, 2026 · opened Nov 11, 2026/);
  assert.match(html, /Nov 11, 2026 – Nov 17, 2026 \(device days\)/);
  assert.match(html, /Same day at this site:<\/b> <a href="#S2">S2<\/a>/);
  assert.match(html, /<th scope="col">Open findings<\/th>/);
});

test("findings: an info-only open finding is counted in the tiles; a system without the errors panel gets a findings panel", () => {
  // review CV6B P3-3, P3-4
  const x = fleet3([F("S1", "pcv_tube_changed", "info", "open", day(30))]);
  x.capabilities = x.capabilities.filter((c) => !(c.system_id === "S1" && c.metric_key === "pcv.error"));
  const m = M.build_model(x, { as_of: day(40) });
  const v = m.views.S1;
  assert.ok(!v.panels.includes("errors") && v.panels.includes("findings"), "the findings panel stands in for the errors panel");
  assert.ok(!m.views.S2.panels.includes("findings"), "not for a system that has the errors panel");
  const { html } = build_philips_cv_page(m);
  // the whole tile, from its own <div class="tile..."> to its sub-line
  const tile = (h, from) => { const k = h.indexOf('<div class="k">Open findings</div>', from); const a = h.lastIndexOf('<div class="tile', k); return h.slice(a, h.indexOf("</div></div>", k) + 12); };
  assert.match(tile(html, 0), /<div class="v">1<\/div><div class="s">0 high · 0 medium · 0 low · 1 info<\/div>/, "fleet tile");
  const sys = html.indexOf('<template id="view-S1">');
  assert.match(tile(html, sys), /^<div class="tile"><div class="k">Open findings<\/div><div class="v">1<\/div>/, "system tile: 1, not coloured (info is not attention)");
  assert.doesNotMatch(tile(html, sys), /tile warn|tile bad/);
});

test("inventory: a change is a serial first seen after the first serial of either field (the pcv_tube_changed rule)", () => {
  // review CV6B P3-5: a generator first reported three days after the tube, then a second generator
  const inv = M.inventory_view([
    { field: "tube_serial", value: "tube 1", ordinal: 1, first_seen: `${day(0)}T08:00:00`, last_seen: `${day(39)}T08:00:00`, current: true },
    { field: "generator_serial", value: "generator 1", ordinal: 1, first_seen: `${day(3)}T08:00:00`, last_seen: `${day(20)}T08:00:00`, current: false },
    { field: "generator_serial", value: "generator 2", ordinal: 2, first_seen: `${day(21)}T08:00:00`, last_seen: `${day(39)}T08:00:00`, current: true }
  ]);
  assert.deepStrictEqual(inv.changes, [{ what: "generator", value: "generator 1", day: day(3) }, { what: "generator", value: "generator 2", day: day(21) }]);
  // a biplane reporting two tubes from day 1: no change
  assert.deepStrictEqual(M.inventory_view([
    { field: "tube_serial", value: "tube 1", ordinal: 1, first_seen: `${day(0)}T08:00:00`, last_seen: `${day(9)}T08:00:00`, current: true },
    { field: "tube_serial", value: "tube 2", ordinal: 2, first_seen: `${day(0)}T09:00:00`, last_seen: `${day(9)}T08:00:00`, current: true }
  ]).changes, []);
});

test("verify: evidence codes missing from the catalog and missing from the page are reported apart", () => {
  // review CV6B P3-8
  const { evidence_code_check } = require("../verify");
  const catalog = new Map([["1", {}], ["2", {}]]);
  assert.deepStrictEqual(evidence_code_check(["1", "2", "730999900"], catalog, { 1: {} }), { not_in_catalog: ["730999900"], not_listed: ["2"] });
  assert.deepStrictEqual(evidence_code_check(["1"], catalog, { 1: {} }), { not_in_catalog: [], not_listed: [] });
});

test("privacy: the os:<source> vocabulary is the writer's, exactly", () => {
  // review CV6B P2-1
  const { OS_SOURCES, OS_DIMS } = require("../os_sources");
  const writer = path.resolve(__dirname, "..", "..", "..", "..", "hhm_rpp_philips", "insight", "philips_cv", "labels_reviewed.js");
  if (fs.existsSync(writer)) assert.deepStrictEqual([...require(writer).OS_SOURCES].sort(), [...OS_SOURCES].sort(), "equal to the writer's list");
  assert.ok(OS_DIMS.has("os:other"));
  const storm = (c) => { const f = F("S1", "pcv_error_storm", "medium", "open", day(30)); f.evidence.last.top_codes = [{ code: c, n: 110 }]; f.evidence.first = { top_codes: [{ code: c, n: 110 }] }; return f; };
  for (const c of ["os:.NET Runtime", "os:MSSQL$SQLEXPRESS", "os:Philips.PmsIxr.Misc.Private.PdsAd.PdsAdapterService", "os:other"]) assert.deepStrictEqual(P.check_evidence([storm(c)]), [], c);
  assert.match(P.check_evidence([storm("os:Example Free Text")]).join(""), /not a reviewed os:<source>/);
  assert.deepStrictEqual(P.check(raw({ codes: [{ code: "os:Philips.PmsIxr.Misc.Private.PdsAd.PdsAdapterService", label: "os code os:Philips.PmsIxr.Misc.Private.PdsAd.PdsAdapterService" }],
    daily: [{ system_id: "S1", day: day(1), m: "pcv.error", dim: "os:Philips.PmsIxr.Misc.Private.PdsAd.PdsAdapterService", n: 1 }] })), [], "the dotted Philips service in daily and codes");
  assert.match(P.check(raw({ daily: [{ system_id: "S1", day: day(1), m: "pcv.error", dim: "os:Bogus Source", n: 1 }] })).join(""), /not a reviewed os:<source>/);
});

test("privacy: finding evidence outside the reviewed vocabulary is refused", () => {
  const ok = F("S1", "pcv_error_storm", "medium", "open", day(30));
  ok.evidence.last.top_codes.push({ code: "os:Service Control Manager", n: 1 });
  assert.deepStrictEqual(P.check_evidence([ok]), []);
  for (const bad of ["peer 10.1.2.3", "SME01234", "C:\\Users\\x", "Some Free Text"]) {
    const f = F("S1", "pcv_error_storm", "medium", "open", day(30));
    f.evidence.last.memo = bad;
    assert.notDeepStrictEqual(P.check_evidence([f]), [], bad);
  }
  const k = F("S1", "pcv_error_storm", "medium", "open", day(30));
  k.evidence["Bad Key"] = 1;
  assert.match(P.check_evidence([k]).join(""), /not an identifier/);
});

test("the prod fixture builds, deterministically, with the Q67 systems", () => {
  const FX = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, "fixtures", "philips_cv_fixture.json.gz"))).toString("utf8"));
  const a = M.build_model(FX, { as_of: FX.as_of });
  const rev = Object.fromEntries(Object.entries(FX).map(([k, v]) => [k, Array.isArray(v) ? v.slice().reverse() : v]));
  assert.deepStrictEqual(M.build_model(rev, { as_of: FX.as_of }), a);
  for (const k of ["busiest", "biplane", "nodata"]) assert.ok(a.views[FX.roles[k]], k);
  assert.ok(FX.findings.length, "the fixture carries findings");
  assert.ok(a.views[FX.roles.site_a].findings.some((f) => f.same_site.includes(FX.roles.site_b)), "the site pair is marked");
  assert.deepStrictEqual(P.check(FX), []);
});
