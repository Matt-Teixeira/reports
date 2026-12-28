// HTML for the Philips CV Insights viewer (hhm_rpp_philips
// PLAN-PHILIPS-CV-INSIGHTS.md §11.2 items 2, 4-8): one self-contained file,
// "Philips CV Insights — Internal".
//
// The GE viewers' app pattern through the shared insights/page.js (no change
// to it): a dashboard and one view per system, all inert <template>s; each
// system's data is an inert JSON block, parsed only when the system is
// opened. The hash picks the view.
//
// Everything here is a pure function of the model (philips_cv/model.js): no
// clock, no randomness.
//   - Server side (this file): the dashboard (tiles, fleet table, the
//     polled-without-data list, the two footer lists, method) and each
//     system's header (tiles, inventory changes) and findings cards
//     (CV-6b, Q86: device days, the "same day at this site" mark).
//   - Client side (philips_cv.client.js + insights/client_core.js): the
//     period-dependent panels from the system's JSON, the findings bands
//     among them.

const fs = require("fs");
const path = require("path");
const { esc, json_script, n0, n2, dlong, utc, SEV, open_cell, tile, findings_section, appnav, periodbar, assemble_client, page_html } = require("../insights/page");

const CLIENT_JS = assemble_client(fs.readFileSync(path.join(__dirname, "philips_cv.client.js"), "utf8"));

const TITLE = "Philips CV Insights — Internal";
const PRODUCT = "Philips CV Insights";
const page_name = (as_of) => `Avante-Philips-CV-Insights-Internal-${as_of}.html`;

// The clock statement (§11.2 item 7, GE CV §13.2 item 8 K1's wording).
const K1 = "Times and days are the device's own clock. There is no clock correction.";
const dev_ts = (t) => (t ? `${String(t).replace("T", " ").slice(0, 16)} (device clock)` : "—");
const clock_cell = (r) => (r.clock_ahead_min ? `<span class="warn">ahead ≥ ${n0(r.clock_ahead_min)} min</span><small>vs this report's snapshot (UTC)</small>` : `<span class="to">no offset visible</span>`);
const nul = (x, f = n0) => (x === null || x === undefined ? `<span class="to">not logged</span>` : f(x));
const rate = (x) => (x === null ? `<span class="to">not logged</span>` : `${n2(x.per_day)}<small>${n0(x.n)} in ${x.covered_days} covered d</small>`);
const COV = { full: "full", partial: "partial", no_data: "no data" };
const pct = (x) => (x === null || x === undefined ? "—" : `${Number(x).toFixed(2)}%`);
const where_of = (r) => [r.customer_name, [r.city, r.state].filter(Boolean).join(", ")].filter(Boolean).join(" · ");

// ---------------------------------------------------------------- dashboard

const COLS = 13;
function fleet_row(r) {
  const q = [r.system_id, r.cus_sys_id, r.model, r.site_name, r.customer_name, r.city, r.state].filter(Boolean).join(" ").toLowerCase();
  return `          <tr data-sys="${esc(r.system_id)}" data-q="${esc(q)}">
            <td><a href="#${esc(r.system_id)}">${esc(r.system_id)}</a>${r.cus_sys_id ? `<small>${esc(r.cus_sys_id)}</small>` : ""}</td>
            <td>${esc(r.model || "—")}</td>
            <td>${esc(r.site_name || "—")}<small>${esc(where_of(r))}</small></td>
            <td class="nw">${dlong(r.last_day)}<small>coverage ${esc(COV[r.last_cov] || r.last_cov)} · newest ${esc(dev_ts(r.last_at))}</small></td>
            <td>${open_cell(r.open)}</td>
            <td class="num">${rate(r.runs)}</td>
            <td class="num">${rate(r.errors)}</td>
            <td class="num">${nul(r.xray)}</td>
            <td class="num">${nul(r.generator)}</td>
            <td class="num">${nul(r.remote_down)}</td>
            <td class="num">${pct(r.accuracy.pct)}</td>
            <td>${clock_cell(r)}</td>
            <td class="num">${n0(r.accuracy.total)}</td>
          </tr>`;
}

