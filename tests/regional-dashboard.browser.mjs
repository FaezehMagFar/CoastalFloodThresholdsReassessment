import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import lookup from "../docs/assessment/regional.js";

const browserPath = process.argv[2];
if (!browserPath) throw Error("Provide the path to a Chromium-based browser executable.");
const temp = await realpath(tmpdir());
const profile = await mkdtemp(path.join(temp, "reva-dashboard-test-"));
const docs = path.resolve(fileURLToPath(new URL("../docs/", import.meta.url)));
const mime = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".png": "image/png", ".json": "application/json",
  ".bin": "application/octet-stream"};
const server = createServer(async (req, res) => {
  try {
    const requested = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname);
    const dest = path.resolve(docs, "." + requested);
    if (!dest.startsWith(docs + path.sep)) {res.writeHead(404).end(); return;}
    const content = await readFile(dest);
    const match = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? "");
    const type = mime[path.extname(dest)] ?? "application/octet-stream";
    if (match) {
      const start = +match[1], end = +match[2];
      if (!(start <= end && end < content.length)) {res.writeHead(416).end(); return;}
      res.writeHead(206, {"Content-Type": type, "Content-Length": end - start + 1,
        "Content-Range": "bytes " + start + "-" + end + "/" + content.length}).end(content.subarray(start, end + 1));
    } else res.writeHead(200, {"Content-Type": type, "Content-Length": content.length}).end(content);
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const dashboardURL = process.argv[3] || "http://127.0.0.1:" + server.address().port + "/index.html";
const browser = spawn(browserPath, [
  "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
  "--disable-background-networking", "--remote-debugging-port=0", "--user-data-dir=" + profile, "about:blank"
], {windowsHide: true, stdio: "ignore"});

let ws, shutdown;
try {
  let port;
  for (let i = 0; i < 100 && !port; i++) {
    try {
      [port] = (await readFile(path.join(profile, "DevToolsActivePort"), "utf8")).split(/\r?\n/);
    } catch {
      await delay(100);
    }
  }
  assert.ok(port, "isolated browser started");
  const targets = await fetch("http://127.0.0.1:" + port + "/json/list").then(r => r.json());
  ws = new WebSocket(targets.find(x => x.type === "page").webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, {once: true});
    ws.addEventListener("error", reject, {once: true});
  });
  let id = 1;
  const problems = [];
  const pending = new Map();
  ws.addEventListener("message", evt => {
    const msg = JSON.parse(evt.data);
    if (msg.method === "Runtime.exceptionThrown") problems.push(msg.params.exceptionDetails);
    if (msg.id && pending.has(msg.id)) {
      const cb = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? cb.reject(Error(msg.error.message)) : cb.resolve(msg.result);
    }
  });
  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const seq = id++;
      pending.set(seq, {resolve, reject});
      ws.send(JSON.stringify({id: seq, method, params}));
    });
  }
  shutdown = () => Promise.race([send("Browser.close").catch(() => {}), delay(1200)]);
  async function e(expression) {
    const r = await send("Runtime.evaluate", {expression, returnByValue: true, awaitPromise: true});
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result?.value;
  }
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1366, height: 980, deviceScaleFactor: 1, mobile: false
  });
  const nav = await send("Page.navigate", {url: dashboardURL});
  assert.equal(nav.errorText, undefined);
