import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, extname } from "node:path";
import { chat } from "./llm.js";
import { resolveAgentLLM } from "./config.js";
import {
  ensureNovelDirs,
  hasDraft,
  loadNovel,
  loadStyles,
  nextChapterNumber,
  paths,
  readChapter,
  readNovelContext,
  readSummaries,
  saveNovel,
  saveStyleMarkdown,
  updateChapterStatus,
  writeChapter,
  writeNovelContext,
  writeSummary
} from "./store.js";
import { nowIso, slugifyName } from "./utils.js";

const system = "你是严谨的中文短篇小说写作 agent。输出只包含用户要求的正文或配置，不要解释过程。";
const STYLE_SAMPLE_SUMMARY_END_MARKER = "<<STYLE_SAMPLE_SUMMARY_END>>";
const STYLE_FILE_END_MARKER = "<<STYLE_FILE_END>>";
const NOVEL_CONTEXT_END_MARKER = "<<NOVEL_CONTEXT_END>>";
const APPROVAL_REVIEW_END_MARKER = "<<APPROVAL_REVIEW_END>>";
const OUTLINE_END_MARKER = "<<NOVEL_OUTLINE_END>>";
const CHAPTER_TEXT_END_MARKER = "<<CHAPTER_TEXT_END>>";

export async function importStyleFromFolder(root, config, folder, name = "导入文风", styleDescription = "", { onProgress } = {}) {
  const progress = progressReporter(onProgress);
  progress(`扫描样本目录：${folder}`);
  const files = await collectTextFiles(folder);
  if (files.length === 0) throw new Error("No .md/.txt/.text files found.");
  progress(`找到 ${files.length} 个小说样本文件`);
  const llm = resolveAgentLLM(config, "style");
  const sampleSummaries = [];
  for (const [index, file] of files.entries()) {
    progress(`总结单篇样本 ${index + 1}/${files.length}：${file.name}`);
    const summary = await chat(llm, [
      { role: "system", content: system },
      { role: "user", content: buildStyleSampleSummaryPrompt({ file, index, styleDescription }) }
    ], { maxTokens: null, temperature: 0.2, endMarker: STYLE_SAMPLE_SUMMARY_END_MARKER });
    sampleSummaries.push({ file, summary: stripFence(summary) });
    progress(`完成单篇样本 ${index + 1}/${files.length}：${file.name}`);
  }
  progress(`汇总 ${sampleSummaries.length} 篇单篇总结，生成统一风格文件`);
  const samples = sampleSummaries
    .map((item, index) => [`【单篇总结${index + 1}：${item.file.name}】`, item.summary].join("\n"))
    .join("\n\n");
  const content = await chat(llm, [
    { role: "system", content: system },
    { role: "user", content: buildStyleImportPrompt({ name, samples, styleDescription }) }
  ], { maxTokens: null, temperature: 0.25, endMarker: STYLE_FILE_END_MARKER });
  progress("保存统一风格文件");
  const style = await saveStyleMarkdown(root, stripFence(content), { name, sourceFolder: folder, sourceFiles: files.map((f) => f.name), styleDescription });
  progress(`风格文件保存完成：${style.name} (${style.id})`);
  return style;
}

export async function editStyle(root, config, styleName, instruction) {
  if (!styleName) throw new Error("style name or id is required.");
  if (!instruction?.trim()) throw new Error("edit instruction is required.");
  const styles = await loadStyles(root);
  const style = styles.find((s) => s.id === styleName || s.name === styleName);
  if (!style) {
    const available = styles.length ? styles.map((s) => `${s.name} (${s.id})`).join(", ") : "无";
    throw new Error(`Style "${styleName}" not found. Available styles: ${available}`);
  }
  const content = await chat(resolveAgentLLM(config, "style"), [
    { role: "system", content: system },
    { role: "user", content: buildStyleEditPrompt({ style, instruction }) }
  ], { maxTokens: null, temperature: 0.25, endMarker: STYLE_FILE_END_MARKER });
  return saveStyleMarkdown(root, stripFence(content), {
    id: style.id,
    name: style.name,
    previousFile: style.file,
    sourceFolder: style.sourceFolder,
    sourceFiles: style.sourceFiles ?? []
  });
}

