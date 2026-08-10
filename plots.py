# -*- coding: utf-8 -*-
"""
plots.py — Notebook plotting functions
------------------------------------------
Every static matplotlib plot that used to live inline in the pipeline
notebook, as a separate function. Each function takes the notebook
state it needs (RUN_CITIES, results, BOUNDARY_CACHE, ...) as explicit
parameters rather than reading notebook globals implicitly.

Interactive plots (folium/ipyleaflet maps with live widget callbacks)
are NOT here — they stay in the notebook since their state is tied to
notebook-level widgets, not a one-shot function call.
"""

import os
import traceback
from pathlib import Path

import numpy as np
import pandas as pd
import matplotlib.pyplot as plt
import matplotlib.ticker as mticker
import matplotlib.patches as mpatches
from matplotlib.colors import Normalize, TwoSlopeNorm
from matplotlib.cm import ScalarMappable
from matplotlib import rcParams
from IPython.display import display

from output_paths import shared_gis, shared_csv, pillar1_fig, pillar3_csv
from map_style import style_static_map


FMT_USD = mticker.FuncFormatter(
    lambda x, _: f"${x/1e6:.0f}M" if x >= 1e6 else f"${x/1e3:.0f}K"
)


# ══════════════════════════════════════════════════════════════════
# Boundary / exposure QC
# ══════════════════════════════════════════════════════════════════

def plot_boundary_qc(run_cities, boundary_cache, tiger_cache):
    """Boundary quality-control plot — census blocks + authoritative boundary."""
    for city in run_cities:
        city_name = city["city"]
        boundary = boundary_cache.get(city_name)
        blocks = tiger_cache.get(city_name)
        if boundary is None or blocks is None:
            print(f"  ✗ {city_name}: authoritative geometry is not loaded")
            continue

        fig, ax = plt.subplots(figsize=(7, 7))
        blocks.boundary.plot(ax=ax, color="#9ca3af", linewidth=0.25)
        style_static_map(
            ax,
            boundary=boundary,
            crs=blocks.crs,
            title=f"{city_name.replace('_', ' ')} — 2020 Census boundary and blocks",
        )
        display(fig)
        plt.close(fig)
        print(
            f"  ✓ {city_name}: {len(blocks):,} blocks; "
            f"{boundary['AREA_TYPE'].iloc[0].upper()} GEOID {boundary['GEOID'].iloc[0]}"
        )


def plot_exposure_check(run_cities):
    """CSV-vs-GPKG consistency check for blocks_m — table + coverage bar chart."""
    summary_rows = []

    for city in run_cities:
        city_name = city["city"]
        print(f"\n{'='*50}")
        print(f"  Exposure aggregation check")
        print(f"  {city['state'].replace('_',' ')} / {city_name.replace('_',' ')}")
        print(f"{'='*50}")

        try:
            csv_path = os.path.join(shared_csv(city["city_dir"]), "blocks_m.csv")
            gpkg_path = os.path.join(shared_gis(city["city_dir"]), "blocks_m.gpkg")

            if not os.path.exists(csv_path):
                print("  ✗ blocks_m.csv not found")
                continue
            if not os.path.exists(gpkg_path):
                print("  ✗ blocks_m.gpkg not found")
                continue

            import geopandas as gpd
            blocks_csv = pd.read_csv(csv_path, dtype={"GEOID": str})
            blocks_gpkg = gpd.read_file(gpkg_path)

            blocks_csv["GEOID"] = blocks_csv["GEOID"].astype(str).str.zfill(15)
            blocks_gpkg["GEOID"] = blocks_gpkg["GEOID"].astype(str).str.zfill(15)

            total_csv_buildings = blocks_csv["n_buildings"].sum()
            total_csv_value = blocks_csv["val_struct_total"].sum()
            total_gpkg_buildings = blocks_gpkg["n_buildings"].sum()
            total_gpkg_value = blocks_gpkg["val_struct_total"].sum()

            missing_geoids = set(blocks_csv["GEOID"]) - set(blocks_gpkg["GEOID"])
            missing_n = len(missing_geoids)
            missing_bldgs = total_csv_buildings - total_gpkg_buildings
            missing_value = total_csv_value - total_gpkg_value
            pct_captured = (
                100 * total_gpkg_buildings / total_csv_buildings
                if total_csv_buildings > 0 else np.nan
            )

            print(f"  {'':25} {'CSV':>12} {'GPKG':>12}")
            print(f"  {'-'*52}")
            print(f"  {'Blocks':25}{len(blocks_csv):>12,}{len(blocks_gpkg):>12,}")
            print(f"  {'Buildings':25}{total_csv_buildings:>12,.0f}{total_gpkg_buildings:>12,.0f}")
            print(f"  {'Struct value ($M)':25}{total_csv_value/1e6:>12.1f}{total_gpkg_value/1e6:>12.1f}")
            print(f"  {'-'*52}")
            print(f"  {'Missing GEOIDs':25}{missing_n:>12,}")
            print(f"  {'Missing buildings':25}{missing_bldgs:>12,.0f}")
            print(f"  {'Missing value ($M)':25}{missing_value/1e6:>12.1f}")
            print(f"  {'Coverage':25}{pct_captured:>11.1f}%")

            if len(blocks_csv) == len(blocks_gpkg) and abs(missing_bldgs) == 0:
                status = "MATCH"
                print("  ✓ CSV and GPKG fully agree")
            else:
                status = "CHECK"
                print(f"  ⚠ {missing_n:,} GEOIDs differ between CSV and GPKG")

            summary_rows.append({
                "city": city_name.replace("_", " "),
                "state": city["state"].replace("_", " "),
                "csv_blocks": len(blocks_csv),
                "gpkg_blocks": len(blocks_gpkg),
                "missing_geoids": missing_n,
                "csv_buildings": total_csv_buildings,
                "gpkg_buildings": total_gpkg_buildings,
                "coverage_pct": pct_captured,
                "status": status,
            })

        except Exception as e:
            print(f"  ✗ failed: {e}")
            traceback.print_exc()

    summary = pd.DataFrame(summary_rows)
    if not summary.empty:
        display(summary)

        fig, ax = plt.subplots(figsize=(max(8, len(summary) * 1.2), 4.5))
        ax.bar(summary["city"], summary["coverage_pct"])
        ax.set_ylim(95, 101)
        ax.set_ylabel("Coverage (%)")
        ax.set_title("CSV vs GPKG consistency check")
        for i, v in enumerate(summary["coverage_pct"]):
            ax.text(i, v + 0.05, f"{v:.1f}%", ha="center", fontsize=8)
        plt.xticks(rotation=30, ha="right")
        plt.tight_layout()
        display(fig)
        plt.close()

    return summary