const list_table = (rows, extra = null) => `<div class="tablewrap"><table>
        <thead><tr><th scope="col">System</th><th scope="col">Model</th><th scope="col">Site</th><th scope="col">Customer</th>${extra ? `<th scope="col">${esc(extra[0])}</th>` : ""}</tr></thead>
        <tbody>
${rows.map((s) => `          <tr><td>${esc(s.system_id)}</td><td>${esc(s.model || "—")}</td><td>${esc(s.site_name || "—")}</td><td>${esc(s.customer_name || "—")}</td>${extra ? `<td>${extra[1](s)}</td>` : ""}</tr>`).join("\n")}
        </tbody>
      </table></div>`;

function dashboard(model) {
  const all = [...model.reporting, ...model.not_reporting];
  const open = { high: 0, medium: 0, low: 0, info: 0 };
  for (const r of all) for (const sv of SEV) open[sv] += r.open[sv];
  const open_total = open.high + open.medium + open.low + open.info;
  const head = `<thead><tr><th scope="col">System</th><th scope="col">Model</th><th scope="col">Site / customer</th><th scope="col">Last data</th><th scope="col">Open findings</th>
          <th scope="col" class="num">Runs / covered day (30 d)</th><th scope="col" class="num">Errors / covered day (30 d)</th><th scope="col" class="num">X-ray not possible (30 d)</th>
          <th scope="col" class="num">Generator faults (30 d)</th><th scope="col" class="num">Remote link down (30 d)</th><th scope="col" class="num">Not exact (all)</th><th scope="col">Clock</th><th scope="col" class="num">Counted seconds</th></tr></thead>`;
  const nd = model.polled_no_data, np = model.not_polled, nc = model.not_configured;
  return `<template id="view-dashboard">
  <header class="title">
    <h1>${esc(TITLE)}</h1>
    <div class="sub">As of ${dlong(model.as_of)} (device days) · ${all.length} Philips CV systems with data · ${model.configured} configured for EventLog collection, ${model.polled} polled</div>
  </header>
  <div class="tiles" aria-label="Fleet summary">
${[
  tile("Reporting", n0(model.reporting.length), "data in the last 7 device days"),
  tile("Not reporting", n0(model.not_reporting.length), "data, but none in the last 7 device days", model.not_reporting.length ? "warn" : ""),
  tile("Polled, no data", n0(nd.length), "no export has reached the database", nd.length ? "warn" : ""),
  tile("Open findings", n0(open_total), `${open.high} high · ${open.medium} medium · ${open.low} low · ${open.info} info`, open.high ? "bad" : ""),
  tile("Configured, not polled", n0(np.length), "EventLog configured, polling off"),
  tile("Not configured", n0(nc.length), "Philips CV/IR systems in inventory")
].join("\n")}
  </div>
  <section>
    <div class="panel tablewrap">
      <div class="dtools">
        <label class="ctl-label" for="dfilter">Find a system</label>
        <input id="dfilter" type="search" placeholder="System, model, site or customer" autocomplete="off">
        <span id="dshown" aria-live="polite"></span>
      </div>
      <table id="systems">
        ${head}
        <tbody>
          <tr class="grp"><th colspan="${COLS}" scope="colgroup">Reporting <small>${model.reporting.length} systems · most attention first: highest open severity (not info), then open findings, then errors per covered day</small></th></tr>
${model.reporting.map(fleet_row).join("\n")}
        </tbody>
${model.not_reporting.length ? `        <tbody>
          <tr class="grp"><th colspan="${COLS}" scope="colgroup">Not reporting <small>${model.not_reporting.length} systems · no data in the last 7 device days; columns and findings are as of each system's last data</small></th></tr>
${model.not_reporting.map(fleet_row).join("\n")}
        </tbody>` : ""}
      </table>
    </div>
  </section>
  <section>
    <div class="panel nodatalist">
      <h2>Polled, no data <small>${n0(nd.length)} systems</small></h2>
      <p class="src">Polled for <code>EventLog.txe</code>, but no export has reached the database since the data starts (2026-05-01). This is a collection gap upstream of the insight pipeline; each system joins the page when its exports arrive.</p>
      ${list_table(nd)}
    </div>
  </section>
  <section>
    <details class="panel inv" id="notpolled">
      <summary>${n0(np.length)} Philips CV/IR systems are configured for EventLog collection but not polled</summary>
      ${list_table(np, ["Data on this page", (s) => (s.has_data ? "yes (older data)" : "no")])}
    </details>
  </section>
  <section>
    <details class="panel inv" id="notconfigured">
      <summary>${n0(nc.length)} Philips CV/IR systems in inventory are not configured for EventLog collection</summary>
      ${list_table(nc)}
    </details>
  </section>
  <div class="method">
    <h2>How the columns are computed</h2>
    <p>${esc(K1)} Device times are shown as stored. This report's snapshot was taken at ${esc(utc(model.snapshot_at))}. Where a system's newest record is dated after that moment read as UTC, its clock is at least that far ahead (a record cannot be written in the future), and the Clock column says so. Philips systems log local time, so an offset is visible only when the clock is well ahead; "no offset visible" does not mean the clock is right.</p>
    <p>The source is the Philips EventLog, exported daily. Most rows are Information, so a quiet day still has thousands of rows: a day without data means no export covers it, not a quiet day. Coverage per device day is the union of the exports' time spans: full (every second, and the device has logged past the day), partial, or no data. A covered day is full or partial. Each system's columns, charts and findings end on its last data day D: the newest device day with rows or covered by an export, also when a device clock runs ahead of this report (the findings rules use the same days). Runs and errors per covered day: X-ray runs and error-log entries over the 30 device days ending on D, divided by the covered days in that window. X-ray not possible, generator faults and remote link down (link not connected, or the remote service agent crashed): entries over the same window; "not logged" means the system has never logged that event. Not exact: the share of counted seconds, over all history, that overlapping exports did not give exactly once (resolved, added, split or edge; split and edge counts are lower bounds; counts are not adjusted).</p>
    <p>Internal: for Avante staff. Code labels are the reviewed Philips wording, or "&lt;group&gt; code &lt;n&gt;" where no label is reviewed. Tubes, generators and X-ray units are numbered per system by when they were first seen; serial numbers are never shown. Findings are the stored results of the Philips CV rules (internal only), as of each system's last data; a system that stopped sending keeps its findings as they were, with the day its data runs through. "Same day at this site" marks the same finding opened on the same device day on another system at the same site, which points to a site cause (mains power, the network) rather than the system. The columns, daily series, code tables, coverage and inventory on this page, and the findings it shows, were checked against independent SQL (philips_cv/verify.js). The stored rule evidence inside finding cards is shown as the rule recorded it, not recomputed.</p>
  </div>
</template>`;
}