for (let i = 0; i < 180; i++) {
    if (await e('Boolean(window.REVAStateMap?.has("12"))')) break;
    await delay(100);
  }
  assert.equal(await e('Boolean(document.querySelector(".reva-workbench .leaflet-container"))'), true,
    "Main map did not initialize: " + JSON.stringify(problems.map(x => x.exception?.description?.split("\n")[0] ?? x.text)));
  assert.equal(await e('document.querySelector("#risk-city-select optgroup:last-child").children.length'), 18);
  assert.ok(await e('!document.querySelector("#regional-results")'), "no second dashboard or appended regional page");
  assert.ok(await e('Array.from(document.querySelector("#risk-city-select").options).some(o=>o.textContent==="Boston")'));

  const clicked = await e('var chosen = false; riskMap.eachLayer(layer => { if (layer.feature?.properties?.code==="12") { layer.fire("click"); chosen=true; } }); chosen;');
  assert.equal(clicked, true, "clickable Florida footprint is on the actual map");
  assert.equal(await e('document.querySelector("#risk-city-select").value'), "reva-state:12");
  assert.ok(await e('document.querySelector(".reva-workbench").classList.contains("reva-state-mode")'));
  assert.match(await e('document.querySelector(".risk-analysis-panel .reva-state-graphs").textContent'), /Florida · consequence graphs/);
  assert.match(await e('document.querySelector(".risk-city-panel .reva-state-coverage").textContent'), /273,052 common blocks/);
  assert.equal(await e('document.querySelector("#reva-fim-domain").options.length > 0'), true);
  await e('document.querySelector("#reva-show-snapshot").click();');
  for (let i = 0; i < 40; i++) {
    if (await e('Boolean(document.querySelector(".leaflet-reva-snapshot-mask-pane img")?.naturalWidth)')) break;
    await delay(50);
  }
  assert.ok(await e('Boolean(document.querySelector(".leaflet-reva-snapshot-mask-pane img")?.naturalWidth)'),
    "a real archived FIM snapshot loaded");
  await e('fetch("assessment/map-data/blocks/12/index.json").then(r=>r.json()).then(j=>{ const [x,y]=Object.keys(j.tiles)[0].split("/").map(Number);riskMap.setView(riskMap.unproject(L.point((x+.5)*256,(y+.5)*256),10),12,{animate:false,reset:true}); });');
  assert.equal(await e('riskMap.getZoom()'), 12, "The tested viewport is at block-inspection zoom");
  assert.ok(await e('document.querySelector("#reva-show-blocks").checked'), "blocks enabled by default in regional views");
  for (let i = 0; i < 65; i++) {
    if (await e('(()=>{let seen=false;riskMap.eachLayer(l=>{if(l instanceof L.Polygon && l.options?.pane==="reva-census-blocks")seen=true;});return seen;})()')) break;
    await delay(75);
  }
  const selected = await e('let picked=false;riskMap.eachLayer(l=>{if(!picked && l instanceof L.Polygon && l.options?.pane==="reva-census-blocks"){picked=true;l.fire("click",{latlng:l.getBounds().getCenter()});}});picked;');
  assert.equal(selected, true, "regional view supplies individual geographic Census blocks: " +
    await e('JSON.stringify({zoom:riskMap.getZoom(),center:riskMap.getCenter(),checked:document.querySelector("#reva-show-blocks").checked,status:document.querySelector(".reva-layer-controls").textContent})'));
  assert.match(await e('document.querySelector("#reva-state-block-geoid").value'), /^12\d{13}$/);
  assert.ok(await e('getComputedStyle(document.querySelector(".risk-curve-chart")).display === "none"'),
    "do not show a pilot curve for the selected state");
  await e('document.querySelector("#reva-state-category").value="major";document.querySelector("#reva-state-category").dispatchEvent(new Event("change"));');
  assert.match(await e('document.querySelector(".reva-state-graphs").textContent'), /Major threshold · conditional modeled amounts/);

  const cols = ["GEOID", "state_fips", "inventoried_asset_count", "status",
    "datum_matched_status", "path_min_direct", "stage_max_direct"];
  const cells = ["120010001001001", "12", "2", "path_bounds_only", "unverified", "0", "30"];
  for (const cat of ["minor", "moderate", "major"]) {
    cols.push(cat + "_disposition");
    cells.push(cat === "major" ? "no_valid_category_assignment" : "existing_nominal_split");
    for (const side of ["path_min", "stage_max"]) for (const zone of ["below", "at_or_above"]) {
      cols.push(...lookup.metricColumns(side, zone, cat));
      cells.push(...(cat === "major" ? ["", "", ""] : ["5", "0", "10"]));
    }
  }
  const fixture = cols.join(",") + "\n" + cells.join(",") + "\n";
  await e('var transfer = new DataTransfer(); transfer.items.add(new File([' + JSON.stringify(fixture) +
    '], "sample.csv", {type:"text/csv"})); document.querySelector("#reva-state-block-file").files=transfer.files;' +
    'document.querySelector("#reva-state-block-geoid").value="120010001001001"; document.querySelector(".reva-state-form").requestSubmit();');
  for (let i = 0; i < 40; i++) {
    if (await e('Boolean(document.querySelector(".reva-state-block .reva-state-form + p + div table"))')) break;
    await delay(50);
  }
  const block = await e('document.querySelector(".reva-state-block").textContent');
  assert.match(block, /120010001001001 · Major project threshold/);
  assert.match(block, /Missing or conflicting original threshold/);
  assert.match(block, /Not estimated/);

  await e('selectRiskCity("reva-state:all_17");document.querySelector("#reva-show-threshold-points").click();void 0;');
  for (let i = 0; i < 75; i++) {
    if (await e('document.querySelector(".reva-threshold-key").nextElementSibling.textContent.includes("corrected 50th")')) break;
    await delay(60);
  }
  const counts = await e('(()=>{let counts={};riskMap.eachLayer(l=>{if(l.options?.pane==="reva-threshold-points"&&l instanceof L.CircleMarker){const c=l.options.fillColor;counts[c]=(counts[c]||0)+1;}});return counts;})()');
  assert.deepEqual(counts, {"#4daf4a":947, "#f0ad00":4132, "#d53e4f":4132},
    "the entire approved source grid is displayed with the three pilot-city colors");
  await e('riskMap.setView([29.725568,-95.212154],8,{animate:false});riskMap.eachLayer(l=>{if(l.options?.pane==="reva-threshold-points"&&l instanceof L.CircleMarker&&l.options.fillColor==="#f0ad00"&&l.getLatLng().lat===29.725568&&l.getLatLng().lng===-95.212154)l.fire("click");});void 0;');
  const point = await e('riskMap._popup?.getContent()?.textContent');
  assert.match(point, /Moderate: 0\.85 m/);
  assert.match(point, /Major: 1\.1 m/);
  assert.match(point, /not independently verified/);
  await e('document.querySelector("#reva-show-threshold-points").click();void 0;');
  for (const code of ["12", "48"]) {
    await e('fetch("assessment/map-data/blocks/'+code+'/index.json").then(r=>r.json()).then(j=>{const [x,y]=Object.keys(j.tiles)[0].split("/").map(Number);riskMap.setView(riskMap.unproject(L.point((x+.5)*256,(y+.5)*256),10),12,{animate:false,reset:true});});');
    const click = '(()=>{let hit=false;riskMap.eachLayer(l=>{if(!hit&&l instanceof L.Polygon&&l.options?.pane==="reva-census-blocks"&&l.getTooltip()?.getContent()?.startsWith("Census block '+code+'")){hit=true;l.fire("click",{latlng:l.getBounds().getCenter()});}});return hit;})()';
    let hit = false;
    for (let i = 0; i < 75 && !hit; i++) { hit = await e(click); if (!hit) await delay(60); }
    assert.ok(hit, "real Census block is selectable in pooled view, state " + code);
    assert.match(await e('document.querySelector("#reva-state-block-geoid").value'), new RegExp("^"+code+"\\d{13}$"));
    assert.equal(await e('document.querySelector("#risk-city-select").value'), "reva-state:all_17");
  }

  await e('document.querySelector("#risk-city-select").value = "Boston"; document.querySelector("#risk-city-select").dispatchEvent(new Event("change"));');
  await e('riskLayers.Boston.blocks.getLayers().find(layer => layer.feature?.properties?.risk_status === "computed")?.fire("click"); void 0;');
  assert.match(await e('document.querySelector(".risk-curve-heading").textContent'), /Boston/);
  assert.ok(await e('document.querySelector(".risk-curve-chart").children.length > 0'));
  assert.ok(await e('document.querySelector(".risk-cost-donut").children.length > 0'));
  assert.ok(await e('getComputedStyle(document.querySelector(".reva-state-graphs")).display === "none"'));

  await send("Emulation.setDeviceMetricsOverride", {
    width: 375, height: 812, deviceScaleFactor: 1, mobile: true
  });
  await e('selectRiskCity("reva-state:all_17"); void 0;');
  await delay(100);
  assert.ok(await e("document.documentElement.scrollWidth <= 375"), "responsive page has no horizontal overflow");
  assert.match(await e('document.querySelector(".reva-state-graphs").textContent'), /All 17 states/);
  assert.deepEqual(problems, []);
  console.log("PASS: regional graphs, FIM, original threshold points, statewide and pooled blocks, private lookup, original Boston graphs and mobile layout.");

} finally {
  if (ws?.readyState === WebSocket.OPEN && shutdown) await shutdown();
  ws?.close();
  for (let i = 0; browser.exitCode === null && browser.signalCode === null && i < 25; i++) await delay(75);
  if (browser.exitCode === null && browser.signalCode === null) browser.kill();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  const checked = await realpath(profile);
  assert.equal(path.dirname(checked), temp, "only remove the isolated temporary test profile");
  assert.ok(path.basename(checked).startsWith("reva-dashboard-test-"));
  await rm(checked, {recursive: true, force: true, maxRetries: 10, retryDelay: 250});
}
