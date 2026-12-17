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
  function svg(tag, attrs, text) {
    const e = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attrs || {})) e.setAttribute(key, value);
    if (text !== undefined) e.textContent = text;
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
      name: categoryNames[i], color: theme(colors.categories)[i],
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
  function stateValue(i, metric) {
    const v = stateSet.v, o = 7 * i;
    const value = metric === "risk_below_minor" ? v[o + 1] : metric === "risk_minor" ? v[o + 3] - v[o + 1] :
      metric === "risk_moderate" ? v[o + 5] - v[o + 3] : metric === "risk_major" ? v[o + 6] : v[o];
    return value < 0 ? 0 : value;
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
      return {name: categoryNames[k], color: theme(colors.categories)[k], value: value > 0 ? value : 0,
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
  relabel("risk-cost-level-select", "Water level", ["At the Minor threshold", "At the Moderate threshold",
    "At the Major threshold", "At the highest level on record"]);
  const metricLabel = riskPanel.querySelector(".risk-map-metric-group .risk-control-label");
  if (metricLabel) metricLabel.textContent = "Color blocks by expected cost in";
  const allRanges = riskPanel.querySelector('button[data-metric="probabilistic_risk"]');
  if (allRanges) allRanges.textContent = "All ranges";
  for (const [id, text] of [["risk-show-nodes", " Water-level nodes (CORA)"],
    ["risk-show-threshold-points", " Threshold points"], ["risk-show-thresholds", " Show threshold lines"]]) {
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

  // Right-hand panel: the selected block, or guidance when nothing is selected.
  const analysis = riskPanel.querySelector(".risk-analysis-panel");
  const detail = el("div", "dash-detail");
  const empty = el("div", "dash-empty");
  const block = el("div", "dash-block");
  const heading = riskPanel.querySelector(".risk-curve-heading");
  const subheading = riskPanel.querySelector(".risk-curve-subheading");
  const clear = el("button", "dash-clear", "Close block");
  clear.type = "button";
  const head = el("div", "dash-block-head");
  const headText = el("div");
  headText.append(heading, subheading);
  head.append(headText, clear);
  const tiles = el("div", "dash-tiles");
  const statusNote = el("p", "dash-status");
  const rangeSection = el("section", "dash-section");
  const bars = riskPanel.querySelector(".risk-bars");
  rangeSection.append(el("h3", null, "Expected cost by flood range"),
    el("p", "dash-muted", "Which water levels this block's expected cost comes from."), bars);
  const damageSection = el("section", "dash-section");
  const levelSelect = riskPanel.querySelector("#risk-cost-level-select");
  const levelField = el("div", "dash-inline-field");
  levelField.append(riskPanel.querySelector('label[for="risk-cost-level-select"]'), levelSelect);
  const damageChart = riskPanel.querySelector(".risk-cost-donut");
  damageChart.setAttribute("aria-label", "Modeled damage by type at the chosen water level");
  damageSection.append(el("h3", null, "What is damaged"), levelField, damageChart,
    riskPanel.querySelector(".risk-cost-note"));
  const curveSection = el("section", "dash-section");
  const curveChart = riskPanel.querySelector(".risk-curve-chart");
  const curveWrap = el("div", "dash-curve-wrap");
  const curveTip = el("div", "dash-tip dash-curve-tip");
  curveTip.hidden = true;
  curveWrap.append(curveChart, curveTip);
  curveSection.append(el("h3", null, "Why: how often × how costly"),
    el("p", "dash-muted", "Likelihood of each water level, the damage it causes, and their product. " +
      "The product is what adds up to the expected cost."),
    curveWrap, riskPanel.querySelector(".risk-curve-controls"), riskPanel.querySelector(".risk-curve-note"));
  block.append(head, tiles, statusNote, rangeSection, damageSection, curveSection);
  detail.append(empty, block);
  analysis.prepend(detail);
  for (const old of analysis.querySelectorAll(":scope > .risk-section-title, :scope > .risk-section-help, " +
    ":scope > .risk-curve-legend, :scope > .risk-status-key")) old.hidden = true;

  // Bottom right: highest-cost blocks of a city, or the study areas to choose from.
  const blockPanel = riskPanel.querySelector(".risk-block-panel");
  for (const old of blockPanel.querySelectorAll(":scope > :not(.reva-mode-pane)")) old.hidden = true;
  const rank = el("div", "dash-rank");
  blockPanel.prepend(rank);

  const cityPanel = riskPanel.querySelector(".risk-city-panel");
  cityPanel.querySelector(".risk-section-title").textContent = "Expected cost by flood range · pilot cities";
  cityPanel.querySelector(".risk-section-help").textContent =
    "Share of each city's expected flood cost that falls in each water-level range. Click a city to open it.";
  const cityLegend = cityPanel.querySelector(".risk-category-legend");

  clear.addEventListener("click", () => {
    if (context().kind === "state") {
      stateSelected = -1;
      if (stateMap && stateMap.layers && stateMap.layers.clearSelection) stateMap.layers.clearSelection();
      renderDetail();
      renderRank();
      return;
    }
    activeRiskSelection = null;
    activeRiskLayer = null;
    restyleRisk();
    updateRiskSelection();
  });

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

  /* ---------- pilot-city comparison ---------- */

  // Dark or white text, whichever reads better on a fill.
  function inkOn(hex) {
    const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map(c => c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.3 ? "#0b2545" : "#ffffff";
  }
  function stackOf(parts, total, labels) {
    const stack = el("div", "dash-stack");
    for (const part of parts) {
      if (!(part.value > 0)) continue;
      const share = part.value / total;
      const piece = el("i");
      piece.style.width = 100 * share + "%";
      piece.style.background = part.color;
      piece.title = part.name + ": " + pct(share) + " · " + money(part.value);
      if (labels && share >= 0.12) {
        const label = el("b", null, pct(share));
        label.style.color = inkOn(part.color);
        piece.append(label);
      }
      stack.append(piece);
    }
    return stack;
  }
  window.drawCityComparison = function () {
    const host = riskPanel.querySelector(".risk-city-comparison");
    host.replaceChildren();
    let shown = [];
    for (const name of Object.keys(riskSpecs)) {
      const {parts, total} = citySplit(name);
      if (parts.length > shown.length) shown = parts;
      const row = el("button", "dash-city-row" + (name === activeRiskCity ? " active" : ""));
      row.type = "button";
      row.append(el("span", "dash-city-name", riskSpecs[name].label),
        total > 0 ? stackOf(parts, total, true) : el("div", "dash-stack"),
        el("span", "dash-city-total", money(total)));
      row.addEventListener("click", () => selectRiskCity(name));
      host.append(row);
    }
    cityLegend.replaceChildren(...shown.map(part => {
      const item = el("span"), swatch = el("i");
      swatch.style.background = part.color;
      item.append(swatch, document.createTextNode(part.name));
      return item;
    }));
    cityLegend.append(el("span", "dash-legend-end", "Right: total expected cost"));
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

  window.drawRiskBars = function (values, mode) {
    const total = riskValue(values, "probabilistic_risk", mode, activeRiskDomain);
    const parts = split(values, mode, total);
    drawBars(parts);
  };
  function drawBars(parts) {
    const sum = parts.reduce((s, part) => s + part.value, 0);
    bars.replaceChildren();
    for (const part of parts) {
      const share = sum > 0 ? part.value / sum : 0;
      const row = el("div", "dash-bar-row");
      const track = el("div", "dash-track"), fill = el("i");
      fill.style.width = 100 * share + "%";
      fill.style.background = part.color;
      track.append(fill);
      row.append(el("span", null, part.name), track, el("span", "dash-bar-value",
        part.missing ? "Not estimated" : pct(share) + " · " + money(part.value)));
      bars.append(row);
    }
  }
  function small(label, value, note) {
    const t = el("div", "dash-tile");
    t.append(el("div", "dash-kpi-label", label), el("div", "dash-tile-value", value));
    if (note) t.append(el("div", "dash-kpi-note", note));
    return t;
  }
  // A state block uses the same detail panel as a pilot-city block, without the curves.
  function renderStateDetail() {
    drawCurveChart(null);
    drawCostDonut(null);
    detail.hidden = !stateSet;
    if (!stateSet) return;
    const i = stateSelected;
    block.hidden = i < 0;
    empty.hidden = !block.hidden;
    if (i < 0) {
      empty.replaceChildren(el("h3", "dash-heading", "Block details"),
        el("p", null, "Colored blocks carry a modeled flood cost. Zoom in with Go to, or click a colored square, " +
          "then click a block. A row in the highest-cost list below the map also opens its block. You will see:"));
      const list = el("ul");
      list.append(el("li", null, "its modeled flood cost"), el("li", null, "how that cost splits across the flood ranges"));
      empty.append(list, el("p", "dash-muted", "Damage types and likelihood curves are available for pilot-city blocks only."));
      return;
    }
    const id = stateSet.id(i);
    heading.textContent = stateName(id.slice(0, 2)) + " · Census block " + id;
    subheading.textContent = "17-state study · lower hydraulic bound · preliminary, not datum-matched";
    statusNote.hidden = false;
    statusNote.textContent = "Damage types and likelihood curves are available for pilot-city blocks only.";
    rangeSection.hidden = false;
    damageSection.hidden = curveSection.hidden = true;
    const total = stateValue(i, "probabilistic_risk"), parts = stateParts(i);
    const order = stateSummary("probabilistic_risk").entries;
    const place = order.findIndex(entry => entry.i === i) + 1;
    tiles.replaceChildren(
      small("Modeled flood cost", money(total), "all flood ranges, as modeled; not annual damage"),
      small("Below the Minor threshold", parts[0].missing || !(total > 0) ? "Not estimated" : pct(parts[0].value / total),
        "of this block's modeled cost"),
      small("Rank", place ? "#" + whole.format(place) + " of " + whole.format(order.length) : "n/a",
        "among blocks with a modeled cost in " + (context().code === "all_17" ? "the 17 states" : stateName(context().code))));
    drawBars(parts);
  }

  window.drawCostDonut = function (feature) {
    const note = riskPanel.querySelector(".risk-cost-note");
    damageChart.replaceChildren();
    note.textContent = "";
    const data = activeRiskCity && feature && riskCurveData[activeRiskCity];
    const record = data && data.blocks[String(feature.GEOID)];
    const raw = record && record.cost_components && record.cost_components[activeRiskCostLevel];
    if (!raw) {
      if (feature && feature.risk_status === "computed") {
        damageChart.setAttribute("viewBox", "0 0 450 40");
        damageChart.append(svg("text", {x: 0, y: 24}, "Damage breakdown unavailable for this block."));
      }
      return;
    }
    const names = ["Structure", "Contents", "Business interruption", "Vehicles", "Population"];
    const values = raw.map((value, i) =>
      activeRiskBiMode === "without_bi" && i === 2 ? 0 : Math.max(0, Number(value || 0)));
    const total = values.reduce((sum, value) => sum + value, 0);
    const levels = {minor: feature.z_minor_mhhw_m, moderate: feature.z_moderate_mhhw_m,
      major: feature.z_major_mhhw_m, maximum: feature.z_max_integrated_mhhw};
    const where = levelSelect.options[levelSelect.selectedIndex].textContent.toLowerCase() +
      " (" + metres(levels[activeRiskCostLevel]) + " above MHHW)";
    if (!(total > 0)) {
      damageChart.setAttribute("viewBox", "0 0 450 40");
      damageChart.append(svg("text", {x: 0, y: 24}, "No modeled damage " + where + "."));
      return;
    }
    const max = Math.max(...values), rowHeight = 27;
    damageChart.setAttribute("viewBox", "0 0 450 " + (names.length * rowHeight + 4));
    names.forEach((name, i) => {
      const y = i * rowHeight + 4, width = 150 * values[i] / max;
      damageChart.append(svg("text", {x: 0, y: y + 14}, name),
        svg("rect", {x: 152, y: y + 3, width: 150, height: 12, rx: 3, class: "dash-svg-track"}));
      if (width > 0) {
        damageChart.append(svg("rect", {x: 152, y: y + 3, width: Math.max(2, width), height: 12, rx: 3, fill: theme(colors.bar)}));
      }
      damageChart.append(svg("text", {x: 448, y: y + 14, "text-anchor": "end", class: "dash-svg-value"},
        pct(values[i] / total) + " · " + money(values[i])));
    });
    note.textContent = "Total modeled damage " + where + ": " + money(total) +
      (activeRiskBiMode === "without_bi" ? ", business interruption excluded." : ".");
  };

  // Three aligned panels on one water-level axis: likelihood, damage, and their product.
  window.drawCurveChart = function (feature) {
    const note = riskPanel.querySelector(".risk-curve-note");
    curveChart.replaceChildren();
    curveChart.onmousemove = curveChart.onmouseleave = null;
    curveTip.hidden = true;
    note.textContent = "";
    heading.textContent = "";
    subheading.textContent = "";
    if (!activeRiskCity || !feature) return;
    const cityNames = {Boston: "Boston, MA", Atlantic_City: "Atlantic City, NJ", Galveston: "Galveston, TX",
      Mobile: "Mobile, AL", Key_West: "Key West, FL"};
    heading.textContent = (cityNames[activeRiskCity] || activeRiskCity.replaceAll("_", " ")) +
      " · Census block " + String(feature.GEOID);
    const data = riskCurveData[activeRiskCity];
    const record = feature.risk_status === "computed" && data && data.blocks[String(feature.GEOID)];
    if (!record || !data.nodes[record.node]) return;
    subheading.textContent = "Water levels from CORA node " + record.node;

    const z = data.z.map(Number);
    const density = data.nodes[record.node].map(value => Math.max(0, Number(value)));
    const cost = record[activeRiskBiMode].map(Number);
    const product = cost.map((value, i) => value * density[i]);
    const support = Number(data.node_zmax[record.node]);
    const minor = Number(feature.z_minor_mhhw_m), moderate = Number(feature.z_moderate_mhhw_m),
      major = Number(feature.z_major_mhhw_m);
    const start = activeRiskDomain === "threshold_window" ? 0.9 * minor : activeRiskDomain === "noaa_domain" ? minor : 0;
    const palette = theme(colors.categories);
    const rangeOf = value => value < minor ? 0 : value < moderate ? 1 : value < major ? 2 : 3;
    const counted = value => value >= start - 1e-9;

    const W = 450, left = 8, right = 8, top = 62, panelHeight = 70, gap = 30, plotWidth = W - left - right;
    const zMax = Math.max(...z, 1);
    const x = value => left + plotWidth * value / zMax;
    const barWidth = Math.max(1, plotWidth / z.length - 1.5);
    const H = top + 3 * panelHeight + 2 * gap + 34;
    curveChart.setAttribute("viewBox", "0 0 " + W + " " + H);
    const bottom = top + 3 * panelHeight + 2 * gap;

    if (Number.isFinite(support) && support < zMax) {
      const flip = x(support) > W - 130;
      curveChart.append(svg("rect", {x: x(support), y: top, width: W - right - x(support),
        height: bottom - top, class: "dash-svg-unknown"}),
        svg("text", {x: x(support) + (flip ? -3 : 3), y: 37, "text-anchor": flip ? "end" : "start",
          class: "dash-svg-small"}, "Record ends " + support.toFixed(2) + " m; shaded beyond"));
    }
    const panels = [
      {title: "How often · likelihood of each water level", values: density, kind: "bars",
        format: value => value.toFixed(value < 0.1 ? 3 : 2)},
      {title: "How costly · damage at that water level", values: cost, kind: "line",
        format: value => money(value)},
      {title: "Expected cost contribution · often × costly", values: product, kind: "bars",
        format: value => money(value) + " per m"}
    ];
    panels.forEach((panel, n) => {
      const y0 = top + n * (panelHeight + gap), base = y0 + panelHeight;
      // The product panel is scaled to the water levels that are counted; uncounted bars are dimmed and clipped.
      const scaled = n === 2 ? panel.values.filter((value, i) => counted(z[i]) && z[i] <= support) : panel.values;
      const max = Math.max(...scaled, 0) > 0 ? Math.max(...scaled) : Math.max(...panel.values, 1e-12);
      const y = value => base - (panelHeight - 4) * Math.min(1, value / max);
      curveChart.append(svg("text", {x: left, y: y0 - 6, class: "dash-svg-title"}, panel.title),
        svg("text", {x: W - right, y: y0 - 6, "text-anchor": "end", class: "dash-svg-small"},
          (n === 2 && start > 0 ? "peak counted " : "peak ") + panel.format(max)));
      if (panel.kind === "bars") {
        panel.values.forEach((value, i) => {
          if (!(value > 0)) return;
          const height = Math.max(0.6, base - y(value));
          curveChart.append(svg("rect", {x: x(z[i]) - barWidth / 2, y: base - height, width: barWidth, height,
            fill: palette[rangeOf(z[i])], opacity: n === 2 && !counted(z[i]) ? 0.25 : 1}));
        });
      } else {
        const path = panel.values.map((value, i) => (i ? "L" : "M") + x(z[i]).toFixed(1) + "," + y(value).toFixed(1)).join(" ");
        curveChart.append(svg("path", {d: path, class: "dash-svg-line"}));
      }
      curveChart.append(svg("line", {x1: left, x2: W - right, y1: base, y2: base, class: "dash-svg-axis"}));
    });
    if (activeShowRiskThresholds) {
      [[minor, "Minor"], [moderate, "Moderate"], [major, "Major"]].forEach(([value, name], i) => {
        if (!Number.isFinite(value) || value > zMax) return;
        const flip = x(value) > W - 110;
        curveChart.append(svg("line", {x1: x(value), x2: x(value), y1: 4 + i * 9, y2: bottom, class: "dash-svg-threshold"}),
          svg("text", {x: x(value) + (flip ? -3 : 3), y: 10 + i * 9, "text-anchor": flip ? "end" : "start",
            class: "dash-svg-small"}, name + " " + value.toFixed(2) + " m"));
      });
    }
    const step = zMax > 4 ? 1 : 0.5;
    for (let tick = 0; tick <= zMax + 1e-9; tick += step) {
      curveChart.append(svg("line", {x1: x(tick), x2: x(tick), y1: bottom, y2: bottom + 4, class: "dash-svg-axis"}),
        svg("text", {x: x(tick), y: bottom + 15, "text-anchor": tick === 0 ? "start" : "middle", class: "dash-svg-small"},
          tick.toFixed(1)));
    }
    curveChart.append(svg("text", {x: W / 2, y: H - 3, "text-anchor": "middle", class: "dash-svg-small"},
      "Water level above MHHW (m)"));
    const guideLine = svg("line", {y1: top, y2: bottom, class: "dash-svg-guide", visibility: "hidden"});
    curveChart.append(guideLine);

    curveChart.onmousemove = event => {
      const box = curveChart.getBoundingClientRect();
      const level = ((event.clientX - box.left) / box.width * W - left) / plotWidth * zMax;
      let i = 0;
      z.forEach((value, k) => { if (Math.abs(value - level) < Math.abs(z[i] - level)) i = k; });
      guideLine.setAttribute("x1", x(z[i]));
      guideLine.setAttribute("x2", x(z[i]));
      guideLine.setAttribute("visibility", "visible");
      curveTip.replaceChildren(
        el("div", "dash-tip-title", z[i].toFixed(2) + " m above MHHW · " + categoryNames[rangeOf(z[i])]),
        el("div", null, "Likelihood density: " + panels[0].format(density[i])),
        el("div", null, "Damage at this level: " + money(cost[i])),
        el("div", null, "Contribution: " + money(product[i]) + " per m"),
        el("div", "dash-muted", z[i] > support ? "Beyond the water-level record" :
          counted(z[i]) ? "Counted in the expected cost" : "Not counted with the current setting"));
      curveTip.hidden = false;
      const wrap = curveWrap.getBoundingClientRect();
      const tipLeft = event.clientX - wrap.left + 14;
      curveTip.style.left = Math.max(0, Math.min(wrap.width - curveTip.offsetWidth, tipLeft)) + "px";
      curveTip.style.top = Math.max(0, event.clientY - wrap.top - curveTip.offsetHeight - 10) + "px";
    };
    curveChart.onmouseleave = () => {
      guideLine.setAttribute("visibility", "hidden");
      curveTip.hidden = true;
    };

    const lower = activeRiskMetric === "risk_major" ? major : activeRiskMetric === "risk_moderate" ? moderate :
      activeRiskMetric === "risk_minor" ? minor : null;
    if (Number.isFinite(lower) && Number.isFinite(support) && support <= lower) {
      note.textContent = "The " + riskMetricLabels[activeRiskMetric] + " range starts at " + lower.toFixed(2) +
        " m, above the highest water level on record here (" + support.toFixed(2) +
        " m). It has no likelihood estimate, which is not the same as zero hazard.";
    }
  };

  function renderDetail() {
    const view = context();
    const p = activeRiskSelection;
    if (view.kind === "state") {
      renderStateDetail();
      return;
    }
    detail.hidden = false;
    block.hidden = !(view.kind === "city" && p);
    empty.hidden = !block.hidden;
    if (block.hidden) {
      empty.replaceChildren();
      if (view.kind === "city") {
        empty.append(el("h3", "dash-heading", "Block details"),
          el("p", null, "Click a block on the map, or a row in the highest-cost list, to see:"));
        const list = el("ul");
        list.append(el("li", null, "its expected flood cost and flood thresholds"),
          el("li", null, "how that cost splits across the flood ranges"),
          el("li", null, "what is damaged: structure, contents, business interruption, vehicles, population"),
          el("li", null, "the likelihood and damage curves behind the number"));
        empty.append(list);
      } else {
        empty.append(el("h3", "dash-heading", "Start here"));
        const steps = el("ol");
        steps.append(el("li", null, "Choose a study area: a pin or a shaded state on the map, the Study area list, or a card below the map."),
          el("li", null, "In a pilot city, the map colors each Census block by its expected flood cost. Switch the flood range above the map."),
          el("li", null, "Click a block to see where its cost comes from."),
          el("li", null, "A state works the same way: blocks that carry a modeled cost are colored; pick a place to zoom in."));
        empty.append(steps, el("p", "dash-muted",
          "Expected flood cost is the damage modeled at each water level multiplied by how often that level occurs. " +
          "The dashboard shows how much of it falls below, between and above the Minor, Moderate and Major thresholds."));
        const more = el("button", "dash-link", "What do the terms mean?");
        more.type = "button";
        more.addEventListener("click", () => guide.showModal());
        empty.append(more);
      }
      drawCurveChart(null);
      drawCostDonut(null);
      return;
    }
    drawCurveChart(p);
    const status = statusText(p, "probabilistic_risk");
    const computed = p.risk_status === "computed";
    statusNote.hidden = !status;
    statusNote.textContent = status ? status + "." : "";
    rangeSection.hidden = damageSection.hidden = curveSection.hidden = !computed;
    tiles.replaceChildren();
    if (!computed) return;
    const total = riskValue(p, "probabilistic_risk", activeRiskBiMode, activeRiskDomain);
    tiles.append(
      small("Expected flood cost", money(total), "business interruption " +
        (activeRiskBiMode === "with_bi" ? "included" : "excluded")),
      small("Flood thresholds", metres(p.z_minor_mhhw_m) + " · " + metres(p.z_moderate_mhhw_m) + " · " +
        metres(p.z_major_mhhw_m), "Minor · Moderate · Major, above MHHW"),
      small("Highest level on record", metres(p.z_max_integrated_mhhw), "above MHHW at this block's node"));
    drawRiskBars(p, activeRiskBiMode);
    drawCostDonut(p);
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
