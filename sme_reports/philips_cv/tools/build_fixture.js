// Builds the Philips CV viewer test fixture from prod, read-only (ct/db.js
// sessions are default_transaction_read_only=on; philips_cv/data.js reads in
// one read-only REPEATABLE READ transaction).
//
//   node sme_reports/philips_cv/tools/build_fixture.js [--as-of YYYY-MM-DD]
//
// Writes philips_cv/test/fixtures/philips_cv_fixture.json.gz (gzip,
// deterministic). The systems (Q67): the busiest (most X-ray runs), a
// biplane (two current tubes), the one with the most no-data days, plus one
// system that is not reporting when there is one, and (CV-6b) two systems
// at one site with the same finding opened on the same day (the "same day at
// this site" mark) when there are such; all of their history and findings.
// The fleet lists (configured, polled, not configured) are kept whole so
// every dashboard group is covered.
//
// Privacy (§11.3): every system id is masked as SME00001.. (in id order);
// site ids become ordinals (in id order) and site, customer, city, state and
// cus_sys_id placeholders. The tool refuses to write when
// philips_cv/privacy.js finds a problem.
const fs = require("fs");
const zlib = require("zlib");
const path = require("path");
const { open, close } = require("../../ct/db");
const { load_philips_cv } = require("../data");
const { assert_clean } = require("../privacy");

function args(argv) {
  const a = { as_of: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--as-of") a.as_of = argv[++i];
    else throw new Error(`unknown argument ${argv[i]}`);
  }
  if (a.as_of !== null && !/^\d{4}-\d{2}-\d{2}$/.test(a.as_of)) throw new Error("bad --as-of");
  return a;
}

const by_sys = (rows, f) => { const m = new Map(); for (const r of rows) if (f(r)) m.set(r.system_id, (m.get(r.system_id) || 0) + (f(r) === true ? 1 : f(r))); return m; };
const top = (m, not = []) => [...m.entries()].filter(([s]) => !not.includes(s)).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map((x) => x[0])[0];

// The fixture's systems, from the loaded fleet.
function pick(raw) {
  const runs = by_sys(raw.daily, (r) => (r.m === "pcv.run" ? Number(r.n) : 0));
  const busiest = top(runs);
  const bi = by_sys(raw.inventory_v, (r) => r.field === "tube_serial" && r.current);
  const biplane = top(new Map([...bi].filter(([, n]) => n >= 2)), [busiest]);
  const nod = by_sys(raw.coverage, (r) => r.state === "no_data");
  const nodata = top(nod, [busiest, biplane]);
  const last = new Map();
  for (const r of raw.daily) if (!last.has(r.system_id) || r.day > last.get(r.system_id)) last.set(r.system_id, r.day);
  const cut = new Date(Date.parse(`${raw.snapshot_day}T00:00:00Z`) - 6 * 864e5).toISOString().slice(0, 10);
  const stale = [...last.entries()].filter(([s, d]) => d < cut && ![busiest, biplane, nodata].includes(s)).sort((a, b) => (a[1] < b[1] ? 1 : -1)).map((x) => x[0])[0];
  // the first same-site, same-key, same-opened-day pair (by key, day, ids)
  const site = new Map(raw.identity.map((r) => [r.system_id, r.site_id]));
  const pairs = [];
  for (const f of raw.findings) for (const g of raw.findings) {
    if (f.system_id < g.system_id && f.finding_key === g.finding_key && site.get(f.system_id) != null && site.get(f.system_id) === site.get(g.system_id)
      && (f.evidence || {}).opened_day && f.evidence.opened_day === (g.evidence || {}).opened_day) pairs.push([f.finding_key, f.evidence.opened_day, f.system_id, g.system_id]);
  }
  pairs.sort((x, y) => (x.join("|") < y.join("|") ? -1 : 1));
  const pair = pairs[0] || [];
  return { busiest, biplane, nodata, stale, site_a: pair[2], site_b: pair[3] };
}

