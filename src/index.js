#!/usr/bin/env node

import { resolve } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { initProject, loadProjectConfig, setModelOverride, updateProjectEnv, writeGlobalOpenAI } from "./core/config.js";
import { approveChapter, createNovel, editChapter, editStyle, generateOutline, importStyleFromFolder, reviewChapterForApproval, writeNextChapter } from "./core/agent.js";
import { deleteNovel, deleteStyle, loadStyles, paths } from "./core/store.js";
import { ask, confirm, parseFlags } from "./core/utils.js";
import { runDoctor } from "./core/doctor.js";
import { startServer } from "./web/server.js";

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { args, flags } = parseFlags(rest);

  try {
    if (!cmd || ["-h", "--help", "help"].includes(cmd)) return help();
    if (cmd === "init") return cmdInit(args, flags);
    if (cmd === "import") return cmdImport(args, flags);
    if (cmd === "config") return cmdConfig(args, flags);
    if (cmd === "style") return cmdStyle(args, flags);
    if (cmd === "show") return cmdShow(args);
    if (cmd === "delete") return cmdDelete(args, flags);
    if (cmd === "create") return cmdCreate(args, flags);
    if (cmd === "next") return cmdNext(args, flags);
    if (cmd === "approval") return cmdApproval(args);
    if (cmd === "edit") return cmdEdit(args);
    if (cmd === "doctor") return cmdDoctor(flags);
    if (cmd === "studio") return cmdStudio(flags);
    throw new Error(`Unknown command: ${cmd}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

async function cmdInit(args, flags) {
  const dir = resolve(args[0] ?? process.cwd());
  step(`准备初始化工作目录：${dir}`);
  if (!flags.yes) {
    const ok = await confirm(`确认将 ${dir} 作为小说工作目录并初始化`);
    if (!ok) return console.log("Canceled.");
  }
  const env = await collectProjectEnv(flags);
  step("写入项目配置和目录结构");
  await initProject(dir, { yes: Boolean(flags.yes), env });
  console.log(`Initialized novel workspace: ${dir}`);
}

async function cmdImport(args, flags) {
  step("读取项目根目录");
  const { root } = await loadProjectConfig(process.cwd(), { requireApiKey: false });
  const updates = envUpdatesFromFlags(flags);
  for (const item of args) {
    const idx = item.indexOf("=");
    if (idx === -1) throw new Error("Usage: novel import [KEY=VALUE ...] [--provider <provider>] [--base-url <url>] [--api-key <key>] [--model <model>] [--api-format chat|responses]");
    const key = item.slice(0, idx);
    if (!key) throw new Error(`Invalid env assignment: ${item}`);
    updates[key] = item.slice(idx + 1);
  }
  if (Object.keys(updates).length === 0) {
    Object.assign(updates, await collectProjectEnv(flags));
  }
  step("写入项目 .env");
  const envPath = await updateProjectEnv(root, updates);
  console.log(`Project env updated: ${envPath}`);
}

async function cmdConfig(args, flags) {
  if (args[0] === "set-openai") {
    step("写入全局 OpenAI 配置");
    const apiKey = flags["api-key"];
    const model = flags.model ?? "gpt-4.1";
    if (!apiKey) throw new Error("--api-key is required.");
    await writeGlobalOpenAI({
      apiKey,
      model,
      baseUrl: flags["base-url"] ?? "https://api.openai.com/v1",
      apiFormat: flags["api-format"] ?? "chat"
    });
    console.log("Global OpenAI config saved to ~/.novel/.env");
    return;
  }
  if (args[0] === "show") {
    step("读取项目配置");
    const { root, config } = await loadProjectConfig(process.cwd(), { requireApiKey: false });
    const { env: _env, ...publicConfig } = config;
    const masked = { ...publicConfig, llm: { ...config.llm, apiKey: config.llm.apiKey ? `${config.llm.apiKey.slice(0, 6)}...` : "" } };
    console.log(`root: ${root}`);
    console.log(JSON.stringify(masked, null, 2));
    return;
  }
  if (args[0] === "set-model") {
    step("准备写入模型路由配置");
    const agent = args[1];
    const model = args[2];
    if (!agent || !model) throw new Error("Usage: novel config set-model <style|outline|writer|editor|summarizer> <model> [--provider openai|anthropic|custom] [--base-url <url>] [--api-key-env <ENV>] [--no-stream]");
    const known = new Set(["style", "outline", "writer", "editor", "summarizer"]);
    if (!known.has(agent)) throw new Error(`Unknown agent: ${agent}`);
    step("读取项目根目录");
    const { root } = await loadProjectConfig(process.cwd(), { requireApiKey: false });
    const hasRouting = flags.provider || flags["base-url"] || flags["api-key-env"] || flags["no-stream"];
    const override = hasRouting
      ? {
          model,
          ...(flags.provider ? { provider: flags.provider } : {}),
          ...(flags["base-url"] ? { baseUrl: flags["base-url"] } : {}),
          ...(flags["api-key-env"] ? { apiKeyEnv: flags["api-key-env"] } : {}),
          ...(flags["no-stream"] ? { stream: false } : {})
        }
      : model;
    await setModelOverride(root, agent, override);
    console.log(`Model override saved: ${agent} -> ${model}`);
    return;
  }
  console.log("Usage: novel config set-openai --api-key <key> --model <model> [--api-format chat|responses]");
}

async function collectProjectEnv(flags = {}) {
  const defaults = {
    NOVEL_LLM_PROVIDER: flags.provider ?? process.env.NOVEL_LLM_PROVIDER ?? "openai",
    NOVEL_LLM_BASE_URL: flags["base-url"] ?? process.env.NOVEL_LLM_BASE_URL ?? "https://api.openai.com/v1",
    NOVEL_LLM_API_KEY: flags["api-key"] ?? process.env.NOVEL_LLM_API_KEY ?? "",
    NOVEL_LLM_MODEL: flags.model ?? process.env.NOVEL_LLM_MODEL ?? "gpt-4.1",
    NOVEL_LLM_API_FORMAT: flags["api-format"] ?? process.env.NOVEL_LLM_API_FORMAT ?? "chat",
    NOVEL_LLM_TIMEOUT_MS: flags["timeout-ms"] ?? process.env.NOVEL_LLM_TIMEOUT_MS ?? "1200000",
    NOVEL_LLM_RETRIES: flags.retries ?? process.env.NOVEL_LLM_RETRIES ?? "2",
    NOVEL_LLM_PROGRESS_INTERVAL_MS: flags["progress-interval-ms"] ?? process.env.NOVEL_LLM_PROGRESS_INTERVAL_MS ?? "10000"
  };
  if (flags.yes) return defaults;
  return {
    NOVEL_LLM_PROVIDER: await ask("LLM provider", defaults.NOVEL_LLM_PROVIDER),
    NOVEL_LLM_BASE_URL: await ask("LLM base URL", defaults.NOVEL_LLM_BASE_URL),
    NOVEL_LLM_API_KEY: await ask("LLM API key，可留空用于本地服务", defaults.NOVEL_LLM_API_KEY),
    NOVEL_LLM_MODEL: await ask("LLM model", defaults.NOVEL_LLM_MODEL),
    NOVEL_LLM_API_FORMAT: await ask("LLM API format(chat/responses)", defaults.NOVEL_LLM_API_FORMAT),
    NOVEL_LLM_TIMEOUT_MS: await ask("LLM timeout ms", defaults.NOVEL_LLM_TIMEOUT_MS),
    NOVEL_LLM_RETRIES: await ask("LLM retries", defaults.NOVEL_LLM_RETRIES),
    NOVEL_LLM_PROGRESS_INTERVAL_MS: await ask("LLM progress interval ms", defaults.NOVEL_LLM_PROGRESS_INTERVAL_MS)
  };
}

function envUpdatesFromFlags(flags = {}) {
  return {
    ...(flags.provider ? { NOVEL_LLM_PROVIDER: flags.provider } : {}),
    ...(flags["base-url"] ? { NOVEL_LLM_BASE_URL: flags["base-url"] } : {}),
    ...(flags["api-key"] ? { NOVEL_LLM_API_KEY: flags["api-key"] } : {}),
    ...(flags.model ? { NOVEL_LLM_MODEL: flags.model } : {}),
    ...(flags["api-format"] ? { NOVEL_LLM_API_FORMAT: flags["api-format"] } : {}),
    ...(flags["timeout-ms"] ? { NOVEL_LLM_TIMEOUT_MS: flags["timeout-ms"] } : {}),
    ...(flags.retries ? { NOVEL_LLM_RETRIES: flags.retries } : {}),
    ...(flags["progress-interval-ms"] ? { NOVEL_LLM_PROGRESS_INTERVAL_MS: flags["progress-interval-ms"] } : {})
  };
}

async function cmdStyle(args, flags = {}) {
  if (args[0] === "import") {
    const folder = args[1];
    if (!folder) throw new Error("folder is required.");
    const styleDescription = flags.description ?? flags["style-description"] ?? args.slice(3).join(" ");
    step("读取项目配置");
    const { root, config } = await loadProjectConfig();
    step(`分析样本目录并生成风格配置：${resolve(folder)}`);
    if (styleDescription) step("合并用户风格说明描述");
    const style = await importStyleFromFolder(root, config, resolve(folder), args[2] ?? "导入文风", styleDescription, { onProgress: step });
    console.log(`Style saved: ${style.name} (${style.id})`);
    return;
  }
  if (args[0] === "edit") {
    const name = args[1];
    const instruction = args.slice(2).join(" ");
    if (!name || !instruction) throw new Error("Usage: novel style edit <风格名称或ID> <修改说明>");
    step("读取项目配置");
    const { root, config } = await loadProjectConfig();
    step(`按说明修改风格配置：${name}`);
    const style = await editStyle(root, config, name, instruction);
    console.log(`Style updated: ${style.name} (${style.id})`);
    return;
  }
  throw new Error("Usage: novel style import <folder> [name] [风格说明描述]\n       novel style edit <风格名称或ID> <修改说明>");
}

async function cmdShow(args) {
  if (args[0] !== "styles") throw new Error("Usage: novel show styles");
  step("读取项目配置");
  const { root } = await loadProjectConfig(process.cwd(), { requireApiKey: false });
  step("加载风格配置列表");
  const styles = await loadStyles(root);
  if (styles.length === 0) {
    console.log("No styles found.");
    return;
  }
  styles.forEach((style, index) => {
    console.log(`${index + 1}. ${style.name} (${style.id})`);
    if (style.summary) console.log(`   ${String(style.summary).replace(/\s+/g, " ").slice(0, 160)}`);
  });
}

async function cmdDelete(args, flags) {
  step("读取项目配置");
  const { root } = await loadProjectConfig(process.cwd(), { requireApiKey: false });
  if (args[0] === "styles") {
    const name = args.slice(1).join(" ");
    if (!name) throw new Error("Usage: novel delete styles <风格名称>");
    if (!flags.yes && !(await confirm(`确认删除风格 "${name}"`))) return console.log("Canceled.");
    step(`删除风格配置：${name}`);
    const style = await deleteStyle(root, name);
    console.log(`Deleted style: ${style.name} (${style.id})`);
    return;
  }
  const name = args.join(" ");
  if (!name) throw new Error("Usage: novel delete <小说名称>");
  if (!flags.yes && !(await confirm(`确认删除小说 "${name}" 及其全部文件`))) return console.log("Canceled.");
  step(`删除小说目录：${name}`);
  const meta = await deleteNovel(root, name);
  console.log(`Deleted novel: ${meta.name} (${meta.id})`);
}

async function cmdCreate(args, flags) {
  const name = args[0];
  const styleName = flags.style ?? args[1];
  if (!name || !styleName) throw new Error("Usage: novel create <小说名称> <风格名称或ID> [小说描述] [总字数]");
  const description = flags.style ? args[1] ?? "" : args[2] ?? "";
  const totalWords = Number.parseInt((flags.style ? args[2] : args[3]) ?? "30000", 10);
  step("读取项目配置");
  const { root, config } = await loadProjectConfig();
  step("加载并校验风格配置");
  const styles = await loadStyles(root);
  const style = styles.find((s) => s.id === styleName || s.name === styleName);
  if (!style) {
    const available = styles.length ? styles.map((s) => `${s.name} (${s.id})`).join(", ") : "无";
    throw new Error(`Style "${styleName}" not found. Available styles: ${available}`);
  }
  step("调用模型生成小说总大纲");
  const outline = await generateOutline(config, {
    name,
    description,
    totalWords,
    style
  });
  console.log("\n--- 生成大纲 ---\n");
  console.log(outline);
  let finalOutline = outline;
  if (!flags.yes) {
    const ok = await confirm("确认使用该大纲");
    if (!ok) {
      const p = paths(root, name);
      await writeFile(`${p.dir || root}/outline.tmp.md`, outline, "utf-8").catch(() => {});
      finalOutline = await ask("请直接粘贴修改后的大纲，或输入文件路径");
      if (finalOutline.startsWith("/") || finalOutline.startsWith(".")) {
        finalOutline = await readFile(resolve(finalOutline), "utf-8");
      }
    }
  }
  step("保存小说项目和大纲");
  const result = await createNovel(root, config, { name, description, totalWords, styleId: style.id, outlineText: finalOutline });
  console.log(`Novel created: ${result.dir}`);
}

async function cmdNext(args, flags) {
  const name = args[0];
  if (!name) throw new Error("Usage: novel next <小说名称> [本章字数]");
  const wordCount = Number.parseInt(args[1] ?? "2000", 10);
  step("读取项目配置");
  const { root, config } = await loadProjectConfig();
  step("调用模型直接写作下一章草稿");
  const result = await writeNextChapter(root, config, name, wordCount);
  console.log(`Draft chapter ${result.number} written.`);
}

async function cmdApproval(args) {
  const name = args[0];
  const number = Number.parseInt(args[1] ?? "", 10);
  if (!name || !number) throw new Error("Usage: novel approval <小说名称> <章节序号>");
  step("读取项目配置");
  const { root, config } = await loadProjectConfig();
  step(`AI 审查章节草稿：第 ${number} 章`);
  const review = await reviewChapterForApproval(root, config, name, number);
  console.log("\n--- AI 审查结果 ---\n");
  console.log(review);
  if (await confirm("是否根据 AI 审查意见修改草稿", false)) {
    const extra = await ask("补充修改要求（可留空）");
    step(`按审查意见修改章节草稿：第 ${number} 章`);
    await editChapter(root, config, name, number, "2", [
      "请根据以下 AI 审查结果修改当前章节草稿，重点修复不合理之处和连续性风险；未被审查意见涉及的内容尽量保持。",
      "",
      review,
      extra ? `\n用户补充修改要求：\n${extra}` : ""
    ].join("\n"));
    console.log(`Chapter ${number} revised and kept as draft.`);
    return;
  }
  step(`确认章节并生成本章连续性摘要：第 ${number} 章`);
  const result = await approveChapter(root, config, name, number);
  console.log(`Chapter ${number} approved.`);
  console.log(`Summary: ${result.summary}`);
  console.log("Novel context summary updated.");
}

async function cmdEdit(args) {
  const name = args[0];
  const number = Number.parseInt(args[1] ?? "", 10);
  const type = args[2];
  const description = args.slice(3).join(" ");
  if (!name || !number || !["1", "2"].includes(type)) {
    throw new Error("Usage: novel edit <小说名称> <章节序号> <1重写|2部分修改> [修改描述]");
  }
  step("读取项目配置");
  const { root, config } = await loadProjectConfig();
  step(`调用模型修改章节：第 ${number} 章`);
  await editChapter(root, config, name, number, type, description);
  console.log(`Chapter ${number} edited and marked as draft.`);
}

async function cmdStudio(flags) {
  step("读取项目配置");
  const { root, config } = await loadProjectConfig(process.cwd(), { requireApiKey: false });
  const port = Number.parseInt(flags.port ?? "8787", 10);
  step(`启动 Web Studio：端口 ${port}`);
  await startServer({ root, config, port });
}

async function cmdDoctor(flags) {
  const timeoutMs = Number.parseInt(flags.timeout ?? "20000", 10);
  step("运行环境诊断");
  const result = await runDoctor(process.cwd(), {
    test: !flags["no-test"],
    timeoutMs: Number.isFinite(timeoutMs) ? timeoutMs : 20000
  });
  for (const entry of result.results) {
    const icon = entry.status === "ok" ? "OK" : entry.status === "fail" ? "FAIL" : entry.status === "warn" ? "WARN" : "INFO";
    console.log(`[${icon}] ${entry.item}${entry.detail ? ` - ${entry.detail}` : ""}`);
  }
  if (!result.ok) {
    process.exitCode = 1;
  }
}

function step(message) {
  console.error(`[步骤] ${message}`);
}

function help() {
  console.log(`Novel Agent

Usage:
  novel init [目录] [--yes]
  novel import [KEY=VALUE ...] [--provider <provider>] [--base-url <url>] [--api-key <key>] [--model <model>] [--api-format chat|responses]
  novel config set-openai --api-key <key> --model <model> [--api-format chat|responses]
  novel config set-model <agent> <model> [--provider <provider>] [--base-url <url>] [--api-key-env <ENV>]
  novel config show
  novel style import <文件夹> [配置名] [风格说明描述]
  novel style edit <风格名称或ID> <修改说明>
  novel show styles
  novel delete styles <风格名称> [--yes]
  novel delete <小说名称> [--yes]
  novel create <小说名称> <风格名称或ID> [小说描述] [总字数]
  novel next <小说名称> [本章字数=2000] [--yes]
  novel approval <小说名称> <章节序号>
  novel edit <小说名称> <章节序号> <1|2> [修改描述]
  novel doctor [--no-test] [--timeout 20000]
  novel studio [--port 8787]`);
}

main();
