// Philips CV Insights viewer: the Philips CV parts of the client
// (hhm_rpp_philips PLAN-PHILIPS-CV-INSIGHTS.md §11.2 items 5-6). Not a script
// on its own: philips_cv/render.js passes this file to insights/page.js
// assemble_client(), which puts each section below in place of the core's
// marker of the same name (insights/client_core.js lists what the core
// gives). Text before the first marker (this comment) is dropped.
//@@header@@
/* Client for the Philips CV Insights viewer (philips_cv/render.js inlines
   it). One file, many systems: the dashboard and every system view are inert
   <template>s, and the hash picks one. A system's JSON block is parsed only
   when it is opened, and its panels are drawn from it for the chosen period.
   The page only draws: every number comes from the builder, summed here over
   the period's days. Offline: no fetch, no server. Grey days in every chart:
   no export covers the day (not a quiet day). */
//@@charts@@
// Categorical slots 1-8 of the reference palette, in their fixed order.
// A dim keeps its slot in every period: the slot is its rank over all
// history. Past slot 8 a dim is folded into "other".
const SERIES = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'];
const OTHER = '#a3a29c';
// n / d x scale to 2 decimals, exact half-up from integers.
const q2 = (n, d, scale = 1) => {
  if(!d) return '—';
  const k = Math.floor((200 * scale * n + d) / (2 * d));
  return `${Math.floor(k / 100)}.${String(k % 100).padStart(2, '0')}`;
};
const GROUP_NAME = { acquisition: 'acquisition', connectivity: 'connectivity', detector: 'detector', generator: 'generator', imaging: 'imaging', mechanics: 'mechanics',
  power_io: 'power and I/O', remote_service: 'remote service', service: 'service', software: 'software', os: 'Windows (OS)', other: 'other' };
const BAND_NAME = { pcv_error_storm: 'error storm', pcv_warning_storm: 'warning storm', pcv_xray_not_possible: 'X-ray not possible', pcv_tube_generator_fault: 'tube / generator',
  pcv_mains_power_fault: 'mains power', pcv_ippc_disk_failures: 'IP-PC disk', pcv_archive_failures: 'archive', pcv_tube_changed: 'tube or generator changed' };
const human = d => d === '' ? 'all' : String(d).replace(/_/g, ' ').trim();
const covDays = (v, a, b) => count(v.data, a, b);