(async () => {
  const a = args(process.argv.slice(2));
  const db = await open({ application_name: "philips_cv_fixture" });
  try {
    const raw = await load_philips_cv(db);
    const as_of = a.as_of || raw.snapshot_day;
    if (as_of < raw.snapshot_day) throw new Error(`--as-of ${as_of} is before the snapshot day ${raw.snapshot_day}`);
    assert_clean(raw, "fixture");
    const roles = pick(raw);
    const keep = new Set(Object.values(roles).filter(Boolean));
    const all_ids = [...new Set([...raw.summary.map((r) => r.system_id), ...raw.configured, ...raw.not_configured.map((r) => r.system_id)])].sort();
    const mask = new Map(all_ids.map((s, i) => [s, `SME${String(i + 1).padStart(5, "0")}`]));
    const mk = (s) => mask.get(s);
    const sys = (r) => keep.has(r.system_id);
    const ms = (r) => ({ ...r, system_id: mk(r.system_id) });
    const site_ids = [...new Set(raw.identity.map((r) => r.site_id).filter((x) => x !== null && x !== undefined))].sort((a, b) => a - b);
    const site_k = new Map(site_ids.map((x, i) => [x, i + 1]));
    const anon = (r) => ({ system_id: mk(r.system_id), site_id: site_k.get(r.site_id) ?? null, model: r.model ?? null, cus_sys_id: null,
      site_name: site_k.has(r.site_id) ? `Site ${site_k.get(r.site_id)}` : null,
      city: null, state: null, customer_name: `Customer ${String.fromCharCode(65 + (Number(mk(r.system_id).slice(3)) % 26))}` });
    const fx = {
      note: `Philips CV viewer fixture from prod (read-only), as of ${as_of}. Counts, closed-vocabulary dims, reviewed code labels, inventory ordinals, finding evidence (codes, closed words, counts, days) and days only; system and site ids masked, identity names are placeholders.`,
      roles: Object.fromEntries(Object.entries(roles).filter(([, s]) => s).map(([k, s]) => [k, mk(s)])),
      as_of, snapshot_day: raw.snapshot_day, snapshot_at: raw.snapshot_at,
      summary: raw.summary.filter(sys).map(ms), daily: raw.daily.filter(sys).map(ms), coverage: raw.coverage.filter(sys).map(ms),
      capabilities: raw.capabilities.filter(sys).map(ms), inventory_v: raw.inventory_v.filter(sys).map(ms), findings: raw.findings.filter(sys).map(ms),
      codes: raw.codes, configured: raw.configured.map(mk), polled: raw.polled.map(mk),
      identity: raw.identity.map(anon), not_configured: raw.not_configured.map((r) => { const x = anon({ ...r, site_id: null }); return { system_id: x.system_id, modality: r.modality, model: r.model, site_name: `Site of ${x.system_id}`, customer_name: x.customer_name }; })
    };
    for (const k of ["summary", "daily", "coverage", "capabilities", "inventory_v", "findings", "identity", "not_configured"]) {
      fx[k].sort((x, y) => (x.system_id < y.system_id ? -1 : x.system_id > y.system_id ? 1 : 0));
    }
    fx.configured.sort(); fx.polled.sort();
    assert_clean(fx, "fixture");
    const out = path.join(__dirname, "..", "test", "fixtures", "philips_cv_fixture.json.gz");
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, zlib.gzipSync(`${JSON.stringify(fx)}\n`, { level: 9 }));
    const n = (k) => fx[k].length;
    console.log(`wrote ${path.relative(process.cwd(), out)}: ${(fs.statSync(out).size / 1e6).toFixed(2)} MB; as of ${as_of}; roles ${JSON.stringify(fx.roles)}; daily ${n("daily")}, coverage ${n("coverage")}, findings ${n("findings")}, codes ${n("codes")}, configured ${n("configured")}, polled ${n("polled")}, identity ${n("identity")}, not configured ${n("not_configured")}`);
  } finally {
    close();
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
