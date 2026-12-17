"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const zlib = require("node:zlib");
const app = require("../docs/assessment/regional.js");

const dir = path.join(__dirname, "..", "docs", "assessment");
const context = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(dir, "data.js"), "utf8"), context);
const data = context.window.REVA_ASSESSMENT;
const categories = ["minor", "moderate", "major"];

test("bundled aggregates close by state, category and datum status", () => {
  const [all, ...states] = data.regions;
  assert.equal(all.blocks, 1203327);
  assert.equal(all.inventory, 974989);
  assert.equal(all.common, 963493);
  assert.equal(states.length, 17);
  for (const count of ["blocks", "inventory", "common", "zeroStage", "sampled", "assets", "matched"]) {
    assert.equal(states.reduce((n, g) => n + g[count], 0), all[count], count);
  }
  for (const region of data.regions) for (const category of categories) {
    const rec = region.categories[category], s = rec.support;
    assert.equal(region.common, region.zeroStage + region.sampled);
    assert.equal(s.compared, s.prior + s.recoveredZero + s.recoveredHourly);
    assert.equal(region.blocks, s.compared + s.noInventory + s.terrain + s.cost + s.threshold);
    assert.equal(s.matched, 0);
    assert.ok(s.compared >= region.common);
    assert.ok(rec.share[0][0] <= rec.share[1][0]);
    for (const group of [rec.share, rec.below, rec.atOrAbove]) {
      for (const [point, lo, hi] of group) {
        assert.ok(point === null || Number.isFinite(point));
        assert.ok((lo === null && hi === null) || lo <= hi);
      }
    }
  }
  assert.equal(all.categories.minor.support.compared, 970200);
  assert.equal(all.categories.moderate.support.compared, 963681);
  assert.equal(all.categories.major.support.compared, 964131);
  assert.ok(Math.abs(all.categories.minor.share[0][0] - .926662824) < 1e-9);
  assert.ok(!fs.readFileSync(path.join(dir, "data.js"), "utf8").includes("/scratch/"));
});

test("aggregate download includes both hydraulic endpoints for all states", () => {
  const lines = app.aggregateCSV(data).trim().split("\n").map(app.parseLine);
  assert.equal(lines.length, 109);
  const header = lines.shift();
  assert.ok(lines.every(row => row.length === header.length));
  assert.ok(lines.every(row => row.at(-1) === "nominal_not_datum_matched"));
  const stateCodes = new Set(lines.map(row => row[1]));
  assert.equal(stateCodes.size, 18);
  assert.ok(stateCodes.has("01"), "Leading state FIPS zero retained");
});

function fixture() {
  const headers = ["GEOID", "state_fips", "inventoried_asset_count", "status",
    "datum_matched_status", "path_min_direct", "stage_max_direct"];
  const values = ["010010001001001", "01", "2", "positive_stage_hours_resolved",
    "threshold_product_horizontal_reference_MHHW_epoch_and_local_reference_not_verified", "10", "12"];
  for (const cat of categories) {
    headers.push(cat + "_disposition");
    values.push(cat === "major" ? "no_valid_category_assignment" : "existing_nominal_split");
    for (const side of ["path_min", "stage_max"]) for (const zone of ["below", "at_or_above"]) {
      headers.push(...app.metricColumns(side, zone, cat));
      values.push(...(cat === "major" ? ["", "", ""] : ["2", "1", "3"]));
    }
  }
  return "\ufeff" + headers.join(",") + "\r\n" + values.join(",");
}

test("reads a block locally from plain or gzip CSV and preserves blanks", async () => {
  const text = fixture(), id = "010010001001001";
  for (const file of [new Blob([text]), new Blob([zlib.gzipSync(text)])]) {
    const row = await app.findBlock(file, id);
    assert.equal(row.GEOID, id);
    assert.equal(row.state_fips, "01");
    assert.equal(row.nominal_path_min_below_minor, "2");
    assert.equal(row.nominal_path_min_below_major, "");
    assert.equal(await app.findBlock(file, "510010001001001"), null);
  }
});

test("rejects wrong files and malformed identifiers", async () => {
  await assert.rejects(app.findBlock(new Blob(["GEOID,cost\n010010001001001,3"]), "010010001001001"),
    /expected REVA block results export/);
  await assert.rejects(app.findBlock(new Blob([fixture()]), "10010001001001"), /15-digit/);
  assert.deepEqual(app.parseLine('01,"test, ""quoted""",'), ["01", 'test, "quoted"', ""]);
  assert.throws(() => app.parseLine('"bad,field'), /not closed/);
});

