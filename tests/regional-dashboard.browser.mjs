import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import lookup from "../docs/assessment/regional.js";

const browserPath = process.argv[2];
if (!browserPath) throw Error("Provide the path to a Chromium-based browser executable.");
const temp = await realpath(tmpdir());
const profile = await mkdtemp(path.join(temp, "reva-dashboard-test-"));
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
  const url = new URL("../docs/index.html", import.meta.url).href;
  assert.equal(new URL(url).protocol, pathToFileURL(profile).protocol);
  const nav = await send("Page.navigate", {url});
  assert.equal(nav.errorText, undefined);
  for (let i = 0; i < 180; i++) {
    if (await e('Boolean(document.querySelector("#state-coverage tr"))')) break;
    await delay(100);
  }
  assert.equal(await e('Boolean(document.querySelector(".reva-workbench .leaflet-container"))'), true,
    "Main map did not initialize: " + JSON.stringify(problems.map(x => x.exception?.description?.split("\n")[0] ?? x.text)));
  assert.equal(await e('Boolean(document.querySelector(".reva-workbench .risk-curve-chart"))'), true);
  assert.equal(await e('Boolean(document.querySelector(".reva-workbench .risk-cost-donut"))'), true);
  assert.equal(await e('Boolean(document.querySelector(".reva-workbench .risk-city-comparison"))'), true);
  assert.equal(await e('Boolean(document.querySelector(".reva-workbench .risk-block-stack"))'), true);
  assert.ok(await e('document.querySelector("#regional-results").getBoundingClientRect().top >= document.querySelector("#map-dashboard").getBoundingClientRect().bottom - 1'));
  await e('document.querySelector("#risk-city-select").value = "Boston"; document.querySelector("#risk-city-select").dispatchEvent(new Event("change"));');
  await e('riskLayers.Boston.blocks.getLayers().find(layer => layer.feature?.properties?.risk_status === "computed")?.fire("click"); void 0;');
  assert.match(await e('document.querySelector(".risk-curve-heading").textContent'), /Boston/);
  assert.ok(await e('document.querySelector(".risk-curve-chart").children.length > 0'));
  assert.ok(await e('document.querySelector(".risk-cost-donut").children.length > 0'));
  assert.equal(await e('document.querySelectorAll("#state-coverage tr").length'), 18);
  assert.match(await e('document.querySelector("#statistics").textContent'), /1,203,327/);
  assert.match(await e('document.querySelector("#share-chart").textContent'), /92.67% to 98.77%/);
  assert.match(await e('document.querySelector(".risk-analysis-panel #reva-quick-shares").textContent'), /92.67% to 98.77%/);
  await e('document.querySelector("#reva-quick-region").value = "12";document.querySelector("#reva-quick-region").dispatchEvent(new Event("change"));');
  assert.match(await e('document.querySelector("#statistics").textContent'), /273,052/);
  assert.match(await e('document.querySelector("#coverage-note").textContent'), /^Florida:/);
  assert.equal(await e('document.querySelector("#region").value'), "12");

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
    '], "sample.csv", {type:"text/csv"})); document.querySelector("#block-file").files=transfer.files;' +
    'document.querySelector("#block-id").value="120010001001001"; document.querySelector("#lookup-form").requestSubmit();');
  for (let i = 0; i < 40; i++) {
    if (await e('document.querySelector("#lookup-message").textContent === "Block found."')) break;
    await delay(50);
  }
  const block = await e('document.querySelector("#block-results").textContent');
  assert.match(block, /120010001001001 · Florida/);
  assert.match(block, /Missing or conflicting original threshold/);
  assert.match(block, /Not estimated/);

  await send("Emulation.setDeviceMetricsOverride", {
    width: 375, height: 812, deviceScaleFactor: 1, mobile: true
  });
  await delay(100);
  assert.ok(await e("document.documentElement.scrollWidth <= 375"), "responsive page has no horizontal overflow");
  assert.deepEqual(problems, []);
  console.log("PASS: main map and original Boston graphs, regional result selection, private block lookup, and mobile width.");
} finally {
  if (ws?.readyState === WebSocket.OPEN && shutdown) await shutdown();
  ws?.close();
  for (let i = 0; browser.exitCode === null && browser.signalCode === null && i < 25; i++) await delay(75);
  if (browser.exitCode === null && browser.signalCode === null) browser.kill();
  const checked = await realpath(profile);
  assert.equal(path.dirname(checked), temp, "only remove the isolated temporary test profile");
  assert.ok(path.basename(checked).startsWith("reva-dashboard-test-"));
  await rm(checked, {recursive: true, force: true, maxRetries: 10, retryDelay: 250});
}
