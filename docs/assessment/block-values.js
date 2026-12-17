/* Per-block modeled cost of the 17-state study, for coloring state maps like a pilot city.

   One file per state, map-data/values/<state FIPS>.bin, gzip-compressed:
     a JSON header line ending in "\n", then little-endian arrays for the `count` blocks
     that carry a modeled cost (lower hydraulic bound, path_min):
       ids     Float64 x count      15-digit Census GEOID as a number
       cellX   Uint16  x count      map cell of the block at `cellZoom` (web-mercator tile x)
       cellY   Uint16  x count
       values  Float32 x 7 x count  total, then below and at-or-above for Minor, Moderate, Major
   Blocks without a modeled cost are left out, so the map draws only blocks that matter.
   map-data/values/index.json lists the states that have a file.
   The files are built in the browser from nominal_block_threshold_results.csv.gz (see build). */
(function () {
  "use strict";

  const kind = "reva_block_values_v1";
  const fields = ["total", "below_minor", "at_or_above_minor", "below_moderate", "at_or_above_moderate",
    "below_major", "at_or_above_major"];
  const width = fields.length;
  const cellZoom = 14, tileZoom = 10;
  const base = typeof document !== "undefined" && document.currentScript ?
    new URL("./map-data/", document.currentScript.src) : null;

  const idText = number => String(number).padStart(15, "0");

  function finish(data) {
    let index = null;
    Object.defineProperty(data, "index", {get() {
      if (!index) {
        index = new Map();
        for (let i = 0; i < data.count; i++) index.set(idText(data.ids[i]), i);
      }
      return index;
    }});
    data.id = i => idText(data.ids[i]);
    // Centre of the block's map cell, as [latitude, longitude].
    data.place = i => {
      const n = 2 ** data.cellZoom;
      const y = Math.PI * (1 - 2 * (data.cy[i] + 0.5) / n);
      return [Math.atan(Math.sinh(y)) * 180 / Math.PI, (data.cx[i] + 0.5) / n * 360 - 180];
    };
    return data;
  }

  async function gunzip(bytes) {
    if (typeof DecompressionStream !== "function") throw Error("This browser cannot read compressed block values");
    return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  }

  async function decode(buffer) {
    const head = new Uint8Array(buffer, 0, 2);
    const raw = head[0] === 31 && head[1] === 139 ? await gunzip(buffer) : buffer;
    const bytes = new Uint8Array(raw);
    const end = bytes.indexOf(10);
    if (end < 0) throw Error("Block value file has no header");
    const info = JSON.parse(new TextDecoder().decode(bytes.subarray(0, end)));
    const count = info.count;
    if (info.kind !== kind || !Number.isSafeInteger(count) || count < 0 ||
        JSON.stringify(info.fields) !== JSON.stringify(fields) ||
        raw.byteLength !== end + 1 + count * (8 + 4 + 4 * width)) throw Error("Unknown block value file");
    let at = end + 1;
    const take = (Type, n) => {
      const part = new Type(raw.slice(at, at + n * Type.BYTES_PER_ELEMENT));
      at += n * Type.BYTES_PER_ELEMENT;
      return part;
    };
    return finish({...info, ids: take(Float64Array, count), cx: take(Uint16Array, count),
      cy: take(Uint16Array, count), v: take(Float32Array, count * width)});
  }

  async function encode(data) {
    const {ids, cx, cy, v, index, id, place, ...info} = data;
    const header = new TextEncoder().encode(JSON.stringify({...info, kind, fields, count: ids.length}) + "\n");
    const blob = new Blob([header, ids, cx, cy, v]);
    return new Response(blob.stream().pipeThrough(new CompressionStream("gzip"))).blob();
  }

  // values/index.json lists the states that have a published value file.
  const indexKind = "reva_block_values_index_v1";
  let listed = null;
  function available() {
    listed ??= fetch(new URL("values/index.json", base))
      .then(response => response.ok ? response.json() : {})
      .then(list => new Set(list.kind === indexKind && Array.isArray(list.states) ? list.states : []))
      .catch(() => new Set());
    return listed;
  }
  const indexFile = codes => new Blob([JSON.stringify({kind: indexKind, states: [...codes].sort()}) + "\n"],
    {type: "application/json"});

  // Published values of one state, or null when the site has none for it.
  const published = new Map();
  function load(code) {
    if (!published.has(code)) {
      published.set(code, (async () => {
        if (!(await available()).has(code)) return null;
        const response = await fetch(new URL("values/" + code + ".bin", base));
        if (response.status === 404) return null;
        if (!response.ok) throw Error("Block values returned HTTP " + response.status);
        const data = await decode(await response.arrayBuffer());
        if (data.state !== code) throw Error("Block values are for another state");
        return data;
      })().catch(error => { published.delete(code); throw error; }));
    }
    return published.get(code);
  }

  // Several states as one set, for the all-states view.
  function merge(list, state) {
    const count = list.reduce((n, d) => n + d.count, 0);
    const out = {state, count, cellZoom, bound: list[0].bound, demo: list.some(d => d.demo),
      evaluated: list.reduce((n, d) => n + (d.evaluated || 0), 0),
      ids: new Float64Array(count), cx: new Uint16Array(count), cy: new Uint16Array(count),
      v: new Float32Array(count * width)};
    let at = 0;
    for (const d of list) {
      if (d.cellZoom !== cellZoom) throw Error("Block values use different map cells");
      out.ids.set(d.ids, at);
      out.cx.set(d.cx, at);
      out.cy.set(d.cy, at);
      out.v.set(d.v, at * width);
      at += d.count;
    }
    return finish(out);
  }

  // Map cell of every wanted block of a state, read from the published block outlines.
  async function locate(code, wanted) {
    const folder = new URL("blocks/" + code + "/", base);
    const index = await (await fetch(new URL("index.json", folder))).json();
    if (index.state !== code || index.zoom !== tileZoom || !index.tiles) throw Error("Block outlines version mismatch");
    const cells = new Map();
    const packs = new Map();
    for (const [key, [pack, start, size]] of Object.entries(index.tiles)) {
      if (!packs.has(pack)) {
        packs.clear();
        const response = await fetch(new URL("blocks_" + pack + ".bin", folder));
        if (!response.ok) throw Error("Block outlines returned HTTP " + response.status);
        packs.set(pack, await response.arrayBuffer());
      }
      const rows = JSON.parse(new TextDecoder().decode(await gunzip(packs.get(pack).slice(start, start + size))));
      const [tx, ty] = key.split("/").map(Number);
      const perTile = 2 ** (cellZoom - tileZoom);
      for (const [geoid, , shape] of rows) {
        if (!wanted.has(geoid) || cells.has(geoid)) continue;
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        for (const [x, y] of shape[0][0]) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
        cells.set(geoid, [Math.floor((tx + (x0 + x1) / 2 / index.extent) * perTile),
          Math.floor((ty + (y0 + y1) / 2 / index.extent) * perTile)]);
      }
    }
    return cells;
  }

  // rows: Map of GEOID -> the seven values. Blocks that have no published outline are dropped.
  async function assemble(code, rows, extra) {
    const cells = await locate(code, rows);
    const ids = [...rows.keys()].filter(id => cells.has(id)).sort();
    const data = {state: code, count: ids.length, cellZoom, bound: "path_min", ...extra,
      withoutOutline: rows.size - ids.length,
      ids: Float64Array.from(ids, Number), cx: new Uint16Array(ids.length), cy: new Uint16Array(ids.length),
      v: new Float32Array(ids.length * width)};
    ids.forEach((id, i) => {
      [data.cx[i], data.cy[i]] = cells.get(id);
      data.v.set(rows.get(id), i * width);
    });
    return finish(data);
  }

  // Read the REVA block export once and build the value set of every state in it.
  // report(text) receives progress. Returns Map of state FIPS -> value set.
  async function build(file, report) {
    report?.("Reading the results file…");
    const states = await window.REVARegionalData.costBlocks(file);
    const out = new Map();
    for (const [code, {rows, evaluated}] of [...states].sort()) {
      report?.("Placing the blocks of state " + code + " on the map…");
      out.set(code, await assemble(code, rows, {evaluated}));
    }
    return out;
  }

  window.REVABlockValues = {fields, load, decode, encode, merge, assemble, build, indexFile};
}());
