# dsh-search-bridge

**Turn [DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness) into a keyless external search hub for Antigravity, Claude Code, Codex, and Cursor — plus native DBLP author-position lookup & Chinese university/CAS faculty probing.**

[简体中文](README.zh-CN.md) | English

---

## Why This Exists

When running a strong reasoning agent (such as Antigravity, Claude Code, Codex, or Cursor) on research-heavy workflows (literature verification, academic advisor/faculty screening, technical fact-checking):

1. **Save main-agent quota & context**: Offload multi-hop browsing (search → open homepage → follow links → verify papers) to `dsh --profile headless`, while your main agent focuses strictly on synthesis, reasoning, and verification.
2. **Dual-channel search architecture**:
   - **Channel 1 — Multi-hop batch research (`dsh --profile headless`)**: Reuses your logged-in DeepSeek account + keyless search plugins to return structured evidence with primary URLs in one shot.
   - **Channel 2 — Single-point direct verification (MCP stdio)**: Calls `dsh-search-bridge` and `@fffangchenghao/dsh-web-search` directly over MCP with **zero LLM tokens**, returning raw DBLP author order or raw page content without second-hand summarization.
3. **Fill academic & Chinese web gaps**: Adds two zero-dependency tools that complement general web search:
   - `dblp_author_papers`: Official keyless DBLP API lookup (with automatic **OpenAlex** fallback whenever DBLP serves a bot-challenge or rate-limit, adding `isCorresponding` flags) returning exact publication venue, year, **full author order**, and position tags (`SOLO` / `FIRST` / `LAST` / `MIDDLE`), plus transparent homonym candidates.
   - `cn_faculty_probe`: Domain-scoped search (`people.ucas.edu.cn`, `*.edu.cn`, `*.cas.cn`, `*.ac.cn`) and SSRF-protected page extraction with automatic **UTF-8 & GBK/GB18030** decoding, standard + obfuscated (`[at]`, `(at)`, `#`) email discovery, academic profile links, and admission signals.

```mermaid
flowchart LR
    A["Main Agent (Antigravity / Claude Code / Codex / Cursor)"] -->|"Multi-hop batch research"| B["dsh --profile headless (DeepSeek Account)"]
    A -->|"Single-point fact check (0 LLM tokens)"| C["MCP Stdio Servers"]
    B --> D["@fffangchenghao/dsh-web-search (8-engine web search & page fetch)"]
    B --> E["dsh-search-bridge (DBLP author order & CN faculty probe)"]
    C --> D
    C --> E
```

---

## Features

- **Zero runtime dependencies**: Pure Node.js ESM (`>=22.0.0`).
- **3-in-1 form factor**: Works as a **DSH Cordis plugin** (`desktop` & `headless`, no frontend UI peer deps), a standalone **MCP stdio server** (`dsh-search-bridge-mcp`), and a **CLI** (`dsh-search-bridge`).
- **SSRF-safe extraction**: Rejects private/loopback/link-local/RFC1918/non-HTTP(S) targets and pins DNS lookup during direct requests.
- **Cross-drive `DSH_HOME` safety**: Includes `scripts/setup-dsh-search-bridge.ps1` / `.sh` (which pins search cache inside `$DSH_HOME/cache` so `C:\Users\<you>\.dsh` is never recreated) and `scripts/repair-dsh-migration.ps1` (fixes `ERR_PNPM_UNEXPECTED_STORE` and stale `.bin` shims after moving `DSH_HOME` across drives on Windows).

---

## Quick Start

### 1. Install into DeepSeek Harness (`dsh`)

```bash
# Install recommended general web search base + this companion plugin
dsh plugin --profile desktop add @fffangchenghao/dsh-web-search dsh-search-bridge
dsh plugin --profile headless add @fffangchenghao/dsh-web-search dsh-search-bridge
```

Or run the one-step setup script (also enables DeepSeek account reuse for `headless` and pins `cacheFile` under `$DSH_HOME`):

```powershell
# Windows PowerShell 5.1+
.\scripts\setup-dsh-search-bridge.ps1 -DshHome "D:\DSH-data"
# Preview without changing files:
.\scripts\setup-dsh-search-bridge.ps1 -DshHome "D:\DSH-data" -DryRun
```

```bash
# macOS / Linux
./scripts/setup-dsh-search-bridge.sh --dsh-home "$DSH_HOME"
```

### 2. Use as an MCP Server (Antigravity / Claude Code / Codex / Cursor)

See [templates/mcp-configs.json](templates/mcp-configs.json):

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

### 3. Use as a Standalone CLI

```bash
# Query DBLP papers with exact author positions
node bin/cli.mjs dblp "Xiaohu Zhou" --from 2025 --to 2026 --limit 10 --json

# Search Chinese university / CAS faculty pages
node bin/cli.mjs faculty search "中科院自动化所 周小虎" --domains people.ucas.edu.cn,ia.cas.cn --json

# Extract emails, academic links & admission signals from a public faculty page
node bin/cli.mjs faculty extract "https://people.ucas.edu.cn/~xhz" --json
```

### 4. Windows `DSH_HOME` Migration Repair

If you moved `DSH_HOME` from `C:\Users\<you>\.dsh` to another drive (e.g. `D:\DSH-data`) and `dsh plugin` fails with `ERR_PNPM_UNEXPECTED_STORE`:

```powershell
# Audit only (default, safe)
.\scripts\repair-dsh-migration.ps1 -DshHome "D:\DSH-data"

# Close DeepSeek Harness first, then rebuild locked node_modules cleanly
.\scripts\repair-dsh-migration.ps1 -DshHome "D:\DSH-data" -Repair
```

---

## Tool Reference

### `dblp_author_papers`
| Parameter | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `author` | `string` (required) | — | Author name to look up on DBLP |
| `pid` | `string` | — | Exact DBLP PID (e.g. `184/1234`) to disambiguate homonyms |
| `affiliationHint` | `string` | — | Keyword matched against DBLP author notes to pick the right person |
| `yearFrom` / `yearTo` | `integer` | — | Inclusive publication year bounds |
| `limit` | `integer` (1–50) | `15` | Max papers returned (newest first) |

### `cn_faculty_probe`
| Parameter | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `mode` | `"search" \| "extract"` | `"search"` | Search domain-scoped faculty pages or extract a specific URL |
| `query` | `string` | — | Required when `mode="search"` |
| `domains` | `string[]` | `["people.ucas.edu.cn","edu.cn","cas.cn","ac.cn"]` | Domain scope for search |
| `openAlex` | `boolean` | `false` | Also query keyless OpenAlex authors API in search mode |
| `url` | `string` | — | Required when `mode="extract"` (public HTTP/HTTPS only) |
| `maxLength` | `integer` | `12000` | Max cleaned text characters returned in extract mode |

---

## Credits & License

- Built as a companion to [**DeepSeek Harness (`dsh`)**](https://github.com/deepseek-ai/deepseek-harness).
- Designed to pair cleanly with [**`@fffangchenghao/dsh-web-search`**](https://github.com/fangchenghao/dsh-web-search) (MIT) as the general 8-engine web search & page fetch layer — zero code copied, installed cleanly via upstream package reference.
- Licensed under [MIT](LICENSE).