# ══════════════════════════════════════════════════════════════════
# Building footprints
# ══════════════════════════════════════════════════════════════════

def _footprint_figsize(bounds, base=8.5, min_size=6, max_size=12):
    xmin, ymin, xmax, ymax = bounds
    width, height = xmax - xmin, ymax - ymin
    if width <= 0 or height <= 0:
        return (8, 8)
    aspect = width / height
    if aspect >= 1:
        fig_w, fig_h = base, base / aspect
    else:
        fig_h, fig_w = base, base * aspect
    return (
        float(np.clip(fig_w, min_size, max_size)),
        float(np.clip(fig_h, min_size, max_size)),
    )


def plot_footprint_area(run_cities, results, boundary_cache):
    """Building footprint area choropleth (Microsoft footprints), per city."""
    from study_boundaries import boundary_extent, filter_to_boundary

    for city in run_cities:
        city_name = city["city"]
        fig_dir = Path(pillar1_fig(city["city_dir"]))

        if city_name not in results or "buildings" not in results[city_name]:
            print(f"  ✗ {city_name} — buildings not in results")
            continue

        gdf = results[city_name]["buildings"]
        if "ms_matched" not in gdf.columns or "ms_area_m2" not in gdf.columns:
            print(f"  ✗ {city_name} — ms columns missing")
            continue

        ms_path = Path(shared_gis(city["city_dir"])) / "ms_footprints.gpkg"
        if not ms_path.exists():
            print(f"  ✗ {city_name} — ms_footprints.gpkg missing")
            continue

        try:
            if city_name not in boundary_cache:
                raise KeyError(f"No authoritative boundary loaded for {city_name}")

            boundary = boundary_cache[city_name]
            gdf_wm = gdf.to_crs(epsg=3857)
            matched = filter_to_boundary(gdf_wm[gdf_wm["ms_matched"]].copy(), boundary)

            if matched.empty:
                print(f"  ✗ {city_name} — no matched buildings")
                continue

            extent, boundary_wm = boundary_extent(boundary, matched.crs, pad_fraction=0.04)
            fig_size = _footprint_figsize(boundary_wm.total_bounds)

            vmax = matched["ms_area_m2"].quantile(0.97)
            norm = Normalize(vmin=0, vmax=vmax)
            cmap = plt.cm.PuRd

            fig, ax = plt.subplots(figsize=fig_size, facecolor="white", constrained_layout=True)
            matched.plot(ax=ax, column="ms_area_m2", cmap=cmap, norm=norm,
                        markersize=4, alpha=0.75, zorder=3)
            ax.set_xlim(extent[0], extent[1])
            ax.set_ylim(extent[2], extent[3])

            style_static_map(
                ax, boundary=boundary_wm, crs=matched.crs,
                title=f"Building footprint area — {city_name.replace('_', ' ')}")

            sm = ScalarMappable(cmap=cmap, norm=norm)
            sm.set_array([])
            cbar = fig.colorbar(sm, ax=ax, fraction=0.025, pad=0.005, shrink=0.55)
            cbar.set_label("Area (m²)", fontsize=8)
            cbar.ax.tick_params(labelsize=7)

            out = fig_dir / "map_ms_area.png"
            fig.savefig(out, dpi=300, bbox_inches="tight", pad_inches=0.03)
            display(fig)
            plt.close(fig)

        except Exception as e:
            print(f"  ✗ {city_name} failed: {e}")
            traceback.print_exc()


def plot_ms_footprint_metrics(run_cities, results):
    """
    Microsoft Building Footprint metrics — 4-panel comparison by occupancy
    type (mean footprint area, shape-index distribution for RES vs COM,
    mean elongation, and MS-footprint match rate), one figure per city.
    """
    fmt_m2 = mticker.FuncFormatter(
        lambda x, _: f"{x/1000:.1f}k" if x >= 1000 else f"{x:.0f}"
    )
    occ_colors = ["#534AB7", "#D85A30", "#1D9E75", "#888780", "#BA7517"]
    required_ms_cols = {
        "occ_base", "ms_area_m2", "ms_elongation", "ms_shape_index", "ms_matched",
    }

    for city in run_cities:
        city_name = city["city"]

        if city_name not in results or "buildings" not in results[city_name]:
            print(f"  ✗ {city_name} — buildings not in results")
            continue

        gdf = results[city_name]["buildings"]
        missing = sorted(required_ms_cols.difference(gdf.columns))
        if missing:
            print(f"  ✗ {city_name} — missing columns: {missing}")
            continue

        occ = gdf["occ_base"].fillna("").astype(str)
        occ_groups = {
            "RES": occ.str.startswith("RES"),
            "COM": occ.str.startswith("COM"),
            "IND": occ.str.startswith("IND"),
            "GOV": occ.str.startswith("GOV"),
            "EDU": occ.str.startswith("EDU"),
        }
        occ_labels = list(occ_groups)
        area_means = [gdf.loc[m, "ms_area_m2"].mean() for m in occ_groups.values()]
        elong_means = [gdf.loc[m, "ms_elongation"].mean() for m in occ_groups.values()]
        match_pcts = [100 * gdf.loc[m, "ms_matched"].mean() for m in occ_groups.values()]

        fig, axes = plt.subplots(2, 2, figsize=(12, 8), facecolor="white", constrained_layout=True)
        fig.suptitle(
            f"Microsoft Building Footprint metrics — "
            f"{city['state'].replace('_', ' ')} / {city_name.replace('_', ' ')}",
            fontsize=13, fontweight="normal",
        )

        ax = axes[0, 0]
        bars = ax.bar(occ_labels, area_means, color=occ_colors, alpha=0.82, width=0.55)
        ax.bar_label(bars, fmt=lambda x: f"{x:.0f} m²", fontsize=9, padding=3)
        ax.set_title("Mean footprint area (m²)", fontsize=11)
        ax.set_ylabel("Area (m²)")
        ax.yaxis.set_major_formatter(fmt_m2)
        ax.spines[["top", "right"]].set_visible(False)
        ax.grid(axis="y", color="#e0e0e0", linewidth=0.7)

        ax2 = axes[0, 1]
        bins = np.arange(1.0, 3.0, 0.1)
        for label, color, mask in [
            ("RES", "#534AB7", occ_groups["RES"]),
            ("COM", "#D85A30", occ_groups["COM"]),
        ]:
            ax2.hist(gdf.loc[mask, "ms_shape_index"].dropna(), bins=bins,
                     color=color, alpha=0.70, label=label, edgecolor="none")
        ax2.set_title("Shape index — RES vs COM", fontsize=11)
        ax2.set_xlabel("Shape index (1 = circle)")
        ax2.set_ylabel("Count")
        ax2.legend(frameon=False, fontsize=9)
        ax2.spines[["top", "right"]].set_visible(False)
        ax2.grid(axis="y", color="#e0e0e0", linewidth=0.7)

        ax3 = axes[1, 0]
        bars3 = ax3.bar(occ_labels, elong_means, color=occ_colors, alpha=0.82, width=0.55)
        ax3.bar_label(bars3, fmt="%.2f", fontsize=9, padding=3)
        ax3.set_title("Mean elongation by occupancy", fontsize=11)
        ax3.set_ylabel("Elongation (max/min side)")
        ax3.spines[["top", "right"]].set_visible(False)
        ax3.grid(axis="y", color="#e0e0e0", linewidth=0.7)

        ax4 = axes[1, 1]
        bars4 = ax4.bar(occ_labels, match_pcts, color=occ_colors, alpha=0.82, width=0.55)
        ax4.bar_label(bars4, fmt="%.1f%%", fontsize=9, padding=3)
        ax4.set_title("Match rate by occupancy (%)", fontsize=11)
        ax4.set_ylabel("Match rate (%)")
        ax4.set_ylim(0, 105)
        ax4.spines[["top", "right"]].set_visible(False)
        ax4.grid(axis="y", color="#e0e0e0", linewidth=0.7)

        out = Path(pillar1_fig(city["city_dir"])) / "ms_footprint_metrics.png"
        fig.savefig(out, dpi=300, bbox_inches="tight", pad_inches=0.05)
        display(fig)
        plt.close(fig)
        print(f"  ✓ {city_name} → {out}")