// Peaks: by default a timeline is cut at 1.5 x the period's 95th-percentile
// covered day; "Full scale" shows every day whole.
let fullScale = false;
app.addEventListener('click', e => {
  const b = e.target.closest('button[data-scale]');
  if(!b) return;
  fullScale = b.dataset.scale === 'full';
  const cur = app.querySelector('.periodbar .seg button[aria-pressed="true"]');
  if(cur) cur.click(); // redraw the panels for the same period
});
function scaleBar(){
  return `<div class="scalebar"><span class="ctl-label">Scale</span><div class="seg" role="group" aria-label="Scale"><button type="button" data-scale="clip" aria-pressed="${!fullScale}">Clip peaks</button><button type="button" data-scale="full" aria-pressed="${fullScale}">Full scale</button></div></div>`;
}
// Stacked daily bars with the peaks cut at a limit (the core's bars() when
// nothing is cut). Days above the limit get a mark at the top; the tooltip
// gives the full counts.
function barsClip(v, a, b, title, stacks, cap){
  const tot = i => { let s = 0; for(const st of stacks) s += st.arr[i]; return s; };
  const vals = [];
  for(let i = a; i <= b; i++) if(v.data[i] === '1') vals.push(tot(i));
  vals.sort((x, y) => x - y);
  const max = vals.length ? vals[vals.length - 1] : 0;
  const p95 = vals.length ? vals[Math.max(0, Math.ceil(0.95 * vals.length) - 1)] : 0;
  const lim = niceMax(1.5 * p95);
  if(fullScale || !(p95 > 0) || max <= lim){
    const note = fullScale && p95 > 0 && max > lim ? ` Full scale: the busiest day is ${n0(max)}; the 95th-percentile day is ${n0(p95)}.` : '';
    return bars(v, a, b, title, stacks, cap + note);
  }
  const n = b - a + 1, bw = (W - ML - MR) / n, gap = bw > 4 ? 1 : 0;
  const x = i => ML + (i - a) * bw, y = val => H - MB - (Math.min(val, lim) / lim) * (H - MT - MB);
  const rects = [], marks = [];
  let cut = 0;
  for(let i = a; i <= b; i++){
    let base = 0;
    for(const st of stacks){
      const val = st.arr[i]; if(!val) continue;
      if(base < lim) rects.push(`<rect x="${(x(i) + gap / 2).toFixed(2)}" y="${y(base + val).toFixed(2)}" width="${Math.max(0.6, bw - gap).toFixed(2)}" height="${Math.max(0, y(base) - y(base + val)).toFixed(2)}" fill="${st.color}"/>`);
      base += val;
    }
    if(base > lim){
      cut++;
      const cx = x(i) + bw / 2, w = Math.max(3, Math.min(6, bw / 2));
      marks.push(`<path class="peak" d="M${(cx - w).toFixed(2)},${(MT + 6).toFixed(2)}L${cx.toFixed(2)},${MT.toFixed(2)}L${(cx + w).toFixed(2)},${(MT + 6).toFixed(2)}Z"/>`);
    }
  }
  const id = 'c' + (++chartSeq);
  charts.set(id, { a, b, x0: ML, bw, tip: i => `<b>${longDay(v.day(i))}</b>${v.data[i] === '1' ? '' : ' · no data'}<br>${stacks.map(st => `${esc(st.name)}: ${n0(st.arr[i])}`).join('<br>')}${tot(i) > lim ? `<br>total ${n0(tot(i))}, cut at ${n0(lim)}` : ''}` });
  const legend = stacks.length > 1 ? legendOf(stacks.map(s => [s.color, s.name])) : '';
  const note = ` Peaks above ${n0(lim)} a day are cut at the top (▲) on ${cut} day${cut === 1 ? '' : 's'}; the busiest is ${n0(max)}. The scale top is 1.5 × the period's 95th-percentile covered day (${n0(p95)}), rounded up to an axis step; the tooltip gives every day's full count.`;
  return frame(id, title, cap + note, legend, noData(v, a, b, x, bw) + yAxis(0, lim, y) + rects.join('') + marks.join('') + xAxis(v, a, b, x));
}

// Findings as bands on the same day axis: opened day to resolved day (open:
// to the last data day), one row each; a band outside the period is left
// out. GE CV's chart (cv.client.js), with the Philips rule names.
function bandsChart(v, a, b){
  const vis = v.bands.filter(d => d.to >= a && d.from <= b);
  if(!vis.length) return `<div class="chart"><h3>Findings in the period</h3><p class="cap">No finding was open in the period.</p></div>`;
  const n = b - a + 1, bw = (W - ML - MR) / n, x = i => ML + (i - a) * bw, RH = 18, h = 8 + vis.length * RH;
  const rows = vis.map((d, k) => {
    const f = Math.max(d.from, a), t = Math.min(d.to, b), y0 = 4 + k * RH;
    const x0 = x(f), x1 = x(t) + bw, name = `${BAND_NAME[d.key] || d.key} (${d.severity}${d.status === 'open' ? ', open' : ''})`;
    // the label: right of the band, else left of it, else inside the plot over the band
    const tw = name.length * 6.4;
    const pos = x1 + 6 + tw <= W ? ['start', x1 + 6, ''] : x0 - 6 - tw >= 0 ? ['end', x0 - 6, ''] : ['start', Math.max(x0, ML) + 6, ' in'];
    return `<rect class="bandr ${esc(d.severity)}${d.status === 'open' ? '' : ' resolved'}" x="${x0.toFixed(2)}" y="${y0 + 3}" width="${Math.max(2, x1 - x0).toFixed(2)}" height="${RH - 8}" rx="3"/>` +
      `<text class="bandt${pos[2]}" x="${pos[1].toFixed(2)}" y="${y0 + 12}" text-anchor="${pos[0]}">${esc(name)}</text>`;
  }).join('');
  const id = 'c' + (++chartSeq);
  charts.set(id, { a, b, x0: ML, bw, tip: i => { const on = vis.filter(d => d.from <= i && d.to >= i); return `<b>${longDay(v.day(i))}</b><br>${on.length ? on.map(d => `${esc(d.label)} · ${esc(d.severity)}${d.status === 'open' ? ' · open' : ''}<br><small>${esc(d.opened_day)} → ${esc(d.end_day)}${d.status === 'open' ? ' (last data)' : ''}</small>`).join('<br>') : 'no finding open'}`; } });
  return `<div class="chart"><h3>Findings in the period</h3>${legendOf([['var(--high)', 'high'], ['var(--med)', 'medium'], ['var(--blue)', 'low']])}<div class="cw"><svg viewBox="0 0 ${W} ${h}" role="img" aria-label="Findings in the period" data-chart="${id}">${rows}</svg></div><p class="cap">Each finding from the day it opened to the day it resolved (an open finding: to the last data day), on the same device days as the charts above. Findings of one episode line up; faded bands are resolved.</p></div>`;
}

