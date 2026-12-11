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
//   - tube-counter dims are 'unit <n>/<Counter>' (no unit hash).
const { TEXT_SUSPECT } = require("../cv/privacy");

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

// Returns the problems (empty when clean).
function check(raw) {
  const out = [];
  for (const c of raw.codes || []) suspect(`code ${c.code} label`, label_text(c.label), out);
  const dims = new Set();
  for (const r of raw.daily || []) dims.add(`${r.m}|${r.dim}`);
  for (const k of [...dims].sort()) {
    const [m, dim] = k.split("|");
    if (m === "pcv.tube_counter" && !/^unit \d{1,3}\/[A-Za-z]+$/.test(dim)) out.push(`daily ${m} dim is not 'unit <n>/<Counter>'`);
    if (m === "pcv.inventory") out.push("daily carries pcv.inventory rows (the view leaves them out)");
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
  return out;
}

function assert_clean(raw, what) {
  const problems = check(raw);
  if (problems.length) throw new Error(`${what}: not written, the privacy guard found ${problems.length} problem(s); review before building:\n  ${problems.slice(0, 20).join("\n  ")}`);
}

module.exports = { check, assert_clean, SUSPECT, HEX, label_text };