export async function createNovel(root, config, { name, description = "", totalWords = 30000, styleId, outlineText }) {
  const id = slugifyName(name);
  const styles = await loadStyles(root);
  if (!styleId) throw new Error("styleId is required. Create requires an existing style configuration.");
  const style = styles.find((s) => s.id === styleId || s.name === styleId);
  if (!style) {
    const available = styles.length ? styles.map((s) => `${s.name} (${s.id})`).join(", ") : "无";
    throw new Error(`Style "${styleId}" not found. Available styles: ${available}`);
  }
  const p = await ensureNovelDirs(root, id);
  const outline = outlineText ?? await generateOutline(config, { name, description, totalWords, style });
  await writeFile(p.outline, outline.trim() + "\n", "utf-8");
  const chaptersCount = Math.max(1, Math.ceil(Number(totalWords || 30000) / 2000));
  const meta = {
    id,
    name,
    description,
    totalWords: Number(totalWords || 30000),
    targetChapters: chaptersCount,
    styleId: style?.id ?? null,
    status: "outline_approved",
    createdAt: nowIso(),
    updatedAt: nowIso(),
    chapters: []
  };
  await saveNovel(root, meta);
  return { meta, outline, dir: p.dir };
}

export async function generateOutline(config, { name, description, totalWords, style }) {
  if (!style) throw new Error("style is required when generating an outline.");
  const prompt = [
    `小说名称：${name}`,
    `小说描述：${description || "无"}`,
    `目标总字数：${totalWords}（仅作为篇幅规划参考，不要为了字数压缩或截断大纲）`,
    `风格配置（必须严格遵从）：\n${formatStyleForPrompt(style)}`,
    "请生成短篇小说大纲，包含：一句话核心、类型定位、主要人物、章节列表、每章目标、结局。章节数量按每章约2000字作为参考规划，不要严格卡字数。",
    "硬性要求：",
    "- 大纲必须逐条落实风格配置中的题材定位、题材禁忌、结构规则、语言铁律、人物关系、叙事指导和审稿清单。",
    "- 不得生成与风格配置冲突的题材、人物行为、节奏、爽点、叙述腔调或章节功能。",
    "- 如果小说描述与风格配置冲突，以风格配置为准，并在大纲中规避冲突点。",
    "- 章节设计必须体现 pacingRule、chapterTypes、satisfactionTypes；若配置中有 numericalSystem/powerScaling/eraResearch 等规则，也必须纳入规划。",
    "要求：中文输出，清晰可编辑，不要写正文。",
    `大纲完整结束后，最后单独输出一行：${OUTLINE_END_MARKER}`
  ].join("\n\n");
  return chat(resolveAgentLLM(config, "outline"), [
    { role: "system", content: system },
    { role: "user", content: prompt }
  ], { maxTokens: null, temperature: 0.5, endMarker: OUTLINE_END_MARKER });
}

export async function writeNextChapter(root, config, name, wordCount = 2000) {
  const meta = await loadNovel(root, name);
  if (hasDraft(meta)) throw new Error("There is a draft chapter. Run approval or edit it before creating the next chapter.");
  const number = nextChapterNumber(meta);
  const p = paths(root, meta.id);
  const outline = await readFile(p.outline, "utf-8");
  const summaries = await readSummaries(root, meta.id);
  const contextSummary = await readNovelContext(root, meta.id);
  const styles = await loadStyles(root);
  const style = styles.find((s) => s.id === meta.styleId) ?? null;
  const previousContext = contextSummary || summaries.map((s) => `第${s.number}章：${s.text}`).join("\n");
  const prompt = [
    `小说：${meta.name}`,
    `描述：${meta.description || "无"}`,
    `总大纲：\n${outline}`,
    style ? `文风配置：\n${JSON.stringify(style, null, 2)}` : "文风配置：无",
    previousContext ? `前文连续性上下文摘要（时间、数字、姓名、地点、物品、能力、伤势、承诺、伏笔等精确细节必须优先遵守）：\n${previousContext}` : "前文连续性上下文摘要：无，这是第一章。",
    `请根据总大纲和前文摘要，直接写第 ${number} 章正文，${wordCount} 字仅作参考篇幅；以情节完整、节奏自然为准，不要为了卡字数提前收束或硬性扩写。`,
    "要求：承接前文，从总大纲中判断本章应推进的阶段；不重复摘要，不输出正文以外的解释；章节开头使用“# 第N章 标题”；本章关键场景必须完整写完。",
    `正文完整结束后，最后单独输出一行：${CHAPTER_TEXT_END_MARKER}`
  ].join("\n\n");
  const text = await chat(resolveAgentLLM(config, "writer"), [
    { role: "system", content: system },
    { role: "user", content: prompt }
  ], { maxTokens: null, temperature: 0.75, endMarker: CHAPTER_TEXT_END_MARKER });
  await writeChapter(root, meta.id, number, text);
  meta.chapters.push({ number, status: "draft", words: countCjk(text), createdAt: nowIso(), updatedAt: nowIso() });
  await saveNovel(root, meta);
  return { number, text, meta };
}