// The coverage strip: one cell per day, full / partial (hatched) / no data
// (grey); a dot marks a day with seconds that are not exact.
function covStrip(v, a, b){
  const n = b - a + 1, bw = (W - ML - MR) / n, x = i => ML + (i - a) * bw, h = 44, top = 8, ch = 20;
  const cells = [];
  for(let i = a; i <= b; i++){
    const c = v.cov[i], w = Math.max(0.6, bw - (bw > 4 ? 1 : 0));
    const fill = c === 'f' ? C1 : c === 'p' ? 'url(#pcvhatch)' : NODATA;
    cells.push(`<rect data-i="${i}" x="${x(i).toFixed(2)}" y="${top}" width="${w.toFixed(2)}" height="${ch}" fill="${fill}"/>`);
    if(v.ne[i] > 0) cells.push(`<circle cx="${(x(i) + w / 2).toFixed(2)}" cy="${top + ch + 7}" r="${Math.min(2.5, Math.max(1, bw / 2)).toFixed(2)}" fill="${C2}"/>`);
  }
  const id = 'c' + (++chartSeq);
  const NAME = { f: 'full', p: 'partial', n: 'no data', '-': 'no data' };
  charts.set(id, { cal: true, tip: i => `<b>${longDay(v.day(i))}</b><br>coverage: ${NAME[v.cov[i]]}${v.ex[i] + v.ne[i] ? `<br>${n0(v.ex[i])} exact s · ${n0(v.ne[i])} not exact s${v.lb[i] ? ` (split / edge ${n0(v.lb[i])}, lower bounds)` : ''}` : ''}` });
  const defs = `<defs><pattern id="pcvhatch" patternUnits="userSpaceOnUse" width="5" height="5" patternTransform="rotate(45)"><rect width="5" height="5" fill="#cde2fb"/><line x1="0" y1="0" x2="0" y2="5" stroke="${C1}" stroke-width="2"/></pattern></defs>`;
  return `<div class="chart"><h3>Coverage per device day</h3>${legendOf([[C1, 'full'], ['#9ec5f4', 'partial (hatched)'], [NODATA, 'no data'], [C2, 'not exact seconds']])}<div class="cw"><svg viewBox="0 0 ${W} ${h}" role="img" aria-label="Coverage per device day" data-chart="${id}">${defs}${cells.join('')}</svg></div><p class="cap">Full: exports cover every second of the day and the device logged past it. Partial: part of the day (normally the newest day). No data: no export covers the day; it is never a quiet day.</p></div>`;
}

