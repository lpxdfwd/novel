import { mkdir, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileExists } from "./config.js";
import { nowIso, slugifyName } from "./utils.js";

export function paths(root, name) {
  const id = slugifyName(name);
  const dir = join(root, "novels", id);
  return {
    id,
    dir,
    meta: join(dir, "novel.json"),
    outline: join(dir, "outline.md"),
    chapterOutlines: join(dir, "outlines"),
    chapters: join(dir, "chapters"),
    summaries: join(dir, "summaries"),
    context: join(dir, "context.md")
  };
}

export async function ensureNovelDirs(root, name) {
  const p = paths(root, name);
  await mkdir(p.dir, { recursive: true });
  await mkdir(p.chapters, { recursive: true });
  await mkdir(p.chapterOutlines, { recursive: true });
  await mkdir(p.summaries, { recursive: true });
  return p;
}

export async function listNovels(root) {
  const dir = join(root, "novels");
  if (!(await fileExists(dir))) return [];
  const entries = await readdir(dir, { withFileTypes: true });
  const result = [];
  for (const entry of entries.filter((e) => e.isDirectory())) {
    const metaPath = join(dir, entry.name, "novel.json");
    if (await fileExists(metaPath)) {
      result.push(JSON.parse(await readFile(metaPath, "utf-8")));
    }
  }
  return result.sort((a, b) => a.name.localeCompare(b.name));
}

export async function loadNovel(root, name) {
  const p = paths(root, name);
  if (!(await fileExists(p.meta))) throw new Error(`Novel "${name}" not found.`);
  return JSON.parse(await readFile(p.meta, "utf-8"));
}

export async function saveNovel(root, meta) {
  const p = await ensureNovelDirs(root, meta.id ?? meta.name);
  await writeFile(p.meta, JSON.stringify({ ...meta, updatedAt: nowIso() }, null, 2), "utf-8");
  return p;
}

export function chapterPath(root, name, number) {
  return join(paths(root, name).chapters, `${String(number).padStart(3, "0")}.md`);
}

export function summaryPath(root, name, number) {
  return join(paths(root, name).summaries, `${String(number).padStart(3, "0")}.md`);
}

export async function readChapter(root, name, number) {
  return readFile(chapterPath(root, name, number), "utf-8");
}

export async function writeChapter(root, name, number, text) {
  await mkdir(paths(root, name).chapters, { recursive: true });
  await writeFile(chapterPath(root, name, number), text.trim() + "\n", "utf-8");
}

export async function writeSummary(root, name, number, text) {
  const p = paths(root, name);
  await mkdir(p.summaries, { recursive: true });
  await writeFile(summaryPath(root, name, number), text.trim() + "\n", "utf-8");
  const summaries = await readSummaries(root, name);
  await writeFile(p.context, summaries.map((s) => `第${s.number}章：${s.text}`).join("\n"), "utf-8");
}

export async function readNovelContext(root, name) {
  const p = paths(root, name);
  if (!(await fileExists(p.context))) return "";
  return (await readFile(p.context, "utf-8")).trim();
}

export async function writeNovelContext(root, name, text) {
  const p = paths(root, name);
  await mkdir(p.dir, { recursive: true });
  await writeFile(p.context, text.trim() + "\n", "utf-8");
}

export async function readSummaries(root, name) {
  const p = paths(root, name);
  if (!(await fileExists(p.summaries))) return [];
  const files = (await readdir(p.summaries)).filter((f) => f.endsWith(".md")).sort();
  const result = [];
  for (const file of files) {
    const n = Number.parseInt(file, 10);
    result.push({ number: n, text: (await readFile(join(p.summaries, file), "utf-8")).trim() });
  }
  return result;
}

export async function loadStyles(root) {
  const dir = join(root, "styles");
  if (!(await fileExists(dir))) return [];
  const files = (await readdir(dir)).filter((f) => [".json", ".md"].includes(extname(f).toLowerCase())).sort();
  const styles = [];
  for (const file of files) {
    const full = join(dir, file);
    if (file.endsWith(".json")) {
      styles.push({ ...JSON.parse(await readFile(full, "utf-8")), format: "json", file });
    } else {
      styles.push(parseStyleMarkdown(await readFile(full, "utf-8"), file));
    }
  }
  return styles;
}

export async function saveStyle(root, style) {
  const dir = join(root, "styles");
  await mkdir(dir, { recursive: true });
  const id = style.id ?? slugifyName(style.name);
  const next = { ...style, id, updatedAt: nowIso() };
  await writeFile(join(dir, `${id}.json`), JSON.stringify(next, null, 2), "utf-8");
  return next;
}

export async function saveStyleMarkdown(root, markdown, { id: forcedId, name: forcedName, previousFile, sourceFolder, sourceFiles = [], styleDescription } = {}) {
  const dir = join(root, "styles");
  await mkdir(dir, { recursive: true });
  const normalized = ensureStyleFrontmatter(markdown, { name: forcedName });
  const parsed = parseStyleMarkdown(normalized, "");
  const id = forcedId ?? parsed.id ?? slugifyName(parsed.name ?? forcedName ?? "导入文风");
  const name = forcedName ?? parsed.name ?? "导入文风";
  const filename = `${id}.md`;
  const saved = injectFrontmatterFields(normalized, {
    id,
    name
  });
  await writeFile(join(dir, filename), saved.trim() + "\n", "utf-8");
  if (previousFile && previousFile !== filename) {
    await unlink(join(dir, previousFile)).catch(() => {});
  }
  return {
    ...parseStyleMarkdown(saved, filename),
    sourceFolder,
    sourceFiles,
    ...(styleDescription !== undefined ? { styleDescription: String(styleDescription).trim() } : {})
  };
}