export async function approveChapter(root, config, name, number) {
  const meta = await updateChapterStatus(root, name, number, "approved");
  const text = await readChapter(root, meta.id, number);
  const summary = await chat(resolveAgentLLM(config, "summarizer"), [
    { role: "system", content: system },
    { role: "user", content: buildChapterSummaryPrompt(text) }
  ], { maxTokens: 1600, temperature: 0.15 });
  await writeSummary(root, meta.id, number, summary);
  const summaries = await readSummaries(root, meta.id);
  const contextSummary = await chat(resolveAgentLLM(config, "summarizer"), [
    { role: "system", content: system },
    { role: "user", content: buildNovelContextPrompt({ meta, summaries }) }
  ], { maxTokens: null, temperature: 0.15, endMarker: NOVEL_CONTEXT_END_MARKER });
  await writeNovelContext(root, meta.id, contextSummary);
  return { meta: await loadNovel(root, meta.id), summary, contextSummary };
}

export async function reviewChapterForApproval(root, config, name, number) {
  const meta = await loadNovel(root, name);
  const text = await readChapter(root, meta.id, number);
  const p = paths(root, meta.id);
  const outline = await readFile(p.outline, "utf-8").catch(() => "");
  const contextSummary = await readNovelContext(root, meta.id);
  const styles = await loadStyles(root);
  const style = styles.find((s) => s.id === meta.styleId) ?? null;
  return chat(resolveAgentLLM(config, "editor"), [
    { role: "system", content: system },
    { role: "user", content: buildApprovalReviewPrompt({ meta, number, text, outline, contextSummary, style }) }
  ], { maxTokens: null, temperature: 0.2, endMarker: APPROVAL_REVIEW_END_MARKER });
}

export async function editChapter(root, config, name, number, type, description = "") {
  if (String(type) === "2" && !description) throw new Error("Partial edit requires a modification description.");
  const meta = await loadNovel(root, name);
  const oldText = await readChapter(root, meta.id, number);
  const summaries = await readSummaries(root, meta.id);
  const prompt = [
    `原章节：\n${oldText}`,
    `前文核心上下文：\n${summaries.filter((s) => s.number < number).map((s) => `第${s.number}章：${s.text}`).join("\n") || "无"}`,
    String(type) === "1"
      ? "请完整重写这一章，保留它在全书结构中的功能，但可以重构情节和表达。"
      : `请只按以下要求局部修改这一章，未涉及部分尽量保持：${description}`,
    "输出修改后的完整章节正文。"
  ].join("\n\n");
  const text = await chat(resolveAgentLLM(config, "editor"), [
    { role: "system", content: system },
    { role: "user", content: prompt }
  ], { maxTokens: Math.max(3000, oldText.length * 2), temperature: 0.65 });
  await writeChapter(root, meta.id, number, text);
  const chapter = meta.chapters.find((c) => c.number === number);
  if (!chapter) throw new Error(`Chapter ${number} not found.`);
  chapter.status = "draft";
  chapter.words = countCjk(text);
  chapter.updatedAt = nowIso();
  await saveNovel(root, meta);
  return { meta, text };
}

async function collectTextFiles(folder) {
  const entries = await readdir(folder, { withFileTypes: true });
  const result = [];
  for (const entry of entries) {
    const full = join(folder, entry.name);
    if (entry.isDirectory()) {
      result.push(...await collectTextFiles(full));
    } else if ([".md", ".txt", ".text"].includes(extname(entry.name).toLowerCase())) {
      result.push({ name: full, text: await readFile(full, "utf-8") });
    }
  }
  return result;
}

function stripFence(text) {
  return text.replace(/^```(?:json|markdown|md)?/i, "").replace(/```$/i, "").trim();
}