def plot_occupancy_footprints(run_cities, results, boundary_cache):
    """Occupancy type + Microsoft footprint polygons map, per city."""
    import geopandas as gpd

    occ_colors = {
        "RES": "#534AB7", "COM": "#D85A30",
        "IND": "#1D9E75", "GOV": "#5F5E5A",
        "EDU": "#5F5E5A", "REL": "#5F5E5A",
    }

    for city in run_cities:
        city_name = city["city"]
        fig_dir = Path(pillar1_fig(city["city_dir"]))

        if city_name not in results or "buildings" not in results[city_name]:
            print(f"  ✗ {city_name} — buildings not in results")
            continue

        gdf = results[city_name]["buildings"]
        if "occ_base" not in gdf.columns:
            print(f"  ✗ {city_name} — occ_base column missing")
            continue

        ms_path = Path(shared_gis(city["city_dir"])) / "ms_footprints.gpkg"
        if not ms_path.exists():
            print(f"  ✗ {city_name} — ms_footprints.gpkg missing")
            continue

        try:
            gdf_wm = gdf.to_crs(epsg=3857)
            ms_wm = gpd.read_file(str(ms_path)).to_crs(epsg=3857)

            xmin, ymin, xmax, ymax = gdf_wm.total_bounds
            pad = (xmax - xmin) * 0.05
            extent = [xmin - pad, xmax + pad, ymin - pad, ymax + pad]

            fig, ax = plt.subplots(figsize=(10, 9), facecolor="white")
            fig.suptitle(
                f"{city_name.replace('_', ' ')} — Occupancy type and building footprints",
                fontsize=13, fontweight="normal", color="#2C2C2A")

            ms_wm.plot(ax=ax, color="#B4B2A9", edgecolor="#888780",
                       linewidth=0.4, alpha=0.70, zorder=2)

            for occ_prefix, clr in occ_colors.items():
                sub = gdf_wm[gdf_wm["occ_base"].str.startswith(occ_prefix)]
                if len(sub) == 0:
                    continue
                sub.plot(ax=ax, color=clr, markersize=3, alpha=0.80, zorder=3)

            style_static_map(
                ax, boundary=boundary_cache[city_name], crs=gdf_wm.crs)

            patches = [
                mpatches.Patch(color=clr, label=occ, alpha=0.85)
                for occ, clr in occ_colors.items()
                if gdf_wm["occ_base"].str.startswith(occ).any()
            ]
            patches.append(mpatches.Patch(color="#B4B2A9", label="MS footprint", alpha=0.8))
            ax.legend(handles=patches, frameon=False, fontsize=9,
                     loc="lower right", labelcolor="#2C2C2A")

            ax.set_xlim(extent[0], extent[1])
            ax.set_ylim(extent[2], extent[3])
            fig.patch.set_facecolor("white")

            out = fig_dir / "map_occ_footprints.png"
            fig.savefig(out, dpi=300, bbox_inches="tight", pad_inches=0.03)
            plt.tight_layout()
            display(fig)
            plt.close()

        except Exception as e:
            print(f"  ✗ {city_name} failed: {e}")
            traceback.print_exc()


# ══════════════════════════════════════════════════════════════════
# Exposure spatial maps (journal quality)
# ══════════════════════════════════════════════════════════════════

def _dominant_occ(row):
    if row["pct_residential"] >= 60:
        return "Residential"
    if row["pct_commercial"] >= 60:
        return "Commercial"
    if row["n_industrial"] > 0:
        return "Industrial"
    return "Mixed"


def _exposure_figsize(extent):
    xmin, xmax, ymin, ymax = extent
    dx, dy = xmax - xmin, ymax - ymin
    if dx <= 0 or dy <= 0:
        return 9.5, 8.0
    aspect = dx / dy
    if aspect > 1.5:
        return 10.5, 7.5
    elif aspect > 0.8:
        return 9.5, 8.0
    return 8.5, 9.5


