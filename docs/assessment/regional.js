(function () {
  "use strict";

  const cats = ["minor", "moderate", "major"];
  const labels = { minor: "Minor", moderate: "Moderate", major: "Major" };
  const endpoints = ["path_min", "stage_max"];
  const sideNames = ["Lower", "Upper"];
  const roles = {
    existing_nominal_split: "Comparison available",
    recovered_exact_model_zero: "Modeled zero; no positive stage at inventoried assets",
    recovered_hourly_split: "Comparison recovered from hourly records",
    no_inventory: "No inventoried assets",
    terrain_gap: "Missing terrain support",
    cost_gap: "Missing cost-model support",
    no_valid_category_assignment: "Missing or conflicting original threshold"
  };
  const riskStatus = {
    no_inventory: "No inventoried assets",
    no_positive_stage_at_assets: "No positive modeled stage at inventoried assets",
    positive_stage_hours_resolved: "Connected-hour bounds coincide at inventoried assets",
    path_bounds_only: "Hydraulic paths remain bounded",
    terrain_gap: "Missing terrain support",
    cost_gap: "Missing cost-model support"
  };
  const num = new Intl.NumberFormat("en-US");
  const pct = new Intl.NumberFormat("en-US", {style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 2});
  const usd = new Intl.NumberFormat("en-US", {style: "currency", currency: "USD", maximumFractionDigits: 2});
  const empty = "Not estimated";
  const showPct = v => v === null ? empty : pct.format(v);
  const showMoney = v => v === null ? empty : usd.format(v);
  const withRange = (lo, hi, f) => lo === null || hi === null ? empty : f(lo) + " to " + f(hi);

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

  if (typeof module !== "undefined") module.exports = { parseLine, metricColumns, findBlock, aggregateCSV };
  if (typeof document === "undefined" || !document.getElementById("regional-results")) return;
  const q = id => document.getElementById(id);
  const elem = (type, text, className) => {
    const e = document.createElement(type);
    if (text !== null && text !== undefined) e.textContent = text;
    if (className) e.className = className;
    return e;
  };
  const rowWith = (heading, items) => {
    const tr = elem("tr");
    const th = elem("th", heading);
    th.scope = "row";
    tr.append(th);
    for (const value of items) tr.append(value instanceof Node ? value : elem("td", value));
    return tr;
  };
  function intervalCell(values, formatter, label) {
    const td = elem("td");
    td.append(elem("strong", formatter(values[0])));
    if (values[1] !== null && values[2] !== null) {
      td.append(elem("span", (label ?? "") + withRange(values[1], values[2], formatter), "sub"));
    }
    if (values.length === 4 && values[3] < data.draws && values[0] !== null) {
      td.append(elem("span", num.format(values[3]) + " usable draws", "sub"));
    }
    return td;
  }
  const data = window.REVA_ASSESSMENT;
  if (!data || data.comparisonStatus !== "nominal_not_datum_matched" || data.regions.length !== 18) {
    q("page-error").hidden = false;
    return;
  }
  const regions = new Map(data.regions.map(g => [g.code, g]));
  const select = q("region");
  const quickSelect = q("reva-quick-region");
  const stateRows = new Map();
  q("years").textContent = data.years.join("–");
  q("version").textContent = "Results snapshot " + data.version;
  for (const g of data.regions) {
    if (g.code !== "all_17") select.append(new Option(g.name, g.code));
    quickSelect?.append(new Option(g.name, g.code));
    const tr = rowWith("", [num.format(g.blocks), num.format(g.inventory), num.format(g.common),
      g.inventory ? showPct(g.common / g.inventory) : empty]);
    const button = elem("button", g.name, "state-link");
    button.type = "button";
    button.addEventListener("click", () => {
      select.value = g.code;
      render(g);
      select.focus({preventScroll: true});
      q("results-heading").scrollIntoView({block: "start"});
    });
    tr.firstChild.append(button);
    stateRows.set(g.code, {tr, button});
    q("state-coverage").append(tr);
  }

  function render(g) {
    select.value = g.code;
    if (quickSelect) {
      quickSelect.value = g.code;
      q("reva-quick-shares").replaceChildren(...cats.map(cat => {
        const box = elem("div");
        const [lower, upper] = g.categories[cat].share.map(values => values[0]);
        box.append(elem("span", labels[cat]), elem("strong", withRange(lower, upper, showPct)));
        return box;
      }));
    }
    q("statistics").replaceChildren(...[
      ["Census blocks", g.blocks], ["With inventoried assets", g.inventory],
      ["Common to all thresholds", g.common], ["Datum-verified comparisons", g.matched]
    ].map(([label, count]) => {
      const card = elem("div", null, "stat");
      card.append(elem("strong", num.format(count)), elem("span", label));
      return card;
    }));
    q("coverage-note").textContent = g.name + ": " + num.format(g.assets) +
      " inventoried assets in the common subset. " + num.format(g.zeroStage) +
      " common blocks had no positive modeled stage at inventoried assets; " +
      num.format(g.sampled) + " used hourly records for hazard sampling.";
    const graphic = [], supportRows = [], intervalRows = [], amounts = [];
    for (const cat of cats) {
      const r = g.categories[cat], s = r.support;
      const lo = r.share[0][0], hi = r.share[1][0];
      const graphicRow = elem("div");
      const label = elem("div", null, "share-label");
      label.append(elem("span", labels[cat]), elem("span", withRange(lo, hi, showPct)));
      graphicRow.append(label);
      if (lo !== null && hi !== null) {
        const track = elem("div", null, "track");
        track.setAttribute("aria-hidden", "true");
        const upper = elem("i", null, "possible"), lower = elem("i", null, "proven");
        upper.style.width = (hi * 100) + "%";
        lower.style.width = (lo * 100) + "%";
        track.append(upper, lower);
        graphicRow.append(track);
      }
      graphic.push(graphicRow);
      supportRows.push(rowWith(labels[cat], [s.compared, s.threshold, s.matched].map(v => num.format(v))));
      intervalRows.push(rowWith(labels[cat], r.share.map(values => intervalCell(values, showPct, ""))));
      for (let j = 0; j < 2; j++) {
        amounts.push(rowWith(labels[cat], [sideNames[j], intervalCell(r.below[j], showMoney, ""),
          intervalCell(r.atOrAbove[j], showMoney, "")]));
      }
    }
    q("share-chart").replaceChildren(...graphic);
    q("category-support").replaceChildren(...supportRows);
    q("share-intervals").replaceChildren(...intervalRows);
    q("amounts").replaceChildren(...amounts);
    const s = g.categories.minor.support;
    q("gap-note").textContent = num.format(s.terrain) + " blocks have terrain gaps, " +
      num.format(s.cost) + " have cost-model gaps, and " + num.format(s.noInventory) +
      " have no inventoried assets. Those rows remain in the coverage ledger.";
    for (const [code, r] of stateRows) {
      r.tr.classList.toggle("selected", code === g.code);
      r.button.setAttribute("aria-pressed", String(code === g.code));
    }
  }
  select.addEventListener("change", () => render(regions.get(select.value) ?? data.regions[0]));
  quickSelect?.addEventListener("change", () => render(regions.get(quickSelect.value) ?? data.regions[0]));
  render(data.regions[0]);

  q("download-summary").addEventListener("click", () => {
    const url = URL.createObjectURL(new Blob([aggregateCSV(data)], {type: "text/csv;charset=utf-8"}));
    const link = elem("a");
    link.href = url;
    link.download = "reva-17state-nominal-summary-" + data.version + ".csv";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  function displayBlock(row) {
    function value(key) {
      if (row[key] === undefined || row[key] === "") return null;
      const v = Number(row[key]);
      return Number.isFinite(v) ? v : null;
    }
    const div = q("block-results");
    const state = regions.get(row.state_fips)?.name ?? row.state_fips;
    const caption = elem("h3", "Block " + row.GEOID + " · " + state);
    const text = elem("p", (riskStatus[row.status] ?? "Status not recognized") + " · " +
      num.format(value("inventoried_asset_count")) + " inventoried assets. " +
      "Datum-matched comparison: not available in this export.", "muted");
    const bounds = elem("p", "Conditional direct consequence bounds: " +
      withRange(value("path_min_direct"), value("stage_max_direct"), showMoney) + ".", "footnote");
    const holder = elem("div", null, "scroller");
    const table = elem("table"), head = elem("thead"), headers = elem("tr"), body = elem("tbody");
    const overview = elem("caption", "Nominal threshold comparisons and separate hazard-sampling intervals", "sr-only");
    for (const name of ["Category", "Evidence status", "Hydraulic bound", "Below threshold", "At or above"]) {
      const h = elem("th", name);
      h.scope = "col";
      headers.append(h);
    }
    for (const cat of cats) {
      const description = roles[row[cat + "_disposition"]] ?? "Status not recognized";
      for (const [i, side] of endpoints.entries()) {
        body.append(rowWith(labels[cat], [description, sideNames[i],
          intervalCell(metricColumns(side, "below", cat).map(value), showMoney, ""),
          intervalCell(metricColumns(side, "at_or_above", cat).map(value), showMoney, "")]));
      }
    }
    head.append(headers);
    table.append(overview, head, body);
    holder.append(table);
    div.replaceChildren(caption, text, bounds, holder);
  }

  q("lookup-form").addEventListener("submit", async event => {
    event.preventDefault();
    const file = q("block-file").files[0], id = q("block-id").value.trim();
    if (!file || !/^\d{15}$/.test(id)) return;
    const msg = q("lookup-message"), button = q("lookup-button");
    button.disabled = true;
    msg.dataset.error = "false";
    msg.textContent = "Searching the file in this browser…";
    q("block-results").replaceChildren();
    try {
      const row = await findBlock(file, id);
      if (!row) {
        msg.textContent = "That GEOID is not in the selected results file.";
        return;
      }
      displayBlock(row);
      msg.textContent = "Block found.";
    } catch (error) {
      msg.dataset.error = "true";
      msg.textContent = error.message || "The results file could not be read.";
    } finally {
      button.disabled = false;
    }
  });
}());
