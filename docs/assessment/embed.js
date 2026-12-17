/* The regional analysis is a study-area mode of the original Leaflet app. */
(function () {
  "use strict";
  if (typeof riskMap === "undefined" || typeof selectRiskCity !== "function") return;
  const data = window.REVA_ASSESSMENT;
  const footprints = window.REVA_STATE_FOOTPRINTS;
  const utils = window.REVARegionalData;
  const panel = document.querySelector(".reva-risk-panel");
  const map = riskMap.getContainer();
  if (!panel || !map || !data || !utils) return;

  const workbench = document.createElement("main");
  workbench.id = "map-dashboard";
  workbench.className = "reva-workbench";
  workbench.setAttribute("aria-label", "REVA coastal map and study-area graphs");
  map.before(workbench);
  workbench.append(map, panel);
  document.documentElement.classList.add("reva-integrated");
  // Override only the sizing of the old Folium map, not any mapped results.
  for (const [key, value] of Object.entries({
    position: "relative", inset: "auto", left: "auto", top: "auto",
    width: "100%", height: "100%", "min-height": "0"
  })) map.style.setProperty(key, value, "important");
  requestAnimationFrame(() => riskMap.invalidateSize({pan: false}));
  if (typeof ResizeObserver === "function") {
    const resize = new ResizeObserver(() => riskMap.invalidateSize({pan: false}));
    resize.observe(map);
  }

  const regions = new Map(data.regions.map(r => [r.code, r]));
  const categories = ["minor", "moderate", "major"];
  const labels = {minor: "Minor", moderate: "Moderate", major: "Major"};
  const sides = ["Lower hydraulic bound", "Upper hydraulic bound"];
  const counts = new Intl.NumberFormat("en-US");
  const percent = new Intl.NumberFormat("en-US", {style: "percent", maximumFractionDigits: 2});
  const currency = new Intl.NumberFormat("en-US", {style: "currency", currency: "USD", maximumFractionDigits: 2});
  const compact = new Intl.NumberFormat("en-US", {style: "currency", currency: "USD", notation: "compact",
    maximumFractionDigits: 2});
  const s = value => value === null ? "Not estimated" : percent.format(value);
  const money = value => value === null ? "Not estimated" : currency.format(value);
  const range = (a, b, f) => a === null || b === null ? "Not estimated" : f(a) + " to " + f(b);
  function element(tag, value, cls) {
    const e = document.createElement(tag);
    if (value !== undefined && value !== null) e.textContent = value;
    if (cls) e.className = cls;
    return e;
  }
  function makePane(selector, extra) {
    const e = element("section", null, "reva-mode-pane " + extra);
    panel.querySelector(selector).append(e);
    return e;
  }
  const toolbar = makePane(".risk-map-toolbar", "reva-state-tools");
  const graph = makePane(".risk-analysis-panel", "reva-state-graphs");
  const overview = makePane(".risk-city-panel", "reva-state-coverage");
  const block = makePane(".risk-block-panel", "reva-state-block");
  const regionSelect = panel.querySelector("#risk-city-select");
  const field = panel.querySelector('label[for="risk-city-select"]');
  field.textContent = "Study area";
  const cityGroup = element("optgroup");
  cityGroup.label = "Pilot cities — block maps and curves";
  for (const o of [...regionSelect.options]) if (o.value !== "__overview__") cityGroup.append(o);
  regionSelect.append(cityGroup);
  const regionalGroup = element("optgroup");
  regionalGroup.label = "17-state study — regional results";
  for (const r of data.regions) regionalGroup.append(new Option(r.name, "reva-state:" + r.code));
  regionSelect.append(regionalGroup);

  const catSelector = element("select");
  catSelector.id = "reva-state-category";
  for (const key of categories) catSelector.append(new Option(labels[key], key));
  const catLabel = element("label");
  catLabel.htmlFor = catSelector.id;
  catLabel.className = "reva-category-field";
  catLabel.append(element("span", "Threshold for the amounts and intervals below"), catSelector);
  const placeBar = element("div", null, "reva-places");
  const toolbarNote = element("p", "Preliminary: project MHHW reference unverified. Region colors show selection, not risk.",
    "reva-state-muted");
  toolbar.append(toolbarNote, placeBar);
  let active = null;
  let currentCategory = "minor";
  let territory = null;
  const layers = new Map();

  if (footprints && typeof L !== "undefined") {
    // Keep the pilot-city pins clickable where a state footprint surrounds them.
    const footprintPane = riskMap.getPane("reva-state-footprints") || riskMap.createPane("reva-state-footprints");
    footprintPane.style.zIndex = "390";
    territory = L.geoJSON(footprints, {
      pane: "reva-state-footprints",
      filter: f => regions.has(f.properties.code),
      style: () => ({color: "#347984", opacity: 0.85, weight: 1.5, fillColor: "#74aeb5", fillOpacity: .22}),
      onEachFeature(f, layer) {
        const {code, name} = f.properties;
        layers.set(code, layer);
        layer.bindTooltip("REVA study area · " + name);
        layer.on("click", () => selectRiskCity("reva-state:" + code));
      }
    });
  }
  // The canvas of the city layers lies above the footprints and takes real mouse events, so
  // footprints never see them. Match a click or hover that no marker or block used to a footprint.
  function footprintAt(event) {
    if (!territory || !riskMap.hasLayer(territory)) return null;
    if (typeof activeRiskCity !== "undefined" && activeRiskCity) return null;
    if (active && riskMap.getZoom() >= 10) return null;
    const point = riskMap.latLngToLayerPoint(event.latlng);
    for (const [code, layer] of layers) if (layer._containsPoint?.(point)) return code;
    return null;
  }
  riskMap.on("click", event => {
    const code = footprintAt(event);
    if (code && (!active || active.code !== code)) selectRiskCity("reva-state:" + code);
  });
  riskMap.on("mousemove", event => {
    const code = footprintAt(event);
    map.style.cursor = code && (!active || active.code !== code) ? "pointer" : "";
  });
  function paint(code) {
    if (!territory) return;
    for (const [id, layer] of layers) {
      const selected = id === code || code === "all_17";
      // At block zoom the footprint keeps its outline but stops tinting the blocks and basemap.
      layer.setStyle({color: selected ? "#075861" : "#347984", weight: selected ? 2.3 : 1.5,
        fillOpacity: active && (riskMap.getZoom() >= 10 || workbench.classList.contains("reva-state-values")) ? .03 :
          selected ? .38 : .20,
        fillColor: selected ? "#41a2a2" : "#82b6bd"});
    }
  }

  function graphHeader(parent, heading, note) {
    parent.append(element("h2", heading, "reva-state-heading"));
    if (note) parent.append(element("p", note, "reva-state-muted"));
  }
  function bar(lo, hi, aria) {
    const track = element("div", null, "reva-track");
    track.setAttribute("aria-label", aria);
    track.setAttribute("role", "img");
    if (lo !== null && hi !== null) {
      const faint = element("i", null, "reva-bar-upper");
      const strong = element("i", null, "reva-bar-lower");
      faint.style.width = Math.max(0, Math.min(1, hi)) * 100 + "%";
      strong.style.width = Math.max(0, Math.min(1, lo)) * 100 + "%";
      track.append(faint, strong);
    }
    return track;
  }
  function line(title, text) {
    const row = element("div", null, "reva-state-row");
    row.append(element("span", title), element("strong", text));
    return row;
  }
  function sampleText(v, fmt) {
    return fmt(v[0]) + " · 95% hazard-sampling interval: " + range(v[1], v[2], fmt);
  }
  function table(headers, rows) {
    const container = element("div", null, "reva-state-scroll");
    const t = element("table", null, "reva-state-table");
    const head = element("thead");
    const top = element("tr");
    for (const h of headers) {
      const cell = element("th", h);
      cell.scope = "col";
      top.append(cell);
    }
    head.append(top);
    const body = element("tbody");
    for (const [name, ...rest] of rows) {
      const row = element("tr");
      const title = element("th", name);
      title.scope = "row";
      row.append(title, ...rest.map(x => element("td", x)));
      body.append(row);
    }
    t.append(head, body);
    container.append(t);
    return container;
  }
  function renderGraphs(g) {
    graph.replaceChildren();
    graphHeader(graph, g.name + " · consequence graphs",
      "1979–2022 CORA · common block coverage · not datum-matched");
    const [lowShare, highShare] = g.categories.minor.share.map(a => a[0]);
    if (lowShare !== null && highShare !== null) {
      graph.append(element("p", "Between " + s(lowShare) + " and " + s(highShare) + " of the modeled flood cost in " +
        (g.code === "all_17" ? "the 17 states" : g.name) + " comes from water levels below the Minor threshold.",
      "reva-state-lead"));
    }
    graph.append(element("h3", "Modeled consequence below each threshold"));
    for (const k of categories) {
      const [lo, hi] = g.categories[k].share.map(a => a[0]);
      graph.append(line(labels[k], range(lo, hi, s)),
        bar(lo, hi, labels[k] + " below-threshold share: " + range(lo, hi, s)));
    }
    graph.append(element("p", "Dark bar: lower hydraulic share bound. Light end: upper bound.",
      "reva-state-muted"));
    const r = g.categories[currentCategory];
    graph.append(catLabel, element("h3", labels[currentCategory] + " threshold · conditional modeled amounts"));
    const max = Math.max(...[...r.below, ...r.atOrAbove].map(a => a[0] ?? 0));
    for (let j = 0; j < 2; j++) {
      const below = r.below[j][0], above = r.atOrAbove[j][0];
      const section = element("div", null, "reva-state-endpoint");
      section.append(element("strong", sides[j]),
        line("Below", below === null ? "Not estimated" : compact.format(below)),
        bar(max > 0 && below !== null ? below / max : null, max > 0 && below !== null ? below / max : null,
          "Below: " + money(below)),
        line("At or above", above === null ? "Not estimated" : compact.format(above)),
        bar(max > 0 && above !== null ? above / max : null, max > 0 && above !== null ? above / max : null,
          "At or above: " + money(above)));
      graph.append(section);
    }
    graph.append(element("p", "USD as modeled; not annual damages. Bars use a shared amount scale within this view.",
      "reva-state-muted"));
    const details = element("details");
    details.append(element("summary", "Exact amounts and hazard-sampling intervals"),
      table(["Bound", "Below", "At or above"], sides.map((name, j) =>
        [name, sampleText(r.below[j], money), sampleText(r.atOrAbove[j], money)])));
    graph.append(details);
    if (g.code === "all_17") renderStateRanking();
  }
  // Pooled view only: every state's modeled cost on one scale, as a way into each state.
  function renderStateRanking() {
    const total = (m, i) => m.below[i][0] === null || m.atOrAbove[i][0] === null ? null : m.below[i][0] + m.atOrAbove[i][0];
    const rows = data.regions.filter(r => r.code !== "all_17").map(r =>
      ({r, lo: total(r.categories.minor, 0), hi: total(r.categories.minor, 1)}))
      .sort((a, b) => (b.hi ?? 0) - (a.hi ?? 0));
    const top = Math.max(0, ...rows.map(x => x.hi ?? 0));
    graph.append(element("h3", "States by modeled flood cost"),
      element("p", "Lower to upper hydraulic bound, as modeled; not annual damages. Click a state to open it.",
        "reva-state-muted"));
    for (const {r, lo, hi} of rows) {
      const row = element("button", null, "reva-rank-row");
      row.type = "button";
      const known = top > 0 && lo !== null && hi !== null;
      row.append(element("span", r.name),
        bar(known ? lo / top : null, known ? hi / top : null, r.name + ": " + range(lo, hi, money)),
        element("strong", range(lo, hi, v => compact.format(v))));
      row.addEventListener("click", () => selectRiskCity("reva-state:" + r.code));
      graph.append(row);
    }
  }
  // Places of the selected state that the published block tiles cover; a click zooms to their blocks.
  let placeRequest = 0;
  async function renderPlaces(code) {
    const request = ++placeRequest;
    placeBar.replaceChildren();
    const list = window.REVA_PLACES?.[code];
    if (!list || !mapLayers?.hasBlocksAt) {
      if (code === "all_17") {
        placeBar.append(element("span",
          "Choose a state to list its places, or click a shaded square on the map to zoom in to the blocks.",
          "reva-state-muted"));
      }
      return;
    }
    const pilots = typeof riskLayers === "undefined" ? {} : riskLayers;
    const covered = await Promise.all(list.map(p => pilots[p[3]] ? true : mapLayers.hasBlocksAt(code, p[1], p[2])));
    if (request !== placeRequest) return;
    placeBar.append(element("span", "Go to", "reva-places-label"));
    const whole = element("button", "Whole state");
    whole.type = "button";
    whole.addEventListener("click", () => {
      const bounds = layers.get(code)?.getBounds();
      if (bounds?.isValid()) riskMap.fitBounds(bounds, {padding: [16, 16], maxZoom: 8, animate: false});
    });
    placeBar.append(whole);
    list.forEach(([name, lat, lon, pilot], i) => {
      if (!covered[i]) return;
      const button = element("button", pilots[pilot] ? name + " · cost map" : name, pilots[pilot] ? "reva-place-pilot" : "");
      button.type = "button";
      button.title = pilots[pilot] ? "Open the pilot-city map with the expected cost of every block" :
        "Zoom to the Census blocks around " + name;
      button.addEventListener("click", () => {
        if (pilots[pilot]) selectRiskCity(pilot);
        else riskMap.setView([lat, lon], 12, {animate: false});
      });
      placeBar.append(button);
    });
  }
  function renderCoverage(g) {
    overview.replaceChildren();
    graphHeader(overview, "Census block coverage", g.name + " · " +
      counts.format(g.common) + " common blocks for comparisons across all three categories");
    overview.append(table(["Threshold", "Compared", "Assignment gap", "Datum verified"],
      categories.map(k => {
        const v = g.categories[k].support;
        return [labels[k], counts.format(v.compared), counts.format(v.threshold), counts.format(v.matched)];
      })));
    const gaps = g.categories.minor.support;
    overview.append(element("p", counts.format(g.blocks) + " blocks in scope · " +
      counts.format(g.inventory) + " with inventoried assets · " + counts.format(gaps.terrain) +
      " terrain gaps · " + counts.format(gaps.cost) + " cost gaps.", "reva-state-muted"));
  }
  const sampleInfo = element("div");
  const form = element("form", null, "reva-state-form");
  const file = element("input"), geoid = element("input"), submit = element("button", "Find block");
  const lookupStatus = element("p", null, "reva-state-muted");
  lookupStatus.setAttribute("role", "status");
  const lookup = element("div");
  file.id = "reva-state-block-file";
  file.type = "file";
  file.accept = ".csv,.gz,application/gzip,text/csv";
  file.required = true;
  geoid.id = "reva-state-block-geoid";
  geoid.type = "text";
  geoid.inputMode = "numeric";
  geoid.pattern = "[0-9]{15}";
  geoid.maxLength = 15;
  geoid.required = true;
  const labelfile = element("label", "REVA block export (.csv or .csv.gz)");
  const labelid = element("label", "15-digit Census GEOID");
  labelfile.htmlFor = file.id;
  labelid.htmlFor = geoid.id;
  labelfile.append(file);
  labelid.append(geoid);
  submit.type = "submit";
  form.append(labelfile, labelid, submit);
  const publish = element("button", "Save map value files for publishing");
  publish.type = "button";
  const publishStatus = element("p", null, "reva-state-muted");
  publishStatus.setAttribute("role", "status");
  const lookupWrap = element("details");
  lookupWrap.append(element("summary", "REVA results file: block lookup and map values"),
    element("p", "Select nominal_block_threshold_results.csv.gz to color the blocks from it and to look up every " +
      "value of a block (click a block, or enter a GEOID with leading zeros). The file stays in this browser.",
      "reva-state-muted"), form, lookupStatus, lookup,
    element("p", "To color the blocks for every visitor, save the map value files (one per state plus index.json, " +
      "cost-carrying blocks only) and add them to docs/assessment/map-data/values/ in the repository.", "reva-state-muted"),
    publish, publishStatus);

  // The page colors state blocks from published value files, or from the file opened here.
  file.addEventListener("change", () => document.dispatchEvent(new Event("reva-results-file")));
  publish.addEventListener("click", async () => {
    const tools = window.REVABlockValues;
    if (!file.files[0] || !tools) {
      publishStatus.textContent = "Choose the REVA results file first.";
      return;
    }
    publish.disabled = true;
    try {
      const sets = await tools.build(file.files[0], text => { publishStatus.textContent = text; });
      let blocks = 0;
      const save = async (name, blob) => {
        const uri = URL.createObjectURL(blob);
        const a = element("a");
        a.href = uri;
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(uri), 5000);
        await new Promise(done => setTimeout(done, 300));
      };
      for (const [code, set] of sets) {
        blocks += set.count;
        await save(code + ".bin", await tools.encode(set));
      }
      await save("index.json", tools.indexFile(sets.keys()));
      publishStatus.textContent = "Saved " + sets.size + " state files and index.json with " + counts.format(blocks) +
        " cost-carrying blocks. Move them all to docs/assessment/map-data/values/ and publish.";
    } catch (error) {
      publishStatus.textContent = error.message;
    } finally {
      publish.disabled = false;
    }
  });
  const methods = element("details");
  const exportButton = element("button", "Download state summaries");
  exportButton.type = "button";
  methods.append(element("summary", "Methods and aggregate data"),
    element("p", "The 17-state results use the 44-year empirical above-MHHW CORA record and the unchanged spatial Minor, Moderate and Major project elevations. The mapped shapes are simplified study-domain footprints, not block coverage. City graphs use their own case-study methodology. These preliminary summaries do not establish warning accuracy, threshold direction, or adaptation benefits."),
    exportButton);
  block.append(lookupWrap, sampleInfo, methods);

  function renderSampling(g) {
    const r = g.categories[currentCategory];
    sampleInfo.replaceChildren();
    graphHeader(sampleInfo, "Hazard-sampling intervals",
      labels[currentCategory] + " · " + data.draws.toLocaleString() +
      " paired complete-year draws for each hydraulic bound");
    sampleInfo.append(table(["Bound", "Below share", "95% hazard-sampling interval"],
      sides.map((name, i) => [name, s(r.share[i][0]), range(r.share[i][1], r.share[i][2], s)])));
  }
  function render(g) {
    renderGraphs(g);
    renderCoverage(g);
    renderSampling(g);
    panel.querySelector(".risk-current").textContent =
      g.name + " · original project thresholds · " + counts.format(g.assets) + " assets in common subset";
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!file.files[0]) return;
    submit.disabled = true;
    lookup.replaceChildren();
    lookupStatus.textContent = "Searching locally…";
    const cat = currentCategory;
    try {
      const r = await utils.findBlock(file.files[0], geoid.value.trim());
      if (!r) { lookupStatus.textContent = "That GEOID is not in the selected file."; return; }
      lookupStatus.textContent = "Block " + r.GEOID + " · " + labels[cat] + " project threshold · not datum-matched";
      const parse = k => r[k] === "" || r[k] === undefined || !Number.isFinite(Number(r[k])) ? null : Number(r[k]);
      lookup.append(table(["Bound", "Below", "At or above"],
        ["path_min", "stage_max"].map((name, i) => [sides[i],
          ...["below", "at_or_above"].map(zone => sampleText(utils.metricColumns(name, zone, cat).map(parse), money))])));
      if (r[cat + "_disposition"] === "no_valid_category_assignment") {
        lookup.append(element("p", "Missing or conflicting original threshold.", "reva-state-muted"));
      }
    } catch (error) { lookupStatus.textContent = error.message; }
    finally { submit.disabled = false; }
  });
  exportButton.addEventListener("click", () => {
    const uri = URL.createObjectURL(new Blob([utils.aggregateCSV(data)], {type: "text/csv;charset=utf-8"}));
    const a = element("a");
    a.href = uri;
    a.download = "reva-regional-nominal-summary-" + data.version + ".csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(uri), 1000);
  });
  const mapLayers = window.REVAMapLayers?.attach(riskMap, toolbar, (blockID) => {
    if (!active) return;
    geoid.value = blockID;
    if (file.files[0]) {
      lookupWrap.open = true;
      form.requestSubmit();
    } else {
      lookup.replaceChildren();
      lookupStatus.textContent = "Block " + blockID + " selected. Open your REVA results file to view every value.";
    }
    document.dispatchEvent(new CustomEvent("reva-block", {detail: {id: blockID}}));
  });
  catSelector.addEventListener("change", () => {
    currentCategory = catSelector.value;
    lookup.replaceChildren();
    lookupStatus.textContent = "";
    if (active) render(active);
    window.REVADashboard?.refresh();
  });

  window.REVAStateMap = {
    layers: mapLayers,
    file: () => file.files[0] || null,
    note(text) { toolbarNote.textContent = "Preliminary: project MHHW reference unverified. " + text; },
    repaint() { if (active) paint(active.code); },
    has(code) { return regions.has(code); },
    show(code) {
      const g = regions.get(code);
      if (!g) return;
      active = g;
      workbench.classList.add("reva-state-mode");
      regionSelect.value = "reva-state:" + code;
      lookup.replaceChildren();
      lookupStatus.textContent = "";
      if (territory) {
        if (!riskMap.hasLayer(territory)) riskMap.addLayer(territory);
        paint(code);
        const bounds = code === "all_17" ? territory.getBounds() : layers.get(code)?.getBounds();
        if (bounds?.isValid()) riskMap.fitBounds(bounds, {padding: [16, 16], maxZoom: 8, animate: false});
      }
      render(g);
      mapLayers?.show(code);
      void renderPlaces(code);
    },
    leave(visible) {
      active = null;
      placeRequest++;
      placeBar.replaceChildren();
      mapLayers?.leave();
      workbench.classList.remove("reva-state-mode");
      if (!territory) return;
      if (visible && !riskMap.hasLayer(territory)) riskMap.addLayer(territory);
      if (!visible && riskMap.hasLayer(territory)) riskMap.removeLayer(territory);
      paint(null);
    }
  };
  function fromHash() {
    const hash = window.location.hash.slice(1);
    const code = hash.startsWith("state=") ? hash.slice(6) : (hash === "regional-results" ? "all_17" : null);
    if (!code || !regions.has(code)) return false;
    selectRiskCity("reva-state:" + code);
    return true;
  }
  riskMap.on("zoomend", () => { if (active) paint(active.code); });
  window.addEventListener("hashchange", fromHash);
  panel.querySelector('a[href="#state=all_17"]')?.addEventListener("click", event => {
    event.preventDefault();
    selectRiskCity("reva-state:all_17");
  });
  if (!fromHash()) window.REVAStateMap.leave(regionSelect.value === "__overview__");
}());