def plot_exposure_maps(run_cities, results, boundary_cache):
    """4-panel journal-quality exposure map (structure value, FFE, building
    density, dominant occupancy) per city."""
    import geopandas as gpd
    from study_boundaries import filter_to_boundary

    rcParams.update({
        "font.family":       "Times New Roman",
        "font.size":         9,
        "axes.linewidth":    0.6,
        "xtick.major.width": 0.6,
        "ytick.major.width": 0.6,
        "pdf.fonttype":      42,
        "svg.fonttype":      "none",
    })

    fmt_m = mticker.FuncFormatter(
        lambda x, _: f"${x/1e6:.0f}M" if x >= 1e6 else f"${x/1e3:.0f}K"
    )
    occ_colors = {
        "Residential": "#534AB7", "Commercial": "#D85A30",
        "Industrial": "#1D9E75", "Mixed": "#888780",
    }
    panel_labels = ["(a)", "(b)", "(c)", "(d)"]

    for city in run_cities:
        city_name = city["city"]
        outdir = Path(pillar1_fig(city["city_dir"]))

        try:
            gpkg_path = Path(shared_gis(city["city_dir"])) / "blocks_m.gpkg"
            if gpkg_path.exists():
                blocks = gpd.read_file(gpkg_path)
            elif city_name in results and "blocks" in results[city_name]:
                blocks = results[city_name]["blocks"]
            else:
                print(f"  ✗ {city_name} — blocks not found")
                continue

            if city_name not in boundary_cache:
                raise KeyError(f"No authoritative boundary loaded for {city_name}")
            blocks_wm = filter_to_boundary(blocks.to_crs(epsg=3857), boundary_cache[city_name])
            blocks_wm = blocks_wm[blocks_wm.geometry.geom_type.isin(["Polygon", "MultiPolygon"])].copy()

            if len(blocks_wm) == 0:
                print(f"  ✗ {city_name} — no polygon blocks found")
                continue

            required_cols = [
                "val_struct_total", "FFE_m_vwmean", "n_buildings",
                "pct_residential", "pct_commercial", "n_industrial",
            ]
            missing_cols = [c for c in required_cols if c not in blocks_wm.columns]
            if missing_cols:
                print(f"  ✗ {city_name} — missing columns: {missing_cols}")
                continue

            xmin, ymin, xmax, ymax = blocks_wm.total_bounds
            pad_x, pad_y = (xmax - xmin) * 0.04, (ymax - ymin) * 0.04
            ext = [xmin - pad_x, xmax + pad_x, ymin - pad_y, ymax + pad_y]
            fig_w, fig_h = _exposure_figsize(ext)

            fig, axes = plt.subplots(2, 2, figsize=(fig_w, fig_h),
                                     facecolor="white", constrained_layout=True)
            # No manual y= here: constrained_layout auto-reserves room for the
            # suptitle above the panel titles. It still doesn't leave enough
            # of a gap on its own, so widen the engine's own top padding
            # (h_pad) rather than hand-tuning a y value per figure size.
            fig.get_layout_engine().set(h_pad=0.08, hspace=0.06)
            fig.suptitle(
                f"{city_name.replace('_', ' ')} — Census block exposure",
                fontsize=11, fontweight="bold",
            )

            plot_specs = [
                (axes[0, 0], "val_struct_total", "PuRd", "Structure value ($)", fmt_m, False),
                (axes[0, 1], "FFE_m_vwmean", "RdYlGn", "Value-weighted FFE (m NAVD88)", None, True),
                (axes[1, 0], "n_buildings", "Blues", "Buildings per block", None, False),
            ]

            for idx, (ax, col, cmap, title, formatter, symmetric) in enumerate(plot_specs):
                vals = blocks_wm[col].replace([np.inf, -np.inf], np.nan).dropna()

                if vals.empty:
                    ax.set_axis_off()
                    ax.set_title(f"{panel_labels[idx]} {title} — no data",
                                fontsize=9.5, fontweight="normal", loc="left", pad=4)
                    continue

                if symmetric:
                    vmin, vmax = vals.quantile(0.02), vals.quantile(0.98)
                else:
                    vmin, vmax = 0, vals.quantile(0.97)
                if vmin == vmax:
                    vmax = vmin + 1e-6

                norm = Normalize(vmin=vmin, vmax=vmax)
                blocks_wm.plot(ax=ax, column=col, cmap=cmap, norm=norm,
                              edgecolor="#cccccc", linewidth=0.15, alpha=0.88, zorder=2)

                style_static_map(
                    ax, boundary=boundary_cache[city_name], crs=blocks_wm.crs)

                sm = ScalarMappable(cmap=cmap, norm=norm)
                sm.set_array([])
                cb = fig.colorbar(sm, ax=ax, shrink=0.62, pad=0.008, fraction=0.035)
                if formatter:
                    cb.ax.yaxis.set_major_formatter(formatter)
                cb.ax.tick_params(labelsize=8, width=0.5)
                cb.outline.set_linewidth(0.5)

                ax.set_xlim(ext[0], ext[1])
                ax.set_ylim(ext[2], ext[3])
                ax.set_title(f"{panel_labels[idx]} {title}",
                            fontsize=9.5, fontweight="normal", loc="left", pad=4)

            ax4 = axes[1, 1]
            blocks_wm["dom_occ"] = blocks_wm.apply(_dominant_occ, axis=1)
            for occ, clr in occ_colors.items():
                sub = blocks_wm[blocks_wm["dom_occ"] == occ]
                if len(sub) == 0:
                    continue
                sub.plot(ax=ax4, color=clr, edgecolor="#cccccc",
                        linewidth=0.15, alpha=0.88, zorder=2)

            style_static_map(
                ax4, boundary=boundary_cache[city_name], crs=blocks_wm.crs)

            patches = [
                mpatches.Patch(color=clr, label=occ, alpha=0.88)
                for occ, clr in occ_colors.items()
                if occ in blocks_wm["dom_occ"].values
            ]
            ax4.legend(handles=patches, frameon=True, fontsize=8, loc="lower right",
                      labelcolor="#2C2C2A", edgecolor="#cccccc", fancybox=False,
                      handlelength=1.2, handleheight=0.9)
            ax4.set_xlim(ext[0], ext[1])
            ax4.set_ylim(ext[2], ext[3])
            ax4.set_title(f"{panel_labels[3]} Dominant occupancy per block",
                         fontsize=9.5, fontweight="normal", loc="left", pad=4)

            for ext_str, dpi in [("png", 300), ("pdf", None)]:
                out = outdir / f"exposure_maps_journal.{ext_str}"
                save_kw = {"bbox_inches": "tight", "facecolor": "white", "pad_inches": 0.03}
                if dpi is not None:
                    save_kw["dpi"] = dpi
                fig.savefig(out, **save_kw)

            display(fig)
            plt.close(fig)
            print(f"  ✓ {city_name} — exposure maps saved")

        except Exception as e:
            print(f"  ✗ {city_name} failed: {e}")
            traceback.print_exc()


