"""Export only the approved project threshold point display fields and block extents."""

import argparse
import csv
import hashlib
import json
import math
from pathlib import Path


SOURCES = (
    (0, "HTF_spatial_45_5_second_cluster_with_HTF.csv", "HTF_predicted",
     "538861d5e419b0a9d26358cd9018e9339bf615c42ff191c8514cfc1efd0e260e"),
    (0, "HTF_spatial_45_5_third_cluster_with_HTF.csv", "HTF_predicted",
     "0882e722f31ddef3e17bc152490feca9971daa92e439016a7507089f22e02ef3"),
    (1, "Moderate_all_Bias_Corrected.csv", "50_Percentile_Bias_Corrected",
     "b65713e263942b42303150c32e6f43a89bc82fda177ee582790cc5d019a28f1c"),
    (2, "Major_all_Bias_Corrected.csv", "50_Percentile_Bias_Corrected",
     "a05133d4d2f349fe26a3b3c0aa62d3eea02211fc27b35bf9320512c0e85982b2"),
)


def resolve(values):
    if not values:
        return None  # category absent at this source point
    if not all(math.isfinite(v) for v in values):
        return "missing_source_value"
    if max(values) - min(values) > 1e-9:
        return "ambiguous_duplicate_point"
    if values[0] < 0:
        return "negative_source_value"
    return values[0]


def export(source_dir, output_dir):
    sites = {}
    sources = []
    for category, name, field, expected in SOURCES:
        path = source_dir / name
        if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
            raise ValueError(f"Does not match the accepted threshold source: {name}")
        with path.open(newline="", encoding="utf-8-sig") as source:
            reader = csv.DictReader(source)
            n = 0
            for row in reader:
                lon, lat = float(row["X"]), float(row["Y"])
                if not (-100 < lon < -65 and 23 < lat < 47):
                    raise ValueError(f"Unexpected Gulf/East point in {name}: {lon}, {lat}")
                value = float(row[field]) if row[field].strip() else math.nan
                sites.setdefault((lon, lat), [[], [], []])[category].append(value)
                n += 1
        sources.append(dict(category=category, file=name, column=field, sha256=expected, rows=n))
    points = [[lon, lat, [resolve(values) for values in groups]]
              for (lon, lat), groups in sorted(sites.items())]
    extents = {}
    for path in sorted((output_dir / "blocks").glob("*/index.json")):
        index = json.loads(path.read_text(encoding="utf-8"))
        code = path.parent.name
        if index["state"] != code or index["zoom"] != 10:
            raise ValueError(f"Unexpected state or zoom in {path}")
        x, y = zip(*(tuple(map(int, key.split("/"))) for key in index["tiles"]))
        extents[code] = [min(x), min(y), max(x), max(y)]
    if len(extents) != 17:
        raise ValueError("Expected block extents for 17 study states")
    for filename, data in (
        ("threshold-points.json", {"kind": "reva_project_threshold_points_v1",
                                   "sources": sources, "points": points}),
        ("block-extents.json", {"zoom": 10, "states": extents}),
    ):
        (output_dir / filename).write_text(json.dumps(data, separators=(",", ":"), allow_nan=False) + "\n",
                                           encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("threshold_source_directory", type=Path)
    parser.add_argument("map_data_directory", type=Path)
    args = parser.parse_args()
    export(args.threshold_source_directory, args.map_data_directory)