// Stacks of a metric by dim, in slot order (rank over all history); dims
// past slot 8, or with nothing in the period, go to "other".
function dimStacks(v, m, a, b){
  const dims = v.dims[m] || {};
  const order = Object.keys(dims).map(d => [d, sum(dims[d], 0, v.L)]).sort((p, q) => q[1] - p[1] || (p[0] < q[0] ? -1 : 1)).map(p => p[0]);
  const shown = order.slice(0, SERIES.length).filter(d => sum(dims[d], a, b) > 0);
  const stacks = shown.map(d => ({ name: human(d), color: SERIES[order.indexOf(d)], arr: dims[d] }));
  const rest = order.filter(d => !shown.includes(d));
  if(rest.length){
    const arr = new Array(v.nd).fill(0);
    for(const d of rest) for(let i = 0; i < v.nd; i++) arr[i] += dims[d][i];
    if(sum(arr, a, b) > 0) stacks.push({ name: `other (${rest.length})`, color: OTHER, arr });
  }
  return stacks;
}
// Stacks of a code metric by viewer group (fixed group order and colours).
function groupStacks(v, m, a, b){
  const g = v.grp[m] || {};
  const keys = Object.keys(g);
  const order = keys.map(k => [k, sum(g[k], 0, v.L)]).sort((p, q) => q[1] - p[1] || (p[0] < q[0] ? -1 : 1)).map(p => p[0]);
  const shown = order.slice(0, SERIES.length - 1).filter(k => sum(g[k], a, b) > 0);
  const stacks = shown.map(k => ({ name: GROUP_NAME[k] || k, color: SERIES[order.indexOf(k)], arr: g[k] }));
  const rest = order.filter(k => !shown.includes(k));
  if(rest.length){
    const arr = new Array(v.nd).fill(0);
    for(const k of rest) for(let i = 0; i < v.nd; i++) arr[i] += g[k][i];
    if(sum(arr, a, b) > 0) stacks.push({ name: `other groups (${rest.length})`, color: OTHER, arr });
  }
  return stacks;
}
const totals = (stacks, a, b) => stacks.map(s => `${esc(s.name)} ${n0(sum(s.arr, a, b))}`).join(' · ');
const metricBars = (v, a, b, m, cap) => {
  if(!v.ev[m]) return '';
  const st = v.dims[m] ? dimStacks(v, m, a, b) : [];
  const series = st.length ? st : [{ name: label(v, m), color: SERIES[0], arr: v.ev[m] }];
  return barsClip(v, a, b, `${label(v, m)} per day`, series, `${cap ? cap + ' ' : ''}In the period: ${st.length ? totals(st, a, b) : n0(sum(v.ev[m], a, b))}.`);
};
const evStat = (v, a, b, m) => v.ev[m] ? stat(label(v, m), n0(sum(v.ev[m], a, b)), `${q2(sum(v.ev[m], a, b), covDays(v, a, b))} per covered day`) : '';