# ══════════════════════════════════════════════════════════════════
# Cost curves
# ══════════════════════════════════════════════════════════════════

def plot_property_cost_curves(run_cities, results):
    """Property cost curves (c_struct/c_cont/c_bi/c_vehicle) — line + stacked bar, per city."""
    colors = {"c_struct": "#534AB7", "c_cont": "#1D9E75", "c_bi": "#D4537E", "c_vehicle": "#E69F00"}
    labels = {"c_struct": "Structural", "c_cont": "Contents", "c_bi": "Bus. Interruption", "c_vehicle": "Vehicle"}

    for city in run_cities:
        city_name = city["city"]

        if city_name not in results or "property" not in results[city_name]:
            print(f"  ✗ {city_name} — property not in results")
            continue

        try:
            df = results[city_name]["property"].groupby("z_navd88")[
                ["c_struct", "c_cont", "c_bi", "c_vehicle", "c_property"]
            ].sum().reset_index()

            z = df["z_navd88"]
            xmin, xmax = z.min(), z.max()
            ymax = df["c_property"].max() * 1.05

            fig, axes = plt.subplots(1, 2, figsize=(13, 4.5), facecolor="white", constrained_layout=True)
            fig.suptitle(
                f"Flood–damage cost curves — "
                f"{city['state'].replace('_',' ')} / {city_name.replace('_',' ')}",
                fontsize=12, fontweight="normal")

            ax = axes[0]
            for col, clr in colors.items():
                ax.fill_between(z, df[col], alpha=0.10, color=clr)
                ax.plot(z, df[col], color=clr, lw=2, label=labels[col])
            ax.plot(z, df["c_property"], color="#888780", lw=2, ls="--", label="Total property")
            ax.set_xlim(xmin, xmax)
            ax.set_ylim(0, ymax)
            ax.set_xlabel("Flood level (m, NAVD88)", fontsize=11)
            ax.set_ylabel("Cost (USD)", fontsize=11)
            ax.set_title("Flood–damage cost curves", fontsize=11, fontweight="normal")
            ax.yaxis.set_major_formatter(FMT_USD)
            ax.legend(frameon=False, fontsize=9)
            ax.spines[["top", "right"]].set_visible(False)
            ax.grid(axis="y", color="#e0e0e0", linewidth=0.7)

            ax2 = axes[1]
            df_bar = df.iloc[::2].copy()
            z_bar = df_bar["z_navd88"]
            w = 0.08
            bottom = np.zeros(len(df_bar))
            for col, clr in colors.items():
                ax2.bar(z_bar, df_bar[col].values, bottom=bottom, color=clr, alpha=0.80,
                       label=labels[col], width=w, align="center")
                bottom += df_bar[col].values
            ax2.set_xlim(xmin, xmax)
            ax2.set_ylim(0, ymax)
            ax2.set_xlabel("Flood level (m, NAVD88)", fontsize=11)
            ax2.set_ylabel("Stacked cost (USD)", fontsize=11)
            ax2.set_title("Cost composition by flood level", fontsize=11, fontweight="normal")
            ax2.yaxis.set_major_formatter(FMT_USD)
            ax2.legend(frameon=False, fontsize=9, loc="upper left")
            ax2.spines[["top", "right"]].set_visible(False)
            ax2.grid(axis="y", color="#e0e0e0", linewidth=0.7)

            display(fig)
            plt.close(fig)

        except Exception as e:
            print(f"  ✗ {city_name} failed: {e}")
            traceback.print_exc()


def plot_population_cost_curves(run_cities, results):
    """Population cost curves (casualty + displacement, night/day) — line + stacked bar, per city."""
    for city in run_cities:
        city_name = city["city"]
        state = city["state"]

        if city_name not in results or "population" not in results[city_name]:
            print(f"  ✗ {city_name} — population results not found")
            continue

        df_raw = results[city_name]["population"]
        df = df_raw.groupby("z_navd88")[
            ["c_cas_night", "c_cas_day", "c_dis_night", "c_dis_day", "c_pop_worst"]
        ].sum().reset_index()
        z = df["z_navd88"]

        fig, axes = plt.subplots(1, 2, figsize=(13, 4.5), facecolor="white", constrained_layout=True)
        fig.suptitle(
            f"Population Flood Cost — {state.replace('_',' ')} / {city_name.replace('_',' ')}",
            fontsize=13, fontweight="bold")

        ax = axes[0]
        ax.fill_between(z, df["c_dis_night"], alpha=0.08, color="#AFA9EC")
        ax.plot(z, df["c_dis_night"], color="#AFA9EC", lw=1.5, ls="--", label="Displacement — night")
        ax.fill_between(z, df["c_dis_day"], alpha=0.08, color="#F0997B")
        ax.plot(z, df["c_dis_day"], color="#F0997B", lw=1.5, ls="--", label="Displacement — day")
        ax.fill_between(z, df["c_cas_night"], alpha=0.10, color="#534AB7")
        ax.plot(z, df["c_cas_night"], color="#534AB7", lw=2, label="Casualty — night")
        ax.fill_between(z, df["c_cas_day"], alpha=0.10, color="#D85A30")
        ax.plot(z, df["c_cas_day"], color="#D85A30", lw=2, label="Casualty — day")
        ax.plot(z, df["c_pop_worst"], color="#888780", lw=2, ls=(0, (7, 3)), label="Worst case")
        ax.set_xlabel("Flood level (m, NAVD88)", fontsize=11)
        ax.set_ylabel("Cost (USD)", fontsize=11)
        ax.set_title("Casualty + displacement cost curves", fontsize=11, fontweight="normal")
        ax.yaxis.set_major_formatter(FMT_USD)
        ax.legend(frameon=False, fontsize=9)
        ax.spines[["top", "right"]].set_visible(False)
        ax.grid(axis="y", color="#e0e0e0", linewidth=0.7)

        ax2 = axes[1]
        w = (z.max() - z.min()) / len(z) * 0.8
        cols = {
            "c_cas_night": ("#534AB7", "Casualty — night"),
            "c_cas_day":   ("#D85A30", "Casualty — day"),
            "c_dis_night": ("#AFA9EC", "Displacement — night"),
            "c_dis_day":   ("#F0997B", "Displacement — day"),
        }
        bottom = np.zeros(len(df))
        for col, (clr, lbl) in cols.items():
            ax2.bar(z, df[col].values, bottom=bottom, color=clr, alpha=0.82, label=lbl, width=w * 0.9)
            bottom += df[col].values
        ax2.set_xlabel("Flood level (m, NAVD88)", fontsize=11)
        ax2.set_ylabel("Cost (USD, stacked)", fontsize=11)
        ax2.set_title("Cost composition by flood level", fontsize=11, fontweight="normal")
        ax2.yaxis.set_major_formatter(FMT_USD)
        ax2.legend(frameon=False, fontsize=9, loc="upper left")
        ax2.spines[["top", "right"]].set_visible(False)
        ax2.grid(axis="y", color="#e0e0e0", linewidth=0.7)

        display(fig)
        plt.close()


