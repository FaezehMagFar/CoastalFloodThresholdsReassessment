# Flood Threshold Evaluations

This repository contains a preview snapshot of the coastal flood-risk assessment pipeline developed for the Flood Threshold Evaluations project.

## Interactive REVA dashboard

The current block-level probabilistic-risk dashboard is deployed through GitHub Pages:

[Open the REVA dashboard](https://faezehmagfar.github.io/CoastalFloodThresholdsReassessment/)

The deployed site is generated from `docs/index.html`. The reusable dashboard source is maintained in `Scripts/REVA/risk_dashboard.py`.

The page opens with headline numbers for the chosen study area. In a pilot city the map colors each Census block by its expected flood cost in five equal-count classes, with the dollar range of each class in the legend. Below the map are the pilot-city comparison by flood range and the ten highest-cost blocks; clicking a block shows its cost by flood range, the cost contributors, and the probability-density and cost curves on a shared water-level axis. **Guide** in the header explains the terms.

Presentation lives in `docs/assessment/dashboard.js` and `dashboard.css`; colors and the places offered in each state are in `docs/assessment/config.js`. These files only change how the embedded results are drawn, so they keep working when `docs/index.html` is regenerated.

## 17-state assessment

The [main dashboard](https://faezehmagfar.github.io/CoastalFloodThresholdsReassessment/) has one **Study area** selector for pilot cities and the 17-state study. Click a pilot-city marker to see its block map and curves, or click a study-area footprint (or choose a state from the same selector) to see that state's coverage, threshold-consequence graphs, and hazard-sampling intervals in the same analysis panels. [All 17 states](https://faezehmagfar.github.io/CoastalFloodThresholdsReassessment/#state=all_17) opens the pooled comparison in the same dashboard. The earlier assessment URL redirects to this view.

**Opening a state:** a state uses the same map, buttons and panels as a pilot city. When block values are available, only the blocks that carry a modeled flood cost are drawn, colored by that cost (lower hydraulic bound) in the same five classes and legend. At state zoom the blocks are shown as small colored squares, each in the color of its highest-cost block, so the pattern is visible at once; zooming in shows the blocks themselves. The flood-range buttons recolor the map, the list below the map gives the ten highest-cost blocks, and clicking a block fills the same four panels as a pilot-city block. The comparison bars list the states instead of the cities. The 17-state results hold a block's cost by flood range only, so the cost-contributor and curve panels say that their data is unavailable for a state block. The state totals, coverage table and block lookup are folded under buttons below the panels. **Go to** lists places in the state; a pilot city in the state opens its own cost map. **All 17 states** shows the whole study the same way.

**Basemap:** the switch at the top right of the map chooses the gray map (follows the light or dark theme), a street map with cities, roads and building footprints, or satellite imagery with road and place labels. On the street and imagery basemaps the cost colors are semi-transparent so the ground shows through. The choice is remembered in the browser.

**Block values for states:** the page reads `docs/assessment/map-data/values/index.json` and one `<state FIPS>.bin` per listed state (format in `docs/assessment/block-values.js`). The files hold only blocks with a modeled cost: GEOID, map cell, total, and the amounts below and at or above each threshold. To create them, open a state, expand **REVA results file** below the map, choose `nominal_block_threshold_results.csv.gz`, and press **Save map value files for publishing**; then move the saved files into that folder. Until they are published, `index.json` lists no state, blocks are outlines only, and a reader can still color one state from their own copy of the results file. Publishing the files makes per-block modeled costs public.

Regional data are preliminary: they are not datum-matched or verified station-warning performance. City and state methods are not pooled. The display footprints clip [2025 TIGER state lines](https://www2.census.gov/geo/tiger/TIGER2025/STATE/) to the approved REVA domains and simplify them for navigation; they are not block-level coverage or inundation surfaces.

**Map layers:** In a regional study area, turn on **Show project threshold points** for the original project source locations, with the same Minor/Moderate/Major colors as the city maps. Moderate and Major use the exact corrected 50th percentile, and Minor retains its own locations. These are project grid points, not official NOAA station records; source MHHW metadata is not independently verified. **Census blocks** appear as you zoom in, both in an individual state and across all 17 states. Click a block for its GEOID and local block lookup. **FIM snapshot** shows saved modeled connected inundation for the chosen source domain and UTC hour, generalized for web viewing. The 19 snapshots are not a simultaneous event. Transparent areas are not verified dry; the overlay is not a depth raster, a forecast, or a 44-year maximum. All pilot-city and regional charts stay available. The map does not publish asset records. Block-level modeled costs are published only if the value files described above are added.

- `docs/assessment/data.js` contains only state and study-area aggregates; no block or asset-level result is bundled.
- To inspect a block's 17-state result, choose a state and select the REVA `nominal_block_threshold_results.csv.gz` export in the block-lookup control. Files remain in the browser and are not sent to GitHub or a server.
- With one state open, the same file also colors that state's blocks by lower-bound modeled cost, exactly as published value files would. Without either, blocks are outlines only.
- To rebuild the aggregate snapshot from the verified result tables, run:

  ```sh
  node Scripts/REVA/export_regional_dashboard_data.mjs \
    common_support_coverage.csv nominal_state_consequence_and_hazard_sampling.csv \
    state_category_support.csv summary.json > docs/assessment/data.js
  ```

  Use the block-join `summary.json`, not the common-support job summary. Review the resulting Git diff before publishing; the Pages workflow deploys changes to `docs/` when they reach `main`.

To validate the snapshot, CSV export, and local block lookup, run `node --test tests/regional-dashboard.test.cjs`.
For a browser smoke test, run `node tests/regional-dashboard.browser.mjs "<path to Edge or Chrome>"`. It uses a temporary, isolated browser profile.

When regenerating the production Folium HTML, pass `regional_assets_url="assessment/"` to `build_risk_presentation_dashboard` so the main page loads the same regional assets.
