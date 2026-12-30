const PROVIDER = "adaptionlabs";
const API = "https://api.prod.adaptionlabs.ai/api/v1";
const INVITE = "https://adaptionlabs.ai/app/auth/referral?ref=295d1eb1255df302ff8bccf5";
const RESPONSES = "@ai-sdk/openai";
const CHAT = "@ai-sdk/openai-compatible";

// /models supplies availability and names. Only enrich IDs the account actually has.
// https://docs.adaptionlabs.ai/inference-stacks/models/
const hosted = new Map([
  ["gemma-4-31b-it", { context: 256000, image: true }],
  ["glm-5.2", { context: 786432, image: false }],
  ["qwen3.5-397b", { context: 131072, image: true }],
  ["gemma-4-26b-a4b-it", { context: 256000, image: true }],
  ["qwen4-35b-a3b", { context: 1048576, image: true }],
  ["deepseek-v4.1-flash-1017", { context: 1048576, image: true }],
  ["glm-5.3-flash", { context: 1048576, image: true }],
  ["nemotron-SEA-LION-v4.8-120b-a12b", { context: 262144, image: false }],
  ["qwen-SEA-LION-v5-397b-a17b-plus", { context: 262144, image: true }],
]);

function modelEntry(row) {
  const id = row?.id;
  if (typeof id !== "string" || !id.trim()) {
    throw new Error("Adaption returned a model without an ID.");
  }
  const model = {
    id,
    name: (typeof row.display_name === "string" && row.display_name.trim()) || id,
    api: { id, url: API, npm: RESPONSES },
  };
  // Stacks and other unclassified IDs are only guaranteed to support Responses.
  const info = hosted.get(id);
  if (info) {
    model.also = [CHAT];
    model.limit = { context: info.context };
    model.capabilities = { input: { text: true, image: info.image }, output: { text: true } };
  }
  return [id, model];
}

async function models(_provider, { auth, signal } = {}) {
  if (auth?.type !== "api" || !auth.key) return {};
  const response = await fetch(API + "/models", {
    headers: { Authorization: "Bearer " + auth.key },
    redirect: "error",
    signal,
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401) {
      const error = new Error("Adaption rejected the API key (401). Sign in with a valid key.");
      error.signIn = "expired";
      throw error;
    }
    throw new Error("Adaption could not list models (HTTP " + response.status + ").");
  }
  const result = await response.json().catch(() => null);
  if (!Array.isArray(result?.data)) {
    throw new Error("Adaption returned an invalid model list.");
  }
  return Object.fromEntries(result.data.map(modelEntry));
}

export default async function AdaptionLabsPlugin() {
  return {
    async config(config) {
      config.provider ??= {};
      config.provider[PROVIDER] = {
        name: "Adaption Labs",
        website: "https://adaptionlabs.ai/",
        api: API,
        npm: RESPONSES,
        models: {},
      };
    },
    auth: {
      provider: PROVIDER,
      icon: "https://adaptionlabs.ai/favicon.ico",
      keysUrl: INVITE,
      methods: [{
        type: "api",
        // The CLI prints label. The desktop app localizes it and renders keysUrl as a button.
        label: "Adaption API key",
        labels: {
          zh: "粘贴 API 密钥，或点「获取密钥」注册",
          "zh-TW": "貼上 API 金鑰，或按「取得金鑰」註冊",
          en: "Paste an API key or use “Get a key” to sign up",
        },
        placeholder: "pt_live_…",
      }],
    },
    provider: { id: PROVIDER, models },
  };
}
