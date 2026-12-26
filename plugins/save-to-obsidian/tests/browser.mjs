/** Saves lessons through the real LearnHarness screens. The vault, the learning
 * data and the AI server are made up for each run. Set SCREENSHOTS to a folder
 * to keep pictures of each screen. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { stopOwnedSmokeServer } from "../../../scripts/lib/owned-smoke-lifetime.mjs";

const root = path.resolve(import.meta.dirname, "../../..");
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
assert.ok(fs.existsSync(chrome), "Set CHROME_PATH to local Chrome/Chromium");
assert.ok(fs.existsSync(path.join(root, "core-plugins/save-to-obsidian/vault-worker.cjs")), "Run npm run plugins:build-core first");
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-save-to-obsidian-")));
const data = path.join(home, "data"), vault = path.join(home, "vault"), auth = path.join(home, "auth.json");
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const longFolder = "A folder with a very long name that cannot fit on one line of the save window at any width";
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const said = text => ({ type: "text", text }), call = (id, name, args) => ({ type: "toolCall", id, name, arguments: args });
const assistant = (id, ...content) => ({ id, role: "assistant", api: "openai-completions", provider: "custom", model: "synthetic", usage, stopReason: "stop", timestamp: 2, content });
const result = (id, toolCallId, toolName, details) => ({ id, role: "toolResult", toolCallId, toolName, content: [], details, isError: false, timestamp: 2 });
const lesson = [
  { id: "u", role: "user", content: "Teach me neurons", timestamp: 1 },
  assistant("probe", call("c1", "probe_done", {})), result("pr", "c1", "probe_done", { ok: true }),
  assistant("quiz", said("Neurons fire past a threshold."), call("c2", "quiz", { nodeId: "n1", question: "What triggers a spike?", options: ["Hunger", "A threshold"], correctAnswer: "A threshold", explanation: "It must pass a threshold.", type: "check" })),
  result("qr", "c2", "quiz", { kind: "quiz", questionText: "What triggers a spike?", answers: [{ label: "A threshold" }], correct: true, answeredAt: "2026-12-01T00:00:00.000Z" }),
  assistant("after", said("Then sodium rushes in.")),
];
function writeChat(id, title, messages, updatedAt, kind = "teach") {
  fs.writeFileSync(path.join(data, "chats", `${id}.json`), JSON.stringify({ version: 1, id, kind, title, createdAt: "2026-12-01T00:00:00.000Z", updatedAt, tree: { nodes: [], edges: [], version: 1 }, messages }));
}

let server, browser, logs = "", mode = "good", aiCalls = 0, release = () => {};
/** A small OpenAI-compatible server standing in for the AI. */
const ai = http.createServer((request, response) => {
  if (request.url.endsWith("/models")) { response.setHeader("Content-Type", "application/json"); response.end('{"data":[{"id":"writer","context_length":32000}]}'); return; }
  let body = "";
  request.on("data", chunk => { body += chunk; });
  request.on("end", async () => {
    aiCalls++;
    assert.doesNotMatch(body, /PRIVATE_NOTE/, "the learner's own notes must not reach the AI");
    if (mode === "fail") { response.statusCode = 400; response.setHeader("Content-Type", "application/json"); response.end('{"error":{"message":"Out of credit"}}'); return; }
    if (mode === "hold") await new Promise(resolve => { release = resolve; });
    const fresh = body.includes("Myelin");
    const content = JSON.stringify({ summary: fresh ? "- Myelin speeds up signals." : "- A neuron fires once it passes a threshold.\n- Sodium rushing in causes the spike.", topics: fresh ? ["Biology"] : ["biology", "Ion Channels"] });
    response.setHeader("Content-Type", "text/event-stream");
    response.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", model: "writer", choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }] })}\n\n`);
    response.end(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", model: "writer", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
  });
});

try {
  for (const folder of [path.join(data, "chats"), path.join(data, "core-plugin-data/session-notes"), ...["Study/Class", "Study/Books", `Study/${longFolder}`, "Topics", "Templates"].map(name => path.join(vault, name))]) fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(auth, "{}");
  fs.writeFileSync(path.join(vault, "Topics/Biology.md"), "bio\n");
  fs.writeFileSync(path.join(vault, "Topics/Graphs.md"), "graphs\n");
  fs.writeFileSync(path.join(vault, "Templates/Topic.md"), "## Notes on this topic\n");
  writeChat("chat_one", "How neurons fire", lesson, "2026-12-03T00:00:00.000Z");
  writeChat("chat_two", "Gradient descent", lesson, "2026-12-02T00:00:00.000Z");
  writeChat("chat_start", "Only questions so far", lesson.slice(0, 3), "2026-12-02T00:00:00.000Z");
  writeChat("chat_practice", "Neuron practice", [lesson[0], assistant("p", said("Try this problem."))], "2026-12-02T00:00:00.000Z", "practice");
  fs.writeFileSync(path.join(data, "core-plugin-data/session-notes/chat_one.md"), "PRIVATE_NOTE all or nothing\n");

  ai.listen(0, "127.0.0.1"); await once(ai, "listening");
  const free = http.createServer(); free.listen(0, "127.0.0.1"); await once(free, "listening");
  const port = free.address().port; await new Promise(resolve => free.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const require = createRequire(import.meta.url);
  const { getFontAxes } = require("next/dist/compiled/@next/font/dist/google/get-font-axes.js");
  const { getGoogleFontsUrl } = require("next/dist/compiled/@next/font/dist/google/get-google-fonts-url.js");
  const fonts = Object.fromEntries(["JetBrains Mono", "Source Sans 3"].map(family => [getGoogleFontsUrl(family, getFontAxes(family, ["variable"], ["normal"]), "swap"), `@font-face { font-family:'${family}';src:local('Arial');font-weight:100 900; }`]));
  fs.writeFileSync(path.join(home, "fonts.cjs"), `module.exports=${JSON.stringify(fonts)};`);
  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: home, LH_DATA_DIR: data, LH_AUTH_FILE: auth, LH_IGNORE_ENV_KEYS: "1", NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", NEXT_FONT_GOOGLE_MOCKED_RESPONSES: path.join(home, "fonts.cjs") };
  server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", String(port)], { cwd: root, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", chunk => { logs += chunk; }); server.stderr.on("data", chunk => { logs += chunk; });
  for (const deadline = Date.now() + 60_000; !logs.includes("Ready in");) {
    if (server.exitCode !== null || Date.now() > deadline) throw new Error("Dev server did not start");
    await delay(100);
  }
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, userDataDir: path.join(home, "browser"), env, args: ["--disable-background-networking", "--disable-sync", "--no-first-run", "--disable-default-apps"] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1100, height: 800 });
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));

  const goto = id => page.goto(`${origin}/chat/${id}`, { waitUntil: "domcontentloaded", timeout: 120_000 });
  const api = (url, method, body) => page.evaluate(async (url, method, body) => {
    const response = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${url}: ${text}`);
    return text ? JSON.parse(text) : null;
  }, url, method, body);
  const plugin = (operation, input) => api("/api/plugins/save-to-obsidian/call", "POST", { operation, input });
  const windowSelector = ".lh-obsidian-window";
  /** Waits for a visible button with this exact text or label. */
  async function button(name, within = "body") {
    const handle = await page.waitForFunction((name, within) => [...document.querySelectorAll(`${within} button`)]
      .find(node => (node.textContent.trim() === name || node.getAttribute("aria-label") === name) && !node.disabled && node.getClientRects().length), {}, name, within);
    return handle.asElement();
  }
  const press = async (name, within) => (await button(name, within)).click();
  const hasText = (text, within = windowSelector) => page.waitForFunction((text, within) => document.querySelector(within)?.innerText.includes(text), {}, text, within);
  const closed = () => page.waitForSelector(windowSelector, { hidden: true });
  const summaryIs = text => page.waitForFunction((selector, text) => document.querySelector(`${selector} textarea`)?.value.includes(text), {}, windowSelector, text);
  const chips = () => page.$$eval(".lh-obsidian-chip", nodes => nodes.map(node => node.innerText.replace(/\s*×$/, "").replace(/\s+/g, " ")));
  const read = file => fs.readFileSync(path.join(vault, file), "utf8");
  async function chooseFolder(name) {
    await page.click(`${windowSelector} [aria-label="Folder"]`);
    const option = await page.waitForFunction(name => [...document.querySelectorAll('[role="option"], [role="menuitem"], [role="menuitemradio"]')].find(node => node.textContent.trim() === name && node.getClientRects().length), {}, name);
    await option.asElement().click();
  }
  async function picture(name) {
    if (!process.env.SCREENSHOTS) return;
    fs.mkdirSync(process.env.SCREENSHOTS, { recursive: true });
    for (const [scheme, look] of Object.entries(looks)) {
      await page.evaluate(([className, style]) => { document.documentElement.className = className; document.documentElement.style.cssText = style; }, look);
      await delay(250);
      await page.screenshot({ path: path.join(process.env.SCREENSHOTS, `${name}-${scheme}.png`) });
    }
  }
  /** Checks that nothing is cut off or needs sideways scrolling at each width.
   * The app window cannot be narrower than 640, and its own page overflows below that. */
  async function fitsEverywhere(selector, name, narrowest) {
    for (const width of [390, 640, 700, 830, 1024, 1280].filter(width => width >= narrowest)) {
      await page.setViewport({ width, height: 800 });
      await delay(150);
      const cut = await page.evaluate(selector => {
        const node = document.querySelector(selector), box = node.getBoundingClientRect();
        return { page: document.documentElement.scrollWidth - innerWidth, inside: node.scrollWidth - node.clientWidth, left: box.left, right: innerWidth - box.right };
      }, selector);
      assert.ok((width < 640 || cut.page <= 0) && cut.inside <= 0 && cut.left >= 0 && cut.right >= 0, `${name} at ${width}: ${JSON.stringify(cut)}`);
      if (width === narrowest) await picture(`${name}-${width}`);
    }
    await page.setViewport({ width: 1100, height: 800 });
  }
  const focusName = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label") || document.activeElement?.textContent.trim());
  async function tabTo(name) {
    const passed = [];
    for (let i = 0; i < 25; i++) {
      passed.push(await focusName());
      if (passed.at(-1) === name) return;
      await page.keyboard.press("Tab");
    }
    assert.fail(`Tab never reached ${name}, only ${passed.join(" | ")}`);
  }
  const step = name => console.log(`· ${name}`);

  // Pictures switch between these two saved looks without reloading the page.
  const looks = {};
  for (const [scheme, theme] of [["light", "ivory"], ["dark", "default"]]) {
    await goto("chat_one");
    await api("/api/settings/appearance", "PUT", { theme });
    await goto("chat_one");
    await page.waitForFunction(scheme => document.documentElement.classList.contains(scheme), {}, scheme);
    looks[scheme] = await page.evaluate(() => [document.documentElement.className, document.documentElement.style.cssText]);
  }

  step("off by default");
  const info = (await api("/api/plugins", "GET")).plugins.find(entry => entry.id === "save-to-obsidian");
  assert.deepEqual([info.origin, info.enabled, info.status], ["core", false, "disabled"]);
  await api("/api/plugins/save-to-obsidian", "PUT", { enabled: true });
  await page.evaluate(async baseUrl => {
    const tag = (await fetch("/api/custom-provider")).headers.get("etag");
    const response = await fetch("/api/custom-provider", { method: "POST", headers: { "Content-Type": "application/json", "If-Match": tag }, body: JSON.stringify({ baseUrl, authMode: "keyless" }) });
    if (!response.ok) throw new Error(await response.text());
  }, `http://127.0.0.1:${ai.address().port}/v1`);

  step("asks for settings first");
  await goto("chat_one");
  await press("Save to Obsidian");
  await hasText("Still needed: Vault folder, Notes folder, Topics folder, Topic template, AI model.");
  await picture("setup-needed");
  await press("Open settings", windowSelector);
  await closed();
  const typeSetting = async (label, value) => {
    const field = await page.waitForSelector(`input[aria-label="${label}"]`, { visible: true });
    await field.click({ count: 3 }); await field.type(value); await page.keyboard.press("Enter");
  };
  await typeSetting("Vault folder", vault);
  await page.waitForFunction(() => fetch("/api/plugins/save-to-obsidian/call", { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"operation":"get-settings"}' }).then(r => r.json()).then(r => !JSON.stringify(r).includes('"vault":""')));
  await typeSetting("Topics folder", "../outside");
  await page.waitForFunction(() => document.body.innerText.includes("outside the vault"));
  await picture("settings-refused");
  const [model] = (await plugin("get-settings")).result.models;
  await plugin("save-settings", { notes: "Study", topics: "Topics", template: "Templates/Topic.md", model: JSON.parse(model.value) });

  step("saves a lesson");
  mode = "hold";
  await goto("chat_one");
  await press("Save to Obsidian");
  await hasText("Writing a summary…");
  await picture("writing");
  mode = "good"; release();
  await summaryIs("passes a threshold");
  assert.deepEqual(await chips(), ["Biology", "Ion Channels new"]);
  await hasText("Your lesson notes will be added below it.");
  await hasText("Choose a folder.");
  await chooseFolder(`Study/${longFolder}`);
  await fitsEverywhere(windowSelector, "window-long-folder", 390);
  await chooseFolder("Study/Class");
  await picture("window");
  await fitsEverywhere(windowSelector, "window", 390);
  await press("Save", windowSelector);
  await closed();
  const first = read("Study/Class/How neurons fire.md");
  assert.match(first, /^---\ntags:\nStart date: "\d\d-\d\d-\d{4} \d\d:\d\d"\nLast Updated: \d{4}-\d\d-\d\d\nLearnHarness: chat_one\n---\nTag: \[\[Biology\]\] \[\[Ion Channels\]\]\n\n# How neurons fire\n\n## What I learned\n- A neuron[\s\S]*\n\n## My notes\nPRIVATE_NOTE all or nothing\n\n# References\n/);
  assert.equal(read("Topics/Ion Channels.md"), read("Templates/Topic.md"));
  assert.equal(read("Topics/Biology.md"), "bio\n");
  await button("Saved to Obsidian");
  await picture("saved");
  await press("Saved to Obsidian");
  await hasText("Nothing new since the last save.");
  await press("Close", windowSelector);

  step("adds only the new part");
  const edited = first.replace("# How neurons fire", "MY OWN WORDS\n\n# How neurons fire");
  fs.writeFileSync(path.join(vault, "Study/Class/How neurons fire.md"), edited);
  writeChat("chat_one", "How neurons fire", [...lesson, assistant("more", said("Myelin insulates the axon."))], "2026-12-04T00:00:00.000Z");
  await goto("chat_one");
  await press("New parts to save");
  // The only text field is disabled while the AI writes, so Tab must work from the first moment.
  await summaryIs("Myelin speeds up signals");
  await picture("window-again");
  await tabTo("Save");
  await page.keyboard.press("Enter");
  await closed();
  const second = read("Study/Class/How neurons fire.md"), part = /## Added \d{4}-\d\d-\d\d\n\n- Myelin speeds up signals\.\n\n/;
  assert.match(second, part);
  assert.equal(second.replace(part, ""), edited);

  step("keeps a draft on Escape and drops it on Cancel");
  await goto("chat_two");
  await press("Save to Obsidian");
  await summaryIs("passes a threshold");
  const before = aiCalls, title = `${windowSelector} input[aria-label="Title"]`;
  await page.click(title, { count: 3 }); await page.keyboard.type("My descent");
  await page.keyboard.press("Escape");
  await closed();
  await press("Save to Obsidian");
  await summaryIs("passes a threshold");
  assert.equal(await page.$eval(title, node => node.value), "My descent");
  assert.equal(aiCalls, before, "the AI is not asked again");
  assert.ok(!(await page.$eval(windowSelector, node => node.innerText)).includes("newer parts"));
  await page.keyboard.press("Escape");
  await closed();
  writeChat("chat_two", "Gradient descent", [...lesson, assistant("more", said("Myelin again."))], "2026-12-03T00:00:00.000Z");
  await press("Save to Obsidian");
  await hasText("This lesson has newer parts that are not in this summary.");
  await picture("newer-parts");
  writeChat("chat_two", "Gradient descent", lesson, "2026-12-03T00:00:00.000Z");
  await press("Cancel", windowSelector);
  await closed();

  step("explains a failed summary");
  mode = "fail";
  await press("Save to Obsidian");
  await hasText("The summary could not be written. Out of credit");
  await picture("failed");
  assert.equal(await page.$eval(title, node => node.value), "Gradient descent");
  mode = "good";
  await press("Try again", windowSelector);
  await summaryIs("passes a threshold");
  await press("Cancel", windowSelector);
  await closed();

  step("saves with the keyboard alone");
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  await page.evaluate(() => document.activeElement?.blur());
  await page.evaluate(mac => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "S", code: "KeyS", shiftKey: true, metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true })), mod === "Meta");
  await summaryIs("passes a threshold");
  await tabTo("Folder");
  await picture("focus-folder");
  await page.keyboard.press("Enter"); await delay(200);
  if (await page.$eval(`${windowSelector} [aria-label="Folder"]`, node => /Choose/.test(node.textContent))) { await page.keyboard.press("ArrowDown"); await page.keyboard.press("Enter"); }
  await tabTo("Remove Ion Channels");
  await page.keyboard.press("Enter");
  await tabTo("+ Add");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Search topics");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.activeElement?.textContent.trim() === "+ Add");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Search topics");
  await page.keyboard.type("gra");
  await picture("add-topic");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelectorAll(".lh-obsidian-chip").length === 2);
  assert.deepEqual(await chips(), ["Biology", "Graphs"]);
  await tabTo("Save");
  await page.keyboard.press("Enter");
  await closed();
  const keyboardNote = fs.readdirSync(path.join(vault, "Study"), { recursive: true }).find(name => name.endsWith("Gradient descent.md"));
  assert.match(read(`Study/${keyboardNote}`), /Tag: \[\[Biology\]\] \[\[Graphs\]\]/);

  step("lists waiting lessons and skips one");
  writeChat("chat_two", "Gradient descent", [...lesson, assistant("more", said("Myelin again."))], "2026-12-05T00:00:00.000Z");
  writeChat("chat_three", "Waves", lesson, "2026-12-06T00:00:00.000Z");
  await goto("chat_two");
  await press("Obsidian");
  const list = ".lh-obsidian-list";
  await hasText("Waves", list);
  const rows = () => page.$$eval(".lh-obsidian-row-text", nodes => nodes.map(node => node.innerText.split("\n").map(text => text.trim()).filter(Boolean)));
  const listed = await rows();
  assert.deepEqual(listed.map(row => row[0]), ["Waves", "Gradient descent"], "no practice, saved or unstarted lessons");
  assert.equal(listed[0][1], "Not saved yet"); assert.match(listed[1][1], /^New parts since [A-Z][a-z]{2} \d+$/);
  await picture("list");
  await fitsEverywhere(list, "list", 640);
  await press("Skip", list);
  await page.waitForFunction(() => document.querySelectorAll(".lh-obsidian-row").length === 1);
  await press("Save", list);
  await summaryIs("Myelin speeds up signals");
  await press("Save", windowSelector);
  await closed();
  await hasText("Every lesson is saved.", list);
  await picture("list-empty");

  step("practice can be saved, and questions alone cannot");
  await goto("chat_practice");
  await button("Save to Obsidian");
  await goto("chat_start");
  await page.waitForSelector('[data-testid="composer"]', { visible: true });
  await delay(1000);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll("button")].some(node => node.textContent.trim() === "Save to Obsidian")), false);

  step("says why a confirmed save failed, and leaves the focus where it is");
  const notePath = path.join(vault, "Study/Class/How neurons fire.md");
  fs.writeFileSync(notePath, read("Study/Class/How neurons fire.md").replace(/^LearnHarness:.*\n/m, ""));
  writeChat("chat_one", "How neurons fire", [...lesson, assistant("more", said("Myelin insulates the axon.")), assistant("again", said("Axons carry the spike."))], "2026-12-06T00:00:00.000Z");
  await goto("chat_one");
  mode = "hold";
  await press("New parts to save");
  await hasText("An earlier note for this lesson may still exist. Save a new one anyway?");
  await press("+ Add", windowSelector);
  const searching = () => document.activeElement?.getAttribute("aria-label") === "Search topics";
  await page.waitForFunction(searching);
  await page.keyboard.type("Bi");
  mode = "good"; release();
  await summaryIs("Myelin speeds up signals");
  await delay(200);
  assert.ok(await page.evaluate(searching), "an answer from the AI does not interrupt typing");
  await page.click(`${windowSelector} textarea`, { offset: { x: 20, y: 150 } });
  await delay(200);
  assert.equal(await focusName(), "Summary", "one click is enough to leave the topic list");
  await page.click(title, { count: 3 }); await page.keyboard.type("How neurons fire");
  await press("Save anyway", windowSelector);
  await hasText("Another note is already called");
  await picture("save-refused");
  await button("Save anyway", windowSelector);
  await press("Cancel", windowSelector);
  await closed();

  step("explains a missing vault");
  fs.renameSync(vault, `${vault}-gone`);
  await goto("chat_practice");
  await press("Save to Obsidian");
  await hasText("The vault folder could not be found. Check that Google Drive is running.");
  await picture("vault-missing");
  assert.equal(fs.existsSync(vault), false);
  assert.deepEqual(errors, []);
  console.log("Save to Obsidian works in the browser.");
} catch (error) {
  console.error(logs.slice(-4000));
  if (process.env.SCREENSHOTS && browser) await (await browser.pages()).at(-1)?.screenshot({ path: path.join(process.env.SCREENSHOTS, "failure.png") }).catch(() => {});
  throw error;
} finally {
  release();
  try { await browser?.close(); }
  finally {
    ai.close(); ai.closeAllConnections();
    await stopOwnedSmokeServer(server);
    fs.rmSync(home, { recursive: true, force: true });
  }
}
