/* Display-only historic FIM snapshots and study block outlines. */
(function () {
  "use strict";

  const base = new URL("./map-data/", document.currentScript.src);
  const zoom = 10;
  const tileLimit = 80;
  const maxPackBytes = 24 * 1024 * 1024;
  const label = (title, input) => {
    const e = document.createElement("label");
    e.append(input, document.createTextNode(" " + title));
    return e;
  };
  function pane(map, name, z, interactive) {
    const p = map.getPane(name) || map.createPane(name);
    p.style.zIndex = String(z);
    if (!interactive) p.style.pointerEvents = "none";
    return name;
  }
  const elem = (tag, text) => {
    const e = document.createElement(tag);
    if (text) e.textContent = text;
    return e;
  };

  async function tileBytes(url, start, size, signal, wholePacks) {
    if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(size) ||
        size <= 0 || start + size > maxPackBytes) throw Error("Invalid tile index");
    if (wholePacks.has(url.href)) {
      const bytes = wholePacks.get(url.href);
      if (start + size > bytes.byteLength) throw Error("Tile range is outside the file");
      return bytes.slice(start, start + size);
    }
    const response = await fetch(url, {
      headers: {Range: "bytes=" + start + "-" + (start + size - 1)}, signal
    });
    if (response.status === 206) {
      const prefix = "bytes " + start + "-" + (start + size - 1) + "/";
      if (!(response.headers.get("content-range") ?? "").startsWith(prefix)) throw Error("Unexpected tile byte range");
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength !== size) throw Error("Incomplete tile byte range");
      return bytes;
    }
    if (response.status === 200) {
      const length = Number(response.headers.get("content-length"));
      if (length > maxPackBytes) throw Error("Tile file is too large");
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength > maxPackBytes || start + size > bytes.byteLength) throw Error("Invalid tile file");
      while (wholePacks.size >= 2) wholePacks.delete(wholePacks.keys().next().value);
      wholePacks.set(url.href, bytes);
      return bytes.slice(start, start + size);
    }
    throw Error("Tile file returned HTTP " + response.status);
  }

  async function unpack(bytes) {
    if (typeof DecompressionStream !== "function") throw Error("This browser does not support compressed block tiles");
    return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).json();
  }

  function attach(map, host, selectBlock) {
    const catalog = window.REVAMapCatalog;
    if (!catalog || !Array.isArray(catalog.fim) || !catalog.blocks) return {show() {}, leave() {}};
    const maskPane = pane(map, "reva-snapshot-mask", 407, false);
    const blockPane = pane(map, "reva-census-blocks", 415, true);
    const renderer = L.canvas({pane: blockPane, tolerance: 3, padding: 0.1});
    const section = elem("div");
    section.className = "reva-layer-controls";
    section.setAttribute("aria-label", "Regional map layers");
    const fim = elem("input"), blocks = elem("input"), domains = elem("select");
    const zoomToMask = elem("button", "Zoom to snapshot");
    zoomToMask.type = "button";
    fim.type = blocks.type = "checkbox";
    fim.id = "reva-show-snapshot";
    blocks.id = "reva-show-blocks";
    domains.id = "reva-fim-domain";
    domains.setAttribute("aria-label", "FIM source domain and historical hour");
    const state = elem("p");
    state.className = "reva-state-muted";
    state.setAttribute("role", "status");
    const legend = elem("p");
    legend.className = "reva-state-muted";
    section.append(label("FIM snapshot", fim), domains, zoomToMask, label("Census blocks", blocks), state, legend);
    host.append(section);

    let scope = null, image = null, blockPopup = null, currentIndex, refreshing = 0;
    let blockMessage = "", fimMessage = "";
    const indexes = new Map(), tiles = new Map(), wholePacks = new Map(), domainMap = new Map();
    for (const f of catalog.fim) domainMap.set(f.domain, f);

    function notify() {
      state.textContent = blockMessage;
      legend.textContent = fimMessage;
      state.hidden = !blockMessage;
      legend.hidden = !fimMessage;
    }

    function removeImage() {
      if (image) map.removeLayer(image);
      image = null;
    }

    function showMask() {
      removeImage();
      fimMessage = "";
      domains.disabled = !fim.checked;
      const snapshot = domainMap.get(domains.value);
      zoomToMask.hidden = !fim.checked || !snapshot;
      if (scope && fim.checked && snapshot) {
        const png = new URL("fim/" + snapshot.domain + ".png", base);
        image = L.imageOverlay(png.href, snapshot.bounds, {pane: maskPane, opacity: .65,
          interactive: false, alt: "Connected inundation footprint for " + snapshot.domain});
        image.on("error", () => {
          fimMessage = "The saved snapshot overlay could not load."; notify();
        });
        image.addTo(map);
        fimMessage = snapshot.domain + " · " + snapshot.snapshotUTC.replace("T", " ") +
          " UTC · blue: modeled connected water for this hour. " +
          snapshot.nativeGridMetres + " m analysis grid, " + snapshot.sourceAggregationMetres +
          " m display aggregation. Clear areas are not verified dry.";
      }
      notify();
    }

    function clearTiles() {
      refreshing++;
      for (const t of tiles.values()) {
        t.controller.abort();
        if (t.layer) map.removeLayer(t.layer);
      }
      tiles.clear();
      currentIndex = undefined;
      blockMessage = "";
    }

    function updateChoices() {
      domains.replaceChildren();
      for (const item of catalog.fim) {
        if (scope !== "all_17" && !item.states.includes(scope)) continue;
        const info = item.domain + " · " + item.snapshotUTC.slice(0, 10) + " UTC";
        domains.append(new Option(info, item.domain));
      }
      fim.disabled = !domains.options.length;
      if (fim.disabled) fim.checked = false;
      blocks.disabled = !catalog.blocks[scope];
    }

    async function indexFor(code) {
      if (indexes.has(code)) return indexes.get(code);
      const info = catalog.blocks[code];
      if (!info) return null;
      const result = await fetch(new URL("blocks/" + code + "/index.json", base));
      if (!result.ok) throw Error("Block index returned HTTP " + result.status);
      const value = await result.json();
      if (value.state !== code || value.zoom !== zoom || value.blocks !== info.blocks || !value.tiles) {
        throw Error("Block layer version mismatch");
      }
      indexes.set(code, value);
      return value;
    }
    function screenTiles() {
      const b = map.getBounds();
      const left = map.project(b.getNorthWest(), zoom), right = map.project(b.getSouthEast(), zoom);
      const x0 = Math.max(0, Math.floor(left.x / 256)), x1 = Math.min((1 << zoom) - 1, Math.floor(right.x / 256));
      const y0 = Math.max(0, Math.floor(left.y / 256)), y1 = Math.min((1 << zoom) - 1, Math.floor(right.y / 256));
      const result = [];
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > tileLimit) return result;
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) result.push([x, y]);
      return result;
    }

    async function addTile(key, x, y, code, index) {
      const controller = new AbortController();
      const task = {controller, layer: null};
      tiles.set(key, task);
      try {
        const [pack, start, size] = index.tiles[key];
        if (!Number.isSafeInteger(pack) || pack < 0 || pack >= index.packs) throw Error("Invalid block tile pack");
        const uri = new URL("blocks/" + code + "/blocks_" + pack + ".bin", base);
        const rows = await unpack(await tileBytes(uri, start, size, controller.signal, wholePacks));
        if (controller.signal.aborted || scope !== code || tiles.get(key) !== task) return;
        const group = L.layerGroup();
        const scale = 256 / index.extent;
        for (const [geoid, domain, multipolygon] of rows) {
          if (!/^\d{15}$/.test(geoid) || !/^G\d{2}$/.test(domain)) continue;
          const shape = multipolygon.map(polygon => polygon.map(ring => ring.map(pt => map.unproject(
            L.point(x * 256 + pt[0] * scale, y * 256 + pt[1] * scale), zoom))));
          const feature = L.polygon(shape, {pane: blockPane, renderer, color: "#263f50",
            opacity: .86, weight: .8, fillColor: "#f8fafc", fillOpacity: .09});
          feature.on("click", (event) => {
            L.DomEvent.stopPropagation(event);
            const body = elem("div");
            body.append(elem("strong", "Census block " + geoid),
              elem("div", domain + " · study block outline"));
            if ([...domains.options].some(option => option.value === domain)) {
              const snapshot = elem("button", "Show this domain’s FIM snapshot");
              snapshot.type = "button";
              snapshot.addEventListener("click", () => {
                domains.value = domain;
                fim.checked = true;
                showMask();
              });
              body.append(snapshot);
            }
            blockPopup = L.popup({maxWidth: 260}).setLatLng(event.latlng).setContent(body).openOn(map);
            selectBlock(geoid, domain);
          });
          group.addLayer(feature);
        }
        task.layer = group.addTo(map);
      } catch (error) {
        if (!controller.signal.aborted && tiles.get(key) === task) {
          tiles.delete(key);
          blockMessage = "A block tile could not load: " + error.message;
          notify();
        }
      }
    }

    async function syncBlocks() {
      if (!scope || !blocks.checked || !catalog.blocks[scope]) {
        clearTiles();
        if (scope === "all_17") blockMessage = "Select a state to inspect Census block outlines.";
        notify();
        return;
      }
      if (map.getZoom() < zoom) {
        clearTiles();
        blockMessage = "Zoom in to level 10 to see Census block outlines.";
        notify();
        return;
      }
      const seq = ++refreshing, code = scope;
      try {
        const index = currentIndex || await indexFor(code);
        if (seq !== refreshing || scope !== code || !blocks.checked) return;
        currentIndex = index;
        const visible = screenTiles().filter(([x, y]) => Object.hasOwn(index.tiles, x + "/" + y));
        const keep = new Set(visible.map(xy => xy.join("/")));
        for (const [key, task] of tiles) if (!keep.has(key)) {
          task.controller.abort();
          if (task.layer) map.removeLayer(task.layer);
          tiles.delete(key);
        }
        blockMessage = visible.length ? "Click a Census block outline for its GEOID." :
          "No study block outlines in the visible map area.";
        notify();
        const work = visible.filter(xy => !tiles.has(xy.join("/")));
        for (let a = 0; a < work.length; a += 4) {
          if (seq !== refreshing || scope !== code || !blocks.checked) return;
          await Promise.all(work.slice(a, a + 4).map(([x, y]) => addTile(x + "/" + y, x, y, code, index)));
        }
      } catch (error) {
        if (seq === refreshing) { blockMessage = error.message; notify(); }
      }
    }
    map.on("moveend", () => { if (scope) void syncBlocks(); });
    fim.addEventListener("change", showMask);
    domains.addEventListener("change", showMask);
    zoomToMask.addEventListener("click", () => {
      const snapshot = domainMap.get(domains.value);
      if (fim.checked && snapshot) map.fitBounds(snapshot.bounds, {animate: false, padding: [12, 12], maxZoom: 12});
    });
    blocks.addEventListener("change", syncBlocks);

    return {
      show(code) {
        if (scope !== code) clearTiles();
        scope = code;
        updateChoices();
        showMask();
        void syncBlocks();
      },
      leave() {
        scope = null;
        removeImage();
        if (blockPopup) {
          map.removeLayer(blockPopup);
          blockPopup = null;
        }
        clearTiles();
        wholePacks.clear();
        fimMessage = "";
        notify();
      }
    };
  }
  window.REVAMapLayers = {attach};
}());
