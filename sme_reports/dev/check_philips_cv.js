// Checks for the Philips CV Insights viewer (hhm_rpp_philips
// PLAN-PHILIPS-CV-INSIGHTS.md §11.5). DB-free: the page is built from the
// masked prod fixture (sme_reports/philips_cv/test/fixtures, built read-only
// by philips_cv/tools/build_fixture.js).
//
//   node sme_reports/dev/check_philips_cv.js
//
// Asserts:
//   - the shared imports load (insights/page and its client core, the CT
//     model and as-of helpers);
//   - "Internal" in the title, the header and the file name;
//   - the build is deterministic: byte-identical for the same input, and for
//     the same input with every dataset in reverse order;
//   - text from the database is escaped: site / customer names, code labels
//     and procedure names carrying markup stay text, in server-drawn and
//     client-drawn HTML;
//   - the as-of day: a real calendar day, and only the snapshot's UTC day;
//   - the §11.3 token scan of the built file: no IPv4 address, email, path,
//     dotted host name, system id other than the masked ones, hex hash /
//     serial, AE-title key, and no unit / serial hash in any dim;
//   - exact half-up rounding of the client's rates and shares (q2);
//   - in headless Chromium: zero page errors; the dashboard and every system
//     view, in every period and with either peak scale, have no sideways
//     scroll at 390 px; a panel is shown exactly when the system logs one of
//     its metrics (also with capabilities removed); the peak scale toggle
//     cuts and restores the peaks; the dashboard filter, row click, next /
//     previous, back, the period carried across systems, the footer lists,
//     and a chart tooltip work;
//   - findings (CV-6b): the open-findings column and tiles; one card per
//     stored finding, in the model's order; cards in device days (no UTC
//     instant); the "same day at this site" mark links the site pair; the
//     findings bands are drawn, with a tooltip; finding labels and
//     descriptions with markup stay text.

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");

const M = require("../philips_cv/model");
const { build_philips_cv_page, page_name, TITLE } = require("../philips_cv/render");
const { resolve_as_of } = require("../ct/cli");
const { args: cli_args } = require("../philips_cv/cli");
const P = require("../philips_cv/privacy");

const FX = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, "..", "philips_cv", "test", "fixtures", "philips_cv_fixture.json.gz"))).toString("utf8"));
const AS_OF = FX.as_of;
const build = (raw) => build_philips_cv_page(M.build_model(raw, { as_of: AS_OF }));

// --- shared imports, names, Internal -------------------------------------------
for (const m of ["../insights/page", "../ct/model", "../render/fleet_page", "../incident/timeline", "../incident/system_page", "../render/assets/logo_small"]) require(m);
const base = build(FX);
assert.strictEqual(base.name, `Avante-Philips-CV-Insights-Internal-${AS_OF}.html`);
assert.strictEqual(page_name("2026-01-02"), "Avante-Philips-CV-Insights-Internal-2026-01-02.html");
assert.ok(base.html.includes(`<title>${TITLE}</title>`) && TITLE.includes("Internal"), "title says Internal");
assert.ok(base.html.includes('Philips CV Insights<span class="internal-tag">Internal</span>'), "header says Internal");
assert.ok(!/\/\/@@[a-z-]+@@/.test(base.html), "no client marker left");
assert.deepStrictEqual(P.check(FX), [], "the fixture passes the privacy guard");

// --- deterministic ------------------------------------------------------------
assert.strictEqual(build(FX).html, base.html, "same input, same bytes");
const reversed = Object.fromEntries(Object.entries(FX).map(([k, v]) => [k, Array.isArray(v) ? v.slice().reverse() : v]));
assert.strictEqual(build(reversed).html, base.html, "input order does not matter");