function countCjk(text) {
  return (text.match(/[\u4e00-\u9fff]/g) || []).length || text.trim().split(/\s+/).filter(Boolean).length;
}

function formatStyleForPrompt(style) {
  if (style?.format === "markdown" && style.content) {
    const { content, file, format, ...frontmatter } = style;
    return [
      "---",
      ...Object.entries(frontmatter)
        .filter(([, value]) => value !== undefined && value !== "")
        .map(([key, value]) => `${key}: ${Array.isArray(value) ? JSON.stringify(value) : typeof value === "string" ? JSON.stringify(value) : String(value)}`),
      "---",
      "",
      content
    ].join("\n");
  }
  return JSON.stringify(style, null, 2);
}

function formatNovelSample(file, index) {
  const text = normalizeSampleText(file.text);
  return [
    `【样本${index + 1}：${file.name}】`,
    `全文字符数：${text.length}`,
    "【开篇片段】",
    text.slice(0, 5000),
    "【中段片段】",
    sliceAround(text, 0.5, 5000),
    "【结尾片段】",
    text.slice(Math.max(0, text.length - 5000))
  ].join("\n");
}

function normalizeSampleText(text) {
  return String(text).replace(/\r\n/g, "\n").replace(/\n{4,}/g, "\n\n\n").trim();
}

function sliceAround(text, ratio, size) {
  if (text.length <= size) return text;
  const center = Math.floor(text.length * ratio);
  const start = Math.max(0, center - Math.floor(size / 2));
  return text.slice(start, start + size);
}

function buildChapterSummaryPrompt(text) {
  return [
    "请把下面章节整理成“后续写作连续性摘要”。",
    "目标：让后续章节严格承接本章，避免时间、数字、姓名、地点、物品、能力、伤势、承诺、伏笔等细节矛盾错乱。",
    "",
    "必须保留：",
    "- 人物：所有本章重要人物的准确姓名/称呼/身份变化/关系变化。",
    "- 时间：日期、时辰、倒计时、间隔、先后顺序、约定期限。",
    "- 地点：场景名称、方位、距离、进出关系、下一步所在位置。",
    "- 数字：金额、数量、等级、境界、属性、资源、伤害、消耗、排名、章节内明确比较。",
    "- 物品与资源：获得、失去、消耗、藏匿、损坏、归属变化。",
    "- 能力与限制：新能力、旧能力变化、冷却、代价、触发条件、不可用条件。",
    "- 状态：伤势、体力、情绪、身份暴露程度、敌我认知差。",
    "- 事件：本章已发生的关键行动、结果、收益、损失、因果。",
    "- 承诺与任务：约定、赌约、命令、计划、未完成目标。",
    "- 伏笔与悬念：已埋下但未回收的信息、疑点、威胁、待揭示真相。",
    "",
    "输出格式：",
    "## 本章结论",
    "- 3-6 条，写本章最重要的剧情结果。",
    "",
    "## 连续性细节",
    "- 用短条目列出必须精确继承的时间、数字、姓名、地点、物品、能力、伤势、承诺、伏笔。",
    "",
    "## 下一章承接点",
    "- 写下一章必须接住的场景、人物状态、未解决冲突和不可忘记的限制。",
    "",
    "要求：",
    "- 不要为了短而丢失精确细节；宁可稍长，也要避免后续矛盾。",
    "- 没有明确出现的数字、时间、名字不要编造。",
    "- 如果原文有含糊表达，摘要中标明“未明确”。",
    "- 只输出摘要，不要解释过程。",
    "",
    text
  ].join("\n");
}

