(function () {
  "use strict";

  const cats = ["minor", "moderate", "major"];
  const endpoints = ["path_min", "stage_max"];
  const sideNames = ["Lower", "Upper"];
  function parseLine(line) {
    // The REVA export uses one row per line. Honor quoted scalar fields and
    // reject malformed records rather than matching by a shifted column.
    const values = [];
    let value = "", quoted = false, closed = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (quoted) {
        if (c === '"') {
          if (line[i + 1] === '"') { value += '"'; i++; }
          else { quoted = false; closed = true; }
        } else value += c;
      } else if (c === ",") {
        values.push(value);
        value = "";
        closed = false;
      } else if (c === '"' && value === "" && !closed) quoted = true;
      else if (closed || c === '"') throw Error("Malformed CSV field.");
      else value += c;
    }
    if (quoted) throw Error("A quoted CSV field was not closed.");
    values.push(value);
    return values;
  }

  function metricColumns(side, zone, cat) {
    const name = "nominal_" + side + "_" + zone + "_" + cat;
    return [name, name + "_sampling_p025", name + "_sampling_p975"];
  }

  const required = ["GEOID", "state_fips", "inventoried_asset_count", "status",
    "datum_matched_status", "path_min_direct", "stage_max_direct",
    ...cats.flatMap(cat => [cat + "_disposition", ...endpoints.flatMap(side =>
      ["below", "at_or_above"].flatMap(zone => metricColumns(side, zone, cat)))])];

  async function findBlock(file, id) {
    if (!/^\d{15}$/.test(id)) throw Error("Enter the full 15-digit Census GEOID, including leading zeros.");
    const magic = new Uint8Array(await file.slice(0, 2).arrayBuffer());
    const gzip = magic[0] === 31 && magic[1] === 139;
    if (gzip && typeof DecompressionStream !== "function") {
      throw Error("This browser cannot read gzip. Open the uncompressed .csv file instead.");
    }
    let stream = file.stream();
    if (gzip) stream = stream.pipeThrough(new DecompressionStream("gzip"));
    const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "", columns;
    function inspect(line) {
      line = line.replace(/\r$/, "");
      if (!columns) {
        columns = parseLine(line.replace(/^\ufeff/, ""));
        if (columns[0] !== "GEOID" || new Set(columns).size !== columns.length ||
            required.some(field => !columns.includes(field))) {
          throw Error("This is not the expected REVA block results export.");
        }
      } else if (line.startsWith(id + ",") || line.startsWith('"' + id + '",')) {
        const cells = parseLine(line);
        if (cells.length !== columns.length) throw Error("The matching block row has a malformed shape.");
        return Object.fromEntries(columns.map((key, i) => [key, cells[i]]));
      }
      return null;
    }
    try {
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        buffer += next.value;
        let cursor = 0, end;
        while ((end = buffer.indexOf("\n", cursor)) !== -1) {
          const row = inspect(buffer.slice(cursor, end));
          if (row) return row;
          cursor = end + 1;
        }
        buffer = buffer.slice(cursor);
        if (buffer.length > 100000) throw Error("The selected file has an unexpected CSV row length.");
      }
      return buffer ? inspect(buffer) : null;
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  function aggregateCSV(data) {
    const fields = ["version", "area_code", "area", "category", "all_blocks", "inventoried_blocks",
      "common_blocks", "modeled_zero_stage_common_blocks", "common_sampled_blocks", "common_assets",
      "category_compared_blocks", "category_existing", "category_recovered_zero", "category_recovered_hourly",
      "no_inventory", "terrain_gap", "cost_gap", "threshold_gap", "datum_matched",
      "hydraulic_bound", "share_below", "share_below_hazard_p025", "share_below_hazard_p975",
      "share_below_nonzero_draws", "below_usd", "below_hazard_p025_usd", "below_hazard_p975_usd",
      "at_or_above_usd", "at_or_above_hazard_p025_usd", "at_or_above_hazard_p975_usd", "comparison_status"];
    const lines = [fields];
    for (const g of data.regions) for (const cat of cats) {
      const r = g.categories[cat], s = r.support;
      for (let b = 0; b < 2; b++) {
        lines.push([data.version, g.code, g.name, cat, g.blocks, g.inventory, g.common, g.zeroStage, g.sampled,
          g.assets, s.compared, s.prior, s.recoveredZero, s.recoveredHourly, s.noInventory, s.terrain, s.cost,
          s.threshold, s.matched, sideNames[b].toLowerCase(), ...r.share[b], ...r.below[b], ...r.atOrAbove[b],
          data.comparisonStatus]);
      }
    }
    return lines.map(line => line.map(v => {
      const s = v === null ? "" : String(v);
      return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }).join(",")).join("\n") + "\n";
  }

  const revaRegionalData = {parseLine, metricColumns, findBlock, aggregateCSV};
  if (typeof module !== "undefined") module.exports = revaRegionalData;
  if (typeof window !== "undefined") window.REVARegionalData = revaRegionalData;
}());
