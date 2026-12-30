const PROVIDER = "adaptionlabs";
const API = "https://api.prod.adaptionlabs.ai/api/v1";
const MODEL_DOCS = "https://docs.adaptionlabs.ai/inference-stacks/models/index.md";
const INVITE = "https://adaptionlabs.ai/app/auth/referral?ref=295d1eb1255df302ff8bccf5";
const RESPONSES = "@ai-sdk/openai";
const CHAT = "@ai-sdk/openai-compatible";

async function request(path, key, signal, body) {
  signal?.throwIfAborted();
  const headers = { Authorization: "Bearer " + key };
  const init = { headers, redirect: "error", signal };
  if (body) {
    headers["Content-Type"] = "application/json";
    init.method = "POST";
    init.body = JSON.stringify(body);
  }
  const response = await fetch(API + path, init).catch(() => {
    signal?.throwIfAborted();
    throw new Error("Could not reach Adaption.");
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401) {
      const error = new Error("Adaption rejected the API key (401). Sign in with a valid key.");
      error.signIn = "expired";
      throw error;
    }
    if (response.status === 403 && body) {
      throw new Error("Adaption denied access to credit estimates (HTTP 403).");
    }
    throw new Error("Adaption request failed (HTTP " + response.status + ").");
  }
  const result = await response.json().catch(() => null);
  signal?.throwIfAborted();
  return result;
}

async function listModels(path, key, signal) {
  const result = await request(path, key, signal);
  if (!Array.isArray(result?.data) || result.data.some(row => typeof row?.id !== "string" || !row.id.trim())) {
    throw new Error("Adaption returned an invalid model list.");
  }
  return result.data;
}

function tokenLimit(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

// The API may omit context and image support. Only read the public configuration
// table, never use it to add models or decide what an account can access.
async function configurations(signal) {
  const response = await fetch(MODEL_DOCS, { redirect: "error", signal });
  if (!response.ok) {
    await response.body?.cancel();
    return new Map();
  }
  const table = new Map();
  for (const line of (await response.text()).split("\n")) {
    const [, label, length, inputs] = line.split("|");
    const id = label?.match(/`([^`]+)`/)?.[1];
    const context = tokenLimit(Number(length?.replaceAll(",", "")));
    if (!id || !context || !/\btext\b/i.test(inputs)) continue;
    table.set(id, { context, image: /\bimage\b/i.test(inputs) });
  }
  return table;
}

function metadata(row, hosted) {
  const { id } = row;
  const info = id.startsWith("stack/") ? undefined : hosted.get(id);
  const name = row.display_name?.trim?.() || info?.display_name?.trim?.() || id;
  const input = tokenLimit(info?.max_input_tokens) ?? tokenLimit(row.max_input_tokens);
  const context = tokenLimit(info?.context_length) ?? tokenLimit(row.context_length) ?? input;
  const output = tokenLimit(info?.max_output_tokens) ?? tokenLimit(row.max_output_tokens);
  const vision = info?.supports_vision ?? row.supports_vision;
  const modalities = info?.input_modalities ?? row.input_modalities;
  const image = typeof vision === "boolean" ? vision : modalities?.includes?.("image");
  return { id, name, chat: !!info, input, context, output, image };
}

function modelEntry(meta, table) {
  const { id, name, chat, input, output } = meta;
  const config = chat ? table.get(id) : undefined;
  const context = meta.context ?? config?.context;
  const image = meta.image ?? config?.image;
  const model = { id, name, api: { id, url: API, npm: RESPONSES } };
  if (chat) model.also = [CHAT];
  if (context || output) model.limit = { context, input, output };
  if (image !== undefined) {
    model.capabilities = { input: { text: true, image }, output: { text: true } };
  }
  return [id, model];
}

async function models(_provider, { auth, signal } = {}) {
  if (auth?.type !== "api" || !auth.key) return {};
  const rows = await listModels("/models", auth.key, signal);
  if (!rows.length) return {};

  // A slow or unavailable secondary source must not lose the primary list.
  const timeout = AbortSignal.timeout(4000);
  const optional = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const hostedRows = await listModels("/models?type=hosted", auth.key, optional).catch(() => []);
  signal?.throwIfAborted();
  const hosted = new Map(hostedRows.map(row => [row.id, row]));
  const catalog = rows.map(row => metadata(row, hosted));
  let table = new Map();
  if (catalog.some(m => m.chat && (!m.context || m.image === undefined))) {
    table = await configurations(optional).catch(() => new Map());
    signal?.throwIfAborted();
  }
  return Object.fromEntries(catalog.map(m => modelEntry(m, table)));
}

async function usage(getAuth, _provider, { signal } = {}) {
  const auth = await getAuth();
  if (auth?.type !== "api" || !auth.key) return { error: "Adaption API key required." };
  try {
    // An estimate never creates a dataset or spends credits. Only available_credits
    // is the team's balance; estimated_credits prices the hypothetical request.
    const result = await request("/datasets/invent", auth.key, signal, {
      estimate: true, rows: 1, domains: ["personal_finance"],
    });
    const balance = result?.available_credits;
    if (result?.estimate !== true || !Number.isFinite(balance) || balance < 0) {
      return { error: "Adaption did not return a valid credit balance." };
    }
    return { kind: "balance", windows: [{ name: "Team credits", balance, unit: "credits" }] };
  } catch (error) {
    signal?.throwIfAborted();
    return { error: error.message, signIn: error.signIn };
  }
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
      usage,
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
