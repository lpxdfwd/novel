const $ = (id) => document.getElementById(id);
let state = { novels: [], styles: [] };

async function api(path, body) {
  const options = body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {};
  const res = await fetch(path, options);
  const data = await res.json();
  if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function log(message) {
  $("log").textContent = typeof message === "string" ? message : JSON.stringify(message, null, 2);
}

async function refresh() {
  state = await api("/api/state");
  $("root").textContent = state.root;
  $("styleSelect").innerHTML = state.styles.length
    ? state.styles.map((s) => `<option value="${s.id}">${s.name}</option>`).join("")
    : "<option value=''>请先导入风格配置</option>";
  $("novelSelect").innerHTML = state.novels.map((n) => `<option value="${n.id}">${n.name}</option>`).join("");
  $("novelList").innerHTML = state.novels.map((n) => {
    const draft = n.chapters?.find((c) => c.status === "draft");
    return `<div class="novel-item"><strong>${n.name}</strong><br>章节 ${n.chapters?.length || 0} / ${n.targetChapters || "-"}${draft ? `<br>草稿：第${draft.number}章` : ""}</div>`;
  }).join("");
  $("stylePreview").textContent = state.styles.map((s) => `${s.name}\n${s.summary || ""}`).join("\n\n");
}

document.querySelectorAll("nav button").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelectorAll("nav button,.tab").forEach((el) => el.classList.remove("active"));
    button.classList.add("active");
    $(button.dataset.tab).classList.add("active");
  });
});

$("createBtn").onclick = async () => {
  log("生成大纲中...");
  if (!$("styleSelect").value) {
    log("创建小说前必须先导入并选择一个风格配置。");
    return;
  }
  const result = await api("/api/novels/create", {
    name: $("newName").value,
    description: $("newDesc").value,
    totalWords: Number($("newWords").value || 30000),
    styleId: $("styleSelect").value
  });
  log(`已创建：${result.dir}\n\n${result.outline}`);
  await refresh();
};

$("nextBtn").onclick = async () => {
  log("写作中...");
  const name = $("novelSelect").value;
  const result = await api("/api/novels/next", {
    name,
    wordCount: Number($("chapterWords").value || 2000)
  });
  $("chapterNumber").value = result.number;
  log(`第 ${result.number} 章已写为草稿。`);
  await refresh();
};

$("approveBtn").onclick = async () => {
  const result = await api("/api/novels/approval", { name: $("novelSelect").value, number: Number($("chapterNumber").value) });
  log(`已确认。\n${result.summary}`);
  await refresh();
};

$("loadChapterBtn").onclick = async () => {
  const result = await api(`/api/chapter?name=${encodeURIComponent($("novelSelect").value)}&number=${encodeURIComponent($("chapterNumber").value)}`);
  $("chapterText").value = result.text;
};

$("editBtn").onclick = async () => {
  log("修改中...");
  await api("/api/novels/edit", {
    name: $("novelSelect").value,
    number: Number($("chapterNumber").value),
    type: $("editType").value,
    description: $("editDesc").value
  });
  log("修改完成，章节已变为草稿。");
  await refresh();
};

$("deleteNovelBtn").onclick = async () => {
  const name = $("novelSelect").value;
  if (!name || !confirm(`确认删除小说 ${name} 及其全部文件？`)) return;
  await api("/api/novels/delete", { name });
  $("chapterText").value = "";
  log(`已删除小说：${name}`);
  await refresh();
};

$("importStyleBtn").onclick = async () => {
  log("分析样本中...");
  const result = await api("/api/style/import", {
    folder: $("styleFolder").value,
    name: $("styleName").value,
    styleDescription: $("styleDescription").value
  });
  log(result.style);
  await refresh();
};

$("editStyleBtn").onclick = async () => {
  const name = $("styleName").value || $("styleSelect").value;
  const instruction = $("styleEditInstruction").value;
  if (!name || !instruction.trim()) {
    log("请输入要修改的风格名称/ID和修改说明。");
    return;
  }
  log("修改风格配置中...");
  const result = await api("/api/style/edit", { name, instruction });
  log(result.style);
  await refresh();
};

$("deleteStyleBtn").onclick = async () => {
  const name = $("styleName").value || $("styleSelect").value;
  if (!name || !confirm(`确认删除风格 ${name}？`)) return;
  const result = await api("/api/style/delete", { name });
  log(`已删除风格：${result.style.name}`);
  await refresh();
};

refresh().catch((error) => log(error.message));
