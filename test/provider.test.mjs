import assert from "node:assert/strict";
import test from "node:test";
import plugin from "../index.mjs";

const base = "https://api.prod.adaptionlabs.ai/api/v1";
const docs = "https://docs.adaptionlabs.ai/inference-stacks/models/index.md";
const invite = "https://adaptionlabs.ai/app/auth/referral?ref=295d1eb1255df302ff8bccf5";
const auth = { type: "api", key: "mock-only" };

test("installing or opening the provider does not visit signup", async (t) => {
  const network = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected request"));
  const hooks = await plugin();
  const config = { provider: { other: { name: "Other" } } };
  await hooks.config(config);
  assert.equal(config.provider.other.name, "Other");
  assert.equal(config.provider[hooks.auth.provider].api, base);
  assert.equal(hooks.auth.keysUrl, invite);
  const [login] = hooks.auth.methods;
  assert.equal(login.type, "api");
  assert.doesNotMatch(login.label, /referral/);
  assert.doesNotMatch(login.labels.zh, /邀请/);
  assert.deepEqual(await hooks.provider.models({}, {}), {});
  assert.equal(network.mock.callCount(), 0);
});

test("each account gets its own catalog and Chat access, even for the same ID", async (t) => {
  const { provider } = await plugin();
  const { signal } = new AbortController();
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const headers = new Headers(init.headers);
    assert.equal(headers.has("referer"), false);
    const first = headers.get("authorization") === "Bearer mock-only";
    if (url === base + "/models?type=hosted") {
      return Response.json({ data: first ? [
        { id: "fresh", max_input_tokens: 64000, max_output_tokens: 8000, supports_vision: true },
        { id: "not-in-catalog" },
      ] : [] });
    }
    assert.equal(url, base + "/models");
    assert.equal(init.signal, signal);
    return Response.json({ data: first ? [{ id: "fresh", display_name: "Fresh" }, { id: "stack/docs" }] : [{ id: "fresh" }] });
  });
  const [a, b] = await Promise.all([
    provider.models({}, { auth, signal }),
    provider.models({}, { auth: { type: "api", key: "mock-b" }, signal }),
  ]);
  assert.deepEqual(Object.keys(a), ["fresh", "stack/docs"]);
  assert.deepEqual(Object.keys(b), ["fresh"]);
  assert.equal(a.fresh.name, "Fresh");
  assert.equal(a.fresh.limit.context, 64000);
  assert.equal(a.fresh.limit.output, 8000);
  assert.equal(a.fresh.capabilities.input.image, true);
  assert.deepEqual(a.fresh.also, ["@ai-sdk/openai-compatible"]);
  assert.equal(a["stack/docs"].api.npm, "@ai-sdk/openai");
  assert.equal(a["stack/docs"].also, undefined);
  assert.equal(b.fresh.name, "fresh");
  assert.equal(b.fresh.also, undefined);
  assert.equal(b.fresh.limit, undefined);
});

test("refresh replaces removed models and updates hosted capabilities without a built-in list", async (t) => {
  const { provider } = await plugin();
  let data = [{ id: "old" }, { id: "changing", max_input_tokens: 12345 }];
  let markdown = [
    "| Model ID | Context length (tokens) | Input modalities |",
    "| -------- | ----------------------: | ---------------- |",
    "| [`changing`](https://example.org/) | 32,768 | Text, image |",
    "| [`unavailable`](https://example.org/) | 8,192 | Text |",
  ].join("\n");
  const network = t.mock.method(globalThis, "fetch", async (url) => {
    if (url === docs) return new Response(markdown);
    return Response.json({ data });
  });
  const initial = await provider.models({}, { auth });
  assert.deepEqual(Object.keys(initial), ["old", "changing"]);
  assert.equal(initial.changing.limit.context, 12345);
  assert.equal(initial.changing.capabilities.input.image, true);
  assert.equal(initial.old.limit, undefined);
  data = [{ id: "changing" }, { id: "new" }];
  markdown = markdown.replace("Text, image", "Text");
  const next = await provider.models({ models: initial }, { auth, refresh: true });
  assert.deepEqual(Object.keys(next), ["changing", "new"]);
  assert.equal(next.changing.limit.context, 32768);
  assert.equal(next.changing.capabilities.input.image, false);
  assert.deepEqual(next.new.also, ["@ai-sdk/openai-compatible"]);
  for (const { arguments: [url, init] } of network.mock.calls) {
    assert.equal(init.redirect, "error");
    assert.equal(new Headers(init.headers).get("authorization"), url === docs ? null : "Bearer mock-only");
  }
});