def plot_total_cost_curves(run_cities, results):
    """Total cost curves (worst case) — line + stacked bar, per city."""
    cost_cols = {
        "c_struct":    ("#534AB7", "Structural"),
        "c_cont":      ("#1D9E75", "Contents"),
        "c_bi":        ("#D4537E", "Bus. Interruption"),
        "c_vehicle":   ("#E69F00", "Vehicle"),
        "c_pop_worst": ("#888780", "Population loss"),
    }

    for city in run_cities:
        city_name = city["city"]

        if city_name not in results or "total" not in results[city_name]:
            print(f"  ✗ {city_name} — total not in results")
            continue

        try:
            df = results[city_name]["total"].groupby("z_navd88")[
                ["c_struct", "c_cont", "c_bi", "c_vehicle", "c_pop_worst", "c_total_worst"]
            ].sum().reset_index()

            z = df["z_navd88"]
            xmin, xmax = z.min(), z.max()

            fig, axes = plt.subplots(1, 2, figsize=(13, 4.5), facecolor="white", constrained_layout=True)
            fig.suptitle(
                f"Total flood cost curves — "
                f"{city['state'].replace('_',' ')} / {city_name.replace('_',' ')}",
                fontsize=12, fontweight="normal")

            ax = axes[0]
            ax.fill_between(z, df["c_total_worst"], alpha=0.09, color="#888780")
            ax.plot(z, df["c_total_worst"], color="#888780", lw=2, ls=(0, (7, 3)), label="Worst case")
            ax.set_xlim(xmin, xmax)
            ax.set_xlabel("Flood level (m, NAVD88)", fontsize=11)
            ax.set_ylabel("Total cost (USD)", fontsize=11)
            ax.set_title("Total cost curve (worst case)", fontsize=11, fontweight="normal")
            ax.yaxis.set_major_formatter(FMT_USD)
            ax.legend(frameon=False, fontsize=9)
            ax.spines[["top", "right"]].set_visible(False)
            ax.grid(axis="y", color="#e0e0e0", linewidth=0.7)

            ax2 = axes[1]
            df_bar = df.iloc[::2].copy()
            z_bar = df_bar["z_navd88"]
            w = 0.08
            bottom = np.zeros(len(df_bar))
            for col, (clr, lbl) in cost_cols.items():
                ax2.bar(z_bar, df_bar[col].values, bottom=bottom, color=clr, alpha=0.82,
                       label=lbl, width=w, align="center")
                bottom += df_bar[col].values
            ax2.set_xlim(xmin, xmax)
            ax2.set_xlabel("Flood level (m, NAVD88)", fontsize=11)
            ax2.set_ylabel("Stacked cost (USD)", fontsize=11)
            ax2.set_title("Cost composition by flood level", fontsize=11, fontweight="normal")
            ax2.yaxis.set_major_formatter(FMT_USD)
            ax2.legend(frameon=False, fontsize=9, loc="upper left")
            ax2.spines[["top", "right"]].set_visible(False)
            ax2.grid(axis="y", color="#e0e0e0", linewidth=0.7)

            display(fig)
            plt.close(fig)

        except Exception as e:
            print(f"  ✗ {city_name} failed: {e}")
            traceback.print_exc()


# ══════════════════════════════════════════════════════════════════
# CORA water levels
# ══════════════════════════════════════════════════════════════════

def _seasonal_maxima(mean_wl, times):
    df = pd.DataFrame({"wl": mean_wl}, index=times)
    df["month"] = df.index.month
    df["year"] = df.index.year

    hurr_max, wint_max = {}, {}
    for yr in df["year"].unique():
        hurr = df[(df["year"] == yr) & df["month"].between(6, 11)]["wl"]
        if hurr.notna().sum() > 100:
            hurr_max[pd.Timestamp(f"{yr}-08-15")] = hurr.max()

        wint = df[
            ((df["year"] == yr) & (df["month"] == 12)) |
            ((df["year"] == yr + 1) & df["month"].between(1, 5))
        ]["wl"]
        if wint.notna().sum() > 100:
            wint_max[pd.Timestamp(f"{yr+1}-02-15")] = wint.max()

    return pd.Series(hurr_max, name="hurricane"), pd.Series(wint_max, name="winter")