// ------------------------------------------------------------- system view

// What "observed" means for each rule (hhm_rpp_philips insight/philips_cv/findings/rules.js, §12.2).
const OBSERVED = {
  pcv_error_storm: "Residual errors, last storm day (spike) or days (persistent)",
  pcv_warning_storm: "Residual warnings, last storm day",
  pcv_xray_not_possible: "X-ray not possible, last jump day",
  pcv_tube_generator_fault: "Tube / generator faults, 7 d",
  pcv_mains_power_fault: "Mains power faults, 7 d",
  pcv_ippc_disk_failures: "Days with a disk failure, 7 d",
  pcv_archive_failures: "Archive failures, 7 d",
  pcv_tube_changed: "Observed"
};
// Readable evidence: every object with a code gets the code's label next
// to it (the raw JSON stays the stored evidence).
function with_labels(codes) {
  const add = (x) => {
    if (Array.isArray(x)) return x.map(add);
    if (x && typeof x === "object") {
      const o = {};
      for (const [k, v] of Object.entries(x)) o[k] = add(v);
      if ("code" in x && (typeof x.code === "string" || typeof x.code === "number")) {
        const c = codes[String(x.code)];
        o.label = c ? (c.label === null ? "no label" : c.label) : "—";
      }
      return o;
    }
    return x;
  };
  return add;
}
// The site mark under a card's facts: links to the other systems on this
// page, plain ids otherwise.
const site_mark = (on_page) => (f) => (f.same_site && f.same_site.length
  ? `<p class="fsite"><b>Same day at this site:</b> ${f.same_site.map((s) => (on_page.has(s) ? `<a href="#${esc(s)}">${esc(s)}</a>` : esc(s))).join(", ")} opened this finding on ${dlong(f.opened_day)} too. A site cause is likely.</p>`
  : "");

