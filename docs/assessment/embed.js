/* Mount the regional results in the city-map document. No iframe or second app. */
(function () {
  "use strict";
  const markup = "    <section class=\"intro\" aria-labelledby=\"title\">\n      <div>\n        <p class=\"eyebrow\">Risk-Informed Coastal Flood Threshold Assessment</p>\n        <h2 id=\"title\" class=\"regional-title\">17-state threshold assessment</h2>\n        <p class=\"lead\">Explore modeled direct flood consequences below and at or above the original Minor, Moderate, and Major project thresholds in 17 Atlantic and Gulf states.</p>\n        <p class=\"metadata\">Hourly CORA · <span id=\"years\">1979–2022</span> · <span id=\"version\">December 16, 2026</span></p><p class=\"regional-links\"><a href=\"#map-dashboard\">Back to map and city graphs</a> · <a href=\"#block-lookup\">Block lookup</a> · <a href=\"#methods\">Methods and data</a></p>\n      </div>\n      <aside class=\"notice\" aria-label=\"Scientific status\">\n        <span class=\"label\">Preliminary · Datum not verified</span>\n        <p>The project files report elevations relative to MHHW, but their exact spatial tidal reference and epoch have not been verified. The thresholds are unchanged. These comparisons do not establish that a threshold is too high or too low.</p>\n      </aside>\n    </section>\n    <section aria-labelledby=\"results-heading\">\n      <div class=\"section-head\">\n        <div><p class=\"eyebrow\">Coverage and comparisons</p><h2 id=\"results-heading\">Regional results</h2></div>\n        <label class=\"region-field\" for=\"region\">Select a state or the full study area\n          <select id=\"region\"><option value=\"all_17\">All 17 states</option></select>\n        </label>\n      </div>\n      <noscript><p class=\"notice\">Enable JavaScript to explore the state and block results. The datum and methodology notes below remain available.</p></noscript>\n      <p id=\"page-error\" class=\"notice\" role=\"alert\" hidden>The regional data could not be loaded. Check that the assessment files are in the same folder.</p>\n      <div class=\"stats\" id=\"statistics\" aria-label=\"Study coverage\"></div>\n      <p class=\"footnote\" id=\"coverage-note\" aria-live=\"polite\"></p>\n      <div class=\"result-grid\">\n        <section class=\"panel\" aria-labelledby=\"share-heading\">\n          <h3 id=\"share-heading\">Share of consequence below each threshold</h3>\n          <p class=\"muted\">All three categories use the same set of blocks. The dark bar reaches the lower hydraulic share bound; the lighter segment reaches the upper bound.</p>\n          <div class=\"plot-scale\" aria-hidden=\"true\"><span>0%</span><span>25%</span><span>50%</span><span>75%</span><span>100%</span></div>\n          <div id=\"share-chart\" class=\"share-chart\"></div>\n          <p class=\"footnote\">This is the modeled consequence split, not a measure of warning accuracy or impact severity.</p>\n        </section>\n        <section class=\"panel\" aria-labelledby=\"support-heading\">\n          <h3 id=\"support-heading\">Support by threshold</h3>\n          <p class=\"muted\">Individual category counts on inventoried blocks. A block may support one category but not another.</p>\n          <div class=\"scroller\">\n            <table>\n              <caption class=\"sr-only\">Comparison support, missing inputs and datum matches for each threshold</caption>\n              <thead><tr><th scope=\"col\">Category</th><th scope=\"col\">Compared</th><th scope=\"col\">Threshold gap</th><th scope=\"col\">Datum verified</th></tr></thead>\n              <tbody id=\"category-support\"></tbody>\n            </table>\n          </div>\n          <p id=\"gap-note\" class=\"footnote\"></p>\n        </section>\n      </div>\n      <section class=\"panel wide-panel\" aria-labelledby=\"uncertainty-heading\">\n        <h3 id=\"uncertainty-heading\">Hydraulic bounds and hazard-sampling intervals</h3>\n        <p class=\"muted\">Each hydraulic endpoint has its own 95% interval from 1,000 paired complete-year draws. These are not intervals for total uncertainty.</p>\n        <div class=\"scroller\">\n          <table>\n            <caption class=\"sr-only\">Below-threshold share with separate hazard-sampling intervals for each hydraulic bound</caption>\n            <thead><tr><th scope=\"col\">Category</th><th scope=\"col\">Lower share bound <span class=\"sub\">and 95% sampling interval</span></th>\n              <th scope=\"col\">Upper share bound <span class=\"sub\">and 95% sampling interval</span></th></tr></thead>\n            <tbody id=\"share-intervals\"></tbody>\n          </table>\n        </div>\n        <details>\n          <summary>View modeled amounts below and at or above each threshold</summary>\n          <p class=\"muted\">USD as modeled; source price years are not harmonized. Amounts sum source-local conditional consequences over the common block subset. They are not annual damage or losses from one regional event.</p>\n          <div class=\"scroller\">\n            <table>\n              <caption class=\"sr-only\">Conditional consequence with the hazard-sampling interval, by side of threshold and hydraulic bound</caption>\n              <thead><tr><th scope=\"col\">Category</th><th scope=\"col\">Hydraulic bound</th><th scope=\"col\">Below threshold</th><th scope=\"col\">At or above</th></tr></thead>\n              <tbody id=\"amounts\"></tbody>\n            </table>\n          </div>\n        </details>\n      </section>\n    </section>\n    <section class=\"panel wide-panel\" aria-labelledby=\"coverage-heading\">\n      <h2 id=\"coverage-heading\">Coverage by state</h2>\n      <p class=\"muted\">Select a state to view its results. “Common” means the block supports all three preliminary comparisons. A block without inventoried assets is not automatically a verified zero-loss block.</p>\n      <div class=\"scroller\">\n        <table>\n          <caption class=\"sr-only\">Census block and common comparison coverage by state</caption>\n          <thead><tr><th scope=\"col\">Area</th><th scope=\"col\">All blocks</th><th scope=\"col\">Inventoried</th><th scope=\"col\">Common</th><th scope=\"col\">Common share of inventoried</th></tr></thead>\n          <tbody id=\"state-coverage\"></tbody>\n        </table>\n      </div>\n    </section>\n    <section id=\"block-lookup\" class=\"panel wide-panel\" aria-labelledby=\"lookup-heading\">\n      <h2 id=\"lookup-heading\">Look up a Census block</h2>\n      <p class=\"muted\">Use the full REVA export, <code>nominal_block_threshold_results.csv.gz</code> (or the uncompressed CSV), and its 15-digit Census GEOID. The file is read in this browser only; no data are uploaded or stored by this page.</p>\n      <form id=\"lookup-form\">\n        <label for=\"block-file\">REVA block results file\n          <input id=\"block-file\" type=\"file\" accept=\".csv,.gz,application/gzip,text/csv\" required>\n        </label>\n        <label for=\"block-id\">15-digit Census GEOID\n          <input id=\"block-id\" type=\"text\" inputmode=\"numeric\" pattern=\"[0-9]{15}\" maxlength=\"15\" placeholder=\"Include leading zeros\" required>\n        </label>\n        <button id=\"lookup-button\" type=\"submit\">Find block</button>\n      </form>\n      <p id=\"lookup-message\" role=\"status\"></p>\n      <div id=\"block-results\"></div>\n    </section>\n    <section id=\"methods\" class=\"panel wide-panel\" aria-labelledby=\"methods-heading\">\n      <h2 id=\"methods-heading\">Methods and interpretation</h2>\n      <div class=\"methods\">\n        <div><h3>Hazard and exposure</h3><p>Non-detrended hourly CORA water levels for 1979–2022, conditional on hours above source-local mean higher high water (MHHW). Direct monetary consequences are aggregated to Census blocks within 19 study domains. Values cover structures, contents, vehicles, and documented interruption components. Population and welfare are separate.</p></div>\n        <div><h3>Bounds, not a single loss number</h3><p>The lower bound uses proven hydraulic connections; the upper bound allows physically possible connections. Complete-year resampling uses the same years for the two consequence portions and both hydraulic bounds. Terrain, damage functions, exposure, threshold reference, and impact criteria can add uncertainty not represented by the hazard intervals.</p></div>\n        <div><h3>Original thresholds</h3><p>Minor uses the original spatial HTF predictions. Moderate and Major use the original project bias-corrected 50th-percentile values. Comparisons are made separately. These are not substituted operational station-warning levels or proposed replacements.</p></div>\n        <div><h3>Evidence limits</h3><p>Missing terrain, model-depth support, or threshold assignments are labeled rather than set to zero. A modeled zero is not an observed absence of impacts. Datum matching and independent impact-severity evidence are needed for a threshold-performance verdict. No extrapolated historical probabilities or adaptation benefits are included here.</p></div>\n      </div>\n      <p class=\"footnote\">The city maps are a separate analysis with different modeling choices, including the Boston reference Gaussian KDE. They are not part of the 17-state totals.</p>\n      <button id=\"download-summary\" type=\"button\" class=\"secondary\">Download aggregate results CSV</button>\n    </section>";
  const main = document.createElement("main");
  const map = document.querySelector(".folium-map");
  const panel = document.querySelector(".reva-risk-panel");
  const workbench = document.createElement("section");
  workbench.id = "map-dashboard";
  workbench.className = "reva-workbench";
  workbench.setAttribute("aria-label", "Coastal map and city risk graphs");
  const regional = document.createElement("section");
  regional.id = "regional-results";
  regional.className = "reva-regional";
  regional.setAttribute("aria-labelledby", "title");
  const content = document.createElement("div");
  content.className = "wrap";
  content.innerHTML = markup;
  regional.append(content);
  document.documentElement.classList.add("reva-integrated");
  if (map && panel) {
    map.before(main);
    main.append(workbench, regional);
    workbench.append(map, panel);
    const graphs = panel.querySelector(".risk-analysis-panel");
    if (graphs) {
      const quick = document.createElement("aside");
      quick.className = "reva-regional-quick";
      quick.setAttribute("aria-label", "Preliminary regional results");
      quick.innerHTML = '<div class="reva-quick-head"><strong>17-state results</strong>' +
        '<a href="#regional-results">All regional graphs and data</a></div>' +
        '<label for="reva-quick-region">Region · preliminary project thresholds' +
        '<select id="reva-quick-region"></select></label>' +
        '<div id="reva-quick-shares" aria-label="Modeled share below threshold"></div>';
      graphs.prepend(quick);
    }
    // The generated Folium layout pins the map to the viewport. In the
    // integrated dashboard it belongs to a scrollable grid instead.
    for (const [prop, value] of Object.entries({
      position: "relative", inset: "auto", left: "auto", top: "auto",
      width: "100%", height: "100%", minHeight: "0"
    })) {
      const name = prop.replace(/[A-Z]/g, s => "-" + s.toLowerCase());
      map.style.setProperty(name, value, "important");
    }
    const mapInstance = typeof riskMap !== "undefined" ? riskMap : null;
    if (mapInstance) {
      requestAnimationFrame(() => mapInstance.invalidateSize({pan: false}));
      if (typeof ResizeObserver === "function") {
        const observer = new ResizeObserver(() => mapInstance.invalidateSize({pan: false}));
        observer.observe(map);
      }
    }
  } else {
    main.append(regional);
    document.body.append(main);
  }
  const hash = window.location.hash.slice(1);
  if (["regional-results", "block-lookup", "methods"].includes(hash)) {
    requestAnimationFrame(() => document.getElementById(hash)?.scrollIntoView());
  }
}());
