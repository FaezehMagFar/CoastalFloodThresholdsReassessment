# -*- coding: utf-8 -*-
"""Interactive presentation dashboard for corrected REVA block risk results."""

from __future__ import annotations

import json
from html import escape
from pathlib import Path

import numpy as np
import pandas as pd

from output_paths import shared_gis, pillar1_csv, pillar2_csv, pillar3_csv


_METRICS = {
    "probabilistic_risk": "Total",
    "risk_below_minor": "Below Minor (10% band)",
    "risk_minor": "Minor",
    "risk_moderate": "Moderate",
    "risk_major": "Major",
}
_CATEGORY_COLUMNS = [
    "risk_below_minor", "risk_minor", "risk_moderate", "risk_major",
]


def _load_curve_data(city, risk):
    """Load compact per-block C(Z) and assigned-node p(Z) dashboard arrays."""
    cost_path = Path(pillar1_csv(city["city_dir"])) / "cost_curve_blocks.csv"
    if not cost_path.exists():
        raise FileNotFoundError(f"{city['city']}: {cost_path.name} is missing.")
    component_columns = [
        "c_struct", "c_cont", "c_bi", "c_vehicle", "c_pop_worst",
    ]
    columns = ["GEOID", "z_mhhw", "c_total_worst", *component_columns]
    header = pd.read_csv(cost_path, nrows=0).columns
    if "c_total_worst_no_bi" in header:
        columns.append("c_total_worst_no_bi")
    cost = pd.read_csv(cost_path, usecols=columns, dtype={"GEOID": str})
    cost["GEOID"] = cost["GEOID"].astype(str).str.zfill(15)
    if "c_total_worst_no_bi" not in cost:
        cost["c_total_worst_no_bi"] = (
            cost["c_total_worst"] - cost["c_bi"]
        ).clip(lower=0.0)
    computed = risk.loc[risk["risk_status"].eq("computed"), [
        "GEOID", "node_index", "z_minor_mhhw_m", "z_moderate_mhhw_m",
        "z_major_mhhw_m", "z_max_integrated_mhhw",
    ]].copy()
    computed["GEOID"] = computed["GEOID"].astype(str).str.zfill(15)
    computed_geoids = set(computed["GEOID"])
    cost = cost[cost["GEOID"].isin(computed_geoids)].copy()
    z_full = np.sort(pd.to_numeric(cost["z_mhhw"], errors="coerce").unique())
    if len(z_full) < 2:
        return {"z": [], "nodes": {}, "blocks": {}}
    # Preserve the native modeled water-level grid so the interactive p(Z),
    # C(Z), and C(Z)p(Z) curves match the static scientific figure.
    z_grid = z_full
    node_by_block = dict(zip(computed["GEOID"], computed["node_index"]))
    block_metadata = computed.set_index("GEOID").to_dict("index")
    blocks = {}
    for geoid, group in cost.groupby("GEOID", sort=False):
        group = group.sort_values("z_mhhw")
        z = pd.to_numeric(group["z_mhhw"], errors="coerce").to_numpy(float)
        with_bi = pd.to_numeric(
            group["c_total_worst"], errors="coerce"
        ).to_numpy(float)
        without_bi = pd.to_numeric(
            group["c_total_worst_no_bi"], errors="coerce"
        ).to_numpy(float)
        metadata = block_metadata[geoid]
        component_curves = {
            column: np.maximum(pd.to_numeric(
                group[column], errors="coerce"
            ).fillna(0.0).to_numpy(float), 0.0)
            for column in component_columns
        }
        level_values = {
            "minor": metadata["z_minor_mhhw_m"],
            "moderate": metadata["z_moderate_mhhw_m"],
            "major": metadata["z_major_mhhw_m"],
            "maximum": metadata["z_max_integrated_mhhw"],
        }
        cost_components = {}
        for level_name, level_value in level_values.items():
            level_value = float(np.clip(level_value, z[0], z[-1]))
            cost_components[level_name] = [
                int(round(float(np.interp(
                    level_value, z, component_curves[column]
                ))))
                for column in component_columns
            ]
        blocks[geoid] = {
            "node": str(int(node_by_block[geoid])),
            "with_bi": np.rint(np.interp(z_grid, z, with_bi)).astype(int).tolist(),
            "without_bi": np.rint(
                np.interp(z_grid, z, without_bi)
            ).astype(int).tolist(),
            "cost_components": cost_components,
        }
    nodes = {}
    node_zmax = {}
    pz_dir = Path(pillar3_csv(city["city_dir"])) / "pz_blocks"
    for node_index in sorted(set(node_by_block.values())):
        path = pz_dir / f"node_{int(node_index)}.csv"
        if not path.exists():
            raise FileNotFoundError(f"{city['city']}: {path.name} is missing.")
        table = pd.read_csv(path)
        density_column = "kde_density" if "kde_density" in table else "pz"
        z = pd.to_numeric(table["z_mhhw"], errors="coerce").to_numpy(float)
        density = pd.to_numeric(
            table[density_column], errors="coerce"
        ).to_numpy(float)
        valid = np.isfinite(z) & np.isfinite(density)
        z, density = z[valid], density[valid]
        order = np.argsort(z)
        z, density = z[order], density[order]
        if len(z) < 2:
            raise ValueError(f"{city['city']}: {path.name} has no usable KDE support.")
        node_zmax[str(int(node_index))] = round(float(z[-1]), 4)
        nodes[str(int(node_index))] = np.round(
            np.interp(z_grid, z, density, left=0.0, right=0.0), 6
        ).tolist()
    return {
        "z": np.round(z_grid, 3).tolist(), "nodes": nodes,
        "node_zmax": node_zmax, "blocks": blocks,
    }


def _add_script_after_layers(fmap, script):
    """Attach JavaScript after Folium has created all map layers."""
    from branca.element import MacroElement, Template

    element = MacroElement()
    element._template = Template(
        "{% macro script(this, kwargs) %}\n" + script + "\n{% endmacro %}"
    )
    fmap.add_child(element)


