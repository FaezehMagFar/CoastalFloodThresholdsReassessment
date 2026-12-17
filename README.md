# Flood Threshold Evaluations

This repository contains a preview snapshot of the coastal flood-risk assessment pipeline developed for the Flood Threshold Evaluations project.

## Interactive REVA dashboard

The current block-level probabilistic-risk dashboard is deployed through GitHub Pages:

[Open the REVA dashboard](https://faezehmagfar.github.io/CoastalFloodThresholdsReassessment/)

The deployed site is generated from `docs/index.html`. The reusable dashboard source is maintained in `Scripts/REVA/risk_dashboard.py`.

## 17-state assessment

The [main dashboard](https://faezehmagfar.github.io/CoastalFloodThresholdsReassessment/) includes the city map and existing city graphs, followed by [the 17-state results and graphs](https://faezehmagfar.github.io/CoastalFloodThresholdsReassessment/#regional-results) on the same page. The regional section shows study coverage, state and category comparisons, separate hydraulic bounds and hazard-sampling intervals, and the evidence status of the original project thresholds. It does not present nominal results as verified warning performance. The old assessment URL redirects to the regional section of the main dashboard.

- `docs/assessment/data.js` contains only state and study-area aggregates; no block or asset-level result is bundled.
- To explore a block, open the regional page and select the REVA `nominal_block_threshold_results.csv.gz` export in the block-lookup form. Files remain in the browser and are not sent to GitHub or a server.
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