function system_view(v, i, order, model) {
  const h = v.header, a = h.accuracy;
  const stale = h.group === "not_reporting";
  const inv = v.inv;
  const cur = (xs) => xs.filter((x) => x.current).map((x) => x.value);
  const open_n = h.open.total, attention_n = h.open.attention; // the tile counts every open finding; attention sets the colour (review CV6B P3-4)
  const card_opts = { observed_label: (f) => OBSERVED[f.finding_key] || "Observed", display: with_labels(model.codes), device_days: true, after_facts: site_mark(model.on_page) };
  const tiles = [
    tile("Last data", dlong(h.last_day), `${stale ? "not reporting" : "reporting"} · coverage ${esc(COV[h.last_cov] || h.last_cov)} · newest ${esc(dev_ts(h.last_at))}`, stale ? "warn" : ""),
    tile("Runs / covered day", h.runs ? n2(h.runs.per_day) : "—", h.runs ? `${n0(h.runs.n)} runs in ${h.runs.covered_days} covered days (30 d)` : "not logged by this system"),
    tile("Errors / covered day", h.errors ? n2(h.errors.per_day) : "—", h.errors ? `${n0(h.errors.n)} entries in ${h.errors.covered_days} covered days (30 d)` : "not logged by this system"),
    tile("Not exact", pct(a.pct), `${n0(a.not_exact)} of ${n0(a.total)} counted seconds (all history); split / edge ${n0(a.split + a.edge)} are lower bounds`, a.pct >= 1 ? "warn" : ""),
    tile("Software", esc(cur(inv.sw).join(", ") || "—"), inv.sw.length > 1 ? `${inv.sw.length} versions seen` : "one version seen"),
    tile("Open findings", n0(open_n), `${h.open.high} high · ${h.open.medium} medium · ${h.open.low} low · ${h.open.info} info`, h.open.high ? "bad" : attention_n ? "warn" : ""),
    tile("Part changes", n0(inv.changes.length), inv.changes.length ? inv.changes.map((c) => `${esc(c.value)} first seen ${dlong(c.day)}`).join(" · ") : "no tube or generator change seen", inv.changes.length ? "warn" : ""),
    tile("Clock", h.clock_ahead_min ? `≥ ${n0(h.clock_ahead_min)} min ahead` : "—",
      h.clock_ahead_min ? `the newest record is dated ${n0(h.clock_ahead_min)} min after this report's snapshot (${esc(utc(model.snapshot_at))}). ${esc(K1)}` : `no offset visible in the data (not proof the clock is right). ${esc(K1)}`, h.clock_ahead_min ? "warn" : "")
  ];
  const where = [h.site_name, h.customer_name, [h.city, h.state].filter(Boolean).join(", ")].filter(Boolean).join(" · ");
  return `<template id="view-${esc(v.system_id)}">
${appnav(i, order)}
  <header class="title">
    <h1>${esc(v.system_id)}${h.model ? ` · ${esc(h.model)}` : ""}</h1>
    <div class="sub">${esc(where)}${h.cus_sys_id ? ` · ${esc(h.cus_sys_id)}` : ""} · data ${dlong(v.d0)} – ${dlong(h.last_day)} (device days)</div>
  </header>
${stale ? `  <section><div class="panel notice"><p style="margin:0">No data since ${dlong(h.last_day)}. The tiles, findings and panels are as of that day.</p></div></section>\n` : ""}  <div class="tiles four" aria-label="System summary">
${tiles.join("\n")}
  </div>
${findings_section(v.findings, v.system_id, stale ? h.last_day : null, card_opts).replace("<h2>Findings", `<h2>Findings <small>evaluated from ${dlong(v.d0)} (first data day) through ${dlong(h.last_day)}</small>`)}
${periodbar(model)}
  <div class="panels" data-panels="${esc(v.panels.join(" "))}"></div>
</template>
<script type="application/json" id="data-${esc(v.system_id)}">${json_script(strip(v))}</script>`;
}