function buildNovelContextPrompt({ meta, summaries }) {
  return [
    "请把下面所有已审核章节的单章连续性摘要，整合成“生成下一章时使用的全书连续性上下文摘要”。",
    "目标：这份摘要会直接传给下一章写作模型，必须保留当前剧情状态和所有会影响后续一致性的精确细节，避免人物、时间、数字、地点、能力、资源、伏笔前后矛盾。",
    "",
    `小说：${meta.name}`,
    `描述：${meta.description || "无"}`,
    "",
    "输出格式：",
    "## 当前剧情位置",
    "- 概括故事推进到哪里、最近一章结束时人物在哪里、下一章应从什么状态承接。",
    "",
    "## 人物与关系状态",
    "- 保留准确姓名/称呼/身份/阵营/关系变化/互相认知差。",
    "",
    "## 时间与地点连续性",
    "- 保留日期、时辰、倒计时、约定期限、先后顺序、地点、方位、距离、当前位置。",
    "",
    "## 数字、资源与物品账本",
    "- 保留金额、数量、等级、境界、属性、资源、消耗、收益、排名、物品归属变化。",
    "",
    "## 能力、限制与状态",
    "- 保留能力变化、冷却、代价、触发条件、不可用条件、伤势、体力、身份暴露程度。",
    "",
    "## 未解决冲突、承诺与伏笔",
    "- 保留未完成目标、计划、约定、赌约、命令、威胁、悬念、待回收信息。",
    "",
    "## 下一章硬性承接点",
    "- 列出下一章开写时必须接住的场景、人物状态、冲突方向、不能忘记的限制。",
    "",
    "要求：",
    "- 只基于下面单章摘要整合，不要凭空补剧情。",
    "- 不要机械罗列每章摘要，要合并同类信息，保留最新状态；旧状态若已被后文改变，以后文为准。",
    "- 时间、数字、姓名、地点、物品、能力等精确信息不能丢。",
    "- 如果不同章节摘要之间有冲突，标明“存在冲突”并列出冲突项，不要自行圆。",
    "- 内容可以比单章摘要更长，但必须服务于下一章写作。",
    `- 全书连续性上下文摘要完整结束后，最后单独输出一行：${NOVEL_CONTEXT_END_MARKER}`,
    "",
    summaries.map((s) => `# 第${s.number}章摘要\n${s.text}`).join("\n\n")
  ].join("\n");
}

function buildApprovalReviewPrompt({ meta, number, text, outline, contextSummary, style }) {
  return [
    `请对小说《${meta.name}》第 ${number} 章草稿进行 AI 审查，判断它是否适合转为正稿。`,
    "审查目标：找出会影响后续写作质量、连续性和风格一致性的具体问题，并给出可执行修改意见。",
    "",
    `小说描述：${meta.description || "无"}`,
    outline ? `总大纲：\n${outline}` : "总大纲：无",
    style ? `风格配置（必须据此审查）：\n${formatStyleForPrompt(style)}` : "风格配置：无",
    contextSummary ? `前文连续性上下文摘要（用于检查承接矛盾）：\n${contextSummary}` : "前文连续性上下文摘要：无或这是第一章。",
    "",
    "请重点审查：",
    "- 连续性：时间、数字、姓名、地点、物品、能力、伤势、承诺、伏笔是否与前文或本章内部矛盾。",
    "- 大纲承接：本章是否完成了总大纲中对应阶段应推进的内容，是否提前或遗漏关键事件。",
    "- 风格一致：题材、类型、语言、节奏、人物行为、爽点/恐惧点/情绪回报是否符合风格配置。",
    "- 情节合理：人物动机、行动因果、信息获得、反派反应、冲突解决是否牵强。",
    "- 章节完整：本章关键场景是否写完，是否仓促收束、拖沓、重复或缺少明确变化。",
    "- 后续风险：哪些模糊细节若不修，会导致下一章难以承接。",
    "",
    "输出格式：",
    "## 审查结论",
    "- 写“建议修改”或“可以入正稿”，并给出一句理由。",
    "",
    "## 不合理或有风险的地方",
    "- 按严重程度列出具体问题；每条说明问题位置/表现、为什么会影响后续、建议怎么改。",
    "- 如果没有明显问题，写“未发现必须修改的问题”。",
    "",
    "## 修改建议",
    "- 给出可直接交给改稿模型执行的修改要求。",
    "- 如果建议入正稿，也列出可选的小修建议。",
    "",
    "要求：",
    "- 不要重写正文，只审查和给修改意见。",
    "- 意见必须具体，不要写空泛评价。",
    "- 没有依据的问题不要编造。",
    `- 审查结果完整结束后，最后单独输出一行：${APPROVAL_REVIEW_END_MARKER}`,
    "",
    `待审查章节正文：\n${text}`
  ].join("\n\n");
}

function progressReporter(onProgress) {
  if (typeof onProgress === "function") return onProgress;
  return (message) => console.error(`[步骤] ${message}`);
}