// --- escaping -------------------------------------------------------------------
const evil = '<img src=x onerror="window.__pwned=1">';
const tainted = build({
  ...FX,
  identity: FX.identity.map((r) => ({ ...r, site_name: evil, customer_name: "A & B <C>" })),
  not_configured: FX.not_configured.map((r) => ({ ...r, site_name: evil }))
});
assert.ok(!tainted.html.includes(evil), "identity text with markup is escaped");
assert.ok(tainted.html.includes("A &amp; B &lt;C&gt;"), "customer name escaped");
const label_tainted = build({
  ...FX,
  codes: FX.codes.map((c) => ({ ...c, label: c.label === null ? null : `${evil}${c.label}` })),
  daily: FX.daily.map((r) => (r.m === "pcv.procedure" || r.m === "pcv.collision" ? { ...r, dim: `${evil}${r.dim}` } : r)),
  findings: FX.findings.map((f) => ({ ...f, label: `${evil}${f.label}`, description: `${evil}${f.description}` }))
});
assert.ok(!label_tainted.html.includes(evil), "code labels and dims are inert in the JSON blocks");

// --- the as-of day ----------------------------------------------------------------
assert.strictEqual(resolve_as_of(null, "2026-12-11"), "2026-12-11");
for (const bad of ["2026-12-10", "2026-12-12", "2026-02-31"]) assert.throws(() => resolve_as_of(bad, "2026-12-11"), undefined, `--as-of ${bad} refused`);
assert.throws(() => cli_args(["--as-of", "2026-02-31"]), /bad --as-of/);
assert.throws(() => cli_args(["--bogus"]), /unknown argument/);
assert.throws(() => M.build_model(FX, { as_of: "2026-02-31" }), /bad as_of/);
assert.throws(() => M.build_model(FX, { as_of: "2026-12-10" }), /before the snapshot day/);

