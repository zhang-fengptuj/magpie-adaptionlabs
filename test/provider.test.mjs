import assert from "node:assert/strict";
import test from "node:test";
import plugin from "../index.mjs";

const base = "https://api.prod.adaptionlabs.ai/api/v1";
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

test("each key gets its own catalog, with native chat only for known hosted models", async (t) => {
  const { provider } = await plugin();
  const { signal } = new AbortController();
  const catalogs = new Map([
    ["Bearer mock-only", [{ id: "qwen3.5-397b", display_name: "Qwen" }, { id: "stack/docs" }]],
    ["Bearer mock-b", [{ id: "new-model" }]],
  ]);
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, base + "/models");
    assert.equal(init.signal, signal);
    const headers = new Headers(init.headers);
    assert.equal(headers.has("referer"), false);
    return Response.json({ data: catalogs.get(headers.get("authorization")) });
  });
  const [a, b] = await Promise.all([
    provider.models({}, { auth, signal }),
    provider.models({}, { auth: { type: "api", key: "mock-b" }, signal }),
  ]);
  assert.deepEqual(Object.keys(a), ["qwen3.5-397b", "stack/docs"]);
  assert.deepEqual(Object.keys(b), ["new-model"]);
  const qwen = a["qwen3.5-397b"];
  assert.equal(qwen.name, "Qwen");
  assert.equal(qwen.limit.context, 131072);
  assert.equal(qwen.capabilities.input.image, true);
  assert.deepEqual(qwen.also, ["@ai-sdk/openai-compatible"]);
  assert.equal(a["stack/docs"].api.npm, "@ai-sdk/openai");
  assert.equal(a["stack/docs"].also, undefined);
  assert.equal(b["new-model"].name, "new-model");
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
  t.mock.method(globalThis, "fetch", async () => replies.shift());
  for (let i = 0; i < 3; i++) await assert.rejects(provider.models({}, { auth }), /Adaption/);
  assert.deepEqual(await provider.models({}, { auth }), {});
});