def _prepare_city(city, risk, risk_no_bi, boundary):
    """Join paired with-BI and without-BI risk tables to block geometry."""
    import geopandas as gpd

    required = {
        "GEOID", "node_index", "risk_status", "probabilistic_risk",
        "probabilistic_risk_at_or_above_minor",
        "probabilistic_risk_threshold_window",
        "z_max_integrated_mhhw",
        "z_minor_mhhw_m", "z_moderate_mhhw_m", "z_major_mhhw_m",
        "p_below_minor", "p_minor", "p_moderate", "p_major",
        *_CATEGORY_COLUMNS,
    }
    missing = sorted(required - set(risk.columns))
    if missing:
        raise ValueError(
            f"{city['city']}: corrected risk output lacks {missing}. "
            "Rerun Pillar 4 with the current probabilistic_risk.py."
        )
    if risk_no_bi is None or risk_no_bi.empty:
        raise ValueError(
            f"{city['city']}: without-business-interruption risk is missing. "
            "Run Pillar 4 with cost_col='c_total_worst_no_bi'."
        )
    missing_no_bi = sorted(required - set(risk_no_bi.columns))
    if missing_no_bi:
        raise ValueError(
            f"{city['city']}: no-BI risk output lacks {missing_no_bi}."
        )
    blocks_path = Path(shared_gis(city["city_dir"])) / "blocks_m.gpkg"
    if not blocks_path.exists():
        raise FileNotFoundError(f"{city['city']}: blocks_m.gpkg is missing.")
    if boundary is None or boundary.crs is None:
        raise ValueError(f"{city['city']}: authoritative boundary is unavailable.")

    blocks = gpd.read_file(blocks_path)[["GEOID", "geometry"]]
    blocks["GEOID"] = blocks["GEOID"].astype(str).str.zfill(15)
    land_path = Path(shared_gis(city["city_dir"])) / (
        "census_blocks_study_tiger2020.gpkg"
    )
    if not land_path.exists():
        raise FileNotFoundError(f"{city['city']}: Census block cache is missing.")
    land = gpd.read_file(land_path)
    required_land = {"GEOID", "ALAND_M2", "AWATER_M2", "LAND_FRACTION"}
    if not required_land.issubset(land.columns):
        raise ValueError(
            f"{city['city']}: refresh Census blocks to add ALAND/AWATER."
        )
    land = pd.DataFrame(land.drop(columns="geometry"))[[
        "GEOID", "ALAND_M2", "AWATER_M2", "LAND_FRACTION",
    ]]
    land["GEOID"] = land["GEOID"].astype(str).str.zfill(15)
    blocks = blocks.merge(land, on="GEOID", how="left", validate="one_to_one")
    values = risk[list(required)].copy()
    values["GEOID"] = values["GEOID"].astype(str).str.zfill(15)
    no_bi = risk_no_bi[[
        "GEOID", "risk_status", "probabilistic_risk",
        "probabilistic_risk_at_or_above_minor",
        "probabilistic_risk_threshold_window", *_CATEGORY_COLUMNS,
    ]].copy()
    no_bi["GEOID"] = no_bi["GEOID"].astype(str).str.zfill(15)
    no_bi = no_bi.rename(columns={
        "risk_status": "risk_status_no_bi",
        **{
            column: f"{column}_without_bi"
            for column in [
                "probabilistic_risk", "probabilistic_risk_at_or_above_minor",
                "probabilistic_risk_threshold_window",
                *_CATEGORY_COLUMNS,
            ]
        },
    })
    values = values.merge(no_bi, on="GEOID", how="left", validate="one_to_one")
    numeric = [
        "probabilistic_risk", "probabilistic_risk_at_or_above_minor",
        "probabilistic_risk_threshold_window",
        "z_max_integrated_mhhw",
        "z_minor_mhhw_m", "z_moderate_mhhw_m", "z_major_mhhw_m",
        *_CATEGORY_COLUMNS,
        "p_below_minor", "p_minor", "p_moderate", "p_major",
        *[
            f"{column}_without_bi"
            for column in [
                "probabilistic_risk", "probabilistic_risk_at_or_above_minor",
                "probabilistic_risk_threshold_window",
                *_CATEGORY_COLUMNS,
            ]
        ],
    ]
    values[numeric] = values[numeric].apply(pd.to_numeric, errors="coerce")
    mapped = blocks.merge(values, on="GEOID", how="left", validate="one_to_one")
    mapped = mapped.to_crs(epsg=3857)
    mapped["geometry"] = mapped.geometry.simplify(2.0, preserve_topology=True)
    mapped = mapped.to_crs(epsg=4326)
    for column in numeric:
        mapped[column] = mapped[column].round(6)
    mapped["risk_status"] = mapped["risk_status"].fillna("unavailable")
    if not mapped["risk_status"].equals(
            mapped["risk_status_no_bi"].fillna("unavailable")):
        raise ValueError(
            f"{city['city']}: with-BI and without-BI block eligibility differ."
        )
    water_only = pd.to_numeric(
        mapped["ALAND_M2"], errors="coerce"
    ).fillna(0.0).le(0.0)
    mapped.loc[water_only, "risk_status"] = "water_only_census_block"

    computed = mapped["risk_status"].eq("computed")
    node_path = Path(pillar3_csv(city["city_dir"])) / "cora_node_info.csv"
    if not node_path.exists():
        raise FileNotFoundError(f"{city['city']}: cora_node_info.csv is missing.")
    nodes = pd.read_csv(node_path)
    node_required = {"node_index", "lat", "lon"}
    if not node_required.issubset(nodes.columns):
        raise ValueError(
            f"{city['city']}: CORA-node cache lacks {sorted(node_required - set(nodes.columns))}."
        )
    used_nodes = set(pd.to_numeric(
        mapped.loc[computed, "node_index"], errors="coerce"
    ).dropna().astype(int))
    nodes["node_index"] = pd.to_numeric(nodes["node_index"], errors="coerce")
    nodes["lat"] = pd.to_numeric(nodes["lat"], errors="coerce")
    nodes["lon"] = pd.to_numeric(nodes["lon"], errors="coerce")
    nodes = nodes[
        nodes["node_index"].isin(used_nodes)
        & nodes["lat"].between(-90, 90)
        & nodes["lon"].between(-180, 180)
    ].drop_duplicates("node_index")
    threshold_path = Path(pillar2_csv(city["city_dir"])) / "thresholds.csv"
    threshold_columns = [
        "scenario", "z_mhhw_m", "nearest_lat", "nearest_lon", "source",
    ]
    if threshold_path.exists():
        threshold_points = pd.read_csv(threshold_path)
        missing_threshold = set(threshold_columns) - set(threshold_points.columns)
        if missing_threshold:
            raise ValueError(
                f"{city['city']}: thresholds.csv lacks "
                f"{sorted(missing_threshold)}."
            )
        threshold_points = threshold_points[threshold_columns].copy()
        for column in ["z_mhhw_m", "nearest_lat", "nearest_lon"]:
            threshold_points[column] = pd.to_numeric(
                threshold_points[column], errors="coerce"
            )
        threshold_points = threshold_points[
            threshold_points["nearest_lat"].between(-90, 90)
            & threshold_points["nearest_lon"].between(-180, 180)
            & threshold_points["z_mhhw_m"].notna()
        ].drop_duplicates(
            ["scenario", "nearest_lat", "nearest_lon", "z_mhhw_m"]
        )
    else:
        threshold_points = pd.DataFrame(columns=threshold_columns)
    scales = {
        "full_domain": {"with_bi": {}, "without_bi": {}},
        "noaa_domain": {"with_bi": {}, "without_bi": {}},
        "threshold_window": {"with_bi": {}, "without_bi": {}},
    }
    category_sums = {"with_bi": {}, "without_bi": {}}
    for mode in category_sums:
        suffix = "" if mode == "with_bi" else "_without_bi"
        for column in _METRICS:
            source = f"{column}{suffix}"
            positive = mapped.loc[computed & mapped[source].gt(0), source]
            scales["full_domain"][mode][column] = max(
                float(positive.quantile(0.98)), 1.0
            ) if len(positive) else 1.0
            if column == "probabilistic_risk":
                threshold_values = mapped.loc[
                    computed, f"probabilistic_risk_threshold_window{suffix}"
                ]
            else:
                threshold_values = mapped.loc[computed, source]
            threshold_positive = threshold_values[threshold_values.gt(0)]
            scales["threshold_window"][mode][column] = max(
                float(threshold_positive.quantile(0.98)), 1.0
            ) if len(threshold_positive) else 1.0
            if column == "probabilistic_risk":
                noaa_values = mapped.loc[computed, [
                    f"risk_minor{suffix}", f"risk_moderate{suffix}",
                    f"risk_major{suffix}",
                ]].sum(axis=1)
            elif column == "risk_below_minor":
                noaa_values = pd.Series(0.0, index=mapped.index[computed])
            else:
                noaa_values = mapped.loc[computed, source]
            noaa_positive = noaa_values[noaa_values.gt(0)]
            scales["noaa_domain"][mode][column] = max(
                float(noaa_positive.quantile(0.98)), 1.0
            ) if len(noaa_positive) else 1.0
        category_sums[mode] = {
            column: float(mapped.loc[computed, f"{column}{suffix}"].sum())
            for column in _CATEGORY_COLUMNS
        }
    boundary_ll = boundary.to_crs(epsg=4326)
    xmin, ymin, xmax, ymax = boundary_ll.total_bounds
    centre = boundary_ll.geometry.unary_union.centroid
    return {
        "city": city,
        "label": city["city"].replace("_", " "),
        "blocks": mapped,
        "boundary": boundary_ll,
        "bounds": [[float(ymin), float(xmin)], [float(ymax), float(xmax)]],
        "centre": [float(centre.y), float(centre.x)],
        "scales": scales,
        "category_sums": category_sums,
        "curve_data": _load_curve_data(city, risk),
        "nodes": nodes[["node_index", "lat", "lon"]].copy(),
        "threshold_points": threshold_points,
        "computed_blocks": int(computed.sum()),
        "dry_blocks": int(mapped["risk_status"].eq(
            "supported_dry_in_risk_domain").sum()),
        "water_only_blocks": int(water_only.sum()),
    }


