# Novel Agent

Novel Agent 是一个面向小说创作流程的命令行插件。它可以帮助你初始化小说工作区、导入文风样本、生成大纲、续写章节、审查草稿，并维护连续性摘要。

## 安装

```bash
npm install -g novel-agent
```

安装后可以直接使用 `novel` 命令：

```bash
novel --help
```

## 快速开始

```bash
novel init ~/novels
cd ~/novels
novel import --api-key sk-xxx --model gpt-4.1
novel style import ./samples 我的文风 "强化悬疑氛围，保留反转结尾"
novel create 小说名称 我的文风 "一句话描述" 30000
novel next 小说名称 2000
novel approval 小说名称 1
```

`novel init` 会创建工作目录、`novel.json`、`.env`、`novels/` 和 `styles/`。之后请在该工作目录中执行创作相关命令。

## 环境变量

项目级环境变量保存在工作目录的 `.env` 文件中。可以在初始化时根据提示填写，也可以后续使用 `novel import` 修改：

```bash
novel import --api-key sk-xxx --model gpt-4.1
novel import NOVEL_LLM_BASE_URL=https://api.openai.com/v1
```

常用变量：

- `NOVEL_LLM_PROVIDER`: 模型提供方，支持 `openai`、`anthropic`、`custom`
- `NOVEL_LLM_BASE_URL`: 模型服务地址
- `NOVEL_LLM_API_KEY`: API Key
- `NOVEL_LLM_MODEL`: 默认模型
- `NOVEL_LLM_API_FORMAT`: 请求格式，支持 `chat`、`responses`
- `NOVEL_LLM_TIMEOUT_MS`: 单次请求超时时间
- `NOVEL_LLM_RETRIES`: 失败重试次数
- `NOVEL_LLM_PROGRESS_INTERVAL_MS`: 等待进度输出间隔

读取优先级为：全局配置 `~/.novel/.env`、项目 `.env`、当前进程环境变量；后者会覆盖前者。

## 常用命令

### 初始化工作区

```bash
novel init [目录]
```

初始化小说工作目录，并引导填写模型环境变量。

### 导入或修改环境变量

```bash
novel import [KEY=VALUE ...]
novel import --api-key <key> --model <model>
```

在当前工作目录的 `.env` 中添加或修改环境变量。不带参数时会进入交互式填写。

### 导入文风样本

```bash
novel style import <文件夹> [配置名] [风格说明描述]
```

读取目录中的 `md`、`txt`、`text` 文件，将每个文件视为一篇样本小说，并生成 `styles/*.md` 文风配置。

### 修改文风配置

```bash
novel style edit <风格名称或ID> <修改说明>
```

根据说明调整已有文风配置，并覆盖保存。

### 查看文风列表

```bash
novel show styles
```

显示当前工作区可用的全部文风配置。

### 创建小说

```bash
novel create <小说名称> <风格名称或ID> [小说描述] [总字数]
```

使用指定文风生成小说总大纲，确认后创建小说目录和元数据。

### 续写章节

```bash
novel next <小说名称> [本章字数=2000]
```

生成下一章草稿。有未审核草稿时会阻止继续写下一章。

### 审查并确认章节

```bash
novel approval <小说名称> <章节序号>
```

对草稿做 AI 审查。你可以选择根据审查意见修改草稿，或将草稿确认为正稿并更新连续性摘要。

### 修改章节

```bash
novel edit <小说名称> <章节序号> <1|2> [修改描述]
```

`1` 表示重写章节，`2` 表示局部修改。修改后章节会回到草稿状态。

### 删除内容

```bash
novel delete styles <风格名称> [--yes]
novel delete <小说名称> [--yes]
```

删除指定文风配置或小说目录。

### 模型路由

```bash
novel config set-model <agent> <model> [--provider <provider>] [--base-url <url>] [--api-key-env <ENV>]
```

为不同写作环节配置不同模型。`agent` 支持 `style`、`outline`、`writer`、`editor`、`summarizer`。

### 诊断

```bash
novel doctor [--no-test] [--timeout 20000]
```

检查工作区、环境变量、模型路由，并可测试模型服务连通性。

## 工作区结构

```text
novel.json
.env
novels/
styles/
```

- `novel.json`: 项目配置和模型路由
- `.env`: 项目级环境变量
- `novels/`: 小说目录、章节、状态和连续性摘要
- `styles/`: 文风配置

## 本地开发

```bash
npm install
npm run check
node src/index.js --help
```
