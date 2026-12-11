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
const { view_bodies } = require("../data");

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

test("data after as_of is ignored; as_of before the snapshot refused", () => {
  const x = raw();
  x.daily.push({ system_id: "S1", day: day(60), m: "pcv.run", dim: "", n: 99 });
  const m = M.build_model(x, { as_of: day(40) });
  assert.strictEqual(m.reporting[0].last_day, day(39));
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

test("the 011 view bodies are found for the dev inline form", () => {
  const b = view_bodies();
  assert.deepStrictEqual(Object.keys(b), ["daily", "codes", "capabilities", "coverage", "inventory"]);
  for (const s of Object.values(b)) {
    assert.doesNotMatch(s, /\bevent_hash\b|\bsource_id\b|\bsource_capture_datetime\b|\blog\.|\bpublic\./);
    assert.match(s, /insight\.philips_cv_/);
  }
});

test("the prod fixture builds, deterministically, with the Q67 systems", () => {
  const FX = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, "fixtures", "philips_cv_fixture.json.gz"))).toString("utf8"));
  const a = M.build_model(FX, { as_of: FX.as_of });
  const rev = Object.fromEntries(Object.entries(FX).map(([k, v]) => [k, Array.isArray(v) ? v.slice().reverse() : v]));
  assert.deepStrictEqual(M.build_model(rev, { as_of: FX.as_of }), a);
  for (const k of ["busiest", "biplane", "nodata"]) assert.ok(a.views[FX.roles[k]], k);
  assert.deepStrictEqual(P.check(FX), []);
});