def build_risk_presentation_dashboard(
        run_cities, risk_results, boundary_cache, risk_results_no_bi=None,
        display_map=True, *, regional_assets_url=None):
    """Build a CONUS dashboard comparing risk with and without HAZUS BI.

    The dashboard uses the primary ``integral C_b(Z) p_b(Z) dZ`` result. The
    empirical event-rate sensitivity is intentionally not used for map colour.
    Set regional_assets_url="assessment/" for the published map page, where
    versioned regional assets are served next to the generated HTML.
    """
    import folium

    city_views = []
    for city in run_cities:
        city_name = city["city"]
        risk = risk_results.get(city_name)
        risk_no_bi = (risk_results_no_bi or {}).get(city_name)
        if risk is None or risk.empty:
            print(f"  - {city_name}: corrected risk result unavailable")
            continue
        try:
            city_views.append(_prepare_city(
                city, risk, risk_no_bi, boundary_cache.get(city_name)))
        except Exception as exc:
            print(f"  - {city_name}: dashboard preparation failed: {exc}")
    if not city_views:
        raise ValueError("No corrected block-risk results are available.")

    figure = folium.Figure(width="100%", height=720)
    fmap = folium.Map(
        location=[39.5, -98.35], zoom_start=4, tiles=None,
        control_scale=True, prefer_canvas=True, width="100%", height="100%",
    )
    fmap.add_to(figure)
    light_basemap = folium.TileLayer(
        tiles=(
            "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/"
            "World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}"
        ),
        attr="Tiles &copy; Esri",
        name="Esri Light Gray Canvas", max_native_zoom=16, max_zoom=20,
        show=True,
    ).add_to(fmap)
    dark_basemap = folium.TileLayer(
        tiles=(
            "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/"
            "World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}"
        ),
        attr="Tiles &copy; Esri",
        name="Esri Dark Gray Canvas", max_native_zoom=16, max_zoom=20,
        show=False,
    ).add_to(fmap)
    overview = folium.FeatureGroup(
        name="Study cities", overlay=True, control=False, show=True,
    ).add_to(fmap)

    # Separate visual semantics: category colours identify NOAA ranges in
    # charts, while the requested five-class palette encodes block magnitude.
    category_palette = ["#3288bd", "#99d594", "#fee08b", "#d53e4f"]
    palette = ["#5072C4", "#A2C3E4", "#B0ABAC", "#F79C9B", "#B8140C"]
    block_class_labels = ["Very Low", "Low", "Moderate", "High", "Very High"]
    tooltip_fields = [
        "GEOID", "risk_status", "LAND_FRACTION",
        "z_max_integrated_mhhw",
        "z_minor_mhhw_m", "z_moderate_mhhw_m", "z_major_mhhw_m",
        "probabilistic_risk_threshold_window",
        "probabilistic_risk_threshold_window_without_bi",
        "probabilistic_risk_at_or_above_minor",
        "probabilistic_risk_at_or_above_minor_without_bi",
        "probabilistic_risk",
        "probabilistic_risk_without_bi",
        "risk_below_minor", "risk_minor", "risk_moderate", "risk_major",
        "p_below_minor", "p_minor", "p_moderate", "p_major",
    ]
    tooltip_aliases = [
        "Census block:", "Risk status:", "Census land fraction:",
        "Assigned-node KDE support maximum (m MHHW):",
        "Minor threshold HFT (m MHHW):",
        "Moderate threshold ModFT (m MHHW):",
        "Major threshold MajFT (m MHHW):",
        "Threshold-window risk (Z >= 0.9 HFT), with BI ($):",
        "Threshold-window risk (Z >= 0.9 HFT), without BI ($):",
        "At/above Minor risk, with BI ($):",
        "At/above Minor risk, without BI ($):",
        "Full-domain risk, with BI ($):",
        "Full-domain risk, without BI ($):",
        "Below-Minor risk ($):", "Minor risk ($):", "Moderate risk ($):",
        "Major risk ($):", "P below Minor:", "P Minor:", "P Moderate:",
        "P Major:",
    ]
    layer_entries = []
    city_specs = {}
    curve_data = {}
    marker_events = []
    options = []

    for view in city_views:
        city_name = view["city"]["city"]
        label = view["label"]
        initial_scale = view["scales"]["threshold_window"]["with_bi"][
            "probabilistic_risk"
        ]

        def initial_style(feature, vmax=initial_scale):
            props = feature.get("properties", {})
            status = props.get("risk_status")
            if status == "water_only_census_block":
                return {
                    "fillColor": "#3288bd", "color": "#ffffff",
                    "weight": 0.2, "fillOpacity": 0.0,
                }
            if status == "outside_fim_support":
                return {
                    "fillColor": "#9c9c9c", "color": "#ffffff",
                    "weight": 0.35, "fillOpacity": 0.72,
                }
            if status != "computed":
                return {
                    "fillColor": "#eeeeee", "color": "#ffffff",
                    "weight": 0.3, "fillOpacity": 0.78,
                }
            value = float(
                props.get("probabilistic_risk_threshold_window") or 0
            )
            if value <= 0:
                return {
                    "fillColor": "#eeeeee", "color": "#ffffff",
                    "weight": 0.3, "fillOpacity": 0.0,
                }
            index = min(
                len(palette) - 1,
                int(np.floor((value / vmax) * len(palette))),
            )
            return {
                "fillColor": palette[index], "color": "#ffffff",
                "weight": 0.3, "fillOpacity": 0.84,
            }

        block_layer = folium.GeoJson(
            view["blocks"], name=f"{label} corrected block risk", show=False,
            style_function=initial_style,
            tooltip=folium.GeoJsonTooltip(
                fields=tooltip_fields, aliases=tooltip_aliases,
                localize=True, sticky=False,
            ),
            smooth_factor=0.5,
        ).add_to(fmap)
        node_layer = folium.FeatureGroup(
            name=f"{label} CORA nodes used by risk", show=False, control=False,
        ).add_to(fmap)
        for node in view["nodes"].itertuples(index=False):
            folium.CircleMarker(
                location=[float(node.lat), float(node.lon)],
                radius=4.0, color="#b8140c", weight=1.5,
                fill=True, fill_color="#fee08b", fill_opacity=0.95,
                tooltip=f"CORA node {int(node.node_index)}",
            ).add_to(node_layer)
        threshold_layer = folium.FeatureGroup(
            name=f"{label} NOAA threshold points", show=False, control=False,
        ).add_to(fmap)
        threshold_colors = {
            "minor": "#4daf4a", "moderate": "#f0ad00", "major": "#d53e4f",
        }
        threshold_labels = {
            "minor": "HFT / Minor", "moderate": "ModFT / Moderate",
            "major": "MajFT / Major",
        }
        threshold_radii = {"minor": 3.0, "moderate": 4.5, "major": 6.0}
        threshold_draw_order = {"major": 0, "moderate": 1, "minor": 2}
        drawn_thresholds = view["threshold_points"].copy()
        drawn_thresholds["_draw_order"] = drawn_thresholds["scenario"].map(
            threshold_draw_order
        ).fillna(3)
        # Draw larger Major rings first so colocated Moderate and Minor points
        # remain visible as concentric symbols rather than being covered.
        drawn_thresholds = drawn_thresholds.sort_values("_draw_order")
        for point in drawn_thresholds.drop(columns="_draw_order").itertuples(index=False):
            scenario = str(point.scenario).strip().lower()
            point_label = threshold_labels.get(scenario, scenario.title())
            folium.CircleMarker(
                location=[float(point.nearest_lat), float(point.nearest_lon)],
                radius=threshold_radii.get(scenario, 4.0),
                color="#ffffff", weight=1.0,
                fill=True, fill_color=threshold_colors.get(scenario, "#555555"),
                fill_opacity=0.96,
                tooltip=(
                    f"{point_label} threshold point: "
                    f"{float(point.z_mhhw_m):.3f} m MHHW"
                ),
            ).add_to(threshold_layer)
        boundary_layer = folium.GeoJson(
            view["boundary"], name=f"{label} boundary", show=False,
            style_function=lambda _: {
                "fillOpacity": 0, "color": "#ff2b2b", "weight": 2.1,
            },
            interactive=False,
        ).add_to(fmap)
        marker = folium.CircleMarker(
            location=view["centre"], radius=6, color="#2b6f9e", weight=2,
            fill=True, fill_color="#72b8df", fill_opacity=0.95,
            tooltip=f"Open {label}",
        ).add_to(overview)
        layer_entries.append(
            f"{json.dumps(city_name)}:{{blocks:{block_layer.get_name()},"
            f"nodes:{node_layer.get_name()},"
            f"thresholds:{threshold_layer.get_name()},"
            f"boundary:{boundary_layer.get_name()},"
            f"bounds:{json.dumps(view['bounds'])}" + "}"
        )
        city_specs[city_name] = {
            "label": label,
            "scales": view["scales"],
            "sums": view["category_sums"],
            "computed": view["computed_blocks"],
            "dry": view["dry_blocks"],
            "water": view["water_only_blocks"],
            "nodes": int(len(view["nodes"])),
        }
        curve_data[city_name] = view["curve_data"]
        marker_events.append(
            f"{marker.get_name()}.on('click',function(){{"
            f"selectRiskCity({json.dumps(city_name)});" + "});"
        )
        options.append(f'<option value="{city_name}">{label}</option>')

    metric_button_labels = {
        "probabilistic_risk": "Total",
        "risk_below_minor": "Below Minor",
        "risk_minor": "Minor",
        "risk_moderate": "Moderate",
        "risk_major": "Major",
    }
    metric_buttons = "".join(
        f'<button type="button" data-metric="{key}">{metric_button_labels[key]}</button>'
        for key in _METRICS
    )
    block_legend_html = (
        '<div class="risk-map-legend-title">Risk magnitude</div>'
        + ''.join(
            f'<span><i style="background:{color}"></i>{label}</span>'
            for color, label in zip(palette, block_class_labels)
        )
        + '<div class="risk-map-legend-divider"></div>'
        + '<div class="risk-map-legend-title">Map status</div>'
        + '<span title="Selected threshold is above the assigned CORA-node KDE support">'
          '<i style="background:#7A5195;border-color:#5b386f"></i>'
          'Threshold &gt; hazard support</span>'
        + '<span><i style="background:#ffffff;border-color:#888"></i>'
          'Zero evaluated risk</span>'
        + '<span><i style="background:#eeeeee;border-color:#aaa"></i>'
          'Dry block</span>'
        + '<span><i style="background:#6b6b6b;border-color:#555"></i>'
          'Outside FIM coverage</span>'
    )
    regional_link = (
        ' · <a href="#state=all_17">17-state study</a>'
        if regional_assets_url else ''
    )
    panel_html = f"""
      <div class="risk-top-panel">
      <div class="risk-brand">
      <div class="risk-brand-copy">
      <div class="risk-panel-title">REVA block probabilistic risk</div>
      <div class="risk-panel-subtitle">City maps and risk graphs{regional_link}</div>
      </div>
      <button type="button" id="risk-theme-toggle" aria-pressed="false" aria-label="Switch dashboard theme">&#9728; Light</button>
      </div>
      <div class="risk-top-fields">
      <div class="risk-top-field">
      <label for="risk-city-select">Study area</label>
      <select id="risk-city-select">
        <option value="__overview__">CONUS overview</option>
        {''.join(options)}
      </select>
      </div>
      <div class="risk-top-field">
      <label for="risk-bi-select">Business interruption</label>
      <select id="risk-bi-select">
        <option value="with_bi">Include business interruption</option>
        <option value="without_bi">Exclude business interruption</option>
      </select>
      </div>
      <div class="risk-top-field">
      <label for="risk-domain-select">Risk integration domain</label>
      <select id="risk-domain-select">
        <option value="threshold_window">10% below Minor through maximum (Z &ge; 0.9 HFT)</option>
        <option value="noaa_domain">At or above block Minor threshold (Z &ge; HFT)</option>
        <option value="full_domain">Full modeled domain from MHHW (diagnostic)</option>
      </select>
      </div>
      </div>
      </div>
      <div class="risk-map-toolbar">
      <div class="risk-map-toolbar-row">
      <div class="risk-map-metric-group">
      <div class="risk-control-label">Map metric</div>
      <div class="risk-metric-controls" role="group" aria-label="Risk category">
        {metric_buttons}
      </div>
      </div>
      <div class="risk-map-layer-group">
      <div class="risk-control-label">Map layers</div>
      <div class="risk-overlay-controls" role="group" aria-label="Optional map overlays">
        <label><input type="checkbox" id="risk-show-nodes"> Show CORA nodes used by risk</label>
        <label><input type="checkbox" id="risk-show-threshold-points"> Show NOAA threshold points</label>
      </div>
      </div>
      </div>
      <div class="risk-current" aria-live="polite">Select a city.</div>
      </div>
      <div class="risk-analysis-panel risk-cost-panel">
      <div class="risk-section-title">Selected block cost contributors</div>
      <div class="risk-section-help">Cost composition at the selected NOAA threshold or hazard-support maximum.</div>
      <label for="risk-cost-level-select">Cost composition at block water level</label>
      <select id="risk-cost-level-select">
        <option value="minor">Minor threshold (HFT)</option>
        <option value="moderate">Moderate threshold (ModFT)</option>
        <option value="major">Major threshold (MajFT)</option>
        <option value="maximum">Assigned-node KDE support maximum</option>
      </select>
      <svg class="risk-cost-donut" viewBox="0 0 450 165" role="img" aria-label="Selected block cost contribution doughnut chart"></svg>
      <div class="risk-cost-note" aria-live="polite">Click an evaluated Census block to show cost contributors.</div>
      <div class="risk-section-title">Selected block</div>
      <div class="risk-section-help">Conditional event probability, modeled consequence, and expected-cost contribution over the same water-level axis.</div>
      <div class="risk-curve-heading" aria-live="polite"></div>
      <div class="risk-curve-subheading" aria-live="polite"></div>
      <svg class="risk-curve-chart" viewBox="0 0 450 235" role="img" aria-label="Block probability, consequence, and risk-density curves"></svg>
      <div class="risk-curve-controls">
        <label><input type="checkbox" id="risk-show-thresholds" checked> Show NOAA threshold lines</label>
      </div>
      <div class="risk-curve-legend">
        <span><i class="density-below"></i>Below Minor p(Z)</span>
        <span><i class="density-minor"></i>Minor p(Z)</span>
        <span><i class="density-moderate"></i>Moderate p(Z)</span>
        <span><i class="density-major"></i>Major p(Z)</span>
        <span><i class="cost"></i><span class="risk-cost-curve-label">C(Z)</span></span>
        <span><i class="integrand"></i><span class="risk-integrand-curve-label">C(Z)p(Z)</span></span>
      </div>
      <div class="risk-curve-note" aria-live="polite"></div>
      <div class="risk-status-key"><span><i class="hazard-support"></i>Selected range outside KDE support</span><span><i class="zero"></i>Evaluated zero risk</span><span><i class="dry"></i>Supported dry</span><span><i class="outside"></i>Outside FIM support</span><span><i class="water"></i>Water-only (excluded)</span></div>
      </div>
      <div class="risk-bottom-panels">
      <div class="risk-bottom-panel risk-city-panel">
      <div class="risk-section-title">City risk contribution by NOAA range (%)</div>
      <div class="risk-section-help">Each bar partitions the city's modeled conditional expected consequence across threshold ranges.</div>
      <div class="risk-city-comparison" aria-label="City threshold contribution comparison"></div>
      <div class="risk-category-legend">
        <span data-category="risk_below_minor"><i style="background:#3288bd"></i>Below Minor (0.9 HFT &le; Z &lt; HFT)</span>
        <span><i style="background:#99d594"></i>Minor</span>
        <span><i style="background:#fee08b"></i>Moderate</span>
        <span><i style="background:#d53e4f"></i>Major</span>
      </div>
      </div>
      <div class="risk-bottom-panel risk-block-panel">
      <div class="risk-section-title">Selected block risk contribution by NOAA range (%)</div>
      <div class="risk-section-help">Select a mapped block to compare its threshold-range shares and costs.</div>
      <div class="risk-block-stack" aria-label="Selected block NOAA risk contribution"></div>
      <div class="risk-category-legend risk-block-legend">
        <span data-category="risk_below_minor"><i style="background:#3288bd"></i>Below Minor</span>
        <span><i style="background:#99d594"></i>Minor</span>
        <span><i style="background:#fee08b"></i>Moderate</span>
        <span><i style="background:#d53e4f"></i>Major</span>
      </div>
      <div class="risk-bars" aria-label="Selected block risk contribution details"></div>
      <div class="risk-selected">Click a Census block for block-specific values.</div>
      </div>
      </div>
    """
    css = """
    <style>
      :root {
        --reva-page:#f3f6f8; --reva-panel:#ffffff; --reva-text:#27313d;
        --reva-heading:#1f2935; --reva-muted:#667382; --reva-label:#4d5967;
        --reva-border:#d7dee5; --reva-divider:#e5e9ed; --reva-input:#ffffff;
        --reva-soft:#f7f9fb; --reva-track:#edf0f2;
        --reva-shadow:0 4px 18px rgba(38,52,67,.10);
      }
      html[data-reva-theme="dark"] {
        --reva-page:#0f151c; --reva-panel:#18222d; --reva-text:#e5edf4;
        --reva-heading:#f1f5f9; --reva-muted:#a9b6c3; --reva-label:#c0cad4;
        --reva-border:#344250; --reva-divider:#2d3a47; --reva-input:#111a23;
        --reva-soft:#202c38; --reva-track:#2a3744;
        --reva-shadow:0 5px 20px rgba(0,0,0,.28);
      }
      .reva-risk-panel { display:contents;
        color:var(--reva-text); font:12px/1.4 "Segoe UI",Arial,sans-serif; }
      .risk-top-panel,.risk-map-toolbar,.risk-analysis-panel,.risk-bottom-panel {
        padding:12px 14px; background:var(--reva-panel);
        border:1px solid var(--reva-border); border-radius:10px;
        box-shadow:var(--reva-shadow); box-sizing:border-box; }
      .risk-top-panel { display:grid; grid-template-columns:minmax(220px,300px) 1fr;
        gap:20px; align-items:center; }
      .risk-brand { min-width:0; display:grid; grid-template-columns:1fr auto;
        gap:8px; align-items:start; }
      #risk-theme-toggle { border:1px solid var(--reva-border); border-radius:6px;
        background:var(--reva-soft); color:var(--reva-text); padding:6px 8px;
        font:inherit; white-space:nowrap; cursor:pointer; }
      #risk-theme-toggle:hover { border-color:#3288bd; }
      .risk-bottom-panels { display:grid; grid-template-columns:1fr 1fr;
        gap:10px; }
      .risk-bottom-panel { min-width:0; overflow:hidden; }
      .risk-bottom-panel .risk-section-title { margin-top:0; padding-top:0;
        border-top:0; }
      .risk-panel-title { font-size:17px; font-weight:500; letter-spacing:-.15px;
        color:var(--reva-heading); margin-bottom:2px; }
      .risk-panel-subtitle,.risk-section-help { color:var(--reva-muted); }
      .risk-panel-subtitle { max-width:290px; }
      .risk-section-help { margin:-1px 0 8px; }
      .risk-top-fields { display:grid; grid-template-columns:repeat(3,minmax(0,1fr));
        gap:10px; align-items:end; }
      .reva-risk-panel label { display:block; margin-bottom:4px; color:var(--reva-label);
        font-weight:500; }
      .reva-risk-panel select { width:100%; box-sizing:border-box; padding:7px 9px;
        margin:0; border:1px solid var(--reva-border); border-radius:6px;
        background:var(--reva-input); color:var(--reva-text); outline:none; }
      .reva-risk-panel select:focus { border-color:#3288bd;
        box-shadow:0 0 0 2px rgba(50,136,189,.15); }
      .risk-map-toolbar { padding:10px 12px 9px; }
      .risk-map-toolbar-row { display:grid; grid-template-columns:minmax(500px,1fr) 220px;
        gap:16px; align-items:start; }
      .risk-control-label { margin:0 0 4px; color:var(--reva-muted); font-weight:500;
        text-transform:uppercase; letter-spacing:.45px; font-size:10px; }
      .risk-overlay-controls { display:flex; flex-wrap:wrap; gap:5px 14px;
        margin:0; min-height:29px; align-items:center; }
      .risk-overlay-controls label { display:inline-flex; align-items:center;
        gap:5px; margin:0; color:var(--reva-label); cursor:pointer; font-weight:400;
        white-space:nowrap; }
      .risk-overlay-controls input,.risk-curve-controls input { accent-color:#3288bd; }
      .risk-metric-controls { display:grid; grid-template-columns:repeat(5,1fr);
        gap:4px; margin:0; }
      .risk-metric-controls button { border:1px solid var(--reva-border); border-radius:6px;
        background:var(--reva-soft); color:var(--reva-text); padding:6px 7px; cursor:pointer;
        font:inherit; white-space:nowrap;
        transition:background .15s,border-color .15s,color .15s; }
      .risk-metric-controls button:hover { background:var(--reva-track); border-color:#3288bd; }
      .risk-metric-controls button.active { background:#d53e4f; color:#fff;
        border-color:#d53e4f; box-shadow:0 2px 6px rgba(213,62,79,.18); }
      .risk-metric-controls button:disabled { opacity:.5; cursor:default; }
      .risk-current { min-height:16px; margin:5px 0 0; color:var(--reva-muted);
        white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .risk-section-title { margin:14px 0 4px; padding-top:12px;
        border-top:1px solid var(--reva-divider); font-weight:500; color:var(--reva-heading);
        font-size:13px; }
      .risk-analysis-panel > .risk-section-title:first-child { margin-top:0;
        padding-top:0; border-top:0; }
      .risk-analysis-panel > label { margin-top:2px; }
      .risk-city-row { display:grid; grid-template-columns:82px 1fr;
        gap:8px; align-items:center; margin:5px 0; }
      .risk-city-stack { display:flex; height:12px; background:var(--reva-track);
        border-radius:3px; overflow:hidden; }
      .risk-city-stack i { display:block; height:12px; min-width:0; }
      .risk-block-stack { display:flex; height:20px; margin:8px 0 5px;
        background:var(--reva-track); border-radius:4px; overflow:hidden; box-sizing:border-box; }
      .risk-block-stack i { display:block; height:20px; min-width:0; }
      .risk-category-legend,.risk-curve-legend { display:flex; flex-wrap:wrap;
        gap:7px 10px; color:var(--reva-muted); margin:6px 0; }
      .risk-category-legend i,.risk-curve-legend i { display:inline-block;
        width:11px; height:8px; margin-right:4px; vertical-align:middle;
        border-radius:2px; }
      .risk-curve-chart { width:100%; height:auto; display:block;
        background:var(--reva-input); border:1px solid var(--reva-divider); border-radius:6px; }
      .risk-curve-chart text { font:10px Arial,sans-serif; fill:var(--reva-text); }
      .risk-curve-heading { margin:8px 0 1px; text-align:center;
        color:var(--reva-heading); font-size:13px; font-weight:650; }
      .risk-curve-subheading { min-height:15px; margin:0 0 5px; text-align:center;
        color:var(--reva-muted); font-size:10.5px; }
      .risk-curve-controls { display:flex; justify-content:flex-end;
        margin:6px 0 3px; }
      .risk-curve-controls label { display:inline-flex; align-items:center;
        gap:5px; margin:0; cursor:pointer; font-weight:400; }
      .risk-curve-legend i.density-below{background:#3288bd}
      .risk-curve-legend i.density-minor{background:#99d594}
      .risk-curve-legend i.density-moderate{background:#fee08b}
      .risk-curve-legend i.density-major{background:#d53e4f}
      .risk-curve-legend i.cost{height:2px;background:#1976c9}
      .risk-curve-legend i.integrand{height:2px;background:#63c653}
      .risk-curve-note { min-height:16px; margin:4px 0 2px; color:var(--reva-muted); }
      .risk-cost-donut { width:100%; height:auto; display:block;
        background:var(--reva-input); border:1px solid var(--reva-divider); border-radius:6px; margin-top:8px; }
      .risk-cost-donut text { font:13px Arial,sans-serif; fill:var(--reva-text); }
      .risk-cost-note { min-height:16px; margin:4px 0 2px; color:var(--reva-muted); }
      .risk-bars { margin:5px 0 7px; }
      .risk-bar-row { display:grid; grid-template-columns:76px 1fr 118px;
        gap:6px; align-items:center; margin:3px 0; }
      .risk-bar-track { height:9px; background:var(--reva-track); border-radius:4px; overflow:hidden; }
      .risk-bar-fill { height:9px; background:#d53e4f; border-radius:4px; }
      .risk-bar-value { text-align:right; font-variant-numeric:tabular-nums; }
      .risk-selected { padding-top:7px; margin-top:6px; border-top:1px solid var(--reva-divider);
        min-height:34px; color:var(--reva-label); }
      .risk-map-legend { width:178px; padding:8px 10px;
        background:var(--reva-panel); border:1px solid var(--reva-border);
        border-radius:8px; box-shadow:var(--reva-shadow);
        color:var(--reva-muted); font:11px/1.2 "Segoe UI",Arial,sans-serif; }
      .risk-map-legend-title { margin:0 0 5px; font-size:11px;
        font-weight:600; color:var(--reva-heading); }
      .risk-map-legend-divider { height:1px; margin:7px 0 6px;
        background:var(--reva-divider); }
      .risk-map-legend span { display:grid; grid-template-columns:17px 1fr;
        column-gap:6px; align-items:center; margin:3px 0; white-space:normal; }
      .risk-map-legend i { display:block; width:17px; height:9px;
        border:1px solid #4169a1; box-sizing:border-box; }
      .risk-status-key { display:flex; gap:8px 12px; flex-wrap:wrap;
        margin-top:8px; padding-top:7px; border-top:1px solid var(--reva-divider); color:var(--reva-muted); }
      .risk-status-key i { display:inline-block; width:12px; height:9px;
        margin-right:4px; vertical-align:middle; }
      .risk-status-key i.zero{background:#fff;border:1px solid #aaa;box-sizing:border-box}
      .risk-status-key i.hazard-support{background:#7A5195}
      .risk-status-key i.dry{background:#eee}.risk-status-key i.outside{background:#9c9c9c}
      .risk-status-key i.water{background:#fff;border:1px solid #3288bd;box-sizing:border-box}
      html[data-reva-theme="dark"] .risk-curve-chart .risk-chart-frame { fill:#111a23 !important; stroke:#465564 !important; }
      html[data-reva-theme="dark"] .risk-cost-donut circle[fill="#fff"],
      html[data-reva-theme="dark"] .risk-cost-donut circle[fill="#f2f2f2"] { fill:#111a23 !important; }
      html[data-reva-theme="dark"] .leaflet-control-layers,
      html[data-reva-theme="dark"] .leaflet-tooltip,
      html[data-reva-theme="dark"] .leaflet-popup-content-wrapper,
      html[data-reva-theme="dark"] .leaflet-popup-tip { background:#18222d; color:#e5edf4; }
      html[data-reva-theme="dark"] .leaflet-control-zoom a { background:#18222d; color:#e5edf4; border-color:#344250; }
    </style>
    """
    fmap.get_root().html.add_child(folium.Element(css))
    map_name = fmap.get_name()
    layout_css = f"""
    <style>
      html, body {{ margin:0 !important; padding:0 !important;
        overflow:hidden !important; background:var(--reva-page) !important; }}
      #{map_name} {{ position:fixed !important; left:12px !important;
        top:210px !important; width:calc(100vw - 524px) !important;
        height:calc(100vh - 464px) !important; box-sizing:border-box;
        border:1px solid var(--reva-border); border-radius:10px;
        box-shadow:var(--reva-shadow); overflow:hidden; }}
      body > .reva-risk-panel {{ display:contents !important; }}
      body > .reva-risk-panel > .risk-top-panel {{ position:fixed !important;
        top:12px !important; left:12px !important; right:12px !important;
        height:84px !important; overflow:hidden; z-index:10000; }}
      body > .reva-risk-panel > .risk-map-toolbar {{ position:fixed !important;
        top:108px !important; left:12px !important;
        width:calc(100vw - 524px) !important; height:90px !important;
        overflow:hidden; z-index:10000; }}
      body > .reva-risk-panel > .risk-analysis-panel {{ position:fixed !important;
        top:108px !important; right:12px !important; bottom:12px !important;
        width:480px !important; max-width:calc(100vw - 36px) !important;
        overflow-y:auto; box-sizing:border-box; margin:0 !important; z-index:10000; }}
      body > .reva-risk-panel > .risk-bottom-panels {{ position:fixed !important;
        left:12px !important; bottom:12px !important;
        width:calc(100vw - 524px) !important; height:230px !important;
        box-sizing:border-box; margin:0 !important; z-index:10000; }}
      @media (max-width:1100px) {{
        html,body {{ overflow-y:auto !important; }}
        .risk-bottom-panel {{ overflow:auto; }}
        .risk-top-panel {{ grid-template-columns:1fr; gap:8px; align-items:start; }}
        .risk-top-fields {{ grid-template-columns:1fr; }}
        .risk-map-toolbar-row {{ grid-template-columns:1fr; gap:8px; }}
        body > .reva-risk-panel > .risk-top-panel {{ position:absolute !important;
          left:8px !important; right:8px !important; top:8px !important;
          height:286px !important; overflow-y:auto; }}
        body > .reva-risk-panel > .risk-map-toolbar {{ position:absolute !important;
          left:8px !important; right:8px !important; top:302px !important;
          width:auto !important; height:142px !important; overflow-y:auto; }}
        #{map_name} {{ position:absolute !important; left:8px !important;
          top:452px !important; width:calc(100vw - 16px) !important;
          height:45vh !important; }}
        body > .reva-risk-panel > .risk-bottom-panels {{ position:absolute !important;
          left:8px !important; right:8px !important; bottom:auto !important;
          top:calc(460px + 45vh) !important; width:auto !important;
          height:240px !important; }}
        body > .reva-risk-panel > .risk-analysis-panel {{ position:absolute !important;
          left:8px !important; right:8px !important;
          top:calc(708px + 45vh) !important; width:auto !important;
          max-width:none !important; height:70vh !important; bottom:auto !important; }}
      }}
      @media (max-width:650px) {{
        .risk-metric-controls {{ grid-template-columns:repeat(2,1fr); }}
        body > .reva-risk-panel > .risk-map-toolbar {{ height:196px !important; }}
        #{map_name} {{ top:506px !important; }}
        body > .reva-risk-panel > .risk-bottom-panels {{
          top:calc(514px + 45vh) !important;
          grid-template-columns:1fr !important; height:470px !important; }}
        body > .reva-risk-panel > .risk-analysis-panel {{
          top:calc(992px + 45vh) !important; }}
      }}
    </style>
    """
    fmap.get_root().html.add_child(folium.Element(layout_css))
    if regional_assets_url:
        prefix = escape(regional_assets_url.rstrip("/") + "/", quote=True)
        fmap.get_root().header.add_child(folium.Element(
            f'<link rel="stylesheet" href="{prefix}regional.css?layers=2">\n'
            f'<link rel="stylesheet" href="{prefix}dashboard.css?v=3">\n'
            f'<script src="{prefix}data.js" defer></script>\n'
            f'<script src="{prefix}footprints.js" defer></script>\n'
            f'<script src="{prefix}regional.js" defer></script>\n'
            f'<script src="{prefix}block-values.js" defer></script>\n'
            f'<script src="{prefix}config.js" defer></script>\n'
            f'<script src="{prefix}map-data/catalog.js" defer></script>\n'
            f'<script src="{prefix}map-layers.js?layers=5" defer></script>\n'
            f'<script src="{prefix}embed.js" defer></script>\n'
            # dashboard.js redraws the panels and map classes built below; keep it last.
            f'<script src="{prefix}dashboard.js?v=3" defer></script>'
        ))

    script = f"""
    const riskMap = {fmap.get_name()};
    const riskLightBasemap = {light_basemap.get_name()};
    const riskDarkBasemap = {dark_basemap.get_name()};
    const riskLayers = {{{','.join(layer_entries)}}};
    const riskSpecs = {json.dumps(city_specs)};
    const riskCurveData = {json.dumps(curve_data, separators=(',', ':'))};
    const riskMetricLabels = {json.dumps(_METRICS)};
    const riskCategories = {json.dumps(_CATEGORY_COLUMNS)};
    const riskCategoryLabels = {json.dumps([_METRICS[x] for x in _CATEGORY_COLUMNS])};
    const riskBlockPalette = {json.dumps(palette)};
    const riskBarPalette = {json.dumps(category_palette)};
    let activeRiskCity = null;
    let activeRiskMetric = 'probabilistic_risk';
    let activeRiskBiMode = 'with_bi';
    let activeRiskDomain = 'threshold_window';
    let activeShowRiskNodes = false;
    let activeShowRiskThresholdPoints = false;
    let activeShowRiskThresholds = true;
    let activeRiskCostLevel = 'minor';
    let activeRiskTheme = 'light';
    let activeRiskSelection = null;
    let activeRiskLayer = null;
    let riskPanel = null;

    const blockLegendControl = L.control({{position:'bottomright'}});
    blockLegendControl.onAdd = function() {{
      const legend = L.DomUtil.create('div','risk-map-legend leaflet-control');
      legend.innerHTML = {json.dumps(block_legend_html)};
      L.DomEvent.disableClickPropagation(legend);
      L.DomEvent.disableScrollPropagation(legend);
      return legend;
    }};
    blockLegendControl.addTo(riskMap);

    function money(value) {{
      const v = Number(value || 0);
      if (Math.abs(v) >= 1e9) return '$' + (v/1e9).toFixed(2) + 'B';
      if (Math.abs(v) >= 1e6) return '$' + (v/1e6).toFixed(2) + 'M';
      if (Math.abs(v) >= 1e3) return '$' + (v/1e3).toFixed(1) + 'K';
      return '$' + v.toFixed(0);
    }}
    function naturalMoneyScale(maxValue) {{
      const value = Math.abs(Number(maxValue || 0));
      if (value >= 1e9) return {{divisor:1e9,label:'$B'}};
      if (value >= 1e6) return {{divisor:1e6,label:'$M'}};
      if (value >= 1e3) return {{divisor:1e3,label:'$K'}};
      return {{divisor:1,label:'$'}};
    }}
    function matchedMoneyScale(maxValue, targetDisplayMax) {{
      const value = Math.max(Math.abs(Number(maxValue || 0)),1e-12);
      const target = Math.max(Math.abs(Number(targetDisplayMax || 0)),1e-12);
      const scales = [];
      function scaleLabel(divisor) {{
        const units = divisor >= 1e12 ? [1e12,'T']
          : divisor >= 1e9 ? [1e9,'B']
          : divisor >= 1e6 ? [1e6,'M']
          : divisor >= 1e3 ? [1e3,'K'] : [1,''];
        const amount = divisor/units[0];
        return '$'+(amount === 1 ? '' : amount)+units[1];
      }}
      // Center the 1-2-5 candidates on the required divisor.  The previous
      // exponent floor of zero prevented sub-dollar axis units and flattened
      // C(Z)p(Z) for blocks whose cost begins only near the KDE support limit.
      const idealDivisor=value/target;
      const centerExponent=Math.floor(Math.log10(idealDivisor));
      for (let exponent=centerExponent-2; exponent<=centerExponent+2; exponent+=1) {{
        [1,2,5].forEach(function(multiplier) {{
          const divisor=multiplier*Math.pow(10,exponent);
          scales.push({{
            divisor:divisor,
            label:scaleLabel(divisor),
            standard:[1,1e3,1e6,1e9,1e12].includes(divisor)
          }});
        }});
      }}
      return scales.reduce(function(best, scale) {{
        const distance = Math.abs(Math.log10(value/scale.divisor)-Math.log10(target));
        return distance < best.distance ? {{...scale,distance:distance}} : best;
      }}, {{...scales[0],distance:Infinity}});
    }}
    function axisNumber(value, maximum) {{
      if (maximum < 1) return Number(value).toFixed(2);
      if (maximum < 10) return Number(value).toFixed(1);
      return Number(value).toFixed(0);
    }}
    function visibleRiskCategoryIndices() {{
      return activeRiskDomain === 'noaa_domain' ? [1,2,3] : [0,1,2,3];
    }}
    function updateRiskDomainVisibility() {{
      const hideBelowMinor = activeRiskDomain === 'noaa_domain';
      riskPanel.querySelectorAll('[data-category="risk_below_minor"]').forEach(
        element => {{
          element.hidden = hideBelowMinor;
          element.style.display = hideBelowMinor ? 'none' : '';
        }});
      const belowMinorButton = riskPanel.querySelector(
        'button[data-metric="risk_below_minor"]');
      if (belowMinorButton) {{
        belowMinorButton.hidden = hideBelowMinor;
        belowMinorButton.style.display = hideBelowMinor ? 'none' : '';
      }}
      if (hideBelowMinor && activeRiskMetric === 'risk_below_minor') {{
        activeRiskMetric = 'probabilistic_risk';
      }}
    }}
    function setRiskTheme(theme) {{
      activeRiskTheme = theme === 'dark' ? 'dark' : 'light';
      document.documentElement.dataset.revaTheme = activeRiskTheme;
      if (activeRiskTheme === 'dark') {{
        if (riskMap.hasLayer(riskLightBasemap)) riskMap.removeLayer(riskLightBasemap);
        if (!riskMap.hasLayer(riskDarkBasemap)) riskMap.addLayer(riskDarkBasemap);
      }} else {{
        if (riskMap.hasLayer(riskDarkBasemap)) riskMap.removeLayer(riskDarkBasemap);
        if (!riskMap.hasLayer(riskLightBasemap)) riskMap.addLayer(riskLightBasemap);
      }}
      const toggle = riskPanel && riskPanel.querySelector('#risk-theme-toggle');
      if (toggle) {{
        const isDark = activeRiskTheme === 'dark';
        toggle.setAttribute('aria-pressed', String(isDark));
        toggle.setAttribute('aria-label', isDark ? 'Switch to light mode' : 'Switch to dark mode');
        toggle.textContent = isDark ? '\u263e Dark' : '\u2600 Light';
      }}
    }}
    function drawCityComparison() {{
      const host = riskPanel.querySelector('.risk-city-comparison');
      const categoryIndices = visibleRiskCategoryIndices();
      host.innerHTML = Object.keys(riskSpecs).map(function(name) {{
        const spec = riskSpecs[name];
        const values = categoryIndices.map(i => riskValue(
          spec.sums[activeRiskBiMode], riskCategories[i],
          'with_bi', activeRiskDomain));
        const total = Math.max(1, values.reduce((a,b) => a+b, 0));
        const segments = values.map(function(value, i) {{
          const width = 100*value/total;
          const categoryIndex = categoryIndices[i];
          return '<i style="width:'+width+'%;background:'+riskBarPalette[categoryIndex]+'" title="'+
            riskCategoryLabels[categoryIndex]+': '+width.toFixed(1)+'%"></i>';
        }}).join('');
        return '<div class="risk-city-row"><span>'+spec.label+'</span>'+
          '<div class="risk-city-stack">'+segments+'</div></div>';
      }}).join('');
    }}
    function curvePath(x, y, values) {{
      return values.map(function(value, i) {{
        return (i ? 'L' : 'M') + x(i).toFixed(2) + ',' + y(value).toFixed(2);
      }}).join(' ');
    }}
    function drawCurveChart(feature) {{
      const svg = riskPanel.querySelector('.risk-curve-chart');
      const note = riskPanel.querySelector('.risk-curve-note');
      const heading = riskPanel.querySelector('.risk-curve-heading');
      const subheading = riskPanel.querySelector('.risk-curve-subheading');
      note.textContent = '';
      heading.textContent = '';
      subheading.textContent = '';
      if (!activeRiskCity || !feature || feature.risk_status !== 'computed') {{
        svg.innerHTML = '<text x="225" y="118" text-anchor="middle">Click an evaluated Census block to show its curves.</text>';
        return;
      }}
      const cityData = riskCurveData[activeRiskCity];
      const block = cityData && cityData.blocks[String(feature.GEOID)];
      if (!block || !cityData.nodes[block.node]) {{
        svg.innerHTML = '<text x="225" y="118" text-anchor="middle">Curve data unavailable for this block.</text>';
        return;
      }}
      const z = cityData.z.map(Number);
      const density = cityData.nodes[block.node].map(Number);
      const supportMax = Number(cityData.node_zmax[block.node]);
      const cost = block[activeRiskBiMode].map(Number);
      const hft=Number(feature.z_minor_mhhw_m), mod=Number(feature.z_moderate_mhhw_m), maj=Number(feature.z_major_mhhw_m);
      const cityDisplayNames = {{
        Boston:'Boston, MA', Atlantic_City:'Atlantic City, NJ',
        Galveston:'Galveston, TX', Mobile:'Mobile, AL', Key_West:'Key West, FL'
      }};
      heading.textContent = (cityDisplayNames[activeRiskCity] || activeRiskCity.replaceAll('_',' '))+
        ' - Census block '+String(feature.GEOID);
      subheading.textContent = 'Assigned CORA node '+block.node+
        ' | conditional above-MHHW probability density';
      // Moftakhari et al. plot probability density p(Z), not probability mass
      // per displayed bin. The KDE is the REVA empirical density estimate.
      const probabilityDensity = density.map(function(value) {{
        return Math.max(0,value);
      }});
      const expectedDensityContribution = cost.map(function(value, i) {{
        return value*probabilityDensity[i];
      }});
      const W=450,H=235,L=50,R=64,T=15,B=38;
      const plotBottom=H-B;
      const zMax=Math.max(...z,1);
      const densityMax=Math.max(...probabilityDensity,1e-9);
      const costMax=Math.max(...cost,1);
      const contributionMax=Math.max(...expectedDensityContribution,0);
      const costScale=naturalMoneyScale(costMax);
      const costDisplay=cost.map(value => value/costScale.divisor);
      const costDisplayMax=Math.max(...costDisplay,1e-12);
      // Keep the two-axis Moftakhari layout, but use a disclosed 1-2-5
      // engineering scale so C(Z)p(Z) remains legible without inventing a
      // hidden third axis. Its peak is targeted near one-half of the blue
      // curve's displayed maximum; the exact axis unit is reported below.
      const contributionScale=matchedMoneyScale(
        contributionMax,0.50*costDisplayMax
      );
      const contributionDisplay=expectedDensityContribution.map(
        value => value/contributionScale.divisor
      );
      const exposureObservedMax=Math.max(
        ...costDisplay,...contributionDisplay,1e-12
      );
      const exposureMax=1.04*exposureObservedMax;
      riskPanel.querySelector('.risk-cost-curve-label').textContent =
        'C(Z) ('+costScale.label+')';
      riskPanel.querySelector('.risk-integrand-curve-label').textContent =
        contributionScale.standard
          ? 'C(Z)p(Z) ('+contributionScale.label+'/m)'
          : 'C(Z)p(Z) (1 axis unit = '+contributionScale.label+'/m)';
      const xValue = value => L + (W-L-R)*value/zMax;
      const xIndex = index => xValue(z[index]);
      // Match the Moftakhari figure: frequency is zero at the top and grows
      // downward, while exposure/cost uses the conventional right-hand axis.
      // Match the Moftakhari presentation: both monetary curves use the same
      // visible right-axis coordinates, while each curve's real engineering
      // unit ($, $K, $M, or $B) is stated explicitly in the legend.
      const yP = value => T + (plotBottom-T)*value/densityMax;
      const yExposure = value => plotBottom-(plotBottom-T)*value/exposureMax;
      const barWidth=Math.max(1,(W-L-R)/z.length*0.82);
      const categoryColor = value => value<hft ? '#3288bd' : value<mod ? '#99d594' : value<maj ? '#fee08b' : '#d53e4f';
      let parts=['<rect class="risk-chart-frame" x="'+L+'" y="'+T+'" width="'+(W-L-R)+'" height="'+(plotBottom-T)+'" fill="#fff" stroke="#aaa"/>'];
      if (Number.isFinite(supportMax) && supportMax < zMax) {{
        const supportX = xValue(supportMax);
        parts.push('<rect x="'+supportX.toFixed(2)+'" y="'+T+'" width="'+
          Math.max(0,W-R-supportX).toFixed(2)+'" height="'+(plotBottom-T)+
          '" fill="#d9d9d9" fill-opacity="0.52"/>');
        parts.push('<line x1="'+supportX.toFixed(2)+'" x2="'+supportX.toFixed(2)+
          '" y1="'+T+'" y2="'+plotBottom+'" stroke="#555" stroke-dasharray="4 3"/>');
      }}
      probabilityDensity.forEach(function(value,i) {{
        parts.push('<rect x="'+(xIndex(i)-barWidth/2).toFixed(2)+'" y="'+T+
          '" width="'+barWidth.toFixed(2)+'" height="'+Math.max(0,yP(value)-T).toFixed(2)+
          '" fill="'+categoryColor(z[i])+'" fill-opacity="0.72"/>');
      }});
      if (activeShowRiskThresholds) {{
        [[hft,'HFT','#99d594'],[mod,'ModFT','#fee08b'],[maj,'MajFT','#d53e4f']].forEach(function(item, thresholdIndex) {{
          const value=item[0], label=item[1], lineColor=item[2];
          if (Number.isFinite(value) && value<=zMax) {{
            const tx=xValue(value).toFixed(2);
            parts.push('<line x1="'+tx+'" x2="'+tx+
              '" y1="'+T+'" y2="'+plotBottom+'" stroke="'+lineColor+'" stroke-width="1.2" stroke-dasharray="3 3"/>');
            parts.push('<text x="'+tx+'" y="'+(T+10+thresholdIndex*10)+
              '" text-anchor="middle" fill="#333">'+label+'</text>');
          }}
        }});
      }}
      parts.push('<path d="'+curvePath(xIndex,yExposure,costDisplay)+'" fill="none" stroke="#1976c9" stroke-width="2.2"/>');
      parts.push('<path d="'+curvePath(xIndex,yExposure,contributionDisplay)+'" fill="none" stroke="#63c653" stroke-width="1.8"/>');
      costDisplay.forEach(function(value,i) {{ if(i%2===0) parts.push('<circle cx="'+xIndex(i).toFixed(2)+'" cy="'+yExposure(value).toFixed(2)+
        '" r="3.0" fill="#fee08b" stroke="#d53e4f" stroke-width="1.4"/>'); }});
      contributionDisplay.forEach(function(value,i) {{
        const px=xIndex(i).toFixed(2), py=yExposure(value).toFixed(2);
        parts.push('<path d="M'+(xIndex(i)-2.2).toFixed(2)+','+py+' L'+(xIndex(i)+2.2).toFixed(2)+','+py+
          ' M'+px+','+(yExposure(value)-2.2).toFixed(2)+' L'+px+','+(yExposure(value)+2.2).toFixed(2)+
          '" fill="none" stroke="#63c653" stroke-width="0.8"/>');
      }});
      [0,zMax/5,2*zMax/5,3*zMax/5,4*zMax/5,zMax].forEach(function(value) {{
        const px=xValue(value).toFixed(2);
        parts.push('<line x1="'+px+'" x2="'+px+'" y1="'+plotBottom+'" y2="'+(plotBottom+4)+'" stroke="#777"/>');
        parts.push('<text x="'+px+'" y="'+(plotBottom+16)+'" text-anchor="middle">'+value.toFixed(1)+'</text>');
      }});
      [0,densityMax/4,densityMax/2,3*densityMax/4,densityMax].forEach(function(value) {{
        const py=yP(value).toFixed(2);
        parts.push('<line x1="'+(L-4)+'" x2="'+L+'" y1="'+py+'" y2="'+py+'" stroke="#777"/>');
        parts.push('<text x="'+(L-7)+'" y="'+(Number(py)+3)+'" text-anchor="end">'+value.toFixed(densityMax<0.1?3:2)+'</text>');
      }});
      [0,exposureMax/4,exposureMax/2,3*exposureMax/4,exposureMax].forEach(function(value) {{
        const py=yExposure(value).toFixed(2);
        parts.push('<line x1="'+(W-R)+'" x2="'+(W-R+4)+'" y1="'+py+'" y2="'+py+'" stroke="#1976c9"/>');
        parts.push('<text x="'+(W-R+7)+'" y="'+(Number(py)+3)+'" fill="#1976c9">'+axisNumber(value,exposureMax)+'</text>');
      }});
      parts.push('<line x1="'+L+'" x2="'+(W-R)+'" y1="'+plotBottom+'" y2="'+plotBottom+'" stroke="#777"/>');
      parts.push('<text x="'+((L+W-R)/2)+'" y="'+(H-3)+'" text-anchor="middle">Water Level above MHHW (m)</text>');
      parts.push('<text x="13" y="'+((T+plotBottom)/2)+'" transform="rotate(-90 13 '+((T+plotBottom)/2)+')" text-anchor="middle">Probability density p(Z)</text>');
      parts.push('<text x="430" y="'+((T+plotBottom)/2)+'" transform="rotate(90 430 '+((T+plotBottom)/2)+')" text-anchor="middle" fill="#1976c9">Property Exposure</text>');
      svg.innerHTML=parts.join('');
      const noteParts = [];
      const lowerBound = activeRiskMetric === 'risk_major' ? maj
        : activeRiskMetric === 'risk_moderate' ? mod
        : activeRiskMetric === 'risk_minor' ? hft : null;
      if (Number.isFinite(lowerBound) && Number.isFinite(supportMax) && supportMax <= lowerBound) {{
        noteParts.push(riskMetricLabels[activeRiskMetric] +
          ' begins at ' + lowerBound.toFixed(2) + ' m, above the assigned-node KDE support ('+
          supportMax.toFixed(2) + ' m). The block is shown as unsupported, not zero hazard.');
      }}
      note.textContent = noteParts.join(' ');
    }}
    function donutPoint(cx, cy, radius, angle) {{
      return [cx + radius*Math.cos(angle), cy + radius*Math.sin(angle)];
    }}
    function donutArc(cx, cy, outerRadius, innerRadius, startAngle, endAngle) {{
      const span = Math.min(endAngle-startAngle, Math.PI*2-0.0001);
      const end = startAngle + span;
      const large = span > Math.PI ? 1 : 0;
      const p1=donutPoint(cx,cy,outerRadius,startAngle);
      const p2=donutPoint(cx,cy,outerRadius,end);
      const p3=donutPoint(cx,cy,innerRadius,end);
      const p4=donutPoint(cx,cy,innerRadius,startAngle);
      return 'M'+p1[0].toFixed(2)+','+p1[1].toFixed(2)+
        ' A'+outerRadius+','+outerRadius+' 0 '+large+' 1 '+p2[0].toFixed(2)+','+p2[1].toFixed(2)+
        ' L'+p3[0].toFixed(2)+','+p3[1].toFixed(2)+
        ' A'+innerRadius+','+innerRadius+' 0 '+large+' 0 '+p4[0].toFixed(2)+','+p4[1].toFixed(2)+' Z';
    }}
    function drawCostDonut(feature) {{
      const svg = riskPanel.querySelector('.risk-cost-donut');
      const note = riskPanel.querySelector('.risk-cost-note');
      if (!activeRiskCity || !feature || feature.risk_status !== 'computed') {{
        svg.innerHTML = '<text x="225" y="95" text-anchor="middle">Click an evaluated Census block to show cost contributors.</text>';
        note.textContent = '';
        return;
      }}
      const cityData = riskCurveData[activeRiskCity];
      const block = cityData && cityData.blocks[String(feature.GEOID)];
      const raw = block && block.cost_components && block.cost_components[activeRiskCostLevel];
      if (!raw) {{
        svg.innerHTML = '<text x="225" y="95" text-anchor="middle">Cost-component data unavailable.</text>';
        note.textContent = '';
        return;
      }}
      const labels=['Structure','Contents','Business interruption','Vehicles','Population'];
      const colors=['#d53e4f','#fc8d59','#fee08b','#99d594','#3288bd'];
      const values=raw.map((value,index) =>
        activeRiskBiMode === 'without_bi' && index === 2 ? 0 : Math.max(0,Number(value||0)));
      const total=values.reduce((sum,value)=>sum+value,0);
      if (!(total>0)) {{
        svg.innerHTML = '<text x="225" y="95" text-anchor="middle">No modeled cost at this block water level.</text>';
        note.textContent = 'All five cost components are zero at the selected level.';
        return;
      }}
      let angle=-Math.PI/2;
      let parts=['<circle cx="91" cy="91" r="59" fill="#f2f2f2" stroke="#bbb"/>'];
      values.forEach(function(value,index) {{
        if (!(value>0)) return;
        const next=angle+Math.PI*2*value/total;
        parts.push('<path d="'+donutArc(91,91,59,33,angle,next)+'" fill="'+colors[index]+'" stroke="#fff" stroke-width="1"/>');
        angle=next;
      }});
      parts.push('<circle cx="91" cy="91" r="32" fill="#fff"/>');
      parts.push('<text x="91" y="87" text-anchor="middle">Total cost</text>');
      parts.push('<text x="91" y="104" text-anchor="middle" font-weight="bold">'+money(total)+'</text>');
      values.forEach(function(value,index) {{
        const y=35+index*29;
        const pct=100*value/total;
        parts.push('<rect x="176" y="'+(y-10)+'" width="13" height="13" fill="'+colors[index]+'"/>');
        parts.push('<text x="197" y="'+y+'">'+labels[index]+'</text>');
        parts.push('<text x="438" y="'+y+'" text-anchor="end">'+pct.toFixed(1)+'% | '+money(value)+'</text>');
      }});
      svg.innerHTML=parts.join('');
      const levelLabels={{minor:'HFT',moderate:'ModFT',major:'MajFT',maximum:'KDE support maximum'}};
      note.textContent='Block '+feature.GEOID+' | '+levelLabels[activeRiskCostLevel]+
        ' | total '+money(total)+
        (activeRiskBiMode === 'without_bi' ? ' | BI excluded' : '');
    }}
    function riskColumn(metric, mode) {{
      return mode === 'with_bi' ? metric : metric + '_without_bi';
    }}
    function riskValue(values, metric, mode, domain) {{
      if (domain === 'threshold_window' && metric === 'probabilistic_risk') {{
        const explicit = riskColumn('probabilistic_risk_threshold_window',mode);
        if (Object.prototype.hasOwnProperty.call(values, explicit))
          return Number(values[explicit] || 0);
        return riskCategories.reduce(
          (sum,column) => sum + Number(values[riskColumn(column,mode)] || 0), 0);
      }}
      if (domain === 'noaa_domain') {{
        if (metric === 'risk_below_minor') return 0;
        if (metric === 'probabilistic_risk') {{
          const explicit = riskColumn('probabilistic_risk_at_or_above_minor',mode);
          if (Object.prototype.hasOwnProperty.call(values, explicit))
            return Number(values[explicit] || 0);
          return ['risk_minor','risk_moderate','risk_major']
            .reduce((sum,column) => sum + Number(values[riskColumn(column,mode)] || 0), 0);
        }}
      }}
      return Number(values[riskColumn(metric, mode)] || 0);
    }}
    function selectedRangeOutsideKdeSupport(values, metric) {{
      const supportMax = Number(values.z_max_integrated_mhhw);
      if (!Number.isFinite(supportMax)) return false;
      let lowerBound = null;
      if (metric === 'risk_minor') lowerBound = Number(values.z_minor_mhhw_m);
      if (metric === 'risk_moderate') lowerBound = Number(values.z_moderate_mhhw_m);
      if (metric === 'risk_major') lowerBound = Number(values.z_major_mhhw_m);
      return Number.isFinite(lowerBound) && supportMax <= lowerBound;
    }}
    function riskStyle(feature, metric, cityName, mode) {{
      const p = feature.properties || {{}};
      if (p.risk_status === 'water_only_census_block') return {{fillColor:'#3288bd',color:'#fff',weight:.2,fillOpacity:0}};
      if (p.risk_status === 'outside_fim_support') return {{fillColor:'#9c9c9c',color:'#fff',weight:.35,fillOpacity:.72}};
      if (p.risk_status !== 'computed') return {{fillColor:'#eeeeee',color:'#fff',weight:.3,fillOpacity:.78}};
      if (selectedRangeOutsideKdeSupport(p, metric)) return {{fillColor:'#7A5195',color:'#fff',weight:.3,fillOpacity:.78}};
      const value = riskValue(p, metric, mode, activeRiskDomain);
      if (!Number.isFinite(value) || value <= 0) return {{fillColor:'#ffffff',color:'#fff',weight:.3,fillOpacity:0}};
      const vmax = Number(riskSpecs[cityName].scales[activeRiskDomain][mode][metric] || 1);
      const index = Math.min(riskBlockPalette.length-1,
        Math.floor(value/vmax*riskBlockPalette.length));
      return {{fillColor:riskBlockPalette[index],color:'#fff',weight:.3,fillOpacity:.84}};
    }}
    function drawRiskBars(values, mode) {{
      const host = riskPanel.querySelector('.risk-bars');
      const stack = riskPanel.querySelector('.risk-block-stack');
      const categoryIndices = visibleRiskCategoryIndices();
      const categoryValues = categoryIndices.map(
        i => riskValue(values,riskCategories[i],mode,activeRiskDomain));
      const rawTotal = categoryValues.reduce((sum,value) => sum + value, 0);
      const total = Math.max(1, rawTotal);
      stack.innerHTML = categoryValues.map(function(value, i) {{
        const categoryIndex = categoryIndices[i];
        const width = Math.max(0, Math.min(100, 100*value/total));
        return '<i style="width:'+width+'%;background:'+riskBarPalette[categoryIndex]+'" title="'+
          riskCategoryLabels[categoryIndex]+': '+width.toFixed(1)+'% | '+money(value)+'"></i>';
      }}).join('');
      host.innerHTML = categoryIndices.map(function(categoryIndex, i) {{
        const column = riskCategories[categoryIndex];
        const value = categoryValues[i];
        const width = Math.max(0, Math.min(100, 100*value/total));
        return '<div class="risk-bar-row"><span>'+riskCategoryLabels[categoryIndex]+'</span>'+
          '<div class="risk-bar-track"><div class="risk-bar-fill" style="width:'+width+'%;background:'+riskBarPalette[categoryIndex]+'"></div></div>'+
          '<span class="risk-bar-value">'+width.toFixed(1)+'% | '+money(value)+'</span></div>';
      }}).join('');
    }}
    function updateRiskSelection() {{
      if (!activeRiskCity) return;
      if (activeRiskSelection) {{
        drawRiskBars(activeRiskSelection, activeRiskBiMode);
        const total = riskValue(
          activeRiskSelection, 'probabilistic_risk',
          activeRiskBiMode, activeRiskDomain);
        riskPanel.querySelector('.risk-selected').innerHTML =
          '<strong>Block '+activeRiskSelection.GEOID+'</strong><br>'+
          (activeRiskBiMode === 'with_bi' ? 'Including' : 'Excluding')+
          ' business interruption: '+money(total)+' | status: '+
          activeRiskSelection.risk_status;
      }} else {{
        riskPanel.querySelector('.risk-block-stack').innerHTML = '';
        riskPanel.querySelector('.risk-bars').innerHTML = '';
        riskPanel.querySelector('.risk-selected').textContent =
          'Click a Census block to show its NOAA-range risk contribution.';
      }}
      drawCurveChart(activeRiskSelection);
      drawCostDonut(activeRiskSelection);
    }}
    function restyleRisk() {{
      if (!activeRiskCity) return;
      riskLayers[activeRiskCity].blocks.eachLayer(function(layer) {{
        layer.setStyle(riskStyle(layer.feature, activeRiskMetric, activeRiskCity, activeRiskBiMode));
      }});
      if (activeRiskLayer) activeRiskLayer.setStyle({{color:'#d7191c',weight:2}});
      riskPanel.querySelectorAll('button[data-metric]').forEach(function(button) {{
        button.classList.toggle('active', button.dataset.metric === activeRiskMetric);
      }});
      const spec = riskSpecs[activeRiskCity];
      const domainLabel = activeRiskDomain === 'threshold_window'
        ? 'Z >= 0.9 block HFT'
        : activeRiskDomain === 'noaa_domain'
          ? 'Z >= block HFT' : 'Z >= 0 m MHHW (diagnostic)';
      riskPanel.querySelector('.risk-current').textContent = spec.label + ' - ' +
        riskMetricLabels[activeRiskMetric] + ' - ' +
        (activeRiskBiMode === 'with_bi' ? 'BI included' : 'BI excluded')+
        ' - ' + domainLabel +
        ' | ' + spec.computed.toLocaleString() +
        ' evaluated; ' + spec.dry.toLocaleString() + ' dry; ' +
        spec.water.toLocaleString() + ' water-only excluded';
    }}
    function selectRiskCity(cityName) {{
      const stateCode = cityName.startsWith('reva-state:') ? cityName.slice(11) : null;
      const stateMode = !!(stateCode && window.REVAStateMap?.has(stateCode));
      if (!stateMode && cityName !== '__overview__' && !riskLayers[cityName]) return;
      window.REVAStateMap?.leave(stateMode || cityName === '__overview__');
      Object.keys(riskLayers).forEach(function(name) {{
        riskMap.removeLayer(riskLayers[name].blocks);
        riskMap.removeLayer(riskLayers[name].boundary);
        riskMap.removeLayer(riskLayers[name].nodes);
        riskMap.removeLayer(riskLayers[name].thresholds);
      }});
      if (cityName === '__overview__' || stateMode) {{
        activeRiskCity = null;
        activeRiskSelection = null;
        activeRiskLayer = null;
        if (!stateMode) riskMap.setView([39.5,-98.35],4);
        riskPanel.querySelector('#risk-city-select').value = '__overview__';
        riskPanel.querySelector('.risk-current').textContent = 'Select a pilot city or a regional study area.';
        riskPanel.querySelector('.risk-block-stack').innerHTML = '';
        riskPanel.querySelector('.risk-bars').innerHTML = '';
        riskPanel.querySelector('.risk-selected').textContent = 'Click a Census block for block-specific values.';
        drawCurveChart(null);
        drawCostDonut(null);
        if (stateMode) window.REVAStateMap.show(stateCode);
        return;
      }}
      activeRiskCity = cityName;
      activeRiskSelection = null;
      activeRiskLayer = null;
      riskMap.addLayer(riskLayers[cityName].blocks);
      riskMap.addLayer(riskLayers[cityName].boundary);
      if (activeShowRiskNodes) riskMap.addLayer(riskLayers[cityName].nodes);
      if (activeShowRiskThresholdPoints) riskMap.addLayer(riskLayers[cityName].thresholds);
      riskMap.fitBounds(riskLayers[cityName].bounds, {{padding:[12,12]}});
      riskPanel.querySelector('#risk-city-select').value = cityName;
      restyleRisk();
      updateRiskSelection();
    }}
    const riskControl = L.control({{position:'bottomright'}});
    riskControl.onAdd = function() {{
      riskPanel = L.DomUtil.create('div','reva-risk-panel leaflet-control');
      riskPanel.innerHTML = {json.dumps(panel_html)};
      L.DomEvent.disableClickPropagation(riskPanel);
      L.DomEvent.disableScrollPropagation(riskPanel);
      riskPanel.querySelector('#risk-city-select').addEventListener('change', function() {{selectRiskCity(this.value);}});
      riskPanel.querySelector('#risk-bi-select').addEventListener('change', function() {{
        activeRiskBiMode=this.value;
        drawCityComparison();
        restyleRisk();
        updateRiskSelection();
      }});
      riskPanel.querySelector('#risk-domain-select').addEventListener('change', function() {{
        activeRiskDomain=this.value;
        updateRiskDomainVisibility();
        drawCityComparison();
        restyleRisk();
        updateRiskSelection();
      }});
      riskPanel.querySelector('#risk-show-nodes').addEventListener('change', function() {{
        activeShowRiskNodes=this.checked;
        if (!activeRiskCity) return;
        if (activeShowRiskNodes) riskMap.addLayer(riskLayers[activeRiskCity].nodes);
        else riskMap.removeLayer(riskLayers[activeRiskCity].nodes);
      }});
      riskPanel.querySelector('#risk-show-threshold-points').addEventListener('change', function() {{
        activeShowRiskThresholdPoints=this.checked;
        if (!activeRiskCity) return;
        if (activeShowRiskThresholdPoints) riskMap.addLayer(riskLayers[activeRiskCity].thresholds);
        else riskMap.removeLayer(riskLayers[activeRiskCity].thresholds);
      }});
      riskPanel.querySelector('#risk-show-thresholds').addEventListener('change', function() {{
        activeShowRiskThresholds=this.checked;
        drawCurveChart(activeRiskSelection);
      }});
      riskPanel.querySelector('#risk-cost-level-select').addEventListener('change', function() {{
        activeRiskCostLevel=this.value;
        drawCostDonut(activeRiskSelection);
      }});
      riskPanel.querySelector('#risk-theme-toggle').addEventListener('click', function() {{
        setRiskTheme(activeRiskTheme === 'dark' ? 'light' : 'dark');
      }});
      riskPanel.querySelectorAll('button[data-metric]').forEach(function(button) {{
        button.addEventListener('click', function() {{
          activeRiskMetric=this.dataset.metric;
          restyleRisk();
          updateRiskSelection();
        }});
      }});
      riskPanel.querySelector('button[data-metric="probabilistic_risk"]').classList.add('active');
      updateRiskDomainVisibility();
      drawCityComparison();
      drawCurveChart(null);
      drawCostDonut(null);
      setRiskTheme(activeRiskTheme);
      return riskPanel;
    }};
    riskControl.addTo(riskMap);
    riskPanel.classList.remove('leaflet-control');
    document.body.appendChild(riskPanel);
    setTimeout(function() {{ riskMap.invalidateSize(); }}, 0);
    window.addEventListener('resize', function() {{
      setTimeout(function() {{ riskMap.invalidateSize(); }}, 60);
    }});
    Object.keys(riskLayers).forEach(function(cityName) {{
      riskMap.removeLayer(riskLayers[cityName].nodes);
      riskLayers[cityName].boundary.eachLayer(function(layer) {{
        layer.options.interactive = false;
        layer.off();
        if (layer._path) layer._path.style.pointerEvents = 'none';
      }});
      riskLayers[cityName].blocks.eachLayer(function(layer) {{
        if (layer._path) layer._path.style.cursor = 'pointer';
        layer.on('click', function(event) {{
          if (event && event.originalEvent) L.DomEvent.stopPropagation(event.originalEvent);
          const p = layer.feature.properties || {{}};
          activeRiskSelection = p;
          activeRiskLayer = layer;
          restyleRisk();
          updateRiskSelection();
        }});
      }});
    }});
    {''.join(marker_events)}
    """
    _add_script_after_layers(fmap, script)
    folium.LayerControl(collapsed=True, position="topleft").add_to(fmap)

    output_root = Path(run_cities[0]["city_dir"]).parents[1]
    output = output_root / "REVA_block_risk_dashboard.html"
    output.parent.mkdir(parents=True, exist_ok=True)
    figure.save(str(output))
    if display_map:
        from IPython.display import display
        display(figure)
    print(f"  Risk presentation dashboard: {output}")
    return {"path": output, "map": figure, "cities": city_views}


def display_risk_dashboard(
        run_cities, risk_results, boundary_cache, risk_results_no_bi=None):
    """Notebook-friendly alias that displays and saves the dashboard."""
    return build_risk_presentation_dashboard(
        run_cities, risk_results, boundary_cache,
        risk_results_no_bi=risk_results_no_bi, display_map=True)
