import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

// Execute the actual desktop logic against inert DOM/IPC/timer adapters. Nothing
// launches Tauri, a backend, notifications, screen capture, or computer control.
const source = ts.createSourceFile("main.ts", readFileSync(new URL("../src/main.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
const withoutImports = ts.factory.updateSourceFile(source, source.statements.filter(statement => !ts.isImportDeclaration(statement)));
const compiled = ts.transpileModule(ts.createPrinter().printFile(withoutImports), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
}).outputText;

function harness(settings = {}) {
  const elements = new Map();
  const intervals = new Map();
  const calls = [];
  const behavior = { startError: false, healthy: false };
  let timerId = 0;
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      style: {}, disabled: false, textContent: "", src: "",
      classList: { add() {}, remove() {} },
    });
    return elements.get(id);
  };
  const context = vm.createContext({
    document: { getElementById: element, querySelectorAll: () => [] },
    window: { addEventListener() {} },
    setInterval: (callback, delay) => { intervals.set(++timerId, { callback, delay }); return timerId; },
    clearInterval: id => intervals.delete(id),
    setTimeout: () => 0,
    Blob,
    URL: { createObjectURL: () => "blob:pairing-test", revokeObjectURL() {} },
    invoke: async command => {
      calls.push(command);
      if (command === "start_server" && behavior.startError) throw new Error("test startup failure");
      if (command === "check_server_health") return behavior.healthy;
      if (command === "fetch_qr_code") return [137, 80, 78, 71];
      return {};
    },
  });
  const run = code => vm.runInContext(code, context);
  run(compiled);
  run(`currentSettings = ${JSON.stringify({ proxy_auto_start: false, ...settings })};
    startConnectionInfoPolling = () => {};
    startDevicesPolling = () => {};
    initNotifications = async () => {};`);
  return {
    run, element, calls, behavior,
    async healthy() {
      behavior.healthy = true;
      const poll = [...intervals.values()].find(timer => timer.delay === 500);
      assert.ok(poll, "startup must schedule a health check without model credentials");
      await poll.callback();
    },
  };
}

test("missing/blank credentials show an optional AI hint without touching startup state", () => {
  const h = harness({ gemini_api_key: " ", openai_api_key: "", anthropic_api_key: "\n", openrouter_api_key: " " });
  h.run("updateApiKeyPrompt()");
  assert.equal(h.element("api-key-prompt").style.display, "");
  assert.match(h.element("api-key-prompt-text").textContent, /无需密钥.*配对.*人工操控.*AI 任务/);
  assert.equal(h.element("start-btn").disabled, false);
  h.element("start-btn").disabled = true;
  h.run("updateApiKeyPrompt()");
  assert.equal(h.element("start-btn").disabled, true, "hint refresh must preserve lifecycle/dependency locks");
});

test("opening the app starts once without credentials and reuses a healthy service", async () => {
  const h = harness();
  await h.run("Promise.all([restoreOrStartServer(), restoreOrStartServer()])");
  assert.equal(h.calls.filter(command => command === "start_server").length, 1);
  await h.healthy();
  await h.run("restoreOrStartServer()");
  assert.equal(h.calls.filter(command => command === "start_server").length, 1);
  assert.equal(h.run("currentServerStatus"), "running");
  assert.equal(h.element("qr-image").style.display, "block");
});

for (const providerKey of ["gemini_api_key", "openai_api_key", "anthropic_api_key", "openrouter_api_key", "deepseek_api_key"]) {
  test(`${providerKey} alone is recognized without changing server controls`, () => {
    const h = harness({ [providerKey]: "fixture-only" });
    for (const disabled of [false, true]) {
      h.element("start-btn").disabled = disabled;
      h.run("updateApiKeyPrompt()");
      assert.equal(h.element("api-key-prompt").style.display, "none");
      assert.equal(h.element("start-btn").disabled, disabled);
    }
  });
}

test("configured CLI provider also affects only the hint", () => {
  const h = harness({ provider_auth: { anthropic: { mode: "cli_proxy" } } });
  h.element("start-btn").disabled = true;
  h.run("updateApiKeyPrompt()");
  assert.equal(h.element("api-key-prompt").style.display, "none");
  assert.equal(h.element("start-btn").disabled, true);
});

test("keyless start, healthy response, QR generation, stop and restart remain usable", async () => {
  const h = harness();
  h.run("updateApiKeyPrompt()");
  assert.equal(h.element("start-btn").disabled, false);
  await h.run("startServer()");
  await h.healthy();
  assert.ok(h.calls.includes("start_server"));
  assert.ok(h.calls.includes("fetch_qr_code"));
  assert.equal(h.element("qr-image").style.display, "block");
  assert.equal(h.element("restart-btn").disabled, false);
  h.run("updateApiKeyPrompt()");
  assert.equal(h.element("start-btn").disabled, true, "running server stays non-startable when hint refreshes");
  await h.run("stopServer()");
  assert.equal(h.element("start-btn").disabled, false);
  await h.run("restartServer()");
  await h.healthy();
  assert.equal(h.calls.filter(command => command === "fetch_qr_code").length, 2);
  await h.run("stopServer()");
});

test("keyless startup/restart failures leave a retry button available", async () => {
  const h = harness();
  h.behavior.startError = true;
  await h.run("startServer()");
  assert.equal(h.run("currentServerStatus"), "error");
  assert.equal(h.element("start-btn").disabled, false);
  h.run("startServer = async () => { throw new Error('test unexpected restart failure'); }");
  await h.run("restartServer()");
  assert.equal(h.element("start-btn").disabled, false);
});
