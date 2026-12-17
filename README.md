# Flood Threshold Evaluations

This repository contains a preview snapshot of the coastal flood-risk assessment pipeline developed for the Flood Threshold Evaluations project.

## Interactive REVA dashboard

The current block-level probabilistic-risk dashboard is deployed through GitHub Pages:

[Open the REVA dashboard](https://faezehmagfar.github.io/CoastalFloodThresholdsReassessment/)

The deployed site is generated from `docs/index.html`. The reusable dashboard source is maintained in `Scripts/REVA/risk_dashboard.py`.

## 17-state assessment

The [main dashboard](https://faezehmagfar.github.io/CoastalFloodThresholdsReassessment/) has one **Study area** selector for pilot cities and the 17-state study. Click a pilot-city marker to see its block map and curves, or click a study-area footprint (or choose a state from the same selector) to see that state's coverage, threshold-consequence graphs, and hazard-sampling intervals in the same analysis panels. [All 17 states](https://faezehmagfar.github.io/CoastalFloodThresholdsReassessment/#state=all_17) opens the pooled comparison in the same dashboard. The earlier assessment URL redirects to this view.

Regional data are preliminary: they are not datum-matched or verified station-warning performance. City and state methods are not pooled. The display footprints clip [2025 TIGER state lines](https://www2.census.gov/geo/tiger/TIGER2025/STATE/) to the approved REVA domains and simplify them for navigation; they are not block-level coverage or inundation surfaces.

**Map layers:** In a regional study area, turn on **Show project threshold points** for the original project source locations, with the same Minor/Moderate/Major colors as the city maps. Moderate and Major use the exact corrected 50th percentile, and Minor retains its own locations. These are project grid points, not official NOAA station records; source MHHW metadata is not independently verified. **Census blocks** appear as you zoom in, both in an individual state and across all 17 states. Click a block for its GEOID and local block lookup. **FIM snapshot** shows saved modeled connected inundation for the chosen source domain and UTC hour, generalized for web viewing. The 19 snapshots are not a simultaneous event. Transparent areas are not verified dry; the overlay is not a depth raster, a forecast, or a 44-year maximum. All pilot-city and regional charts stay available. The map does not publish asset records or block loss tables.

- `docs/assessment/data.js` contains only state and study-area aggregates; no block or asset-level result is bundled.
- To inspect a block's 17-state result, choose a state and select the REVA `nominal_block_threshold_results.csv.gz` export in the block-lookup control. Files remain in the browser and are not sent to GitHub or a server.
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