export async function deleteStyle(root, name) {
  const styles = await loadStyles(root);
  const style = styles.find((s) => s.id === name || s.name === name);
  if (!style) throw new Error(`Style "${name}" not found.`);
  const file = style.file ?? `${style.id}.json`;
  await unlink(join(root, "styles", file));
  return style;
}

export async function deleteNovel(root, name) {
  const meta = await loadNovel(root, name);
  await rm(paths(root, meta.id).dir, { recursive: true, force: true });
  return meta;
}

export async function writeChapterOutline(root, name, number, text) {
  const p = paths(root, name);
  await mkdir(p.chapterOutlines, { recursive: true });
  await writeFile(join(p.chapterOutlines, `${String(number).padStart(3, "0")}.md`), text.trim() + "\n", "utf-8");
}

export async function updateChapterStatus(root, name, number, status) {
  const meta = await loadNovel(root, name);
  const chapter = meta.chapters.find((c) => c.number === number);
  if (!chapter) throw new Error(`Chapter ${number} not found.`);
  chapter.status = status;
  chapter.updatedAt = nowIso();
  await saveNovel(root, meta);
  return meta;
}

export function hasDraft(meta) {
  return meta.chapters.some((c) => c.status === "draft");
}

export function nextChapterNumber(meta) {
  return meta.chapters.length + 1;
}

function parseStyleMarkdown(markdown, file) {
  const match = markdown.match(/^---\s*\n([\s\S]*?)\n---\s*\n?/);
  const frontmatter = match ? parseFrontmatter(match[1]) : {};
  const body = match ? markdown.slice(match[0].length) : markdown;
  const summary = frontmatter.summary ?? firstSummary(body);
  return {
    ...frontmatter,
    name: frontmatter.name ?? file.replace(/\.md$/i, ""),
    id: frontmatter.id ?? slugifyName(frontmatter.name ?? file.replace(/\.md$/i, "")),
    summary,
    content: body.trim(),
    format: "markdown",
    file
  };
}

function parseFrontmatter(text) {
  const result = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!match) continue;
    result[match[1]] = parseFrontmatterValue(match[2]);
  }
  return result;
}

function parseFrontmatterValue(value) {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if ((trimmed.startsWith("[") && trimmed.endsWith("]")) || (trimmed.startsWith("{") && trimmed.endsWith("}"))) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed;
    }
  }
  return trimmed.replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");
}

function firstSummary(body) {
  const line = body
    .split(/\r?\n/)
    .map((item) => item.trim())
    .find((item) => item && !item.startsWith("#") && !item.startsWith("-"));
  return line ? line.slice(0, 240) : "";
}

function ensureStyleFrontmatter(markdown, { name } = {}) {
  const trimmed = stripFence(markdown).trim();
  if (trimmed.startsWith("---\n")) return trimmed;
  const styleName = name || "导入文风";
  return [
    "---",
    `name: ${styleName}`,
    `id: ${slugifyName(styleName)}`,
    'chapterTypes: ["推进章", "冲突章", "反转章", "收束章"]',
    "fatigueWords: []",
    "numericalSystem: false",
    "powerScaling: false",
    "eraResearch: false",
    'pacingRule: "每章必须推进一项核心变化：信息、关系、危险、收益、伏笔或情绪转折"',
    "satisfactionTypes: []",
    "auditDimensions: []",
    "---",
    "",
    trimmed
  ].join("\n");
}

function injectFrontmatterFields(markdown, fields) {
  const match = markdown.match(/^---\s*\n([\s\S]*?)\n---\s*\n?/);
  if (!match) return markdown;
  const frontmatter = parseFrontmatter(match[1]);
  const next = { ...frontmatter, ...fields };
  const keys = [
    "name",
    "id",
    "chapterTypes",
    "fatigueWords",
    "numericalSystem",
    "powerScaling",
    "eraResearch",
    "pacingRule",
    "satisfactionTypes",
    "auditDimensions"
  ];
  const lines = [];
  for (const key of keys) {
    if (next[key] !== undefined) lines.push(`${key}: ${formatFrontmatterValue(next[key], key)}`);
  }
  return `---\n${lines.join("\n")}\n---\n\n${markdown.slice(match[0].length).trim()}`;
}

function formatFrontmatterValue(value, key) {
  if (Array.isArray(value)) return JSON.stringify(value);
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  if (["name", "id"].includes(key) && !/[:#\[\]{}\n\r]/.test(String(value))) return String(value);
  return JSON.stringify(String(value));
}

function stripFence(text) {
  return String(text).replace(/^```(?:markdown|md)?\s*/i, "").replace(/```\s*$/i, "");
}
