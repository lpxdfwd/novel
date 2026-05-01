import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve, basename } from "node:path";

export const GLOBAL_CONFIG_DIR = join(homedir(), ".novel");
export const GLOBAL_ENV_PATH = join(GLOBAL_CONFIG_DIR, ".env");
export const INKOS_GLOBAL_ENV_PATH = join(homedir(), ".inkos", ".env");

export async function fileExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function readEnvFile(path) {
  if (!(await fileExists(path))) return {};
  const raw = await readFile(path, "utf-8");
  const env = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
    const idx = trimmed.indexOf("=");
    env[trimmed.slice(0, idx)] = trimmed.slice(idx + 1);
  }
  return env;
}

export function envValue(env, key) {
  return env[`NOVEL_${key}`] ?? env[`INKOS_${key}`] ?? process.env[`NOVEL_${key}`] ?? process.env[`INKOS_${key}`];
}

export async function findProjectRoot(start = process.cwd()) {
  let current = resolve(start);
  while (true) {
    if (await fileExists(join(current, "novel.json"))) return current;
    const parent = resolve(current, "..");
    if (parent === current) break;
    current = parent;
  }
  throw new Error("novel.json not found. Run 'novel init [dir]' first, then cd into that work directory.");
}

export async function initProject(dir, { yes = false } = {}) {
  const root = resolve(dir ?? process.cwd());
  await mkdir(root, { recursive: true });
  if (await fileExists(join(root, "novel.json"))) {
    throw new Error(`novel.json already exists in ${root}`);
  }
  await mkdir(join(root, "novels"), { recursive: true });
  await mkdir(join(root, "styles"), { recursive: true });
  const config = {
    name: basename(root),
    version: "0.1.0",
    language: "zh",
    llm: {
      provider: process.env.NOVEL_LLM_PROVIDER ?? process.env.INKOS_LLM_PROVIDER ?? "openai",
      baseUrl: process.env.NOVEL_LLM_BASE_URL ?? process.env.INKOS_LLM_BASE_URL ?? "https://api.openai.com/v1",
      model: process.env.NOVEL_LLM_MODEL ?? process.env.INKOS_LLM_MODEL ?? "gpt-4.1",
      temperature: 0.7,
      maxTokens: 8192,
      apiFormat: process.env.NOVEL_LLM_API_FORMAT ?? process.env.INKOS_LLM_API_FORMAT ?? "chat",
      stream: true
    },
    modelOverrides: {},
    novelsDir: "novels"
  };
  await writeFile(join(root, "novel.json"), JSON.stringify(config, null, 2), "utf-8");
  await writeFile(join(root, ".env"), [
    "# Project-level overrides. Global config at ~/.novel/.env is loaded first.",
    "# NOVEL_LLM_PROVIDER=openai",
    "# NOVEL_LLM_BASE_URL=https://api.openai.com/v1",
    "# NOVEL_LLM_API_KEY=",
    "# NOVEL_LLM_MODEL=gpt-4.1",
    "# NOVEL_LLM_API_FORMAT=chat",
    ""
  ].join("\n"), "utf-8");
  await writeFile(join(root, ".gitignore"), [".env", "node_modules/", ".DS_Store"].join("\n"), "utf-8");
  return { root, config, yes };
}

export async function loadProjectConfig(root = process.cwd(), { requireApiKey = true } = {}) {
  const projectRoot = await findProjectRoot(root);
  const globalEnv = await readEnvFile(GLOBAL_ENV_PATH);
  const inkosEnv = await readEnvFile(INKOS_GLOBAL_ENV_PATH);
  const projectEnv = await readEnvFile(join(projectRoot, ".env"));
  const mergedEnv = { ...inkosEnv, ...globalEnv, ...projectEnv, ...process.env };
  const raw = await readFile(join(projectRoot, "novel.json"), "utf-8");
  const config = JSON.parse(raw);
  const llm = { ...(config.llm ?? {}) };
  const mappings = {
    LLM_PROVIDER: "provider",
    LLM_BASE_URL: "baseUrl",
    LLM_API_KEY: "apiKey",
    LLM_MODEL: "model",
    LLM_API_FORMAT: "apiFormat",
    LLM_TEMPERATURE: "temperature",
    LLM_MAX_TOKENS: "maxTokens",
    LLM_TIMEOUT_MS: "timeoutMs",
    LLM_REQUEST_TIMEOUT_MS: "requestTimeoutMs",
    LLM_RETRIES: "retries",
    LLM_PROGRESS_INTERVAL_MS: "progressIntervalMs"
  };
  for (const [envKey, configKey] of Object.entries(mappings)) {
    const value = envValue(mergedEnv, envKey);
    if (value !== undefined && value !== "") {
      llm[configKey] = ["temperature"].includes(configKey)
        ? Number(value)
        : ["maxTokens", "timeoutMs", "requestTimeoutMs", "retries", "progressIntervalMs"].includes(configKey)
          ? Number.parseInt(value, 10)
          : value;
    }
  }
  llm.provider ??= "openai";
  llm.baseUrl ??= "https://api.openai.com/v1";
  llm.model ??= "gpt-4.1";
  llm.apiFormat ??= "chat";
  llm.temperature ??= 0.7;
  llm.maxTokens ??= 8192;
  llm.stream ??= true;
  if (requireApiKey && !llm.apiKey && !isLocalBaseUrl(llm.baseUrl)) {
    throw new Error("NOVEL_LLM_API_KEY not set. Run 'novel config set-openai --api-key <key> --model <model>' or set ~/.novel/.env.");
  }
  return { root: projectRoot, config: { ...config, llm, env: mergedEnv } };
}

export function resolveAgentLLM(config, agent) {
  const base = { ...config.llm };
  const override = config.modelOverrides?.[agent];
  if (!override) return base;
  if (typeof override === "string") return { ...base, model: override };
  const apiKey = override.apiKeyEnv ? config.env?.[override.apiKeyEnv] ?? process.env[override.apiKeyEnv] : undefined;
  return { ...base, ...override, apiKey: apiKey ?? base.apiKey, model: override.model ?? base.model };
}

export async function writeGlobalOpenAI({ apiKey, model, baseUrl = "https://api.openai.com/v1", apiFormat = "chat" }) {
  await mkdir(GLOBAL_CONFIG_DIR, { recursive: true });
  await writeFile(GLOBAL_ENV_PATH, [
    "# Novel Global LLM Configuration",
    "NOVEL_LLM_PROVIDER=openai",
    `NOVEL_LLM_BASE_URL=${baseUrl}`,
    `NOVEL_LLM_API_KEY=${apiKey}`,
    `NOVEL_LLM_MODEL=${model}`,
    `NOVEL_LLM_API_FORMAT=${apiFormat}`,
    ""
  ].join("\n"), "utf-8");
}

export async function setModelOverride(root, agent, override) {
  const configPath = join(root, "novel.json");
  const raw = await readFile(configPath, "utf-8");
  const config = JSON.parse(raw);
  config.modelOverrides ??= {};
  config.modelOverrides[agent] = override;
  await writeFile(configPath, JSON.stringify(config, null, 2), "utf-8");
  return config.modelOverrides[agent];
}

function isLocalBaseUrl(baseUrl) {
  try {
    const host = new URL(baseUrl).hostname;
    return ["localhost", "127.0.0.1", "0.0.0.0", "::1"].includes(host) || host.endsWith(".local");
  } catch {
    return false;
  }
}