// --- §11.3 token scan of the built file -------------------------------------------
{
  // known text taken out first: the logo, the page's CSS and client code, the reviewed labels (checked by the
  // privacy guard with their component prefix), and software versions
  // the scan covers the data (HTML and JSON blocks), not our own CSS and client code
  let text = base.html.replace(/data:image\/png;base64,[A-Za-z0-9+/=]+/g, "").replace(/<style>[\s\S]*?<\/style>/g, "").replace(/<script>[\s\S]*?<\/script>/g, "");
  const index = JSON.parse(base.html.match(/<script type="application\/json" id="app-index">([\s\S]*?)<\/script>/)[1].replace(/\\u003c/gi, "<"));
  for (const k of Object.values(index.codes)) if (k.label) text = text.split(JSON.stringify(k.label).slice(1, -1)).join("");
  for (const r of FX.inventory_v) if (r.field === "sw_version") text = text.split(String(r.value)).join("");
  const masked = new Set([...FX.configured, ...FX.not_configured.map((r) => r.system_id), ...FX.summary.map((r) => r.system_id)]);
  for (const [what, re] of P.SUSPECT) {
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
    const hits = [...text.matchAll(g)].map((m) => m[0]).filter((h) => !(what === "a system id" && masked.has(h.toUpperCase())));
    assert.deepStrictEqual(hits.slice(0, 5), [], `no ${what} in the file`);
  }
  assert.ok(!/ae[-_ ]?title|calling_ae|called_ae|\baet\b/i.test(text), "no AE-title field");
  assert.ok(!/"[0-9a-f]{10}\//.test(base.html), "no unit hash in a tube-counter dim");
  for (const k of ["memo", "event_hash", "source_id", "source_capture_datetime", "tube_serial\":\"", "Patient"]) assert.ok(!base.html.includes(k), `no ${k} in the file`);
  assert.ok(Object.keys(index.codes).length > 50, "code labels carried");
}

// --- the model's groups --------------------------------------------------------------
const model = M.build_model(FX, { as_of: AS_OF });
const order = [...model.reporting, ...model.not_reporting].map((r) => r.system_id);
const R = FX.roles;
assert.ok(order.includes(R.busiest) && order.includes(R.biplane) && order.includes(R.nodata), "the Q67 systems are on the page");
assert.strictEqual(model.views[R.biplane].inv.tubes.filter((t) => t.current).length, 2, "the biplane has two current tubes");
assert.ok(model.views[R.biplane].inv.tubes.every((t) => /^tube \d+$/.test(t.value)), "tubes are ordinals");
if (R.stale) assert.ok(model.not_reporting.some((r) => r.system_id === R.stale), "a not-reporting system");
// findings
assert.ok(FX.findings.length > 0, "the fixture carries findings");
assert.ok(base.html.includes('<th scope="col">Open findings</th>'), "the open-findings column");
for (const sid of order) {
  const v = model.views[sid];
  const tpl = base.html.slice(base.html.indexOf(`<template id="view-${sid}">`), base.html.indexOf("</template>", base.html.indexOf(`<template id="view-${sid}">`)));
  assert.strictEqual((tpl.match(/<article class="fcard/g) || []).length, v.findings.length, `${sid}: one card per finding`);
  assert.strictEqual(v.findings.length, FX.findings.filter((f) => f.system_id === sid).length, `${sid}: every stored finding shown`);
  assert.ok(!/ \d{2}:\d{2} UTC/.test(tpl.slice(tpl.indexOf('<section class="findings">'))), `${sid}: cards in device days, no UTC instant`);
}
if (R.site_a) {
  const tpl = base.html.slice(base.html.indexOf(`<template id="view-${R.site_a}">`));
  assert.ok(tpl.slice(0, tpl.indexOf("</template>")).includes(`Same day at this site:</b> <a href="#${R.site_b}">${R.site_b}</a>`), "the site pair is marked and linked");
}
// a system without the errors panel but with a finding (review CV6B P3-3): one early, resolved tube change
const nosid = order.find((sid) => model.views[sid].bands.length);
const nd0 = model.views[nosid].d0, ndOpen = M.dstr(M.dnum(nd0) + 1), ndRes = M.dstr(M.dnum(nd0) + 4);
const noerr_raw = {
  ...FX,
  capabilities: FX.capabilities.filter((c) => !(c.system_id === nosid && (c.metric_key === "pcv.error" || c.metric_key === "pcv.warning"))),
  findings: [...FX.findings.filter((f) => f.system_id !== nosid), {
    system_id: nosid, source: "philips_cv", finding_key: "pcv_tube_changed", label: "Philips CV tube or generator changed", category: "tube", description: "d", customer_visible: false,
    status: "resolved", severity: "info", opened_at: `${ndOpen}T00:00:00Z`, resolved_at: `${ndRes}T00:00:00Z`, data_through: ndRes, window_start: `${ndOpen}T00:00:00Z`, window_end: `${ndRes}T00:00:00Z`,
    window_from: ndOpen, window_to: M.dstr(M.dnum(ndRes) - 1), observed: null, baseline: null,
    evidence: { opened_day: ndOpen, resolved_day: ndRes, field: "generator_serial", ordinal: 2, first_seen_day: ndOpen, first_serial_day: nd0 }
  }]
};
const noerr_model = M.build_model(noerr_raw, { as_of: AS_OF });
assert.ok(noerr_model.views[nosid].panels.includes("findings") && !noerr_model.views[nosid].panels.includes("errors"), "the findings panel replaces the errors panel");
const noerr = build_philips_cv_page(noerr_model);
const PANEL_TITLES = Object.fromEntries(M.PANELS.map((p) => [p.key, p.label]));
// capabilities removed: the busiest system without its use and mechanics metrics
const drop = ["pcv.run", "pcv.exposure_run", "pcv.fluoro_start", "pcv.procedure", "pcv.collision"];
const no_use = build({ ...FX, capabilities: FX.capabilities.filter((c) => !(c.system_id === R.busiest && drop.includes(c.metric_key))) });
const no_use_panels = M.build_model({ ...FX, capabilities: FX.capabilities.filter((c) => !(c.system_id === R.busiest && drop.includes(c.metric_key))) }, { as_of: AS_OF }).views[R.busiest].panels;
assert.ok(!no_use_panels.includes("use") && !no_use_panels.includes("mechanics") && model.views[R.busiest].panels.includes("use"), "use and mechanics hidden without their capability");

// --- exact rounding in the client --------------------------------------------------
const CLIENT_SRC = fs.readFileSync(path.join(__dirname, "..", "philips_cv", "philips_cv.client.js"), "utf8");
const q2_src = CLIENT_SRC.match(/const q2 = \(n, d, scale = 1\) => \{[\s\S]*?\n\};/);
assert.ok(q2_src, "q2 found in philips_cv.client.js");
const q2 = new Function(`${q2_src[0]}; return q2;`)();
for (const [n, d, sc, want] of [[323, 40, 1, "8.08"], [1, 8, 1, "0.13"], [2, 3, 100, "66.67"], [0, 5, 1, "0.00"], [5, 0, 1, "—"], [17, 200, 100, "8.50"]]) {
  assert.strictEqual(q2(n, d, sc), want, `q2(${n}, ${d}, ${sc})`);
}

// --- Chromium -----------------------------------------------------------------------
const fits_phone = async (page, what) => {
  const vp = page.viewport();
  await page.setViewport({ width: 390, height: 844 });
  assert.strictEqual(await page.evaluate(() => document.documentElement.scrollWidth), 390, `${what}: sideways scroll at phone width`);
  await page.setViewport(vp);
};
const panel_titles = (page) => page.$$eval(".panels > section > h2", (h) => h.map((x) => x.firstChild.textContent.trim()));

(async () => {
  const puppeteer = require("puppeteer");
  const browser = await puppeteer.launch({ headless: "new", executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined, args: ["--no-sandbox", "--disable-setuid-sandbox"] });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-pcv-"));
  let views = 0;
  try {
    const file = path.join(dir, base.name);
    fs.writeFileSync(file, base.html);
    const page = await browser.newPage();
    await page.setViewport({ width: 1360, height: 900 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    const at = (hash) => page.waitForFunction((h) => location.hash === h, {}, hash);

    // dashboard
    await page.goto(`file://${file}`, { waitUntil: "load" });
    assert.strictEqual(await page.title(), TITLE);
    assert.ok((await page.$eval(".brandbar", (e) => e.textContent)).includes("Internal"), "header shows Internal");
    assert.ok((await page.$eval("h1", (e) => e.textContent)).includes("Internal"), "h1 shows Internal");
    await fits_phone(page, "dashboard");
    assert.deepStrictEqual(await page.$$eval("#systems tbody tr[data-sys]", (r) => r.map((x) => x.dataset.sys)), order, "fleet rows in model order");
    assert.strictEqual(await page.$$eval(".nodatalist tbody tr", (r) => r.length), model.polled_no_data.length, "polled without data listed");
    assert.strictEqual(await page.$$eval("#notpolled tbody tr", (r) => r.length), model.not_polled.length, "configured, not polled");
    assert.strictEqual(await page.$$eval("#notconfigured tbody tr", (r) => r.length), model.not_configured.length, "not configured");
    await page.evaluate(() => { for (const d of document.querySelectorAll("details")) d.open = true; });
    await fits_phone(page, "dashboard, lists open");
    await page.type("#dfilter", order[0].toLowerCase());
    assert.strictEqual(await page.$$eval("#systems tbody tr[data-sys]:not([hidden])", (r) => r.length), 1, "filter");
    await page.$eval("#dfilter", (e) => { e.value = ""; e.dispatchEvent(new Event("input")); });

    // every system view, every period, both scales
    await page.click(`#systems tr[data-sys="${order[0]}"] td:nth-child(3)`);
    await at(`#${order[0]}`);
    for (let i = 0; i < order.length; i++) {
      const sid = order[i];
      if (i) {
        await page.evaluate((s) => { location.hash = s; }, sid);
        await at(`#${sid}`);
      }
      assert.strictEqual(await page.title(), `${sid} · ${TITLE}`);
      const want = M.PANELS.filter((p) => model.views[sid].panels.includes(p.key)).map((p) => PANEL_TITLES[p.key]);
      for (const p of model.periods) {
        await page.click(`.periodbar .seg button[data-period="${p.key}"]`);
        assert.strictEqual(await page.$eval(`.periodbar .seg button[data-period="${p.key}"]`, (b) => b.getAttribute("aria-pressed")), "true");
        assert.deepStrictEqual(await panel_titles(page), want, `${sid} ${p.key}: panels shown = panels logged`);
        await page.evaluate(() => { for (const d of document.querySelectorAll(".panels details")) d.open = true; });
        for (const scale of ["full", "clip"]) {
          if (!(await page.$(`button[data-scale="${scale}"]`))) continue;
          await page.click(`button[data-scale="${scale}"]`);
          assert.strictEqual(await page.$eval(`button[data-scale="${scale}"]`, (b) => b.getAttribute("aria-pressed")), "true", `${sid} ${p.key} scale ${scale}`);
          assert.strictEqual(await page.$eval('.periodbar .seg button[aria-pressed="true"]', (b) => b.dataset.period), p.key, "the scale keeps the period");
          await page.evaluate(() => { for (const d of document.querySelectorAll(".panels details")) d.open = true; });
          await fits_phone(page, `${sid} ${p.key} ${scale}`);
        }
        views++;
      }
      assert.ok((await page.$$("svg[data-chart]")).length >= 1, `${sid}: the coverage strip is drawn`);
    }

    // the peak scale: some system and period has a day above the cut
    let clipped = false;
    for (const sid of order) {
      await page.evaluate((s) => { location.hash = s; }, sid);
      await at(`#${sid}`);
      for (const p of model.periods) {
        await page.click(`.periodbar .seg button[data-period="${p.key}"]`);
        if (!(await page.$('button[data-scale="clip"]'))) continue;
        await page.click('button[data-scale="clip"]');
        if ((await page.$$("svg path.peak")).length) {
          clipped = true;
          await page.click('button[data-scale="full"]');
          assert.strictEqual((await page.$$("svg path.peak")).length, 0, "full scale: no cut");
          await page.click('button[data-scale="clip"]');
          break;
        }
      }
      if (clipped) break;
    }
    assert.ok(clipped, "clipped peaks are marked somewhere");

    // period carried across systems; next / previous; back; tooltip
    await page.evaluate((s) => { location.hash = s; }, order[0]);
    await at(`#${order[0]}`);
    await page.click('.periodbar .seg button[data-period="30d"]');
    await page.click(".appnav .step a");
    await at(`#${order[1]}`);
    assert.strictEqual(await page.$eval('.periodbar .seg button[aria-pressed="true"]', (b) => b.dataset.period), "30d", "period carried to the next system");
    const svg = (await page.$$(".panels svg[data-chart]"))[1];
    await svg.evaluate((e) => e.scrollIntoView({ block: "center" }));
    const box = await svg.boundingBox();
    await page.mouse.move(box.x + box.width - 20, box.y + box.height / 2);
    assert.strictEqual(await page.$eval("#tip", (t) => t.hidden), false, "chart tooltip on hover");
    // the coverage strip's tooltip
    const strip = await page.$(".panels svg[data-chart]");
    await strip.evaluate((e) => e.scrollIntoView({ block: "center" }));
    const sb = await strip.boundingBox();
    await page.mouse.move(sb.x + sb.width * 0.5, sb.y + sb.height * 0.4);
    assert.ok((await page.$eval("#tip", (t) => (t.hidden ? "" : t.textContent))).includes("coverage"), "coverage strip tooltip");
    // the findings bands (all history) on a system with findings, and their tooltip
    const fsid = order.find((sid) => model.views[sid].bands.length);
    await page.evaluate((s) => { location.hash = s; }, fsid);
    await at(`#${fsid}`);
    await page.click('.periodbar .seg button[data-period="all"]');
    const bsvg = await page.$('.panels svg[aria-label="Findings in the period"]');
    assert.ok(bsvg, "findings bands drawn");
    assert.strictEqual((await bsvg.$$("rect.bandr")).length, model.views[fsid].bands.length, "one band per finding (all history)");
    const bandRect = await bsvg.$("rect.bandr");
    await bandRect.evaluate((e) => e.scrollIntoView({ block: "center" }));
    const bb = await bandRect.boundingBox();
    await page.mouse.move(bb.x + Math.min(bb.width / 2, 3), bb.y + bb.height / 2);
    assert.ok((await page.$eval("#tip", (t) => (t.hidden ? "" : t.textContent))).includes("Philips CV"), "band tooltip names the finding");
    await page.click('.appnav a[href="#"]');
    await page.waitForSelector("#systems");
    assert.strictEqual(await page.title(), TITLE, "back on the dashboard");
    assert.deepStrictEqual(errors, [], "page errors");
    await page.close();

    // capabilities removed: their panels are not drawn
    const f2 = path.join(dir, "no-use.html");
    fs.writeFileSync(f2, no_use.html);
    const p2 = await browser.newPage();
    const e2 = [];
    p2.on("pageerror", (e) => e2.push(e.message));
    await p2.goto(`file://${f2}#${R.busiest}`, { waitUntil: "load" });
    assert.deepStrictEqual(await panel_titles(p2), M.PANELS.filter((p) => no_use_panels.includes(p.key)).map((p) => p.label), "panels hidden without their capability");
    assert.ok(!(await panel_titles(p2)).includes("Use"), "no Use panel");
    assert.deepStrictEqual(e2, []);
    await p2.close();

    // the findings panel without the errors panel: drawn in "all", empty in a period after the event
    {
      const f5 = path.join(dir, "no-errors.html");
      fs.writeFileSync(f5, noerr.html);
      const p5 = await browser.newPage();
      const e5 = [];
      p5.on("pageerror", (e) => e5.push(e.message));
      await p5.goto(`file://${f5}#${nosid}`, { waitUntil: "load" });
      await p5.waitForSelector(".panels > section");
      await p5.click('.periodbar .seg button[data-period="all"]');
      assert.ok((await panel_titles(p5)).includes("Findings timeline"), "findings panel shown");
      assert.ok(!(await panel_titles(p5)).includes("Errors and warnings"), "no errors panel");
      const t = await p5.$eval('.panels', (e) => e.textContent);
      assert.ok(t.includes("tube or generator changed"), "the band names the part as the rule does");
      assert.strictEqual((await p5.$$('.panels svg[aria-label="Findings in the period"] rect.bandr')).length, 1, "the band is drawn in all history");
      await p5.click('.periodbar .seg button[data-period="30d"]');
      assert.ok((await p5.$eval('.panels', (e) => e.textContent)).includes("No finding was open in the period."), "outside the event: no band");
      await fits_phone(p5, "findings panel");
      assert.deepStrictEqual(e5, []);
      await p5.close();
    }

    // labels and dims with markup stay text in every system view and period
    const f4 = path.join(dir, "label-tainted.html");
    fs.writeFileSync(f4, label_tainted.html);
    const p4 = await browser.newPage();
    const e4 = [];
    p4.on("pageerror", (e) => e4.push(e.message));
    await p4.goto(`file://${f4}`, { waitUntil: "load" });
    let shown_as_text = 0;
    for (const sid of order) {
      await p4.evaluate((s) => { location.hash = s; }, sid);
      await p4.waitForFunction((h) => location.hash === h, {}, `#${sid}`);
      for (const p of model.periods) {
        await p4.click(`.periodbar .seg button[data-period="${p.key}"]`);
        await p4.evaluate(() => { for (const d of document.querySelectorAll("details")) d.open = true; });
        assert.strictEqual(await p4.evaluate(() => window.__pwned === undefined && !document.querySelector("#app img")), true, `${sid} ${p.key}: markup stays text`);
        if ((await p4.$eval(".panels", (e) => e.textContent)).includes("onerror")) shown_as_text++;
      }
    }
    assert.ok(shown_as_text > 0, "the tainted labels and dims are shown as text");
    assert.deepStrictEqual(e4, []);
    await p4.close();

    // escaped identity markup never runs
    const f3 = path.join(dir, "tainted.html");
    fs.writeFileSync(f3, tainted.html);
    const p3 = await browser.newPage();
    await p3.goto(`file://${f3}`, { waitUntil: "load" });
    await p3.evaluate(() => { for (const d of document.querySelectorAll("details")) d.open = true; });
    await p3.evaluate((s) => { location.hash = s; }, order[0]);
    await p3.waitForFunction((h) => location.hash === h, {}, `#${order[0]}`);
    assert.strictEqual(await p3.evaluate(() => window.__pwned === undefined && !document.querySelector("img[onerror]")), true, "markup in site names stays text");
    await p3.close();
  } finally {
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(`check_philips_cv: all assertions passed (${order.length} systems, ${views} system views x periods x 2 scales, ${(Buffer.byteLength(base.html) / 1e6).toFixed(2)} MB)`);
})().catch((e) => {
  console.error(e.stack || e.message);
  process.exit(1);
});