function buildStyleSampleSummaryPrompt({ file, index, styleDescription = "" }) {
  const description = styleDescription.trim();
  return [
    `请只分析下面这一篇小说样本（样本${index + 1}），输出“单篇风格摘要”。`,
    "这个摘要会与其他样本摘要一起用于生成最终统一风格文件，因此要提炼可复用的创作约束，不要写读后感，不要写最终风格配置，不要输出 frontmatter。",
    description
      ? `用户风格说明描述如下。你可以用它判断哪些特征值得强化，但本轮仍以这一篇样本自身为主：\n${description}`
      : "用户没有额外风格说明。本轮仅依据这一篇样本自身归纳。",
    "",
    "请按以下标题输出，内容要具体：",
    "## 样本定位",
    "- 题材、类型、世界观/时代感、叙述视角、核心阅读体验",
    "",
    "## 可复用的内容特征",
    "- 主角、配角、对手、关系张力、场景、资源/线索/道具、情绪回报",
    "",
    "## 可复用的叙事结构",
    "- 开篇方式、章节功能、冲突推进、信息释放、反转/高潮/收束方式",
    "",
    "## 可复用的写作手法",
    "- 视角、镜头、铺垫、误导、伏笔、留白、细节选择、节奏控制",
    "",
    "## 语言与表达特征",
    "- 句式、段落、对白、动作、心理、意象、修辞、高频表达与疲劳词",
    "",
    "## 设定与规则",
    "- 是否有数值/等级/能力体系；若有，写清连续性、限制、代价、结算方式；若无，写清不能强行加入什么",
    "",
    "## 禁忌与风险",
    "- 如果后续创作要贴近此样本，最不能写偏的地方",
    "",
    "要求：",
    "- 只输出这篇样本的单篇风格摘要。",
    "- 不要复述长段原文，不要逐章概括剧情。",
    "- 每条尽量写成后续可执行的创作判断。",
    `- 摘要完整结束后，最后单独输出一行：${STYLE_SAMPLE_SUMMARY_END_MARKER}`,
    "",
    formatNovelSample(file, index)
  ].join("\n");
}