test("regional results mount inside the main map page without replacing the existing graphs", () => {
  const base = path.join(__dirname, "..");
  const html = fs.readFileSync(path.join(dir, "index.html"), "utf8");
  assert.ok(html.includes("../index.html#state=all_17"));
  const city = fs.readFileSync(path.join(base, "docs/index.html"), "utf8");
  assert.match(city, /<script src="assessment\/embed\.js" defer>/);
  assert.match(city, /#state=all_17/);
  for (const graph of ["risk-cost-donut", "risk-curve-chart", "risk-city-comparison", "risk-block-stack"]) {
    assert.ok(city.includes(graph));
  }
  const generator = fs.readFileSync(path.join(base, "Scripts/REVA/risk_dashboard.py"), "utf8");
  assert.ok(generator.includes("regional_assets_url") && generator.includes("#state=all_17"));
  const shapes = {window: {}};
  vm.runInNewContext(fs.readFileSync(path.join(dir, "footprints.js"), "utf8"), shapes);
  const features = shapes.window.REVA_STATE_FOOTPRINTS.features;
  assert.equal(features.length, 17);
  assert.deepEqual(Array.from(features, f => f.properties.code),
    Array.from(data.regions.slice(1), g => g.code));
  for (const f of features) {
    assert.equal(f.geometry.type, "MultiPolygon");
    assert.ok(f.geometry.coordinates.length > 0);
    assert.deepEqual(Object.keys(f.properties).sort(), ["code", "name"]);
  }
});

test("all display-only FIM and Census geometry assets are represented", () => {
  const assets = path.join(dir, "map-data");
  const ctx = {window: {}};
  vm.runInNewContext(fs.readFileSync(path.join(assets, "catalog.js"), "utf8"), ctx);
  const catalog = ctx.window.REVAMapCatalog;
  assert.equal(catalog.fim.length, 19);
  assert.equal(new Set(catalog.fim.map(d => d.domain)).size, 19);
  for (const d of catalog.fim) {
    assert.match(d.snapshotUTC, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/);
    const png = fs.readFileSync(path.join(assets, "fim", d.domain + ".png"));
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.ok(d.nativeGridMetres === 1 || d.nativeGridMetres === 3);
    assert.ok(d.states.every(code => catalog.blocks[code]));
  }
  let blockCount = 0, pieceCount = 0;
  for (const [code, nominal] of Object.entries(catalog.blocks)) {
    const folder = path.join(assets, "blocks", code);
    const manifest = JSON.parse(fs.readFileSync(path.join(folder, "index.json"), "utf8"));
    assert.equal(manifest.state, code);
    assert.equal(manifest.blocks, nominal.blocks);
    assert.equal(manifest.pieces, nominal.pieces);
    assert.ok(Object.keys(manifest.tiles).length);
    const sizes = Array.from({length: manifest.packs}, (_, n) => fs.statSync(path.join(folder, "blocks_" + n + ".bin")).size);
    for (const [pack, start, size] of Object.values(manifest.tiles)) assert.ok(start + size <= sizes[pack]);
    blockCount += nominal.blocks;
    pieceCount += nominal.pieces;
  }
  assert.equal(Object.keys(catalog.blocks).length, 17);
  assert.equal(blockCount, 1203327);
  assert.equal(pieceCount, 1206249);
});

test("original project threshold points preserve distinct positions, corrected values and flags", () => {
  const assets = path.join(dir, "map-data");
  const data = JSON.parse(fs.readFileSync(path.join(assets, "threshold-points.json"), "utf8"));
  assert.equal(data.kind, "reva_project_threshold_points_v1");
  assert.deepEqual(data.sources.map(s => s.column), ["HTF_predicted", "HTF_predicted",
    "50_Percentile_Bias_Corrected", "50_Percentile_Bias_Corrected"]);
  assert.deepEqual(data.sources.map(s => s.rows), [390, 562, 4154, 4153]);
  assert.equal(data.points.length, 5075);
  assert.equal(new Set(data.points.map(p => p.slice(0, 2).join(","))).size, data.points.length);
  assert.deepEqual(data.points.find(p => p[0] === -97.63888937 && p[1] === 27.25773194)[2],
    [0.6283318629599993, null, null]);
  assert.deepEqual(data.points.find(p => p[0] === -95.212154 && p[1] === 29.725568)[2], [null, 0.85, 1.1]);
  assert.ok(data.points.some(p => p[2].includes("ambiguous_duplicate_point")));
  for (const [lon, lat, levels] of data.points) {
    assert.ok(lon > -100 && lon < -65 && lat > 23 && lat < 47);
    assert.equal(levels.length, 3);
  }
});

test("pooled block routing includes every tile in all 17 states", () => {
  const assets = path.join(dir, "map-data");
  const bounds = JSON.parse(fs.readFileSync(path.join(assets, "block-extents.json"), "utf8"));
  assert.equal(bounds.zoom, 10);
  assert.equal(Object.keys(bounds.states).length, 17);
  assert.deepEqual(Object.keys(bounds.states).sort(), Array.from(data.regions.slice(1), r => r.code).sort());
  for (const [code, [x0, y0, x1, y1]] of Object.entries(bounds.states)) {
    const index = JSON.parse(fs.readFileSync(path.join(assets, "blocks", code, "index.json"), "utf8"));
    for (const key of Object.keys(index.tiles)) {
      const [x, y] = key.split("/").map(Number);
      assert.ok(x >= x0 && x <= x1 && y >= y0 && y <= y1, code + " tile " + key);
    }
  }
});
