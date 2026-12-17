import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Publish only the small, state-level REVA summaries. Block, asset, site,
// model-input and cluster-path data are deliberately not part of this export.
const states = {
  "01": "Alabama", "09": "Connecticut", "10": "Delaware", "12": "Florida",
  "13": "Georgia", "22": "Louisiana", "23": "Maine", "24": "Maryland",
  "28": "Mississippi", "33": "New Hampshire", "34": "New Jersey", "36": "New York",
  "37": "North Carolina", "44": "Rhode Island", "45": "South Carolina", "48": "Texas",
  "51": "Virginia", all_17: "All 17 states"
};
const categories = ["minor", "moderate", "major"];
const sides = ["path_min", "stage_max"];
const supportKeys = {
  all: ["nominal_comparisons", "datum_matched_comparisons"],
  source: ["existing_nominal_split", "recovered_exact_model_zero", "recovered_hourly_split"],
  gaps: ["no_inventory", "terrain_gap", "cost_gap", "no_valid_category_assignment"]
};
function check(ok, message) { if (!ok) throw new Error(message); }

function readNumericSummary(text) {
  // These specific aggregate tables contain scalar numbers, FIPS and category
  // labels, never free text, embedded comma fields or personal records.
  const [first, ...rows] = text.trim().split(/\r?\n/);
  const headers = first.split(",");
  check(headers[0] === "state_fips" && new Set(headers).size === headers.length, "Invalid summary header");
  return rows.map(line => {
    const fields = line.split(",");
    check(fields.length === headers.length && !line.includes('"'), "Unexpected aggregate CSV field");
    return Object.fromEntries(headers.map((k, i) => [k, fields[i]]));
  });
}
function number(row, key) {
  const raw = row[key];
  check(typeof raw === "string" && raw !== "" && Number.isFinite(Number(raw)) && Number(raw) >= 0,
    "Invalid " + key + " in " + row.state_fips);
  return Number(raw);
}
function counts(row, keys) {
  return keys.map(k => {
    const v = number(row, k);
    check(Number.isSafeInteger(v), "Invalid count: " + k);
    return v;
  });
}
function nullable(row,key) { return row[key] === "" ? null : number(row, key); }
function round(value, precision) {
  return value === null ? null : Number(value.toFixed(precision));
}
function get(rows, key, category) {
  const list = rows.filter(r => r.state_fips === key && (category === undefined || r.category === category));
  check(list.length === 1, "Expected one row for " + key + " / " + category);
  return list[0];
}
function sum(rows, key) {
  return rows.reduce((a, v) => a + number(v, key), 0);
}
function metric(row, field, share = false) {
  const point = nullable(row, share ? field : field + "_usd");
  const lo = nullable(row, field + (share ? "_hazard_p025" : "_hazard_p025_usd"));
  const hi = nullable(row, field + (share ? "_hazard_p975" : "_hazard_p975_usd"));
  const draws = share ? number(row, field + "_eligible_draws") : undefined;
  check((lo === null && hi === null) || (lo !== null && hi !== null && lo <= hi), "Sampling interval reversed");
  check(!share || [point, lo, hi].every(v => v === null || v <= 1), "Share out of range");
  check(share || point !== null, "Missing all-category pooled cost");
  const values = [point, lo, hi].map(v => round(v, share ? 9 : 2));
  return share ? [...values, draws] : values;
}
function roundedMetrics(row) {
  return {
    share: ["lower", "upper"].map(side => metric(row, "below_share_" + side, true)),
    below: sides.map(side => metric(row, side + "_below")),
    atOrAbove: sides.map(side => metric(row, side + "_at_or_above"))
  };
}

