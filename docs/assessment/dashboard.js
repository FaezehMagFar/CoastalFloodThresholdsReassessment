/* Presentation layer of the dashboard: headline numbers, plain-language labels, a map
   legend in dollars, rankings and readable block charts. It reads the results that
   risk_dashboard.py embeds in the page and replaces only how they are drawn. */
(function () {
  "use strict";
  if (typeof riskMap === "undefined" || typeof riskSpecs === "undefined" ||
      typeof riskPanel === "undefined" || !riskPanel || !window.REVA_COLORS) return;

  const colors = window.REVA_COLORS;
  const regional = window.REVA_ASSESSMENT;
  const select = riskPanel.querySelector("#risk-city-select");
  const categoryNames = ["Below Minor", "Minor", "Moderate", "Major"];
  const rangeMetrics = ["risk_below_minor", "risk_minor", "risk_moderate", "risk_major"];
  const metricNames = {
    probabilistic_risk: "all flood ranges", risk_below_minor: "the Below Minor range",
    risk_minor: "the Minor range", risk_moderate: "the Moderate range", risk_major: "the Major range"
  };
  const domainNames = {
    threshold_window: "water levels from 10% below Minor upward",
    noaa_domain: "water levels at or above Minor",
    full_domain: "all modeled water levels above MHHW (diagnostic)"
  };
  const whole = new Intl.NumberFormat("en-US");
  const dark = () => document.documentElement.dataset.revaTheme === "dark";
  const theme = set => set[dark() ? "dark" : "light"];
  const pct = share => (100 * share).toFixed(share > 0 && share < 0.1 ? 1 : 0) + "%";
  const exactShare = value => (100 * value).toFixed(1) + "%";
  // On the street and imagery basemaps the cost colors are thinner, so roads and buildings show through.
  const fillStrength = () => (riskMap.getContainer().dataset.revaBasemap || "gray") === "gray" ? 0.9 : 0.6;
  const metres = value => Number.isFinite(Number(value)) ? Number(value).toFixed(2) + " m" : "n/a";

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  function context() {
    if (activeRiskCity) return {kind: "city", city: activeRiskCity};
    if (select.value.startsWith("reva-state:")) return {kind: "state", code: select.value.slice(11)};
    return {kind: "overview"};
  }

  /* ---------- numbers behind the views ---------- */

  const blockCache = {}, metricCache = {};
  function cityBlocks(city) {
    if (!blockCache[city]) {
      const list = [];
      riskLayers[city].blocks.eachLayer(layer => {
        const p = layer.feature && layer.feature.properties;
        if (p) list.push({p, layer});
      });
      blockCache[city] = list;
    }
    return blockCache[city];
  }
  // Positive block values of one map metric, with the five equal-count class breaks.
  function metricSummary(city, metric, mode, domain) {
    const key = [city, metric, mode, domain].join("|");
    if (metricCache[key]) return metricCache[key];
    const entries = [];
    let total = 0;
    for (const {p, layer} of cityBlocks(city)) {
      if (p.risk_status !== "computed" || selectedRangeOutsideKdeSupport(p, metric)) continue;
      const value = riskValue(p, metric, mode, domain);
      if (value > 0) { entries.push({p, layer, value}); total += value; }
    }
    entries.sort((a, b) => b.value - a.value);
    const n = entries.length;
    const breaks = n ? [0.8, 0.6, 0.4, 0.2].map(q => entries[Math.min(n - 1, Math.floor(q * n))].value) : [];
    return (metricCache[key] = {entries, total, breaks});
  }
  const classOf = (value, breaks) => breaks.reduce((n, limit) => n + (value >= limit ? 1 : 0), 0);

  // Expected cost split by flood range. In the diagnostic full domain the part below
  // the 10% band is shown too, so the pieces add up to the total on screen.
  function split(values, mode, total) {
    const parts = visibleRiskCategoryIndices().map(i => ({
      name: categoryNames[i], color: riskBarPalette[i],
      value: Math.max(0, riskValue(values, riskCategories[i], mode, activeRiskDomain))
    }));
    if (activeRiskDomain === "full_domain" && Number.isFinite(total)) {
      const rest = total - parts.reduce((sum, part) => sum + part.value, 0);
      if (rest > 0.5) parts.unshift({name: "Lower water levels", color: theme(colors.rest), value: rest});
    }
    return parts;
  }
  function citySplit(city) {
    const total = metricSummary(city, "probabilistic_risk", activeRiskBiMode, activeRiskDomain).total;
    const parts = split(riskSpecs[city].sums[activeRiskBiMode], "with_bi", total);
    return {parts, total: parts.reduce((sum, part) => sum + part.value, 0)};
  }

  /* ---------- 17-state blocks, drawn like a pilot city ---------- */

  // Values come from the published per-state files, or from the results file the reader opens.
  const valueTools = window.REVABlockValues, stateMap = window.REVAStateMap;
  const workbench = document.querySelector(".reva-workbench");
  const stateCodes = regional ? regional.regions.map(r => r.code).filter(code => code !== "all_17") : [];
  const stateName = code => ((regional && regional.regions.find(r => r.code === code)) || {}).name || code;
  let stateSet = null, stateSource = "", stateKey = null, stateSelected = -1, stateCache = {};

  // A block's modeled cost in one flood range. NaN means not estimated, never zero.
  function setValue(set, i, metric) {
    const v = set.v, o = 7 * i;
    const value = metric === "risk_below_minor" ? v[o + 1] : metric === "risk_minor" ? v[o + 3] - v[o + 1] :
      metric === "risk_moderate" ? v[o + 5] - v[o + 3] : metric === "risk_major" ? v[o + 6] : v[o];
    return value < 0 ? 0 : value;
  }
  const stateValue = (i, metric) => setValue(stateSet, i, metric);
  // Modeled cost of a whole set in each of the four flood ranges.
  function sumsOf(set) {
    return rangeMetrics.map(metric => {
      let sum = 0;
      for (let i = 0; i < set.count; i++) {
        const value = setValue(set, i, metric);
        if (value > 0) sum += value;
      }
      return sum;
    });
  }
  function stateSummary(metric) {
    if (stateCache[metric]) return stateCache[metric];
    const entries = [];
    let total = 0;
    for (let i = 0; i < stateSet.count; i++) {
      const value = stateValue(i, metric);
      if (value > 0) { entries.push({i, value}); total += value; }
    }
    entries.sort((a, b) => b.value - a.value);
    const n = entries.length;
    const breaks = n ? [0.8, 0.6, 0.4, 0.2].map(q => entries[Math.min(n - 1, Math.floor(q * n))].value) : [];
    return (stateCache[metric] = {entries, total, breaks});
  }
  function stateParts(i) {
    return rangeMetrics.map((metric, k) => {
      const value = stateValue(i, metric);
      return {name: categoryNames[k], color: riskBarPalette[k], value: value > 0 ? value : 0,
        missing: Number.isNaN(value)};
    });
  }
  function useStateSet(set, source) {
    stateSet = set;
    stateSource = source;
    stateCache = {};
    stateSelected = -1;
    if (workbench) workbench.classList.toggle("reva-state-values", !!set);
    if (stateMap && stateMap.repaint) stateMap.repaint();
  }
  let fileFor = null, fileRows = null;
  const fileSets = new Map();
  function fromFile(code, file) {
    if (fileFor !== file) {
      fileFor = file;
      fileRows = window.REVARegionalData.costBlocks(file);
      fileSets.clear();
    }
    if (!fileSets.has(code)) {
      fileSets.set(code, fileRows.then(states => {
        const state = states.get(code);
        return state ? valueTools.assemble(code, state.rows, {evaluated: state.evaluated}) : null;
      }));
    }
    return fileSets.get(code);
  }
  // Load the block values that belong to the state on screen, once per state and file.
  function syncState() {
    const view = context();
    const ready = view.kind === "state" && valueTools && stateMap && stateMap.layers && stateMap.layers.setPaint;
    const file = ready ? stateMap.file() : null;
    const key = ready ? view.code + "|" + (file ? [file.name, file.size, file.lastModified].join(":") : "") : null;
    if (key === stateKey) return;
    stateKey = key;
    useStateSet(null, "");
    if (!key) return;
    const code = view.code;
    stateMap.note("Loading the block values…");
    (async () => {
      let set = null, source = "";
      if (file && code !== "all_17") {
        stateMap.note("Reading the blocks of " + stateName(code) + " from your results file…");
        set = await fromFile(code, file);
        source = "your results file";
      }
      if (!set) {
        const codes = code === "all_17" ? stateCodes : [code];
        const found = (await Promise.all(codes.map(c => valueTools.load(c)))).filter(Boolean);
        if (found.length) set = code === "all_17" ? valueTools.merge(found, code) : found[0];
        source = "";
      }
      if (stateKey !== key) return;
      useStateSet(set, source);
      if (set) {
        stateMap.note((set.demo ? "DEMO VALUES, not REVA results. " : "") + "Only the " + whole.format(set.count) +
          " blocks with a modeled flood cost are drawn" + (source ? ", from " + source : "") + ".");
      } else {
        stateMap.note(file && code === "all_17" ? "Open one state to color its blocks from your results file." :
          file ? "Your results file has no cost-carrying blocks for " + stateName(code) + "." :
          "Per-block values are not published yet, so blocks are outlines only. " +
          "Choose a REVA results file below the map to color them.");
      }
      refresh();
      renderDetail();
    })().catch(error => {
      if (stateKey === key) stateMap.note("Block values could not load: " + error.message);
    });
  }
  function tipStack(box, parts) {
    const shown = parts.filter(part => part.value > 0);
    const sum = shown.reduce((s, part) => s + part.value, 0);
    if (!(sum > 0)) return;
    const stack = el("div", "dash-stack dash-stack-small");
    for (const part of shown) {
      const piece = el("i");
      piece.style.width = 100 * part.value / sum + "%";
      piece.style.background = part.color;
      stack.append(piece);
    }
    const largest = shown.reduce((a, b) => b.value > a.value ? b : a, shown[0]);
    box.append(stack, el("div", "dash-muted", "Mostly " + largest.name + " (" + pct(largest.value / sum) + ")"));
  }
  function stateTooltip(id) {
    const box = el("div", "dash-tip-body");
    box.append(el("div", "dash-tip-title", "Census block " + id));
    const i = stateSet ? stateSet.index.get(id) : undefined;
    if (i === undefined) return box;
    const value = stateValue(i, activeRiskMetric);
    box.append(el("div", "dash-tip-value", Number.isNaN(value) ? "Not estimated" : value > 0 ? money(value) : "No modeled cost"),
      el("div", "dash-muted", "modeled cost in " + metricNames[activeRiskMetric]));
    tipStack(box, stateParts(i));
    box.append(el("div", "dash-tip-hint", "Click for details"));
    return box;
  }
  // Hand the map its colors: one class per block, the same five classes the legend shows.
  function paintState() {
    const layers = stateMap && stateMap.layers;
    if (!layers || !layers.setPaint) return;
    if (context().kind !== "state" || !stateSet) {
      layers.setPaint(null);
      return;
    }
    const set = stateSet, metric = activeRiskMetric, summary = stateSummary(metric), ramp = theme(colors.ramp);
    const edge = dark() ? "#0f151c" : "#ffffff", fill = fillStrength();
    const cls = new Int8Array(set.count).fill(-1);
    for (const {i, value} of summary.entries) cls[i] = classOf(value, summary.breaks);
    layers.setPaint({
      key: set,
      style(id) {
        const i = set.index.get(id);
        if (i === undefined) return false;
        if (cls[i] >= 0) return {fillColor: ramp[cls[i]], color: edge, weight: 0.3, opacity: 1, fillOpacity: fill};
        return Number.isNaN(stateValue(i, metric)) ?
          {fillColor: "#8a939c", color: edge, weight: 0.35, opacity: 1, fillOpacity: 0.62} :
          {fillColor: "#ffffff", color: "#9aa4ae", weight: 0.4, opacity: 1, fillOpacity: 0};
      },
      tooltip: stateTooltip,
      selected: {color: dark() ? "#ffffff" : "#111111", weight: 3, opacity: 1},
      cells: {zoom: set.cellZoom, x: set.cx, y: set.cy, cls, colors: ramp}
    });
  }

  /* ---------- page furniture ---------- */

  const title = riskPanel.querySelector(".risk-panel-title");
  const subtitle = riskPanel.querySelector(".risk-panel-subtitle");
  const studyLink = subtitle.querySelector("a");
  title.textContent = "Coastal Flood Threshold Reassessment";
  subtitle.textContent = "How much expected flood cost falls below, between and above the Minor, Moderate and Major flood thresholds";
  if (studyLink) {
    studyLink.textContent = "17-state study";
    subtitle.append(" · ", studyLink);
  }
  function relabel(id, text, options) {
    const label = riskPanel.querySelector('label[for="' + id + '"]');
    if (label) label.textContent = text;
    const field = riskPanel.querySelector("#" + id);
    if (field && options) [...field.options].forEach((o, i) => { if (options[i]) o.textContent = options[i]; });
  }
  relabel("risk-bi-select", "Business interruption losses", ["Included", "Excluded"]);
  relabel("risk-domain-select", "Water levels counted", ["From 10% below Minor upward",
    "At or above Minor only", "All modeled levels above MHHW (diagnostic)"]);
  const metricLabel = riskPanel.querySelector(".risk-map-metric-group .risk-control-label");
  if (metricLabel) metricLabel.textContent = "Color blocks by expected cost in";
  const allRanges = riskPanel.querySelector('button[data-metric="probabilistic_risk"]');
  if (allRanges) allRanges.textContent = "All ranges";
  for (const [id, text] of [["risk-show-nodes", " Water-level nodes (CORA)"],
    ["risk-show-threshold-points", " Threshold points"]]) {
    const box = riskPanel.querySelector("#" + id);
    if (box && box.parentElement) box.parentElement.replaceChildren(box, document.createTextNode(text));
  }

  const guide = el("dialog", "dash-guide");
  guide.innerHTML =
    '<form method="dialog"><h2>How to read this dashboard</h2>' +
    '<p><b>Expected flood cost</b> combines two things for every Census block: the damage modeled at each water ' +
    'level, and how often that water level occurs in the record. Multiplying them and adding up over water levels ' +
    'gives the expected cost. It is conditional on water above MHHW; it is not an annual damage estimate.</p>' +
    '<p>The dashboard then asks <b>where that cost sits relative to the flood thresholds</b>. A large share below ' +
    'the Minor threshold means much of the modeled cost comes from water levels below the lowest flood category.</p>' +
    '<dl>' +
    '<dt>MHHW</dt><dd>Mean Higher High Water, the average of each day\'s higher high tide. All water levels here are heights above it.</dd>' +
    '<dt>Minor, Moderate, Major</dt><dd>The flood-category thresholds (also written HFT, ModFT and MajFT). ' +
    '"Below Minor" is the band from 10% below the Minor threshold up to it.</dd>' +
    '<dt>Water levels counted</dt><dd>Which part of the water-level range is added up: from 10% below Minor upward ' +
    '(default), only at or above Minor, or every modeled level above MHHW.</dd>' +
    '<dt>Business interruption</dt><dd>Income lost while a business is closed. Include or exclude it to see its effect.</dd>' +
    '<dt>CORA node</dt><dd>A point of NOAA\'s Coastal Ocean Reanalysis, which supplies the hourly water levels (1979–2022) for nearby blocks.</dd>' +
    '<dt>Highest level on record</dt><dd>The top of the water-level record at a block\'s node (the KDE support). ' +
    'A flood range that starts above it has no likelihood estimate; it is shown as "above the record", not as zero.</dd>' +
    '<dt>Hydraulic bounds</dt><dd>The 17-state study reports each result as a range, from a lower to an upper hydraulic bound.</dd>' +
    '<dt>State maps</dt><dd>A state draws only the Census blocks that carry a modeled flood cost, colored by the lower ' +
    'hydraulic bound. Zoomed out, small squares stand in for the blocks, each in the color of its highest-cost block.</dd>' +
    '<dt>FIM</dt><dd>Flood inundation map: the modeled extent of connected flooding.</dd>' +
    '</dl>' +
    '<p class="dash-muted">Pilot-city and 17-state results use different methods and are not pooled. ' +
    '17-state results are preliminary and not datum-matched.</p>' +
    '<button value="close">Close</button></form>';
  document.body.append(guide);
  const guideButton = el("button", "dash-guide-button", "? Guide");
  guideButton.type = "button";
  guideButton.addEventListener("click", () => guide.showModal());
  riskPanel.querySelector("#risk-theme-toggle").before(guideButton);

  const kpis = el("div", "dash-kpis");
  kpis.setAttribute("aria-live", "polite");
  riskPanel.append(kpis);

  // Every study area, a state included, uses the page's own panels and charts.
  const part = selector => riskPanel.querySelector(selector);
  const cityPanel = part(".risk-city-panel");

  // Added under the page's block panel: highest-cost blocks, or the study areas to choose from.
  const blockPanel = part(".risk-block-panel");
  const rank = el("div", "dash-rank");
  const selectedText = blockPanel.querySelector(":scope > .risk-selected");
  if (selectedText) selectedText.after(rank); else blockPanel.prepend(rank);

  // The 17-state tables stay below the shared panels, folded away while a state shows its blocks.
  for (const [selector, label] of [[".reva-state-graphs", "State totals by threshold"],
    [".reva-state-coverage", "Census block coverage"], [".reva-state-block", "Find a block in a results file"]]) {
    const pane = part(selector);
    if (!pane) continue;
    const more = el("button", "dash-more", label);
    more.type = "button";
    more.setAttribute("aria-expanded", "false");
    more.addEventListener("click", () => more.setAttribute("aria-expanded", String(pane.classList.toggle("dash-open"))));
    pane.before(more);
  }

  /* ---------- headline numbers ---------- */

  function tile(label, value, note) {
    const t = el("div", "dash-kpi");
    t.append(el("div", "dash-kpi-label", label), el("div", "dash-kpi-value", value), el("div", "dash-kpi-note", note));
    return t;
  }
  function boundsText(lower, upper, format) {
    return lower === null || upper === null ? "Not estimated" : format(lower) + " – " + format(upper);
  }
  function renderKpis() {
    const view = context();
    kpis.replaceChildren();
    if (view.kind === "city") {
      const spec = riskSpecs[view.city];
      const summary = metricSummary(view.city, activeRiskMetric, activeRiskBiMode, activeRiskDomain);
      const top = summary.entries.slice(0, 10).reduce((sum, entry) => sum + entry.value, 0);
      const parts = citySplit(view.city);
      const largest = parts.parts.reduce((a, b) => b.value > a.value ? b : a, parts.parts[0]);
      kpis.append(
        tile("Expected flood cost · " + spec.label, money(summary.total),
          "in " + metricNames[activeRiskMetric] + " · " + whole.format(summary.entries.length) + " of " +
          whole.format(spec.computed) + " evaluated blocks carry a cost"),
        tile("Largest share", parts.total > 0 ? largest.name + " · " + pct(largest.value / parts.total) : "No cost",
          "of the city's expected cost across flood ranges"),
        tile("Concentration", summary.total > 0 ? pct(top / summary.total) : "n/a",
          "of this cost comes from the 10 highest-cost blocks"),
        tile("Census blocks", whole.format(spec.computed) + " evaluated",
          whole.format(spec.dry) + " stay dry · " + whole.format(spec.water) + " water-only, excluded"));
    } else if (view.kind === "state" && regional) {
      const g = regional.regions.find(r => r.code === view.code);
      if (!g) return;
      const minor = g.categories.minor;
      const totals = [0, 1].map(i => minor.below[i][0] === null || minor.atOrAbove[i][0] === null ?
        null : minor.below[i][0] + minor.atOrAbove[i][0]);
      kpis.append(
        tile("Census blocks · " + g.name, whole.format(g.blocks),
          stateSet ? whole.format(stateSet.count) + " carry a modeled cost and are drawn on the map" :
            whole.format(g.common) + " compared across all three thresholds"),
        tile("Inventoried assets", whole.format(g.assets), "buildings and other assets in the compared blocks"),
        tile("Modeled flood cost", boundsText(totals[0], totals[1], money),
          "lower – upper hydraulic bound · as modeled, not annual damage"),
        tile("Below the Minor threshold", boundsText(minor.share[0][0], minor.share[1][0], exactShare),
          "share of modeled cost · preliminary, not datum-matched"));
    } else {
      const cities = Object.keys(riskSpecs);
      kpis.append(
        tile("Pilot cities", String(cities.length), "with block-level expected-cost maps and curves"),
        tile("Blocks evaluated in pilot cities",
          whole.format(cities.reduce((sum, name) => sum + riskSpecs[name].computed, 0)),
          "each with a likelihood curve and a damage curve"));
      const all = regional && regional.regions.find(r => r.code === "all_17");
      if (all) {
        kpis.append(
          tile("17-state study", whole.format(all.blocks) + " blocks",
            whole.format(all.assets) + " inventoried assets · " + regional.years.join("–") + " water levels"),
          tile("Below the Minor threshold",
            boundsText(all.categories.minor.share[0][0], all.categories.minor.share[1][0], exactShare),
            "share of modeled cost in the 17 states · preliminary"));
      }
    }
  }

  /* ---------- map: classes, legend, hover ---------- */

  window.riskStyle = function (feature, metric, cityName, mode) {
    const p = feature.properties || {};
    const edge = dark() ? "#0f151c" : "#ffffff";
    if (p.risk_status === "water_only_census_block") return {fillColor: "#ffffff", color: edge, weight: 0.2, fillOpacity: 0};
    if (p.risk_status === "outside_fim_support") return {fillColor: "#8a939c", color: edge, weight: 0.35, fillOpacity: 0.62};
    if (p.risk_status !== "computed") return {fillColor: dark() ? "#3a4652" : "#e6e9ec", color: edge, weight: 0.3, fillOpacity: 0.7};
    if (selectedRangeOutsideKdeSupport(p, metric)) return {fillColor: colors.outsideRecord, color: edge, weight: 0.3, fillOpacity: 0.72};
    const value = riskValue(p, metric, mode, activeRiskDomain);
    if (!(value > 0)) return {fillColor: "#ffffff", color: "#9aa4ae", weight: 0.3, fillOpacity: 0};
    const breaks = metricSummary(cityName, metric, mode, activeRiskDomain).breaks;
    return {fillColor: theme(colors.ramp)[classOf(value, breaks)], color: edge, weight: 0.3, fillOpacity: fillStrength()};
  };

  function statusText(p, metric) {
    if (p.risk_status === "water_only_census_block") return "Water only, not evaluated";
    if (p.risk_status === "outside_fim_support") return "Outside the flood-model coverage";
    if (p.risk_status !== "computed") {
      return p.risk_status === "unavailable" ? "No result available" : "Stays dry at the modeled water levels";
    }
    if (selectedRangeOutsideKdeSupport(p, metric)) {
      return "This flood range starts above the highest water level on record here";
    }
    return null;
  }
  function blockTooltip(layer) {
    const p = (layer.feature && layer.feature.properties) || {};
    const box = el("div", "dash-tip-body");
    box.append(el("div", "dash-tip-title", "Census block " + p.GEOID));
    const status = statusText(p, activeRiskMetric);
    if (status) {
      box.append(el("div", null, status));
    } else {
      const value = riskValue(p, activeRiskMetric, activeRiskBiMode, activeRiskDomain);
      box.append(el("div", "dash-tip-value", value > 0 ? money(value) : "No expected cost"),
        el("div", "dash-muted", "expected cost in " + metricNames[activeRiskMetric]));
      const total = riskValue(p, "probabilistic_risk", activeRiskBiMode, activeRiskDomain);
      const parts = split(p, activeRiskBiMode, total).filter(part => part.value > 0);
      const sum = parts.reduce((s, part) => s + part.value, 0);
      if (sum > 0) {
        const stack = el("div", "dash-stack dash-stack-small");
        for (const part of parts) {
          const piece = el("i");
          piece.style.width = 100 * part.value / sum + "%";
          piece.style.background = part.color;
          stack.append(piece);
        }
        const largest = parts.reduce((a, b) => b.value > a.value ? b : a, parts[0]);
        box.append(stack, el("div", "dash-muted", "Mostly " + largest.name + " (" + pct(largest.value / sum) + ")"));
      }
    }
    box.append(el("div", "dash-tip-hint", "Click for details"));
    return box;
  }
  for (const name of Object.keys(riskLayers)) {
    riskLayers[name].blocks.unbindTooltip();
    riskLayers[name].blocks.bindTooltip(blockTooltip, {sticky: true, className: "dash-tip", opacity: 1});
  }

  const legend = document.querySelector(".risk-map-legend");
  function renderLegend() {
    if (!legend) return;
    const state = !activeRiskCity && context().kind === "state" && stateSet;
    legend.hidden = !activeRiskCity && !state;
    if (legend.hidden) return;
    const {breaks, entries} = state ? stateSummary(activeRiskMetric) :
      metricSummary(activeRiskCity, activeRiskMetric, activeRiskBiMode, activeRiskDomain);
    const ramp = theme(colors.ramp);
    legend.replaceChildren(el("div", "risk-map-legend-title", state ? "Modeled cost per block" : "Expected cost per block"),
      el("div", "dash-legend-note", "in " + metricNames[activeRiskMetric] + (state ? " · lower bound" : "")));
    const row = (color, text, border) => {
      const item = el("span"), swatch = el("i");
      swatch.style.background = color;
      swatch.style.borderColor = border || color;
      item.append(swatch, document.createTextNode(text));
      return item;
    };
    if (!entries.length) {
      legend.append(el("div", "dash-legend-note", "No block has a cost in this range."));
    } else {
      for (let i = 4; i >= 0; i--) {
        const low = i > 0 ? breaks[i - 1] : null, high = i < 4 ? breaks[i] : null;
        if (low !== null && high !== null && !(high > low)) continue;
        legend.append(row(ramp[i], low === null ? "under " + money(high) :
          high === null ? money(low) + " and up" : money(low) + " – " + money(high)));
      }
      legend.append(el("div", "dash-legend-note", "Five classes with equal numbers of blocks"));
    }
    if (state) {
      legend.append(el("div", "risk-map-legend-divider"), row("transparent", "No cost in this range", "#9aa4ae"),
        row("#8a939c", "Not estimated"), el("div", "dash-legend-note", "Blocks without any modeled cost are not drawn."));
      return;
    }
    legend.append(el("div", "risk-map-legend-divider"), el("div", "risk-map-legend-title", "Other blocks"),
      row(colors.outsideRecord, "Range above the record"), row("transparent", "No expected cost", "#9aa4ae"),
      row(dark() ? "#3a4652" : "#e6e9ec", "Stays dry", "#aab2ba"), row("#8a939c", "Outside flood model"));
  }

  /* ---------- comparison bars: pilot cities, or the states ---------- */

  const cityTitle = cityPanel.querySelector(":scope > .risk-section-title");
  const cityHelp = cityPanel.querySelector(":scope > .risk-section-help");
  const cityLegend = cityPanel.querySelector(":scope > .risk-category-legend");
  const cityText = {title: cityTitle.textContent, help: cityHelp.textContent, legend: cityLegend.innerHTML};
  let comparisonFor = "city";
  const stateSums = new Map();
  let sumsRequested = false;
  function loadStateSums() {
    if (sumsRequested || !valueTools) return;
    sumsRequested = true;
    for (const code of stateCodes) {
      valueTools.load(code).then(set => {
        if (!set) return;
        stateSums.set(code, sumsOf(set));
        if (context().kind === "state") drawCityComparison();
      }).catch(() => { /* that state keeps no row */ });
    }
  }
  // The page draws the city chart. A state gets the same chart with one row per state.
  const originalComparison = drawCityComparison;
  window.drawCityComparison = function () {
    const view = context();
    const wanted = view.kind === "state" && stateSet ? "state" : "city";
    if (wanted !== comparisonFor) {
      comparisonFor = wanted;
      cityTitle.textContent = wanted === "state" ? "State risk contribution by NOAA range (%)" : cityText.title;
      cityHelp.textContent = wanted === "state" ? "Each bar partitions the state's modeled flood cost (lower hydraulic " +
        "bound) across threshold ranges. Click a state to open it." : cityText.help;
      cityLegend.innerHTML = wanted === "state" ?
        cityText.legend.replace(/Below Minor \([^)]*\)/, "Below Minor (Z &lt; HFT)") : cityText.legend;
    }
    const host = part(".risk-city-comparison");
    if (wanted === "city") {
      originalComparison();
      const names = Object.keys(riskSpecs);
      host.querySelectorAll(".risk-city-row").forEach((row, i) => {
        if (!names[i]) return;
        row.classList.add("dash-city-link");
        row.title = "Open " + riskSpecs[names[i]].label;
        row.addEventListener("click", () => selectRiskCity(names[i]));
      });
      return;
    }
    loadStateSums();
    if (view.code !== "all_17" && !stateCache.sums) stateCache.sums = sumsOf(stateSet);
    const rows = stateCodes.map(code => [code, code === view.code ? stateCache.sums : stateSums.get(code)])
      .filter(([, sums]) => sums && sums.some(value => value > 0));
    host.innerHTML = rows.map(([code, sums]) => {
      const total = sums.reduce((a, b) => a + b, 0);
      const segments = sums.map((value, k) => {
        const width = 100 * value / total;
        return '<i style="width:' + width + "%;background:" + riskBarPalette[k] + '" title="' +
          categoryNames[k] + ": " + width.toFixed(1) + '%"></i>';
      }).join("");
      return '<div class="risk-city-row dash-city-link" data-state="' + code + '" title="Open ' + stateName(code) +
        '"><span>' + stateName(code) + '</span><div class="risk-city-stack">' + segments + "</div></div>";
    }).join("");
    host.querySelectorAll(".risk-city-row").forEach(row =>
      row.addEventListener("click", () => selectRiskCity("reva-state:" + row.dataset.state)));
  };

  /* ---------- highest-cost blocks / study-area picker ---------- */

  function renderRank() {
    const view = context();
    rank.replaceChildren();
    if (view.kind === "state") {
      if (!stateSet) return;
      const where = view.code === "all_17" ? "the 17 states" : stateName(view.code);
      const summary = stateSummary(activeRiskMetric);
      rank.append(el("h3", "dash-heading", "Highest-cost blocks in " + where),
        el("p", "dash-muted", "Modeled cost in " + metricNames[activeRiskMetric] +
          ", lower hydraulic bound. Click a row to go to the block."));
      if (!summary.entries.length) {
        rank.append(el("p", "dash-muted", "No block has a modeled cost in this range."));
        return;
      }
      const list = el("ol", "dash-rank-list");
      const max = summary.entries[0].value;
      summary.entries.slice(0, 10).forEach((entry, n) => {
        const id = stateSet.id(entry.i);
        const item = el("li");
        const row = el("button", "dash-rank-row" + (entry.i === stateSelected ? " active" : ""));
        row.type = "button";
        const track = el("span", "dash-track"), fill = el("i");
        fill.style.width = Math.max(1, 100 * entry.value / max) + "%";
        fill.style.background = theme(colors.bar);
        track.append(fill);
        row.append(el("span", "dash-rank-n", String(n + 1)), el("span", "dash-geoid", id), track,
          el("span", "dash-rank-value", money(entry.value)));
        row.title = "Census block " + id + (view.code === "all_17" ? " · " + stateName(id.slice(0, 2)) : "") +
          ": " + money(entry.value);
        row.addEventListener("click", () => stateMap.layers.focus(id, stateSet.place(entry.i)));
        item.append(row);
        list.append(item);
      });
      rank.append(list);
      return;
    }
    if (view.kind === "overview") {
      rank.append(el("h3", "dash-heading", "Choose a study area"),
        el("p", "dash-muted", "Every study area uses the same map and panels. Pilot cities add damage types and likelihood curves."));
      const grid = el("div", "dash-cards");
      for (const name of Object.keys(riskSpecs)) {
        const card = el("button", "dash-card");
        card.type = "button";
        card.append(el("strong", null, riskSpecs[name].label), el("span", "dash-card-value", money(citySplit(name).total)),
          el("span", "dash-muted", whole.format(riskSpecs[name].computed) + " blocks evaluated"));
        card.addEventListener("click", () => selectRiskCity(name));
        grid.append(card);
      }
      const all = regional && regional.regions.find(r => r.code === "all_17");
      if (all && window.REVAStateMap) {
        const card = el("button", "dash-card dash-card-wide");
        card.type = "button";
        card.append(el("strong", null, "17-state study"), el("span", "dash-card-value", whole.format(all.blocks) + " blocks"),
          el("span", "dash-muted", "regional results and the blocks that carry a modeled cost"));
        card.addEventListener("click", () => selectRiskCity("reva-state:all_17"));
        grid.append(card);
      }
      rank.append(grid);
      return;
    }
    const spec = riskSpecs[view.city];
    const summary = metricSummary(view.city, activeRiskMetric, activeRiskBiMode, activeRiskDomain);
    rank.append(el("h3", "dash-heading", "Highest-cost blocks in " + spec.label),
      el("p", "dash-muted", "Expected cost in " + metricNames[activeRiskMetric] + ". Click a row to open the block."));
    if (!summary.entries.length) {
      rank.append(el("p", "dash-muted", "No block has an expected cost in this range."));
      return;
    }
    const list = el("ol", "dash-rank-list");
    const max = summary.entries[0].value;
    summary.entries.slice(0, 10).forEach((entry, i) => {
      const item = el("li");
      const row = el("button", "dash-rank-row" +
        (activeRiskSelection && activeRiskSelection.GEOID === entry.p.GEOID ? " active" : ""));
      row.type = "button";
      const track = el("span", "dash-track"), fill = el("i");
      fill.style.width = Math.max(1, 100 * entry.value / max) + "%";
      fill.style.background = theme(colors.bar);
      track.append(fill);
      row.append(el("span", "dash-rank-n", String(i + 1)), el("span", "dash-geoid", entry.p.GEOID), track,
        el("span", "dash-rank-value", money(entry.value)));
      row.title = "Census block " + entry.p.GEOID + ": " + money(entry.value);
      row.addEventListener("click", () => {
        riskMap.fitBounds(entry.layer.getBounds(), {maxZoom: 15, padding: [90, 90], animate: false});
        entry.layer.fire("click");
      });
      row.addEventListener("mouseenter", () => entry.layer.setStyle({color: dark() ? "#ffffff" : "#111111", weight: 2.5}));
      row.addEventListener("mouseleave", () => {
        entry.layer.setStyle(riskStyle(entry.layer.feature, activeRiskMetric, view.city, activeRiskBiMode));
        markSelected();
      });
      item.append(row);
      list.append(item);
    });
    rank.append(list);
  }

  /* ---------- selected block ---------- */

  function svgLines(svg, y, lines) {
    svg.innerHTML = lines.map((text, k) =>
      '<text x="225" y="' + (y + 18 * k) + '" text-anchor="middle">' + text + "</text>").join("");
  }
  function clearBlockBars() {
    part(".risk-block-stack").innerHTML = "";
    part(".risk-bars").innerHTML = "";
    part(".risk-selected").textContent = "Click a Census block to show its NOAA-range risk contribution.";
  }
  // A state block fills the same panels as a pilot-city block. The 17-state results hold a block's
  // cost by flood range only, so the cost-contributor and curve charts say that their data is missing.
  let stateShown = false;
  function renderStateDetail() {
    if (!stateSet) return;
    stateShown = true;
    const view = context(), i = stateSelected;
    part(".risk-curve-note").textContent = "";
    part(".risk-curve-subheading").textContent = "17-state study | lower hydraulic bound | preliminary, not datum-matched";
    if (i < 0) {
      part(".risk-curve-heading").textContent = stateName(view.code);
      svgLines(part(".risk-cost-donut"), 95, ["Click a colored Census block to show cost contributors."]);
      svgLines(part(".risk-curve-chart"), 118, ["Click a colored Census block to show its curves."]);
      part(".risk-cost-note").textContent = "";
      clearBlockBars();
      return;
    }
    const id = stateSet.id(i), total = stateValue(i, "probabilistic_risk"), parts = stateParts(i);
    const sum = parts.reduce((s, p) => s + p.value, 0);
    const width = p => sum > 0 ? 100 * p.value / sum : 0;
    part(".risk-curve-heading").textContent = stateName(id.slice(0, 2)) + " - Census block " + id;
    svgLines(part(".risk-cost-donut"), 86, ["Cost-component data unavailable.",
      "The 17-state results give a block's cost by flood range only."]);
    svgLines(part(".risk-curve-chart"), 109, ["Curve data unavailable for this block.",
      "Probability and cost curves exist for pilot-city blocks only."]);
    part(".risk-cost-note").textContent = "Block " + id + " | all flood ranges | total " + money(total);
    part(".risk-block-stack").innerHTML = parts.map(p => '<i style="width:' + width(p) + "%;background:" + p.color +
      '" title="' + p.name + ": " + width(p).toFixed(1) + "% | " + money(p.value) + '"></i>').join("");
    part(".risk-bars").innerHTML = parts.map(p => '<div class="risk-bar-row"><span>' + p.name + "</span>" +
      '<div class="risk-bar-track"><div class="risk-bar-fill" style="width:' + width(p) + "%;background:" + p.color +
      '"></div></div><span class="risk-bar-value">' +
      (p.missing ? "Not estimated" : width(p).toFixed(1) + "% | " + money(p.value)) + "</span></div>").join("");
    const order = stateSummary("probabilistic_risk").entries;
    const place = order.findIndex(entry => entry.i === i) + 1;
    part(".risk-selected").innerHTML = "<strong>Block " + id + "</strong><br>Modeled flood cost: " + money(total) +
      " | lower hydraulic bound" + (place ? " | rank " + whole.format(place) + " of " + whole.format(order.length) +
      " in " + (view.code === "all_17" ? "the 17 states" : stateName(view.code)) : "");
  }

  const originalSelection = updateRiskSelection;
  function renderDetail() {
    if (context().kind === "state") {
      renderStateDetail();
      return;
    }
    if (stateShown) {
      // Leaving a state: put the page's own placeholders back before it draws.
      stateShown = false;
      drawCurveChart(null);
      drawCostDonut(null);
      clearBlockBars();
    }
    originalSelection();
  }
  window.updateRiskSelection = renderDetail;

  /* ---------- basemap: gray, streets or imagery ---------- */

  const esri = "https://server.arcgisonline.com/ArcGIS/rest/services/";
  const baseTiles = (service, attribution, options) => L.tileLayer(esri + service + "/MapServer/tile/{z}/{y}/{x}",
    {maxZoom: 20, maxNativeZoom: 19, attribution, ...options});
  const basemaps = {
    gray: {label: "Gray", title: "Plain gray map that follows the light or dark theme", layers: []},
    streets: {label: "Streets", title: "Cities, roads and building footprints",
      layers: [baseTiles("World_Street_Map", "Tiles &copy; Esri, HERE, Garmin, OpenStreetMap contributors")]},
    imagery: {label: "Imagery", title: "Satellite imagery with roads and place names",
      layers: [baseTiles("World_Imagery", "Imagery &copy; Esri, Maxar, Earthstar Geographics"),
        baseTiles("Reference/World_Transportation", "", {zIndex: 2}),
        baseTiles("Reference/World_Boundaries_and_Places", "", {zIndex: 3})]}
  };
  let basemap = "gray";
  try {
    const saved = localStorage.getItem("reva-basemap");
    if (basemaps[saved]) basemap = saved;
  } catch (error) { /* storage unavailable: keep the default */ }
  const basemapButtons = {};
  function applyBasemap() {
    const gray = basemap === "gray";
    // The gray layers belong to the page's theme switch; they are hidden under another basemap.
    const wanted = new Map([[riskLightBasemap, gray && !dark()], [riskDarkBasemap, gray && dark()]]);
    for (const [name, {layers}] of Object.entries(basemaps)) for (const layer of layers) wanted.set(layer, name === basemap);
    // Add before removing: with no basemap on the map, Leaflet would pull the zoom level in.
    for (const [layer, on] of wanted) if (on) layer.addTo(riskMap);
    for (const [layer, on] of wanted) if (!on) riskMap.removeLayer(layer);
    riskMap.getContainer().dataset.revaBasemap = basemap;
    for (const [name, button] of Object.entries(basemapButtons)) {
      button.classList.toggle("active", name === basemap);
      button.setAttribute("aria-pressed", String(name === basemap));
    }
    document.dispatchEvent(new Event("reva-basemap"));
  }
  const basemapControl = L.control({position: "topright"});
  basemapControl.onAdd = function () {
    const box = el("div", "dash-basemap leaflet-control");
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", "Basemap");
    for (const [name, {label, title}] of Object.entries(basemaps)) {
      const button = el("button", null, label);
      button.type = "button";
      button.title = title;
      button.addEventListener("click", () => {
        basemap = name;
        try { localStorage.setItem("reva-basemap", name); } catch (error) { /* not saved */ }
        applyBasemap();
        if (activeRiskCity) restyleRisk(); else refresh();
      });
      basemapButtons[name] = button;
      box.append(button);
    }
    L.DomEvent.disableClickPropagation(box);
    return box;
  };
  basemapControl.addTo(riskMap);

  /* ---------- keep everything in step ---------- */

  const demoBadge = el("div", "dash-demo", "Demo values · not REVA results");
  demoBadge.hidden = true;
  riskMap.getContainer().append(demoBadge);
  function renderStatus() {
    const view = context();
    demoBadge.hidden = !(view.kind === "state" && stateSet && stateSet.demo);
    for (const button of riskPanel.querySelectorAll("button[data-metric]")) {
      button.classList.toggle("active", button.dataset.metric === activeRiskMetric);
    }
    if (view.kind === "state" && stateSet) {
      riskPanel.querySelector(".risk-current").textContent = stateName(view.code) + " · blocks colored by modeled cost in " +
        metricNames[activeRiskMetric] + " · lower hydraulic bound · preliminary, not datum-matched";
    }
    if (!activeRiskCity) return;
    riskPanel.querySelector(".risk-current").textContent = riskSpecs[activeRiskCity].label +
      " · blocks colored by expected cost in " + metricNames[activeRiskMetric] + " · business interruption " +
      (activeRiskBiMode === "with_bi" ? "included" : "excluded") + " · " + domainNames[activeRiskDomain];
  }
  function refresh() {
    syncState();
    paintState();
    renderStatus();
    renderLegend();
    renderKpis();
    renderRank();
    drawCityComparison();
  }
  function markSelected() {
    if (activeRiskLayer) activeRiskLayer.setStyle({color: dark() ? "#ffffff" : "#111111", weight: 3}).bringToFront();
  }
  const originalRestyle = restyleRisk;
  window.restyleRisk = function () {
    originalRestyle();
    markSelected();
    refresh();
  };
  const originalSelect = selectRiskCity;
  window.selectRiskCity = function (name) {
    originalSelect(name);
    if (context().kind === "overview") {
      riskPanel.querySelector(".risk-current").textContent = "Choose a pilot city or a state to begin.";
    }
    refresh();
    renderDetail();
  };
  const originalTheme = setRiskTheme;
  window.setRiskTheme = function (name) {
    originalTheme(name);
    applyBasemap();
    document.dispatchEvent(new Event("reva-theme"));
    if (activeRiskCity) restyleRisk(); else refresh();
    renderDetail();
  };
  window.REVADashboard = {refresh};
  document.addEventListener("reva-block", event => {
    if (!stateSet) return;
    const i = stateSet.index.get(event.detail.id);
    stateSelected = i === undefined ? -1 : i;
    renderDetail();
    renderRank();
  });
  document.addEventListener("reva-results-file", () => {
    refresh();
    renderDetail();
  });

  document.documentElement.classList.add("dash-ready");
  applyBasemap();
  if (context().kind === "overview") {
    riskPanel.querySelector(".risk-current").textContent = "Choose a pilot city or a state to begin.";
  }
  if (activeRiskCity) restyleRisk(); else refresh();
  renderDetail();
}());
