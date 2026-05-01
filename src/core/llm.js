export async function chat(llm, messages, { maxTokens, temperature, endMarker } = {}) {
  debugMessages(llm, messages);
  return withRetry(async () => {
    if (llm.provider === "anthropic") return chatWithEndMarker(llm, messages, { maxTokens, temperature, endMarker }, anthropicChat);
    if (llm.apiFormat === "responses") return chatWithEndMarker(llm, messages, { maxTokens, temperature, endMarker }, openAIResponses);
    return openAIChat(llm, messages, { maxTokens, temperature, endMarker });
  }, { retries: requestRetries(llm) });
}

const DEFAULT_TIMEOUT_MS = 1200000;
const DEFAULT_RETRIES = 2;
const DEFAULT_PROGRESS_INTERVAL_MS = 10000;

function normalizeBaseUrl(baseUrl) {
  return String(baseUrl || "https://api.openai.com/v1").replace(/\/$/, "");
}

async function openAIChat(llm, messages, { maxTokens, temperature, endMarker } = {}) {
  const parts = [];
  let nextMessages = messages;
  const continuationLimit = continuationLimitFor(llm);
  for (let index = 0; index <= continuationLimit; index += 1) {
    const result = await openAIChatOnce(llm, nextMessages, { maxTokens, temperature });
    parts.push(result.text);
    const joined = parts.join("");
    if (endMarker && joined.includes(endMarker)) {
      return stripEndMarker(joined, endMarker).trim();
    }
    if (!isTokenLimitFinish(result.finishReason)) {
      if (!endMarker) return joined.trim();
      if (index === continuationLimit) {
        console.warn(`[警告] 模型响应没有出现结束标记 ${endMarker}，已返回已生成内容，仍可能不完整。`);
        return stripEndMarker(joined, endMarker).trim();
      }
      console.warn(`[警告] 模型响应没有出现结束标记 ${endMarker}，自动请求续写 ${index + 1}/${continuationLimit}。`);
      nextMessages = [
        ...nextMessages,
        { role: "assistant", content: result.text },
        { role: "user", content: `从上一条回复的中断处继续输出，不要重复已经输出的内容。完成后必须单独输出一行：${endMarker}` }
      ];
      continue;
    }
    if (index === continuationLimit) {
      console.warn(`[警告] 模型输出连续 ${continuationLimit + 1} 次达到上限，已返回已生成内容，仍可能不完整。`);
      return stripEndMarker(joined, endMarker).trim();
    }
    console.warn(`[警告] 模型输出达到上限，自动请求续写 ${index + 1}/${continuationLimit}。`);
    nextMessages = [
      ...nextMessages,
      { role: "assistant", content: result.text },
      { role: "user", content: "从上一条回复的中断处继续输出，不要重复已经输出的内容，不要添加解释性前言。" }
    ];
  }
  return parts.join("").trim();
}

async function chatWithEndMarker(llm, messages, { maxTokens, temperature, endMarker } = {}, send) {
  if (!endMarker) return send(llm, messages, { maxTokens, temperature });
  const parts = [];
  let nextMessages = messages;
  const continuationLimit = continuationLimitFor(llm);
  for (let index = 0; index <= continuationLimit; index += 1) {
    const text = await send(llm, nextMessages, { maxTokens, temperature });
    parts.push(text);
    const joined = parts.join("");
    if (joined.includes(endMarker)) return stripEndMarker(joined, endMarker).trim();
    if (index === continuationLimit) {
      console.warn(`[警告] 模型响应没有出现结束标记 ${endMarker}，已返回已生成内容，仍可能不完整。`);
      return stripEndMarker(joined, endMarker).trim();
    }
    console.warn(`[警告] 模型响应没有出现结束标记 ${endMarker}，自动请求续写 ${index + 1}/${continuationLimit}。`);
    nextMessages = [
      ...nextMessages,
      { role: "assistant", content: text },
      { role: "user", content: `从上一条回复的中断处继续输出，不要重复已经输出的内容。完成后必须单独输出一行：${endMarker}` }
    ];
  }
  return stripEndMarker(parts.join(""), endMarker).trim();
}

async function openAIChatOnce(llm, messages, { maxTokens, temperature } = {}) {
  const tokenLimit = resolveTokenLimit(llm, maxTokens);
  const response = await fetchWithTimeout(llm, `${normalizeBaseUrl(llm.baseUrl)}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${llm.apiKey || "EMPTY"}`
    },
    body: JSON.stringify({
      model: llm.model,
      messages,
      temperature: temperature ?? llm.temperature ?? 0.7,
      ...(tokenLimit === null ? {} : { max_tokens: tokenLimit }),
      stream: false,
      ...(llm.extra ?? {})
    })
  });
  return parseOpenAIResponse(response);
}

