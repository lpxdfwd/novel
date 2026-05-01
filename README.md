# Novel Agent

一个模仿 InkOS 配置方式的短篇小说写作 agent。每本小说在工作目录下独立建目录，包含大纲、章节、状态、核心上下文摘要和配置文件。

## 快速开始

```bash
cd ~/code/novel
node src/index.js init ~/novels
node src/index.js config set-openai --api-key sk-xxx --model gpt-4.1
node src/index.js config set-model summarizer gpt-4.1-mini
cd ~/novels
node ~/code/novel/src/index.js style import ./samples 我的文风 "强化规则怪谈压迫感，保留第一人称误导和反转结尾"
node ~/code/novel/src/index.js style edit 我的文风 "强化悬疑氛围，减少系统数值"
node ~/code/novel/src/index.js show styles
node ~/code/novel/src/index.js create 小说名称 我的文风 "一句话描述" 30000
node ~/code/novel/src/index.js next 小说名称 2000
node ~/code/novel/src/index.js approval 小说名称 1
node ~/code/novel/src/index.js doctor
node ~/code/novel/src/index.js studio --port 8787
```

也可以在 `~/code/novel` 下执行 `pnpm link --global` 后直接使用 `novel` 命令。

## 配置

全局配置路径为 `~/.novel/.env`，项目配置为工作目录下的 `novel.json` 和 `.env`。同时兼容读取 InkOS 的环境变量作为回退：

- `NOVEL_LLM_PROVIDER` / `INKOS_LLM_PROVIDER`
- `NOVEL_LLM_BASE_URL` / `INKOS_LLM_BASE_URL`
- `NOVEL_LLM_API_KEY` / `INKOS_LLM_API_KEY`
- `NOVEL_LLM_MODEL` / `INKOS_LLM_MODEL`
- `NOVEL_LLM_API_FORMAT` / `INKOS_LLM_API_FORMAT`
- `NOVEL_LLM_TIMEOUT_MS` / `INKOS_LLM_TIMEOUT_MS`
- `NOVEL_LLM_RETRIES` / `INKOS_LLM_RETRIES`
- `NOVEL_LLM_PROGRESS_INTERVAL_MS` / `INKOS_LLM_PROGRESS_INTERVAL_MS`

支持 `openai`、`anthropic`、`custom`，OpenAI 官方订阅/API 可用 `config set-openai` 写入。
多模型路由使用 `novel config set-model <style|outline|writer|editor|summarizer> <model>`，可附带 `--provider --base-url --api-key-env`。
模型请求默认单次超时 1200 秒、重试 2 次，并每 10 秒输出等待进度；慢速模型服务可在 `.env` 中调整 `NOVEL_LLM_TIMEOUT_MS`。

## 核心命令

- `novel init [目录]` 初始化并确认工作目录。
- `novel config set-model <agent> <model>` 配置 agent 级模型覆盖和路由。
- `novel style import <文件夹> [配置名] [风格说明描述]` 读取所有 md/txt/text 文件，每个文件视为一篇小说，结合目录中全部小说的文风、题材、类型、写作手法等，以及可选风格说明描述，生成 `styles/*.md` 描述配置文件；也可用 `--description` 或 `--style-description` 传入说明。旧版 `styles/*.json` 仍可读取。
- `novel style edit <风格名称或ID> <修改说明>` 根据输入说明调整已有风格配置，覆盖保存为同一个风格。
- `novel show styles` 显示当前可选的全部风格配置。
- `novel delete styles <风格名称>` 删除指定名称或 ID 的风格配置。
- `novel delete <小说名称>` 删除小说目录及该小说产生的全部文件。
- `novel create <小说名称> <风格名称或ID> [小说描述] [总字数]` 使用已有风格配置生成大纲；风格必填且必须存在，大纲会严格遵从该配置的规则，确认或修改后保存。
- `novel next <小说名称> [本章字数]` 先生成章节大纲，确认或修改后再写下一章草稿，默认 2000 字。有草稿章时会阻止继续写。
- `novel approval <小说名称> <章节序号>` 先对草稿做 AI 审查并给出问题和修改意见；若选择修改，会按审查意见改稿并保持草稿状态；若选择不修改，则将草稿改为正稿，生成本章连续性摘要，并汇总所有已审核章节摘要刷新全书连续性上下文，供下一章写作使用。摘要会保留时间、数字、姓名、地点、物品、能力、伤势、承诺、伏笔等精确细节。
- `novel edit <小说名称> <章节序号> <1|2> [修改描述]` 重写或局部修改章节，修改后变草稿。
- `novel doctor [--no-test] [--timeout 20000]` 排查工作区、环境变量、模型路由，并测试模型服务连通性。
- `novel studio [--port 8787]` 启动 WebUI，覆盖上述核心功能。