def plot_water_levels_mhhw(run_cities, cora_results=None):
    """
    Verify + plot water_levels.nc in MHHW reference: full 44-year record with
    seasonal block maxima, and a 2-year zoom panel. One figure per city.

    cora_results : dict {city_name: xarray.Dataset}, optional in-memory cache
                   (CORA_RESULTS from the notebook). Falls back to reading
                   water_levels.nc from disk if not provided.
    """
    import xarray as xr
    import matplotlib.dates as mdates

    cora_results = cora_results or {}

    for city in run_cities:
        outdir = Path(pillar3_csv(city["city_dir"]))
        cache = outdir / "water_levels.nc"

        if not cache.exists():
            print(f"  ✗ {city['city']} — water_levels.nc missing")
            continue

        wl_ds = cora_results.get(city["city"]) or xr.open_dataset(cache)
        wl_cols = [v for v in wl_ds.data_vars if v.startswith("wl_")]
        times = pd.to_datetime(wl_ds["time"].values)

        mhhw = float(city.get("mhhw_navd88") or city.get("mhhw_m") or 0.0427)

        wl_mat_navd88 = np.stack([wl_ds[c].values for c in wl_cols], axis=1)
        wl_mat = wl_mat_navd88 - mhhw  # WL_MHHW = WL_NAVD88 - MHHW_NAVD88

        mean_wl = np.nanmean(wl_mat, axis=1)
        std_wl = np.nanstd(wl_mat, axis=1)
        hurr_max, wint_max = _seasonal_maxima(mean_wl, times)

        print(f"\n  {city['city']}")
        print(f"  Nodes        : {len(wl_cols)}")
        print(f"  Records      : {len(times):,} hourly")
        print(f"  Period       : {times.min().year}–{times.max().year}")
        print(f"  MHHW datum   : {mhhw:.4f} m NAVD88")
        print(f"  WL range     : {np.nanmin(mean_wl):.3f} → {np.nanmax(mean_wl):.3f} m relative to MHHW")

        fig, axes = plt.subplots(2, 1, figsize=(14, 10), facecolor="white")
        fig.suptitle(
            f"{city['city'].replace('_', ' ')} — CORA Water Levels Relative to MHHW\n"
            f"{times.min().year}–{times.max().year}  |  "
            f"{len(wl_cols)} water nodes  |  Seasonal block maxima",
            fontsize=13, fontweight="bold")

        ax = axes[0]
        ax.plot(times, mean_wl, lw=0.4, color="#1565C0", alpha=0.6, label="City mean")
        ax.scatter(hurr_max.index, hurr_max.values, s=30, color="#E53935", marker="^",
                  zorder=5, label=f"Hurricane season max (n={len(hurr_max)})")
        ax.scatter(wint_max.index, wint_max.values, s=30, color="#1565C0", marker="s",
                  zorder=5, label=f"Winter season max (n={len(wint_max)})")
        ax.axhline(0, color="#C9A84C", lw=1.4, ls="--", label="MHHW (0 m)")
        ax.axhline(-mhhw, color="#888888", lw=1.0, ls=":", label=f"MSL ({-mhhw:.4f} m)")
        ax.set_ylabel("Water Level (m relative to MHHW)", fontsize=10)
        ax.set_title("44-Year Record with Seasonal Block Maxima", fontsize=11)
        ax.xaxis.set_major_locator(mdates.YearLocator(5))
        ax.xaxis.set_major_formatter(mdates.DateFormatter("%Y"))
        ax.grid(alpha=0.25)
        ax.spines["top"].set_visible(False)
        ax.spines["right"].set_visible(False)
        ax.legend(loc="upper center", bbox_to_anchor=(0.5, -0.18), ncol=5, frameon=False, fontsize=9)

        ax2 = axes[1]
        zoom_start = f"{times.max().year - 2}-01-01"
        zoom_mask = times >= zoom_start
        t_zoom, m_zoom, s_zoom = times[zoom_mask], mean_wl[zoom_mask], std_wl[zoom_mask]

        ax2.fill_between(t_zoom, m_zoom - s_zoom, m_zoom + s_zoom, alpha=0.25, color="#1565C0",
                         label=f"Node spread ±1σ ({len(wl_cols)} nodes)")
        ax2.plot(t_zoom, m_zoom, lw=1.2, color="#1565C0", zorder=5, label="City mean")
        ax2.axhline(0, color="#C9A84C", lw=1.4, ls="--", label="MHHW (0 m)")
        ax2.axhline(-mhhw, color="#888888", lw=1.0, ls=":", label=f"MSL ({-mhhw:.4f} m)")
        for t in hurr_max.index:
            if t_zoom.min() <= t <= t_zoom.max():
                ax2.axvline(t, color="#E53935", lw=0.8, ls=":", alpha=0.6)
        for t in wint_max.index:
            if t_zoom.min() <= t <= t_zoom.max():
                ax2.axvline(t, color="#1565C0", lw=0.8, ls=":", alpha=0.6)
        ax2.set_ylabel("Water Level (m relative to MHHW)", fontsize=10)
        ax2.set_title(f"Node Spatial Spread ({times.max().year - 2}–{times.max().year})", fontsize=11)
        ax2.xaxis.set_major_locator(mdates.MonthLocator(bymonth=[1, 4, 7, 10]))
        ax2.xaxis.set_major_formatter(mdates.DateFormatter("%b %Y"))
        ax2.grid(alpha=0.25)
        ax2.spines["top"].set_visible(False)
        ax2.spines["right"].set_visible(False)
        ax2.legend(loc="upper center", bbox_to_anchor=(0.5, -0.18), ncol=4, frameon=False, fontsize=9)

        plt.tight_layout(rect=[0, 0.03, 1, 0.98])
        plt.subplots_adjust(hspace=0.60)
        display(fig)
        plt.close(fig)


# ══════════════════════════════════════════════════════════════════
# Block-level peak cost map (end of Pillar 1)
# ══════════════════════════════════════════════════════════════════

def plot_block_level_costs(run_cities, block_cost_results, cost_col="peak_c_total_worst",
                           boundary_cache=None):
    """
    Map of peak/worst-case total cost per census block, one figure per city.
    Adapted from cost_total.py's plot_all() block-threshold-map styling
    (masked basemap + red boundary outline), but for a single per-block
    peak value instead of looping over minor/moderate/major thresholds.

    Parameters
    ----------
    run_cities          : list of city dicts (RUN_CITIES)
    block_cost_results   : dict {city_name: GeoDataFrame} from
                           blocklevel.compute_block_level_costs()
    cost_col             : column to map (default: peak_c_total_worst)
    """
    for city in run_cities:
        city_name = city["city"]

        merged = block_cost_results.get(city_name)
        if merged is None or "geometry" not in merged.columns:
            print(f"  ✗ {city_name} — no block-level cost geometry available")
            continue
        if cost_col not in merged.columns:
            print(f"  ✗ {city_name} — column '{cost_col}' missing")
            continue

        merged = merged.copy()
        merged[cost_col] = merged[cost_col].fillna(0)
        merged_wm = merged.to_crs(epsg=3857)

        dry = merged_wm[merged_wm[cost_col] == 0]
        wet = merged_wm[merged_wm[cost_col] > 0]

        fig, ax = plt.subplots(figsize=(10, 9), facecolor="white")
        dry.plot(ax=ax, color="#e8e8e8", edgecolor="#cccccc", linewidth=0.3,
                 alpha=0.55, zorder=2)
        if len(wet) > 0:
            vmax = max(wet[cost_col].quantile(0.98), 1)
            wet.plot(ax=ax, column=cost_col, cmap="YlOrRd",
                     norm=Normalize(vmin=0, vmax=vmax),
                     edgecolor="#888888", linewidth=0.3, alpha=0.85, zorder=2,
                     legend=True, legend_kwds={"label": "Peak total cost ($)", "shrink": 0.6})

        boundary = None
        if boundary_cache is not None:
            boundary = boundary_cache.get(city_name)
        if boundary is None:
            boundary_path = Path(shared_gis(city["city_dir"])) / "tiger_place_boundary.gpkg"
            if boundary_path.exists():
                import geopandas as gpd
                boundary = gpd.read_file(boundary_path)
        if boundary is None:
            raise FileNotFoundError(
                f"Authoritative boundary unavailable for {city_name}; refusing "
                "to draw all block edges as the city boundary.")
        style_static_map(ax, boundary=boundary, crs=merged_wm.crs)

        ax.set_title(
            f"{city_name.replace('_', ' ')} — Peak block-level total cost\n"
            f"Coloured: {len(wet)} affected  |  Grey: {len(dry)} dry blocks",
            fontsize=10, fontweight="normal")
        ax.set_axis_off()

        out = Path(pillar1_fig(city["city_dir"])) / "block_peak_cost_map.png"
        plt.tight_layout()
        fig.savefig(out, dpi=150, bbox_inches="tight", facecolor="white")
        display(fig)
        plt.close(fig)
        print(f"  ✓ {city_name} — {len(wet)} affected blocks, "
              f"peak cost up to ${merged_wm[cost_col].max()/1e6:.2f}M")