// The JSON block carries what the client draws; the header and findings are
// already HTML (the bands carry the findings' days for the timeline).
function strip(v) {
  const { header, findings, ...rest } = v;
  return { ...rest, last_day: header.last_day, group: header.group };
}

const PCV_CSS = `.nodatalist{padding:16px 18px;margin-top:16px}
.nodatalist h2 small{font-weight:400;color:var(--muted);letter-spacing:0;text-transform:none;font-size:13px;margin-left:8px}
.nodatalist .src,.panelbox .note{color:var(--muted);font-size:13px;max-width:110ch;margin:4px 0 8px}
.nodatalist table{min-width:560px}
.inv{margin-top:16px}
.scalebar{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;margin-top:12px}
.scalebar .ctl-label{margin:0}
svg .peak{fill:var(--ink)}
table.codes{min-width:720px}
table.codes td.lbl{min-width:260px;max-width:520px;white-space:normal;overflow-wrap:anywhere}
table.codes td small{display:block;color:var(--muted);font-size:11.5px}
table.codes tr.dim td{color:var(--muted)}
table.small{min-width:420px}
details.allcodes{margin-top:10px}
details.allcodes > summary{cursor:pointer;font-weight:700;color:var(--blue);font-size:13.5px}
#systems td:nth-child(12){min-width:130px}
.fcard .fsite{background:var(--fill);border-radius:6px;padding:6px 10px;font-size:13.5px}
svg .bandr.high{fill:var(--high)} svg .bandr.medium{fill:var(--med)} svg .bandr.low{fill:var(--blue)} svg .bandr.info{fill:var(--muted)}
svg .bandr.resolved{opacity:.55}
svg text.bandt{font-size:10.5px;fill:var(--ink)}
svg text.bandt.in{paint-order:stroke;stroke:var(--panel);stroke-width:3px;stroke-linejoin:round}`;

// model: philips_cv/model.js build_model's output. Returns { html, name }.
function build_philips_cv_page(model) {
  const order = [...model.reporting, ...model.not_reporting].map((r) => r.system_id);
  const on_page = new Set(order);
  const views = order.map((sid, i) => system_view(model.views[sid], i, order, { ...model, on_page }));
  const index = {
    title: TITLE, default_period: model.default_period, periods: model.periods,
    systems: order.map((sid) => ({ id: sid, title: `${sid} · ${TITLE}` })),
    codes: model.codes
  };
  const html = page_html({
    title: TITLE, product: PRODUCT, as_of: model.as_of,
    footer_text: `Philips CV Insights · Internal · as of ${esc(model.as_of)} · Prepared by Remote Solutions`,
    extra_css: PCV_CSS,
    body: `${dashboard(model)}\n${views.join("\n")}`, index, client: CLIENT_JS
  });
  return { html, name: page_name(model.as_of) };
}

module.exports = { build_philips_cv_page, page_name, TITLE };
