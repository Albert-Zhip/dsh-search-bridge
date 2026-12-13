# 社区发布文案草稿

> 可按需直接用于 GitHub Release、Linux.do、V2EX、知乎或 DeepSeek Harness 交流群，发布前请将仓库地址替换为你的实际 GitHub URL。

---

## 1. GitHub Release (`v0.1.0`) 说明

**标题**：`v0.1.0 — Turn DeepSeek Harness (dsh) into a Keyless Cross-Agent Search Hub + DBLP & CN Faculty Probe`

**正文**：
- 推出 `dsh-search-bridge` 首个开源版本（纯 Node.js ESM，零运行时依赖，MIT 协议）。
- **原创 DSH 插件 + MCP + CLI 三合一**：
  - `dblp_author_papers`：直连 DBLP 官方免 Key API，精确输出论文年份、会议与完整作者顺序及位次标签（`SOLO / FIRST / LAST / MIDDLE`）。
  - `cn_faculty_probe`：面向国内高校/中科院（`people.ucas.edu.cn` / `*.edu.cn` / `*.cas.cn`）的定向检索与正文抽取（兼容 UTF-8 与 GBK/GB18030 编码，提取常规与 `[at]`/`#` 混淆邮箱、学术主页链接与招生信号，内置 SSRF 拦截）。
- **跨 Agent 搜索中台套件**：提供 Windows PowerShell 5.1 & macOS/Linux 一键配置脚本，打通 `dsh --profile headless` 复用已登录 DeepSeek 账号，并搭配开源底座 `@fffangchenghao/dsh-web-search` 形成「`headless` 多跳批量调研 + `MCP` 零 token 单点复核」双通道。
- **附带迁移排坑工具**：`scripts/repair-dsh-migration.ps1` 一键巡检并修复 Windows 下迁移 `DSH_HOME` 后常见的 `ERR_PNPM_UNEXPECTED_STORE` 与旧 C 盘 shim 残留问题。

---

## 2. Linux.do / V2EX / 知乎分享帖

**标题**：开源一个轻量工具 `dsh-search-bridge`：把 DeepSeek Harness (`dsh`) 变成 Claude Code / Codex / Antigravity 的免费搜索中台（附 DBLP 作者位次与高校师资抓取）

**正文**：
最近在做大量学术资料与导师背景核查时，发现主用 Coding Agent（Antigravity / Claude Code / Codex / Cursor）直接跑几十轮网页搜索有三个痛点：
1. 反复翻网页非常吃主模型的配额和上下文；
2. 很多免费搜索工具缺 DBLP 官方精确作者顺序（很难分辨某篇论文到底是一作、末位还是顺带挂名）；
3. 国内高校和国科大老主页常见 GBK 编码和 `[at]`/`#` 混淆邮箱，普通抓取容易乱码或漏信息。

于是搭了一套**“搜索交给 `dsh`，推理和汇总交给主 Agent”**的双通道方案，并把原创插件和配置脚本整理开源了（MIT，零运行时依赖）：

- **通道 1（多跳批量查资料）**：主 Agent 调 `dsh --profile headless`（已配好复用本地登录的 DeepSeek 账号 + 免 Key 搜索插件），由 DSH 跑完多轮检索与原文抓取，打包吐出带原始 URL 的结构化事实，大幅省主 Agent 额度。
- **通道 2（单点精准核验）**：通过 MCP 直连 `dsh-search-bridge` + `@fffangchenghao/dsh-web-search`，0 LLM token 直接拿 DBLP 原始作者序列或网页原文，避免二次转述失真。
- **额外附赠两个踩坑急救脚本**：
  - 锁死搜索插件缓存到 `$DSH_HOME/cache`，不回写 `C:\Users\<你>\.dsh`；
  - `repair-dsh-migration.ps1`：一键修好 Windows 迁移 `DSH_HOME` 后 `dsh plugin` 报 `ERR_PNPM_UNEXPECTED_STORE` 的坑。

项目地址：`https://github.com/Albert-Zhip/dsh-search-bridge`
（通用 8 引擎网页搜索层推荐搭配开源插件 `@fffangchenghao/dsh-web-search`，职责解耦，互不冲突，欢迎提 Issue 和 PR！）

---

## 3. DSH 插件群 / 简短推荐语

开源了一个面向科研调研 & 跨 Agent 联动的 DSH 伴生插件 **`dsh-search-bridge`**（MIT，零依赖，同时支持 `desktop` / `headless` / MCP / CLI）：
- 补齐 **DBLP 官方免 Key 查询**（直接标出作者顺序与一作/末位身份）和 **国内高校/国科大师资页抓取**（支持 GBK 编码与混淆邮箱识别）；
- 附带一键脚本，把 `dsh` 打造成 **Claude Code / Codex / Antigravity / Cursor 的免费外置搜索中台**（含 `headless` 复用 DeepSeek 账号模板 + Windows `DSH_HOME` 迁移后 pnpm store 修复脚本）。
仓库：`https://github.com/Albert-Zhip/dsh-search-bridge`