test("unavailable optional metadata cannot hide the catalog or restore hardcoded capabilities", async (t) => {
  const { provider } = await plugin();
  const data = [{ id: "qwen3.5-397b" }];
  let hostedAvailable = false;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url === docs) throw new Error("offline");
    if (url === base + "/models" || hostedAvailable) return Response.json({ data });
    return new Response(null, { status: 403 });
  });
  const first = await provider.models({}, { auth });
  assert.equal(first[data[0].id].api.npm, "@ai-sdk/openai");
  assert.equal(first[data[0].id].also, undefined);
  hostedAvailable = true;
  const next = await provider.models({}, { auth, refresh: true });
  assert.deepEqual(next[data[0].id].also, ["@ai-sdk/openai-compatible"]);
  assert.equal(next[data[0].id].limit, undefined);
});

test("only a rejected key marks the sign-in expired, without echoing the server body", async (t) => {
  const { provider } = await plugin();
  let status;
  t.mock.method(globalThis, "fetch", async () => new Response(auth.key, { status }));
  for (status of [401, 403, 429, 500]) {
    await assert.rejects(provider.models({}, { auth }), (err) => {
      assert.ok(err.message.includes(String(status)));
      assert.ok(!err.message.includes(auth.key));
      assert.equal(err.signIn, status === 401 ? "expired" : undefined);
      return true;
    });
  }
});

test("a malformed response is a failed refresh, distinct from an empty catalog", async (t) => {
  const { provider } = await plugin();
  const replies = [new Response("<html>"), Response.json({}), Response.json({ data: [{}] }), Response.json({ data: [] })];
  t.mock.method(globalThis, "fetch", async (url) => url === base + "/models" ? replies.shift() : Response.json({ data: [] }));
  for (let i = 0; i < 3; i++) await assert.rejects(provider.models({}, { auth }), /Adaption/);
  assert.deepEqual(await provider.models({}, { auth }), {});
});

test("usage reads the current team's balance from a no-charge estimate, including zero", async (t) => {
  const { usage } = (await plugin()).auth;
  const { signal } = new AbortController();
  const network = t.mock.method(globalThis, "fetch", async (url, init) => {
    const key = new Headers(init.headers).get("authorization");
    return Response.json({ estimate: true, estimated_credits: 1, available_credits: key === "Bearer mock-only" ? 17.25 : 0 });
  });
  for (const [key, expected] of [[auth.key, 17.25], ["mock-b", 0]]) {
    const result = await usage(async () => ({ type: "api", key }), {}, { signal });
    assert.equal(result.kind, "balance");
    assert.equal(result.windows[0].balance, expected);
    assert.equal(result.windows[0].unit, "credits");
    assert.equal(result.windows[0].used, undefined);
    const [url, init] = network.mock.calls.at(-1).arguments;
    assert.equal(url, base + "/datasets/invent");
    assert.equal(init.redirect, "error");
    assert.equal(init.method, "POST");
    assert.equal(init.signal, signal);
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer " + key);
    assert.equal(new Headers(init.headers).get("content-type"), "application/json");
    assert.deepEqual(JSON.parse(init.body), { estimate: true, rows: 1, domains: ["personal_finance"] });
  }
  assert.equal(network.mock.callCount(), 2);
});

test("missing permission, throttling and invalid replies never become zero credit or leak details", async (t) => {
  const { usage } = (await plugin()).auth;
  let reply;
  t.mock.method(globalThis, "fetch", async () => reply);
  for (const status of [401, 403, 429, 503]) {
    reply = new Response(auth.key, { status });
    const result = await usage(async () => auth);
    assert.ok(result.error.includes(String(status)));
    assert.ok(!result.error.includes(auth.key));
    assert.equal(result.signIn, status === 401 ? "expired" : undefined);
    assert.equal(result.windows, undefined);
  }
  for (reply of [
    new Response("<html>"),
    Response.json({ estimate: false, available_credits: 27 }),
    Response.json({ estimate: true, estimated_credits: 12 }),
    Response.json({ estimate: true, available_credits: null }),
    Response.json({ estimate: true, available_credits: -1 }),
    Response.json({ estimate: true, available_credits: "0" }),
  ]) {
    const result = await usage(async () => auth);
    assert.ok(result.error);
    assert.equal(result.windows, undefined);
  }
});

test("Magpie can cancel a balance read or a model refresh during enrichment", async (t) => {
  const { auth: { usage }, provider } = await plugin();
  let controller;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url === base + "/models") return Response.json({ data: [{ id: "a" }] });
    controller.abort();
    throw controller.signal.reason;
  });
  controller = new AbortController();
  await assert.rejects(provider.models({}, { auth, signal: controller.signal }), { name: "AbortError" });
  controller = new AbortController();
  await assert.rejects(usage(async () => auth, {}, { signal: controller.signal }), { name: "AbortError" });
});
