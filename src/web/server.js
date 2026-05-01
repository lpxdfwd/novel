import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { approveChapter, createNovel, editChapter, editStyle, importStyleFromFolder, writeNextChapter } from "../core/agent.js";
import { deleteNovel, deleteStyle, loadStyles, listNovels, paths, readChapter } from "../core/store.js";
import { jsonResponse } from "../core/utils.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

export async function startServer({ root, config, port = 8787 }) {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (url.pathname === "/" || url.pathname.startsWith("/assets/")) {
        return serveStatic(url.pathname, res);
      }
      if (url.pathname === "/api/state" && req.method === "GET") {
        return jsonResponse(res, 200, { root, novels: await listNovels(root), styles: await loadStyles(root) });
      }
      if (url.pathname === "/api/style/import" && req.method === "POST") {
        const body = await readJson(req);
        const style = await importStyleFromFolder(root, config, body.folder, body.name || "导入文风", body.styleDescription || "");
        return jsonResponse(res, 200, { style });
      }
      if (url.pathname === "/api/style/edit" && req.method === "POST") {
        const body = await readJson(req);
        const style = await editStyle(root, config, body.name, body.instruction);
        return jsonResponse(res, 200, { style });
      }
      if (url.pathname === "/api/style/delete" && req.method === "POST") {
        const body = await readJson(req);
        const style = await deleteStyle(root, body.name);
        return jsonResponse(res, 200, { style });
      }
      if (url.pathname === "/api/novels/create" && req.method === "POST") {
        const body = await readJson(req);
        const result = await createNovel(root, config, body);
        return jsonResponse(res, 200, result);
      }
      if (url.pathname === "/api/novels/next" && req.method === "POST") {
        const body = await readJson(req);
        const result = await writeNextChapter(root, config, body.name, body.wordCount || 2000);
        return jsonResponse(res, 200, { number: result.number, meta: result.meta });
      }
      if (url.pathname === "/api/novels/delete" && req.method === "POST") {
        const body = await readJson(req);
        const meta = await deleteNovel(root, body.name);
        return jsonResponse(res, 200, { meta });
      }
      if (url.pathname === "/api/novels/approval" && req.method === "POST") {
        const body = await readJson(req);
        const result = await approveChapter(root, config, body.name, Number(body.number));
        return jsonResponse(res, 200, result);
      }
      if (url.pathname === "/api/novels/edit" && req.method === "POST") {
        const body = await readJson(req);
        const result = await editChapter(root, config, body.name, Number(body.number), String(body.type), body.description || "");
        return jsonResponse(res, 200, { meta: result.meta });
      }
      if (url.pathname === "/api/chapter" && req.method === "GET") {
        const name = url.searchParams.get("name");
        const number = Number(url.searchParams.get("number"));
        const p = paths(root, name);
        return jsonResponse(res, 200, { text: await readChapter(root, p.id, number) });
      }
      return jsonResponse(res, 404, { error: "Not found" });
    } catch (error) {
      return jsonResponse(res, 500, { error: error instanceof Error ? error.message : String(error) });
    }
  });
  await new Promise((resolve) => server.listen(port, resolve));
  console.log(`Novel Studio: http://localhost:${port}`);
  console.log(`Workspace: ${root}`);
}

async function serveStatic(pathname, res) {
  const file = pathname === "/" ? "index.html" : pathname.replace(/^\/assets\//, "");
  const full = join(__dirname, "public", file);
  const ext = file.split(".").pop();
  const types = { html: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "application/javascript; charset=utf-8" };
  const content = await readFile(full);
  res.writeHead(200, { "content-type": types[ext] ?? "application/octet-stream" });
  res.end(content);
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString("utf-8") || "{}");
}
