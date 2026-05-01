import { join } from "node:path";
import {
  GLOBAL_ENV_PATH,
  INKOS_GLOBAL_ENV_PATH,
  fileExists,
  findProjectRoot,
  loadProjectConfig,
  resolveAgentLLM
} from "./config.js";
import { chat } from "./llm.js";

const AGENTS = ["style", "outline", "writer", "editor", "summarizer"];

export async function runDoctor(startDir = process.cwd(), options = {}) {
  const results = [];
  const add = (status, item, detail = "") => results.push({ status, item, detail });

  let root;
  try {
    root = await findProjectRoot(startDir);
    add("ok", "工作目录", root);
  } catch (error) {
    add("fail", "工作目录", error instanceof Error ? error.message : String(error));
    return { ok: false, root: null, results };
  }

  const paths = [
    ["项目配置", join(root, "novel.json")],
    ["项目环境变量", join(root, ".env")],
    ["全局 Novel 环境变量", GLOBAL_ENV_PATH],
    ["InkOS 兼容环境变量", INKOS_GLOBAL_ENV_PATH],
    ["小说目录", join(root, "novels")],
    ["风格目录", join(root, "styles")]
  ];
  for (const [label, path] of paths) {
    add(await fileExists(path) ? "ok" : "warn", label, path);
  }

  let config;
  try {
    ({ config } = await loadProjectConfig(root, { requireApiKey: false }));
    add("ok", "配置解析", "novel.json + .env loaded");
  } catch (error) {
    add("fail", "配置解析", error instanceof Error ? error.message : String(error));
    return { ok: false, root, results };
  }

  diagnoseLLM(add, "default", config.llm);
  for (const agent of AGENTS) {
    const llm = resolveAgentLLM(config, agent);
    const overridden = Boolean(config.modelOverrides?.[agent]);
    add(overridden ? "ok" : "info", `模型路由 ${agent}`, formatLLM(llm, overridden ? "override" : "default"));
  }

  if (options.test !== false) {
    const targets = [
      ["default", config.llm],
      ...AGENTS.map((agent) => [agent, resolveAgentLLM(config, agent)])
    ];
    for (const [name, llm] of targets) {
      const result = await testLLM(llm, options.timeoutMs ?? 20000);
      add(result.ok ? "ok" : "fail", `模型连通 ${name}`, result.detail);
    }
  } else {
    add("info", "模型连通", "skipped by --no-test");
  }

  return { ok: !results.some((r) => r.status === "fail"), root, results };
}

function diagnoseLLM(add, label, llm) {
  if (!["openai", "anthropic", "custom"].includes(llm.provider)) {
    add("fail", `${label} provider`, `unsupported provider: ${llm.provider}`);
  } else {
    add("ok", `${label} provider`, llm.provider);
  }
  try {
    new URL(llm.baseUrl);
    add("ok", `${label} baseUrl`, llm.baseUrl);
  } catch {
    add("fail", `${label} baseUrl`, `invalid URL: ${llm.baseUrl}`);
  }
  add(llm.model ? "ok" : "fail", `${label} model`, llm.model || "missing");
  const apiKeyOptional = isLocalBaseUrl(llm.baseUrl);
  add(llm.apiKey || apiKeyOptional ? "ok" : "fail", `${label} apiKey`, llm.apiKey ? mask(llm.apiKey) : "missing");
  add(["chat", "responses"].includes(llm.apiFormat) ? "ok" : "fail", `${label} apiFormat`, llm.apiFormat || "chat");
}

async function testLLM(llm, timeoutMs) {
  if (!llm.apiKey && !isLocalBaseUrl(llm.baseUrl)) {
    return { ok: false, detail: "missing API key" };
  }
  const started = Date.now();
  try {
    const content = await withTimeout(chat(llm, [
      { role: "system", content: "You are a connection test endpoint." },
      { role: "user", content: "Reply with exactly: OK" }
    ], { maxTokens: 16, temperature: 0 }), timeoutMs);
    const elapsed = Date.now() - started;
    return { ok: true, detail: `${formatLLM(llm)} responded in ${elapsed}ms: ${String(content).slice(0, 80)}` };
  } catch (error) {
    return { ok: false, detail: `${formatLLM(llm)} failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function withTimeout(promise, timeoutMs) {
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      setTimeout(() => reject(new Error(`timeout after ${timeoutMs}ms`)), timeoutMs);
    })
  ]);
}

function formatLLM(llm, prefix) {
  const parts = [
    prefix,
    llm.provider,
    llm.model,
    llm.baseUrl,
    `format=${llm.apiFormat ?? "chat"}`
  ].filter(Boolean);
  return parts.join(" | ");
}

function mask(value) {
  if (!value) return "";
  if (value.length <= 10) return `${value.slice(0, 2)}...`;
  return `${value.slice(0, 6)}...${value.slice(-4)}`;
}

function isLocalBaseUrl(baseUrl) {
  try {
    const host = new URL(baseUrl).hostname;
    return ["localhost", "127.0.0.1", "0.0.0.0", "::1"].includes(host) || host.endsWith(".local");
  } catch {
    return false;
  }
}