export function build(data) {
  const cv = readNumericSummary(data.COVERAGE);
  const mn = readNumericSummary(data.MEASURES);
  const sp = readNumericSummary(data.SUPPORT);
  const report = JSON.parse(data.SUMMARY);
  check(report.states === 17 && report.domains === 19 && report.draws === 1000
    && cv.length === 18 && mn.length === 54 && sp.length === 51, "Unexpected regional scope");
  const output = { version: "2026-12-16", years: [1979, 2022], domains: 19, draws: report.draws,
    comparisonStatus: "nominal_not_datum_matched", regions: [] };
  const coverageKeys = ["blocks", "inventoried_blocks", "common_nominal_blocks", "common_zero_stage_blocks",
    "common_sampled_blocks", "common_assets", "datum_matched_blocks"];
  const all = get(cv, "all_17");
  coverageKeys.forEach(k => check(number(all, k) === sum(cv.filter(r => r.state_fips !== "all_17"), k),
    "Coverage sum mismatch: " + k));
  check(number(all, "blocks") === report.blocks, "Baseline block identity");
  for (const code of ["all_17", ...Object.keys(states).filter(s => s !== "all_17").sort()]) {
    const row = get(cv, code);
    const [blocks, inventory, common, zeroStage, sampled, assets, matched] = counts(row, coverageKeys);
    check(inventory <= blocks && common === zeroStage + sampled && common <= inventory && matched === 0,
      "Inconsistent coverage: " + code);
    const region = { code, name: states[code], blocks, inventory, common, zeroStage, sampled, assets, matched,
      categories: {} };
    for (const category of categories) {
      const m = get(mn, code, category);
      check(coverageKeys.every(k => number(m, k) === number(row, k)), "Not a common cohort: " + code);
      const tally = code === "all_17" ? sp.filter(r => r.category === category) : [get(sp, code, category)];
      const s = Object.fromEntries([...supportKeys.all, ...supportKeys.source, ...supportKeys.gaps]
        .map(k => [k, sum(tally, k)]));
      check(Number.isSafeInteger(s.nominal_comparisons) && s.nominal_comparisons >= common &&
        s.nominal_comparisons === supportKeys.source.reduce((n, k) => n + s[k], 0) &&
        blocks === s.nominal_comparisons + supportKeys.gaps.reduce((n, k) => n + s[k], 0) &&
        blocks - inventory === s.no_inventory && s.datum_matched_comparisons === 0, "Gap closure: " + code);
      if (code === "all_17") {
        check(Object.keys(s).every(k => report.categories[category][k] === s[k]), "All-state support mismatch");
      }
      const values = roundedMetrics(m);
      check(values.share.every(a => Number.isSafeInteger(a[3]) && a[3] <= report.draws)
        && (values.share[0][0] === null || values.share[1][0] === null ||
            values.share[0][0] <= values.share[1][0] + 1e-9), "Inconsistent share bounds");
      region.categories[category] = {
        support: { compared: s.nominal_comparisons, prior: s.existing_nominal_split,
          recoveredZero: s.recovered_exact_model_zero, recoveredHourly: s.recovered_hourly_split,
          noInventory: s.no_inventory, terrain: s.terrain_gap, cost: s.cost_gap,
          threshold: s.no_valid_category_assignment, matched: s.datum_matched_comparisons },
        ...values
      };
    }
    output.regions.push(region);
  }
  return output;
}

export function render(data) {
  const result = build(data);
  const { regions, ...metadata } = result;
  return "/* Generated from verified aggregate REVA results. See Scripts/REVA/export_regional_dashboard_data.mjs. */\n"
    + "window.REVA_ASSESSMENT = " + JSON.stringify(metadata).slice(0, -1) + ',"regions":[\n'
    + regions.map(row => "  " + JSON.stringify(row)).join(",\n") + "\n]};\n";
}
if (typeof process !== "undefined" && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [coverage, measures, support, summary] = process.argv.slice(2);
  check(coverage && measures && support && summary, "Provide coverage CSV, measures CSV, support CSV and summary JSON");
  process.stdout.write(render(Object.fromEntries(
    [["COVERAGE", coverage], ["MEASURES", measures], ["SUPPORT", support], ["SUMMARY", summary]]
      .map(([k, file]) => [k, readFileSync(file, "utf8")]))));
}
