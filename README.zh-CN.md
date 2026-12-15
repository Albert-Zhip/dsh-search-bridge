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

1. **原创 DSH 插件 + 零依赖 MCP Server + CLI（三合一形态，`v0.2.1` 四工具，全面兼容 DeepSeek Harness `0.2.1-rc.2` ～ `0.3.x` Native 与 PTC 工具注册表）**
   - **`dblp_author_papers`**：直连 DBLP 官方免 Key API（限流/人机校验时自动无缝回退 **OpenAlex**），支持直接传 `openAlexId`/`orcid` 绕过 DBLP 校验、匹配历史机构 `affiliations`、遇到未命中消歧提示的重名时显式返回 `ambiguous: true`，并支持按 `LAST_OR_CORRESPONDING` / `LAST` / `CORRESPONDING` / `FIRST` 过滤（上限 100 篇）。
   - **`cn_faculty_probe`**：面向 `people.ucas.edu.cn` / `*.edu.cn` / `*.cas.cn` / `*.ac.cn` 的严格限域师资检索（过滤站外杂链 + `www.bing.com` 自动回退）与 SSRF 防护抓取（UTF-8 与 GBK/GB18030 解码、邮箱与学术链接、团队/学生/校友子页链接 `teamLinks`、招生信号 `admissionSignals` 及去向/算力/联培信号 `studentSignals`）。
   - **`advisor_student_audit`**：面向第二轮排雷的**多年期（默认 2021–2026）OpenAlex 学生轨迹与导师结构审计**——一次返回角色分布、年度顶会趋势、高频一作合作者清单（含 1 次批量 `/authors` 请求补齐已毕业一作最新机构）、高频资深合著者（拆出大团队实际带教层级）及前后半期研究主题演化。
   - **`advisor_reputation_probe`**：面向第二轮排雷的公开口碑/毕业去向/学位论文定向检索引擎（知乎、GitHub、学位论文及中科院 `cas.cn` 专项检索），严格按导师中英文姓名过滤相关性并去重。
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
# 查 DBLP/OpenAlex 论文及末位/通讯位次
node bin/cli.mjs dblp "Xiaohu Zhou" --affiliation "Automation" --role LAST_OR_CORRESPONDING --from 2025 --to 2026 --limit 10 --json

# 五年期学生轨迹、毕业去向与大组共导结构审计
node bin/cli.mjs audit "Bohan Zhuang" --affiliation "Zhejiang" --from 2021 --to 2026 --json

# 严格限域搜索高校 / 中科院师资页
node bin/cli.mjs faculty search "中科院自动化所 周小虎" --domains people.ucas.edu.cn,ia.cas.cn --json

# 抓取并结构化提取公开主页（邮箱、团队/学生子页、招生与去向信号）
node bin/cli.mjs faculty extract "https://people.ucas.edu.cn/~xhz" --json

# 定向检索导师口碑、毕业去向与学位论文答辩线索
node bin/cli.mjs reputation "高飞" --institution "浙江大学" --english "Fei Gao" --json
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
