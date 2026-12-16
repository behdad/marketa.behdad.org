import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const root = fs.realpathSync(new URL("../", import.meta.url));
const html = fs.readFileSync(path.join(root, "loft-day.html"), "utf8");
let mode = "first", pageRequests = 0;
const server = http.createServer((req, res) => {
  if (mode === "offline") return req.socket.destroy();
  const name = new URL(req.url, "http://localhost").pathname;
  res.setHeader("Cache-Control", "no-store");
  if (name.endsWith("/probe.wasm")) return res.end("online only");
  if (name === "/loft-day" || name === "/loft-day.html") {
    pageRequests++;
    res.setHeader("Content-Type", "text/html");
    let body = html.replace("<head>", '<head><meta name="revision" content="' + mode + '">');
    if (mode === "broken") body = body.slice(0, 50000);
    if (mode === "mismatch") body = body.replace(/dict-[a-f0-9]{12}/, "dict-000000000000");
    return res.end(body);
  }
  const file = path.join(root, name);
  if (!file.startsWith(root + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    res.writeHead(404); return res.end();
  }
  if (name.endsWith(".js")) res.setHeader("Content-Type", "text/javascript");
  fs.createReadStream(file).pipe(res);
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const base = "http://127.0.0.1:" + server.address().port;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "loft-offline-"));
const chrome = spawn(process.env.CHROME_BIN || "google-chrome", [
  "--headless", "--disable-gpu", "--mute-audio", "--no-first-run", "--disable-extensions",
  "--remote-debugging-port=0", "--user-data-dir=" + profile, "about:blank"
], { stdio: "ignore" });
async function until(probe, label) {
  for (let i = 0; i < 150; i++) {
    if (await probe()) return;
    await wait(100);
  }
  throw new Error("Timed out waiting for " + label);
}
try {
  const portFile = path.join(profile, "DevToolsActivePort");
  await until(() => fs.existsSync(portFile), "Chrome");
  const port = fs.readFileSync(portFile, "utf8").split("\n")[0];
  const tabs = await fetch("http://127.0.0.1:" + port + "/json").then(r => r.json());
  const socket = new WebSocket(tabs.find(tab => tab.type === "page").webSocketDebuggerUrl);
  await new Promise(resolve => { socket.onopen = resolve; });
  let id = 0;
  const call = (method, params) => new Promise((resolve, reject) => {
    socket.onmessage = e => {
      const msg = JSON.parse(e.data);
      if (msg.id === id) msg.error ? reject(Error(msg.error.message)) : resolve(msg.result);
    };
    socket.send(JSON.stringify({ id: ++id, method, params }));
  });
  async function evaluate(expression) {
    const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception.description);
    return result.result.value;
  }
  async function visit(state, expected, route = "/loft-day", fresh = false) {
    mode = state;
    const url = base + route + "?lang=cz&" + (fresh ? "fresh=" : "test=") + state;
    await call("Page.navigate", { url });
    await until(() => evaluate('location.href === ' + JSON.stringify(url) +
      ' && !!window.__endAttract && !!navigator.serviceWorker.controller'), state);
    assert.equal(await evaluate('document.querySelector("meta[name=revision]").content'), expected);
    assert.equal(await evaluate("document.documentElement.lang"), "cs");
    console.log(state + " → " + expected);
  }
  await call("Network.enable", {});
  await call("Network.setBlockedURLs", { urls: ["https://*"] });
  await visit("first", "first", "/loft-day.html");
  const range = 'fetch("/art/tumbala.opus", { headers: { Range: "bytes=10-19" } }).then(async r => [r.status, (await r.arrayBuffer()).byteLength])';
  assert.deepEqual(await evaluate(range), [206, 10]);
  const runtimes = 'Promise.all(["doom", "linux", "pyodide"].map(dir => fetch("/" + dir + "/probe.wasm").then(r => r.ok, () => false)))';
  assert.deepEqual(await evaluate(runtimes), [true, true, true]);
  const installed = pageRequests;
  await visit("repeat", "first");
  await visit("alias", "first", "/loft-day.html");
  assert.equal(pageRequests, installed, "warm visits must not fetch game HTML");
  await visit("updated", "updated", "/loft-day", true);
  await visit("broken", "updated", "/loft-day", true);
  await visit("mismatch", "updated", "/loft-day", true);
  assert.equal(pageRequests, installed + 3, "explicit refreshes must reach the server");
  await call("Network.clearBrowserCache", {});
  await visit("offline", "updated");
  assert.deepEqual(await evaluate(runtimes), [false, false, false]);
  assert.deepEqual(await evaluate(range), [206, 10]);
  assert.equal(await evaluate('fetch("/art/cinema-water.jpg").then(r => r.ok)'), true);
  assert.equal(await evaluate('document.querySelector(".langs button[data-lang=en]").click(); document.documentElement.lang'), "en");
  assert.equal(await evaluate('window.__endAttract(); window.__gameStarted()'), true);
  assert.equal(await evaluate('navigator.serviceWorker.getRegistration("/rsvp").then(Boolean)'), false);
  console.log("Offline game, languages, artwork, audio seeking and scope passed.");
  socket.close();
} finally {
  chrome.kill();
  server.close();
  await wait(500);
  fs.rmSync(profile, { recursive: true, force: true });
}
