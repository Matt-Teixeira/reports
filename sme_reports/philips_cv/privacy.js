// Privacy guard for the Philips CV viewer's text (hhm_rpp_philips
// PLAN-PHILIPS-CV-INSIGHTS.md §11.3, Q61). Used by the fixture tool and the
// real build (philips_cv/cli.js): either refuses to write when it fails.
//
// The views carry no free text from the device log: code labels are
// reviewed or '<group> code <n>', dims are closed vocabularies, procedure
// names are on the reviewed allow-list, serials are ordinals. This guard
// checks that this is still so before anything is written:
//   - every text field (code labels, dims, inventory values, identity is not
//     checked: it is ours) must not look like an IP address, an email
//     address, a path, a dotted host name, a system id, or a hex hash /
//     serial (10+ hex characters with a digit and a letter);
//   - inventory values are 'tube <n>' / 'generator <n>' for serial fields,
//     tube_type values are short tokens and sw_version values dotted
//     version numbers (which the IPv4 pattern would flag, so it is skipped);
//   - tube-counter dims are 'unit <n>/<Counter>' (no unit hash);
//   - os:<source> error / warning dims, in daily rows and in finding
//     evidence, are exactly the reviewed sources or os:other
//     (os_sources.js, the writer's list): an unknown source is refused, and
//     a reviewed one is not scanned as text (one is a dotted Philips service
//     name, which the host pattern would flag). Review CV6B P2-1;
//   - finding evidence (api.philips_cv_findings_v, CV-6b) uses the rules'
//     vocabulary only: identifier keys; string values that are device days,
//     numeric codes, closed lowercase words (dims, variants, severities,
//     serial field names) or a reviewed os:<source> dim.
//     Anything else means a rule change that needs a review before a build
//     (hhm_rpp_philips verify-findings checks the same at the source).
const { TEXT_SUSPECT } = require("../cv/privacy");
const { OS_DIMS } = require("./os_sources");

const HEX = /(?=[0-9a-f]*[0-9])(?=[0-9a-f]*[a-f])\b[0-9a-f]{10,}\b/i;
const SUSPECT = [...TEXT_SUSPECT, ["a hex hash or serial", HEX]];
const ORDINAL = { tube_serial: /^tube \d{1,3}$/, generator_serial: /^generator \d{1,3}$/ };
const VERSION = /^\d{1,4}(\.\d{1,6}){1,4}$/;
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9 ._()#+-]{0,40}$/;

// Reviewed Philips labels (codes plan, Q35) start with the logging
// component's dotted name ("Connectivity.Dicom.Access.PEER: ...") and one
// names the vendor's install folder (C:\Program Files\PMS\...). Both are
// Philips' own wording, the same on every system: they are taken out before
// the check, which then sees only the message text.
const COMPONENT = /^[A-Za-z][\w#]*(?:\.[\w#]+)+: /;
const VENDOR_DIR = /C:\\Program Files\\PMS\\/g;
const label_text = (v) => (v === null || v === undefined ? v : String(v).replace(COMPONENT, "").replace(VENDOR_DIR, ""));

function suspect(where, v, out) {
  if (v === null || v === undefined) return;
  for (const [what, re] of SUSPECT) if (re.test(String(v))) out.push(`${where}: looks like it carries ${what}`);
}

const EV_KEY = /^[a-z][a-z0-9_]*$/;
const EV_STRING = [
  /^\d{4}-\d{2}-\d{2}$/, // a device day
  /^\d{1,12}$/, // a code
  /^[a-z][a-z0-9_]{0,40}$/ // a closed word
];
function check_evidence(findings) {
  const out = [];
  for (const f of findings) {
    const where = `${f.system_id} ${f.finding_key}`;
    const walk = (x, at) => {
      if (x === null || typeof x === "number" || typeof x === "boolean") return;
      if (typeof x === "string") {
        if (x.startsWith("os:")) { if (!OS_DIMS.has(x)) out.push(`${where}: evidence ${at} is not a reviewed os:<source>`); return; }
        if (!EV_STRING.some((re) => re.test(x))) out.push(`${where}: evidence ${at} holds text outside the reviewed vocabulary`);
        else suspect(`${where}: evidence ${at}`, x, out);
        return;
      }
      if (Array.isArray(x)) { x.forEach((y, i) => walk(y, `${at}[${i}]`)); return; }
      if (typeof x === "object") {
        for (const [k, v] of Object.entries(x)) {
          if (!EV_KEY.test(k)) out.push(`${where}: evidence key ${at}.<key> is not an identifier`);
          walk(v, `${at}.${k}`);
        }
        return;
      }
      out.push(`${where}: evidence ${at} has an unexpected type`);
    };
    walk(f.evidence, "evidence");
  }
  return out;
}

// Returns the problems (empty when clean).
function check(raw) {
  const out = [];
  for (const c of raw.codes || []) {
    // an os:<source> code: its key must be reviewed, and its fail-closed label names the key
    if (String(c.code).startsWith("os:")) {
      if (!OS_DIMS.has(c.code)) { out.push(`code ${c.code}: not a reviewed os:<source>`); continue; }
      suspect(`code ${c.code} label`, c.label === null || c.label === undefined ? c.label : String(c.label).split(c.code).join(""), out);
      continue;
    }
    suspect(`code ${c.code} label`, label_text(c.label), out);
  }
  const dims = new Set();
  for (const r of raw.daily || []) dims.add(`${r.m}|${r.dim}`);
  for (const k of [...dims].sort()) {
    const [m, dim] = k.split("|");
    if (m === "pcv.tube_counter" && !/^unit \d{1,3}\/[A-Za-z]+$/.test(dim)) out.push(`daily ${m} dim is not 'unit <n>/<Counter>'`);
    if (m === "pcv.inventory") out.push("daily carries pcv.inventory rows (the view leaves them out)");
    if (dim.startsWith("os:") && (m === "pcv.error" || m === "pcv.warning")) {
      if (!OS_DIMS.has(dim)) out.push(`daily ${m} dim is not a reviewed os:<source>`);
      continue;
    }
    suspect(`daily ${m} dim`, dim, out);
  }
  for (const r of raw.inventory_v || []) {
    const where = `inventory ${r.system_id} ${r.field}`;
    if (ORDINAL[r.field]) { if (!ORDINAL[r.field].test(String(r.value))) out.push(`${where}: a serial value is not an ordinal`); }
    else if (r.field === "sw_version") { if (!VERSION.test(String(r.value))) out.push(`${where}: value is not a version number`); continue; } // a dotted version, not an address
    else if (r.field === "tube_type") { if (!TOKEN.test(String(r.value))) out.push(`${where}: value is not a short token`); }
    else if (r.value !== null) out.push(`${where}: unknown field with a value`);
    suspect(where, r.value, out);
  }
  out.push(...check_evidence(raw.findings || []));
  return out;
}

function assert_clean(raw, what) {
  const problems = check(raw);
  if (problems.length) throw new Error(`${what}: not written, the privacy guard found ${problems.length} problem(s); review before building:\n  ${problems.slice(0, 20).join("\n  ")}`);
}

module.exports = { check, check_evidence, assert_clean, SUSPECT, HEX, label_text };
