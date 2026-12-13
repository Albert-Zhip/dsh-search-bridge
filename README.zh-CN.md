# dsh-search-bridge

**把 [DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness) 变成 Antigravity / Claude Code / Codex / Cursor 的免 Key 外置搜索中台，并补齐 DBLP 作者位次精确核查与国内高校/中科院师资页抓取能力。**

简体中文 | [English](README.md)

---

## 这个项目解决什么问题？

在重度调研场景（学术文献核查、高校/科研院所导师筛选、技术资料交叉验证）里，如果把所有搜索和翻页都堆在主 Agent（Antigravity / Claude Code / Codex / Cursor）上，往往会遇到**配额消耗快、上下文爆炸、缺少免费联网/抓页工具**三大痛点。

`dsh-search-bridge` 提供了一套**职责解耦的双通道架构**——**搜索交给 `dsh`，推理与汇总交给主 Agent**：

```mermaid
flowchart LR
    A["主 Agent (Antigravity / Claude Code / Codex / Cursor)"] -->|"多跳/批量调研包（省主模型配额）"| B["dsh --profile headless (复用 DeepSeek 账号)"]
    A -->|"单点事实核验（0 LLM token）"| C["MCP Stdio 直连服务"]
    B --> D["@fffangchenghao/dsh-web-search (8引擎免Key通用搜索 + 抓页)"]
    B --> E["dsh-search-bridge (DBLP 作者位次 + 高校/国科大师资抓取)"]
    C --> D
    C --> E
```

### 核心能力

1. **原创 DSH 插件 + 零依赖 MCP Server + CLI（三合一形态）**
   - **`dblp_author_papers`**：直连 DBLP 官方免 Key API（遇到 DBLP 限流或人机校验时自动无缝回退至 **OpenAlex 官方公开 API**，并附带 `isCorresponding` 通讯作者标记），返回精准年份、会议/期刊简称、**完整作者顺序**及位次标签（`SOLO` / `FIRST` / `LAST` / `MIDDLE`），遇到重名自动列出所有候选人与单位备注，彻底避免把合作挂名误判为本人主攻方向。
   - **`cn_faculty_probe`**：面向 `people.ucas.edu.cn` / `*.edu.cn` / `*.cas.cn` / `*.ac.cn` 的定向师资检索与正文抓取，原生兼容 **UTF-8 与 GBK/GB18030** 中文高校老网页，自动抽取标准及混淆邮箱（`[at]` / `(at)` / `#`）、Google Scholar / DBLP / GitHub / 实验室链接与招生关键词，内置 SSRF 内网地址拦截。
2. **跨 Agent 搜索中台一键配置套件（`scripts/` + `templates/`）**
   - 一键为 `dsh`（`desktop` + `headless`）安装通用底座 `@fffangchenghao/dsh-web-search` 与本插件；
   - 一键在 `headless` 模式下启用已登录的 `deepseek-account`（补齐 `credentials` + `authorization` + `deepseek-account`），免配置额外 DeepSeek API Key；
   - **防写回 C 盘**：自动把搜索缓存 `cacheFile` 锁死在 `$DSH_HOME/cache/dsh-web-search/cache.json`，防止重新生成 `C:\Users\<你>\.dsh`。
3. **Windows `DSH_HOME` 跨盘迁移排坑脚本（`scripts/repair-dsh-migration.ps1`）**
   - 专门解决将 `DSH_HOME` 从 C 盘迁移到 D/E 盘后，`desktop` profile 残留旧 C 盘 `.modules.yaml` / `.pnpm-workspace-state-v1.json` / `.bin` 导致装插件报 `ERR_PNPM_UNEXPECTED_STORE` 的问题（默认只巡检不修改，加 `-Repair` 按锁文件无损重建）。

---

## 快速上手

### 1. 一键配置 DSH 搜索中台（Windows / macOS / Linux）

Windows PowerShell 5.1+：
```powershell
# 先演练预览（不改文件）
.\scripts\setup-dsh-search-bridge.ps1 -DshHome "D:\DSH-data" -DryRun

# 正式安装并配置 headless + 输出 MCP 配置片段
.\scripts\setup-dsh-search-bridge.ps1 -DshHome "D:\DSH-data"
```

macOS / Linux：
```bash
./scripts/setup-dsh-search-bridge.sh --dsh-home "$DSH_HOME"
```

也可以直接通过 `dsh plugin` 安装（支持 `desktop` 与 `headless`，无前端 UI 强依赖）：
```bash
dsh plugin --profile desktop add @fffangchenghao/dsh-web-search dsh-search-bridge
dsh plugin --profile headless add @fffangchenghao/dsh-web-search dsh-search-bridge
```

### 2. 双通道调用示例

- **通道 1：主 Agent 调 `dsh --profile headless` 跑多跳批量调研**（附严格防幻觉模板 [templates/headless-research-prompt.md](templates/headless-research-prompt.md)）：
  ```powershell
  dsh --profile headless --permission-mode read-only "请用联网搜索与 dblp_author_papers 核查某导师主页、公开邮箱及 2025-2026 末位/通讯论文，仅列出原始 URL 与事实。"
  ```
- **通道 2：注册 MCP 给外部 Agent 单点精准核验（0 LLM token）**（见 [templates/mcp-configs.json](templates/mcp-configs.json)）：
  ```json
  {
    "mcpServers": {
      "dsh-search-bridge": {
        "command": "node",
        "args": ["<DSH_HOME>/profiles/headless/node_modules/dsh-search-bridge/mcp/server.mjs"]
      },
      "dsh-web-search": {
        "command": "node",
        "args": ["<DSH_HOME>/profiles/headless/node_modules/@fffangchenghao/dsh-web-search/mcp/server.mjs"]
      }
    }
  }
  ```

### 3. 独立命令行用法

```bash
# 查 DBLP 作者论文及精确作者位次
node bin/cli.mjs dblp "Xiaohu Zhou" --from 2025 --to 2026 --limit 10 --json

# 定向搜索高校 / 中科院师资页
node bin/cli.mjs faculty search "中科院自动化所 周小虎" --domains people.ucas.edu.cn,ia.cas.cn --json

# 抓取并结构化提取某导师公开主页（邮箱、学术链接、招生信号）
node bin/cli.mjs faculty extract "https://people.ucas.edu.cn/~xhz" --json
```

### 4. Windows `DSH_HOME` 跨盘迁移修复

```powershell
# 默认仅巡检旧 C 盘残留路径
.\scripts\repair-dsh-migration.ps1 -DshHome "D:\DSH-data"

# 关闭 DeepSeek Harness 后执行按锁文件无损修复
.\scripts\repair-dsh-migration.ps1 -DshHome "D:\DSH-data" -Repair
```

---

## 致谢与许可

- 本项目为 [**DeepSeek Harness (`dsh`)**](https://github.com/deepseek-ai/deepseek-harness) 生态伴生插件与工具集。
- 通用网页搜索与正文抓取层推荐直接搭配开源插件 [**`@fffangchenghao/dsh-web-search`**](https://github.com/fangchenghao/dsh-web-search)（MIT），本项目未复制其源码，采用职责解耦的组合方式便于双方独立升级。
- 本项目采用 [MIT License](LICENSE) 开源。