// Code tables: the period's top 10 and "other"; every code behind a toggle.
function codeRows(rows, total, withType){
  return rows.map(([c, n, d, t]) => {
    const k = INDEX.codes[c] || {};
    const lbl = k.label == null ? `<span class="to">${/^os[:_]/.test(c) ? 'Windows event source' : 'no label'}</span>` : `${esc(k.label)}${k.reviewed ? '' : '<small>not reviewed: group and code only</small>'}`;
    return `<tr><td><code>${esc(c)}</code></td>${withType ? `<td>${t === 'E' ? 'Error' : 'Warning'}</td>` : ''}<td>${esc(GROUP_NAME[k.grp] || k.grp || (/^os[:_]/.test(c) ? GROUP_NAME.os : '—'))}</td><td class="lbl">${lbl}</td><td class="num">${n0(n)}</td><td class="num">${q2(n, total, 100)}%</td><td class="num">${n0(d)}</td></tr>`;
  }).join('');
}
const codeHead = withType => `<thead><tr><th scope="col">Code</th>${withType ? '<th scope="col">Type</th>' : ''}<th scope="col">Group</th><th scope="col">Label</th><th scope="col" class="num">Entries</th><th scope="col" class="num">Share</th><th scope="col" class="num">Days</th></tr></thead>`;
function codeTable(t, title, withType){
  const cols = withType ? 4 : 3;
  const top = t.rows.slice(0, t.top);
  const other = t.other ? `<tr class="dim"><td colspan="${cols}">${t.rows.length - t.top} other codes</td><td class="num">${n0(t.other)}</td><td class="num">${q2(t.other, t.total, 100)}%</td><td></td></tr>` : '';
  return `<div class="chart"><h3>${esc(title)}</h3><div class="scroll"><table class="codes">${codeHead(withType)}<tbody>${codeRows(top, t.total, withType)}${other}</tbody></table></div></div>` +
    (t.rows.length > t.top ? `<details class="allcodes"><summary>All ${n0(t.rows.length)} codes in the period</summary><div class="scroll"><table class="codes">${codeHead(withType)}<tbody>${codeRows(t.rows, t.total, withType)}</tbody></table></div></details>` : '');
}
//@@panel-keys@@
const PANELS = ['coverage', 'findings', 'use', 'errors', 'codes', 'events', 'xray', 'generator', 'detector', 'mechanics', 'connectivity', 'ippc', 'inventory'];
//@@panels@@
const PANEL = {
  coverage(v, a, b){
    let full = 0, part = 0, none = 0, ex = 0, ne = 0, lb = 0;
    for(let i = a; i <= b; i++){ const c = v.cov[i]; if(c === 'f') full++; else if(c === 'p') part++; else none++; ex += v.ex[i]; ne += v.ne[i]; lb += v.lb[i]; }
    return box('Coverage and accuracy', 'device days', [
      stat('Covered days', n0(full + part), `${n0(full)} full · ${n0(part)} partial`),
      stat('No data', n0(none), 'days no export covers'),
      stat('Not exact', ex + ne ? `${q2(ne, ex + ne, 100)}%` : '—', `${n0(ne)} of ${n0(ex + ne)} counted seconds`),
      stat('Lower bounds', n0(lb), 'split / edge seconds')
    ], covStrip(v, a, b) + '<p class="note">Not exact: seconds that overlapping exports did not give exactly once (resolved, added, split or edge). Split and edge counts are lower bounds; the counts on this page are not adjusted for them.</p>');
  },
  // only for a system without the errors panel (model.js FINDINGS_PANEL)
  findings(v, a, b){
    return box('Findings timeline', 'device days', [stat('Findings', n0(v.bands.filter(d => d.to >= a && d.from <= b).length), 'open at some point in the period')], bandsChart(v, a, b));
  },
  use(v, a, b){
    const st = ['pcv.run', 'pcv.exposure_run', 'pcv.fluoro_start'].map(m => evStat(v, a, b, m)).filter(Boolean);
    let runs = '';
    if(v.ev['pcv.run']){
      const exp = v.ev['pcv.exposure_run'];
      const stacks = exp ? [{ name: 'exposure runs', color: SERIES[0], arr: exp }, { name: 'other runs (fluoroscopy)', color: SERIES[1], arr: v.ev['pcv.run'].map((x, i) => Math.max(0, x - exp[i])) }]
        : [{ name: 'X-ray runs', color: SERIES[0], arr: v.ev['pcv.run'] }];
      runs = barsClip(v, a, b, 'X-ray runs per day', stacks, `In the period: ${totals(stacks, a, b)}.`);
    }
    const fl = v.ev['pcv.fluoro_start'] ? barsClip(v, a, b, 'Fluoroscopy starts per day', [{ name: 'fluoroscopy starts', color: SERIES[2], arr: v.ev['pcv.fluoro_start'] }], `In the period: ${n0(sum(v.ev['pcv.fluoro_start'], a, b))}.`) : '';
    let procs = '';
    if(v.procs){
      const rows = v.procs[period] || [], tot = rows.reduce((s, r) => s + r[1], 0);
      const tr = rs => rs.map(([d, n]) => `<tr><td>${esc(d)}</td><td class="num">${n0(n)}</td><td class="num">${q2(n, tot, 100)}%</td></tr>`).join('');
      const head = '<thead><tr><th scope="col">Application</th><th scope="col" class="num">Runs</th><th scope="col" class="num">Share</th></tr></thead>';
      procs = rows.length ? `<div class="chart"><h3>Runs by application in the period</h3><div class="scroll"><table class="small">${head}<tbody>${tr(rows.slice(0, 10))}</tbody></table></div>${rows.length > 10 ? `<details class="allcodes"><summary>All ${rows.length} applications</summary><div class="scroll"><table class="small">${head}<tbody>${tr(rows)}</tbody></table></div></details>` : ''}<p class="cap">Applications on the reviewed list; any other name counts as other.</p></div>` : '<p class="nodata">No runs by application in the period.</p>';
    }
    return box('Use', 'per device day', st, scaleBar() + runs + fl + procs);
  },
  errors(v, a, b){
    const out = [], st = [];
    for(const m of ['pcv.error', 'pcv.warning']){
      if(!v.ev[m]) continue;
      const stacks = groupStacks(v, m, a, b), all = v.ev[m];
      let bi = -1; for(let i = a; i <= b; i++) if(bi < 0 || all[i] > all[bi]) bi = i;
      st.push(stat(label(v, m), n0(sum(all, a, b)), `${q2(sum(all, a, b), covDays(v, a, b))} per covered day${bi >= 0 && all[bi] ? ` · busiest ${longDay(v.day(bi))} (${n0(all[bi])})` : ''}`));
      out.push(barsClip(v, a, b, `${label(v, m)} per day, by group`, stacks.length ? stacks : [{ name: label(v, m), color: SERIES[0], arr: all }], `In the period: ${stacks.length ? totals(stacks, a, b) : n0(sum(all, a, b))}.`));
    }
    st.push(stat('Findings', n0(v.bands.filter(d => d.to >= a && d.from <= b).length), 'open at some point in the period'));
    return box('Errors and warnings', 'per device day', st, scaleBar() + out.join('') + bandsChart(v, a, b));
  },
  codes(v, a, b){
    const t = v.codes[period];
    if(!t.total) return box('Errors and warnings by code', '', [], '<p class="nodata">No entries in the period.</p>');
    return box('Errors and warnings by code', `${n0(t.rows.length)} codes in the period`, [
      stat('Entries', n0(t.total), `${n0(t.rows.length)} codes`),
      stat('Top 10 codes', `${q2(t.total - t.other, t.total, 100)}%`, 'of the entries')
    ], codeTable(t, 'Top codes in the period', true) + '<p class="note">Labels: the reviewed Philips wording, else the group and code. Windows (OS) rows are counted by event source.</p>');
  },
  events(v, a, b){
    const m = 'pcv.event', t = v.events[period], stacks = groupStacks(v, m, a, b);
    return box('Information events', 'reviewed events, by group', [evStat(v, a, b, m)].filter(Boolean),
      barsClip(v, a, b, 'Reviewed events per day, by group', stacks.length ? stacks : [{ name: label(v, m), color: SERIES[0], arr: v.ev[m] }], `In the period: ${totals(stacks, a, b)}.`) +
      (t.total ? codeTable(t, 'Top event codes in the period', false) : '<p class="nodata">No events in the period.</p>'));
  },
  xray(v, a, b){
    const ms = ['pcv.xray_not_possible', 'pcv.user_msg'];
    return box('X-ray not possible and user messages', '', ms.map(m => evStat(v, a, b, m)).filter(Boolean),
      metricBars(v, a, b, 'pcv.xray_not_possible', 'No cause is recorded.') + metricBars(v, a, b, 'pcv.user_msg', 'By message kind.'));
  },
  generator(v, a, b){
    let tubes = '';
    if(v.tubes){
      const rows = v.tubes[period] || [];
      tubes = `<details class="allcodes"><summary>Tube counters (${rows.length} unit × counter)</summary>${rows.length ? `<div class="scroll"><table class="small"><thead><tr><th scope="col">Unit / counter</th><th scope="col" class="num">Latest in the period</th><th scope="col" class="num">Increase in the period</th><th scope="col">Last reading</th></tr></thead><tbody>${rows.map(([d, last, inc, day]) => `<tr><td>${esc(d)}</td><td class="num">${n0(last)}</td><td class="num">${n0(inc)}</td><td>${esc(longDay(day))}</td></tr>`).join('')}</tbody></table></div>` : '<p class="nodata">No readings in the period.</p>'}<p class="note">Lifetime counters of each X-ray unit, as the system reports them; units are numbered per system by when they were first seen. What each counter means is a field-service question.</p></details>`;
    }
    return box('Generator', '', [evStat(v, a, b, 'pcv.generator_fault')].filter(Boolean),
      (v.ev['pcv.generator_fault'] ? scaleBar() + metricBars(v, a, b, 'pcv.generator_fault', 'By fault kind.') : '') + tubes);
  },
  detector(v, a, b){
    const out = Object.keys(v.temp).sort().map(d => gauge({ ...v, labels: { t: { label: `Temperature, ${human(d)}`, unit: '°C' } } }, a, b, 't', v.temp[d]));
    return box('Detector', 'daily minimum, mean and maximum', [], out.join('') + '<p class="note">No normal band is drawn: the normal range is a field-service question.</p>');
  },
  mechanics(v, a, b){
    return box('Mechanics', '', [evStat(v, a, b, 'pcv.collision')].filter(Boolean),
      scaleBar() + metricBars(v, a, b, 'pcv.collision', 'By axis.') + '<p class="note">Collisions are detected in everyday use; they are shown as data, not faults.</p>');
  },
  connectivity(v, a, b){
    const ms = ['pcv.connectivity', 'pcv.remote_link'];
    return box('Connectivity and remote link', '', ms.map(m => evStat(v, a, b, m)).filter(Boolean),
      scaleBar() + metricBars(v, a, b, 'pcv.connectivity', 'By fault kind.') + metricBars(v, a, b, 'pcv.remote_link', 'Link down and up, and agent crashes.') +
      '<p class="note">The log has no success records, so these are counts, not rates.</p>');
  },
  ippc(v, a, b){
    return box('Imaging PC', '', [evStat(v, a, b, 'pcv.ippc')].filter(Boolean), scaleBar() + metricBars(v, a, b, 'pcv.ippc', 'Disk and power-on self-test failures.'));
  },
  inventory(v){
    const i = v.inv;
    const tbl = (title, rows) => rows.length ? `<div class="chart"><h3>${esc(title)}</h3><div class="scroll"><table class="small"><thead><tr><th scope="col">Value</th><th scope="col">First seen</th><th scope="col">Last seen</th><th scope="col">Current</th></tr></thead><tbody>${rows.map(r => `<tr><td>${esc(r.value)}</td><td>${esc(longDay(r.first))}</td><td>${esc(longDay(r.last))}</td><td>${r.current ? 'yes' : 'no'}</td></tr>`).join('')}</tbody></table></div></div>` : '';
    const ch = i.changes.length ? `<ul>${i.changes.map(c => `<li>${esc(c.value)} first seen ${esc(longDay(c.day))} (${esc(c.what)} changed)</li>`).join('')}</ul>` : '<p class="nodata">No tube or generator change seen.</p>';
    return box('Inventory', 'all history', [], `<div class="chart"><h3>Part changes</h3>${ch}</div>` + tbl('Software version', i.sw) + tbl('Tube type', i.tube_type) + tbl('Tubes', i.tubes) + tbl('Generators', i.generators) +
      '<p class="note">Serial numbers are never shown: tubes and generators are numbered per system by when they were first seen. Device days.</p>');
  }
};