async function openAIResponses(llm, messages, { maxTokens, temperature } = {}) {
  const input = messages.map((m) => `${m.role.toUpperCase()}:\n${m.content}`).join("\n\n");
  const tokenLimit = resolveTokenLimit(llm, maxTokens);
  const response = await fetchWithTimeout(llm, `${normalizeBaseUrl(llm.baseUrl)}/responses`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${llm.apiKey || "EMPTY"}`
    },
    body: JSON.stringify({
      model: llm.model,
      input,
      temperature: temperature ?? llm.temperature ?? 0.7,
      ...(tokenLimit === null ? {} : { max_output_tokens: tokenLimit }),
      ...(llm.extra ?? {})
    })
  });
  if (!response.ok) throw await apiError(response);
  const data = await response.json();
  debugResponseMetadata("responses", data);
  const text = data.output_text ?? data.output?.flatMap((o) => o.content ?? []).map((c) => c.text ?? "").join("") ?? "";
  return text.trim();
}

async function anthropicChat(llm, messages, { maxTokens, temperature } = {}) {
  const system = messages.find((m) => m.role === "system")?.content ?? "";
  const userMessages = messages.filter((m) => m.role !== "system");
  const baseUrl = normalizeBaseUrl(llm.baseUrl || "https://api.anthropic.com");
  const tokenLimit = resolveTokenLimit(llm, maxTokens) ?? 8192;
  const response = await fetchWithTimeout(llm, `${baseUrl}/v1/messages`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": llm.apiKey,
      "anthropic-version": "2023-06-01"
    },
    body: JSON.stringify({
      model: llm.model,
      system,
      messages: userMessages,
      temperature: temperature ?? llm.temperature ?? 0.7,
      max_tokens: tokenLimit
    })
  });
  if (!response.ok) throw await apiError(response);
  const data = await response.json();
  debugResponseMetadata("anthropic", data);
  return (data.content ?? []).map((item) => item.text ?? "").join("").trim();
}

async function parseOpenAIResponse(response) {
  if (!response.ok) throw await apiError(response);
  const data = await response.json();
  debugResponseMetadata("chat", data);
  return {
    text: extractMessageText(data.choices?.[0]?.message?.content).trim(),
    finishReason: data.choices?.[0]?.finish_reason
  };
}

async function apiError(response) {
  const text = await response.text().catch(() => "");
  return new Error(`LLM request failed ${response.status}: ${text.slice(0, 1000)}`);
}

async function fetchWithTimeout(llm, url, options) {
  const timeoutSetting = llm.timeoutMs ?? llm.requestTimeoutMs;
  const timeoutMs = positiveNumber(timeoutSetting, DEFAULT_TIMEOUT_MS);
  const timeoutSource = timeoutSetting === undefined ? "default" : "config/env";
  const progressIntervalMs = positiveNumber(llm.progressIntervalMs, DEFAULT_PROGRESS_INTERVAL_MS);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();
  const target = formatRequestTarget(llm, url);
  const method = options.method ?? "GET";
  console.error(`[步骤] 请求模型 ${target}，超时 ${Math.round(timeoutMs / 1000)}s`);
  console.error(`[调试] timeoutMs=${timeoutMs} source=${timeoutSource}`);
  console.error(`[调试] HTTP 请求：${method} ${url}`);
  console.error(`[调试] HTTP body bytes：${Buffer.byteLength(String(options.body ?? ""), "utf-8")}`);
  const progressTimer = progressIntervalMs > 0
    ? setInterval(() => {
        const elapsedSeconds = Math.round((Date.now() - started) / 1000);
        console.error(`[步骤] 模型请求等待中 ${elapsedSeconds}s/${Math.round(timeoutMs / 1000)}s：${target}`);
      }, progressIntervalMs)
    : null;
  progressTimer?.unref?.();
  try {
    const responsePromise = fetch(url, { ...options, signal: controller.signal });
    console.error(`[调试] fetch 已发起，等待 HTTP 响应头：${method} ${url}`);
    const response = await responsePromise;
    const elapsedMs = Date.now() - started;
    console.error(`[调试] HTTP 响应：${response.status} ${response.statusText}，耗时 ${elapsedMs}ms`);
    return response;
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new Error(`LLM request timed out after ${timeoutMs}ms`);
    }
    console.error(`[调试] fetch 失败：${formatFetchError(error)}`);
    throw error;
  } finally {
    clearTimeout(timer);
    if (progressTimer) clearInterval(progressTimer);
  }
}

async function withRetry(fn, { retries = 5, baseDelayMs = 800 } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt === retries) break;
      const delay = baseDelayMs * 2 ** attempt;
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[步骤] 模型请求失败，${delay}ms 后重试 ${attempt + 1}/${retries}：${message}`);
      await sleep(delay);
    }
  }
  const message = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(`LLM request failed after ${retries + 1} attempts: ${message}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function requestRetries(llm) {
  const value = Number(llm.retries ?? llm.maxRetries);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : DEFAULT_RETRIES;
}

function continuationLimitFor(llm) {
  const value = Number(llm.continuationLimit ?? llm.maxContinuations);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 5;
}

function isTokenLimitFinish(reason) {
  return ["length", "max_tokens"].includes(reason);
}

function extractMessageText(content) {
  if (Array.isArray(content)) {
    return content.map((item) => {
      if (typeof item === "string") return item;
      return item?.text ?? item?.content ?? "";
    }).join("");
  }
  return String(content ?? "");
}

function stripEndMarker(text, endMarker) {
  if (!endMarker) return text;
  return String(text).replace(endMarker, "").trim();
}

function resolveTokenLimit(llm, maxTokens) {
  if (maxTokens === null) return null;
  const value = maxTokens ?? llm.maxTokens;
  if (value === undefined || value === null || value === "") return 8192;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 8192;
}

function positiveNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function formatRequestTarget(llm, url) {
  const endpoint = new URL(url);
  return [
    llm.provider ?? "openai",
    llm.model,
    endpoint.origin,
    `format=${llm.apiFormat ?? "chat"}`
  ].filter(Boolean).join(" | ");
}

function formatFetchError(error) {
  const parts = [
    `name=${error?.name ?? ""}`,
    `code=${error?.code ?? error?.cause?.code ?? ""}`,
    `message=${error instanceof Error ? error.message : String(error)}`
  ];
  if (error?.cause) {
    parts.push(`cause=${error.cause instanceof Error ? error.cause.message : String(error.cause)}`);
  }
  return parts.filter((part) => !part.endsWith("=")).join(" ");
}

function debugResponseMetadata(format, data) {
  if (format === "chat") {
    const finishReason = data.choices?.[0]?.finish_reason;
    const usage = data.usage ? JSON.stringify(data.usage) : "";
    console.error(`[调试] 模型响应：finish_reason=${finishReason ?? "unknown"}${usage ? ` usage=${usage}` : ""}`);
    if (["length", "max_tokens"].includes(finishReason)) {
      console.warn("[警告] 模型输出达到 token 上限，内容可能被截断。请调大对应命令的 maxTokens 或降低目标字数/章节数。");
    }
    return;
  }
  if (format === "responses") {
    const status = data.status;
    const incompleteReason = data.incomplete_details?.reason;
    const usage = data.usage ? JSON.stringify(data.usage) : "";
    console.error(`[调试] 模型响应：status=${status ?? "unknown"}${incompleteReason ? ` incomplete=${incompleteReason}` : ""}${usage ? ` usage=${usage}` : ""}`);
    if (incompleteReason) {
      console.warn(`[警告] 模型输出未完整结束：${incompleteReason}`);
    }
    return;
  }
  if (format === "anthropic") {
    const stopReason = data.stop_reason;
    const usage = data.usage ? JSON.stringify(data.usage) : "";
    console.error(`[调试] 模型响应：stop_reason=${stopReason ?? "unknown"}${usage ? ` usage=${usage}` : ""}`);
    if (stopReason === "max_tokens") {
      console.warn("[警告] 模型输出达到 token 上限，内容可能被截断。请调大对应命令的 maxTokens 或降低目标字数/章节数。");
    }
  }
}

function debugMessages(llm, messages) {
  console.error(`[调试] 调用模型：${[llm.provider ?? "openai", llm.model, `format=${llm.apiFormat ?? "chat"}`].filter(Boolean).join(" | ")}`);
  for (const [index, message] of messages.entries()) {
    console.error(`[调试] messages[${index}].role=${message.role}`);
    console.error(`[调试] messages[${index}].content 开始`);
    console.error(String(message.content ?? ""));
    console.error(`[调试] messages[${index}].content 结束`);
  }
}