def plot_adaptation_risk_maps(run_cities, adaptation_results, boundary_cache):
    """Map baseline, adapted, and avoided expected annual cost by block.

    ``adaptation_results`` is the nested dictionary produced by the notebook's
    adaptation cell: ``{city_name: {scenario_id: result_dict}}``. Baseline and
    adapted panels use the same normalization so their colors are directly
    comparable. The fourth panel reports percentage reduction without
    replacing zero-baseline blocks with artificial values.
    """
    import geopandas as gpd

    for city in run_cities:
        city_name = city["city"]
        city_results = adaptation_results.get(city_name, {})
        if not city_results:
            continue
        boundary = boundary_cache.get(city_name)
        if boundary is None:
            print(f"  ✗ {city_name} — authoritative boundary unavailable")
            continue

        blocks_path = Path(shared_gis(city["city_dir"])) / "blocks_m.gpkg"
        if not blocks_path.exists():
            print(f"  ✗ {city_name} — blocks_m.gpkg missing")
            continue
        blocks = gpd.read_file(blocks_path)
        blocks["GEOID"] = blocks["GEOID"].astype(str).str.zfill(15)

        for scenario_id, scenario in city_results.items():
            risk = scenario.get("risk_blocks")
            if risk is None or risk.empty:
                print(f"  ✗ {city_name} / {scenario_id} — block risk unavailable; "
                      "run Pillar 3 and the adaptation analysis first")
                continue
            risk = risk.copy()
            risk["GEOID"] = risk["GEOID"].astype(str).str.zfill(15)
            mapped = blocks.merge(risk, on="GEOID", how="left").to_crs(epsg=3857)
            value_cols = [
                "expected_annual_damage_baseline",
                "expected_annual_damage_adapted",
                "avoided_annual_damage",
            ]
            for col in value_cols:
                mapped[col] = pd.to_numeric(mapped[col], errors="coerce").fillna(0.0)
            mapped["risk_reduction_pct"] = np.where(
                mapped["expected_annual_damage_baseline"] > 0,
                100.0 * mapped["avoided_annual_damage"] /
                mapped["expected_annual_damage_baseline"],
                np.nan,
            )
            mapped["risk_reduction_pct"] = mapped["risk_reduction_pct"].clip(-100, 100)

            shared_values = pd.concat([
                mapped["expected_annual_damage_baseline"],
                mapped["expected_annual_damage_adapted"],
            ])
            positive = shared_values[shared_values > 0]
            vmax_cost = max(float(positive.quantile(0.98)), 1.0) if len(positive) else 1.0
            avoided_positive = mapped.loc[
                mapped["avoided_annual_damage"] > 0, "avoided_annual_damage"]
            vmax_avoided = (max(float(avoided_positive.quantile(0.98)), 1.0)
                            if len(avoided_positive) else 1.0)
            has_negative_avoided = (mapped["avoided_annual_damage"] < 0).any()
            if has_negative_avoided:
                avoided_abs = max(
                    float(mapped["avoided_annual_damage"].abs().quantile(0.98)), 1.0)
                avoided_cmap = "RdBu"
                avoided_norm = TwoSlopeNorm(
                    vmin=-avoided_abs, vcenter=0.0, vmax=avoided_abs)
            else:
                avoided_cmap = "YlGn"
                avoided_norm = Normalize(0, vmax_avoided)

            fig, axes = plt.subplots(
                2, 2, figsize=(13, 11), facecolor="white", constrained_layout=True)
            fig.suptitle(
                f"{city_name.replace('_', ' ')} — Adaptation scenario {scenario_id}",
                fontsize=12, fontweight="normal")

            specs = [
                (axes[0, 0], "expected_annual_damage_baseline", "YlOrRd",
                 Normalize(0, vmax_cost), "Baseline expected annual damage ($/yr)"),
                (axes[0, 1], "expected_annual_damage_adapted", "YlOrRd",
                 Normalize(0, vmax_cost), "Adapted expected annual damage ($/yr)"),
                (axes[1, 0], "avoided_annual_damage", avoided_cmap,
                 avoided_norm, "Avoided annual damage ($/yr)"),
                (axes[1, 1], "risk_reduction_pct", "RdBu",
                 TwoSlopeNorm(vmin=-100, vcenter=0, vmax=100), "Risk reduction (%)"),
            ]
            for ax, col, cmap, norm, title in specs:
                mapped.plot(
                    ax=ax, column=col, cmap=cmap, norm=norm,
                    edgecolor="#b7bcc3", linewidth=0.18, alpha=0.86, zorder=2)
                style_static_map(ax, boundary=boundary, crs=mapped.crs, title=title)
                sm = ScalarMappable(cmap=cmap, norm=norm)
                sm.set_array([])
                cb = fig.colorbar(sm, ax=ax, shrink=0.62, pad=0.008, fraction=0.035)
                cb.ax.tick_params(labelsize=8, width=0.5)
                cb.outline.set_linewidth(0.5)
                if col != "risk_reduction_pct":
                    cb.ax.yaxis.set_major_formatter(FMT_USD)

            safe_sid = "".join(
                ch if ch.isalnum() or ch in "_.-" else "_"
                for ch in str(scenario_id)).strip("_")
            out = (Path(pillar1_fig(city["city_dir"])) /
                   f"adaptation_{safe_sid}_risk_maps.png")
            fig.savefig(out, dpi=300, bbox_inches="tight",
                        facecolor="white", pad_inches=0.03)
            display(fig)
            plt.close(fig)
            print(f"  ✓ {city_name} / {scenario_id} → {out}")