function buildStyleImportPrompt({ name, samples, styleDescription = "" }) {
  const description = styleDescription.trim();
  return [
    "下面是导入目录中每篇小说分别独立总结后的“单篇风格摘要”。请综合全部摘要，提炼“这一类小说”的统一小说风格文件，而不是逐篇点评。",
    "这份文件会直接提供给后续写作模型严格遵守，因此必须像规则手册一样清晰、硬性、可执行；不要写成样本分析报告、读后感或宽泛风格描述。",
    "最终规则必须同时结合：全部单篇摘要中的题材、文风、叙事结构、章节功能、语言习惯、冲突设计、情绪回报，以及用户提供的风格说明描述。",
    description ? `用户提供的风格说明描述：\n${description}` : "用户提供的风格说明描述：无。请仅依据样本小说归纳。",
    "若单篇摘要之间存在差异，优先提炼共同规则；若用户风格说明描述指定了方向，以说明描述为目标方向，同时保留样本中可复用的文风、题材惯性和写作手法；不要机械照抄说明。",
    "重点梳理并沉淀为规则：题材类型、世界观边界、核心卖点、读者回报、章节功能、节奏规则、人物关系、冲突结构、叙述视角、句式和对白习惯、意象和氛围、写作手法、题材禁忌、语言禁忌、数值/体系规则、疲劳词、后续创作审稿标准。",
    "",
    "输出必须严格采用下面这种 Markdown 配置文件格式。正文每个二级标题下面必须填入从单篇摘要和用户风格说明中提炼出的具体规则，不得留空。",
    "---",
    `name: ${name}`,
    `id: ${slugifyName(name)}`,
    'chapterTypes: ["类型章1", "类型章2", "类型章3", "类型章4"]',
    'fatigueWords: ["高频但应避免滥用的词或短语"]',
    "numericalSystem: false",
    "powerScaling: false",
    "eraResearch: false",
    'pacingRule: "一句话概括此类小说的节奏硬规则"',
    'satisfactionTypes: ["读者回报1", "读者回报2"]',
    "auditDimensions: []",
    "---",
    "",
    "## 风格总纲",
    "",
    "## 题材与类型边界",
    "",
    "## 内容要素",
    "",
    "## 叙事结构",
    "",
    "## 写作手法",
    "",
    "## 语言铁律",
    "",
    "## 数值与设定规则",
    "",
    "## 禁忌清单",
    "",
    "## 审稿标准",
    "",
    "要求：",
    "- 只输出 Markdown 配置文件本身，不要解释生成过程。",
    "- 正文应使用上面给出的二级标题；如果样本题材确实需要，可以增加少量同级标题，但必须服务于后续创作约束。",
    "- 风格总纲写 5-8 条具体规则，说明题材气质、阅读体验、叙述视角、情绪基调和核心卖点。",
    "- 题材与类型边界必须同时说明：必须采用什么题材/类型/世界观/人物处境/冲突母题，以及不允许滑向什么题材、时代感、类型腔调和设定体系。",
    "- 内容要素必须分别约束：主角、配角、对手、关系张力、场景选择、道具/资源/线索、情绪回报。",
    "- 叙事结构必须约束：开篇方式、章节功能、冲突推进、信息释放、反转、高潮、收束方式，以及 pacingRule 如何落地。",
    "- 写作手法必须约束：视角、镜头、铺垫、误导、伏笔、对比、留白、细节选择，以及高频/克制使用的手法。",
    "- 语言铁律必须约束：句式长度、段落节奏、对白密度、动作描写、心理描写、意象域、修辞方式、疲劳词替代写法和禁用表达。",
    "- 数值与设定规则必须约束：是否允许数值/等级/能力体系；若允许，写清连续性、限制、代价、收益、消耗、结算；若不允许，写清不得强行加入哪些表达。",
    "- 禁忌清单必须覆盖题材跑偏、人物跑偏、节奏跑偏、语言跑偏、设定跑偏、核心回报跑偏。",
    "- 审稿标准必须列出后续模型可判断的自查项。",
    "- frontmatter 必须可解析；数组用 JSON 数组写法，布尔值用 true/false。",
    "- name 必须使用用户给定名称；id 使用小写、数字、连字符或中文均可，但不要包含路径分隔符。",
    "- frontmatter 只保留示例里的字段，不要加入 updatedAt、sourceFiles、styleDescription、summary 或其他元信息。",
    "- 配置正文不要逐篇点评样本，也不要写生成过程；只写后续模型必须遵守的创作规则。",
    "- 必须同时覆盖“要写成什么样”和“不要写成什么样”，内容越具体越好。",
    "- 严禁输出占位句、模板说明句或“写清/说明/规定……”这类任务指令；最终文件中的每条都必须是已经写好的具体创作规则。",
    "- 不要复述样本文本，不要引用长段原文。",
    "- 规则必须可执行，避免空泛描述，例如“文笔细腻”“节奏紧凑”必须落到具体写法。",
    "- 若样本属于无数值体系题材，numericalSystem/powerScaling 保持 false；若存在修炼、等级、战力、系统面板等，再设为 true 并补充规则。",
    "- 每条正文规则尽量短句、直接、可检查；整体要像可执行风格规约，而不是长篇说明。",
    `- 风格文件完整结束后，最后单独输出一行：${STYLE_FILE_END_MARKER}`,
    "",
    samples
  ].join("\n");
}

function buildStyleEditPrompt({ style, instruction }) {
  return [
    "下面是一份小说风格配置，以及用户要求的修改说明。请在保留原配置可执行性的基础上，输出修改后的完整 Markdown 配置文件。",
    "",
    "修改说明：",
    instruction.trim(),
    "",
    "当前风格配置：",
    formatStyleForPrompt(style),
    "",
    "要求：",
    "- 只输出修改后的完整 Markdown 配置文件，不要解释过程。",
    "- 必须保留原 name 和 id，不要改名，不要另起新风格。",
    "- frontmatter 必须可解析；数组用 JSON 数组写法，布尔值用 true/false。",
    "- 根据修改说明调整风格总纲、题材与类型边界、内容要素、叙事结构、写作手法、语言铁律、数值与设定规则、禁忌清单和审稿标准等相关内容。",
    "- 没被修改说明影响的规则要尽量保留。",
    "- 必须同时覆盖“要写成什么样”和“不要写成什么样”，并让后续模型能直接据此创作或删改正文。",
    "- 规则必须具体可执行，避免空泛描述。",
    "- 不要复述用户说明，不要添加解释性前言或结语。",
    `- 风格文件完整结束后，最后单独输出一行：${STYLE_FILE_END_MARKER}`
  ].join("\n");
}
