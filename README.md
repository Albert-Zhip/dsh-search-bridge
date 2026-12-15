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
3. **Fill academic & Chinese web gaps**: Adds four zero-dependency tools (`v0.2.0`) that complement general web search:
   - `dblp_author_papers`: Official keyless DBLP API lookup (with automatic **OpenAlex** fallback whenever DBLP serves a bot-challenge or rate-limit, adding `isCorresponding` flags), direct `openAlexId`/`orcid` bypass, `affiliations` history matching, ambiguous homonym detection, and `roleFilter` (`LAST_OR_CORRESPONDING`, `LAST`, `CORRESPONDING`, `FIRST`).
   - `cn_faculty_probe`: Strict domain-scoped search (`people.ucas.edu.cn`, `*.edu.cn`, `*.cas.cn`, `*.ac.cn` with `www.bing.com` fallback) and SSRF-protected page extraction with **UTF-8 & GBK/GB18030** decoding, emails, academic links, `teamLinks` (`/people`, `/students`, `/alumni`), `admissionSignals`, and `studentSignals`.
   - `advisor_student_audit`: Multi-year OpenAlex audit (`2021–2026` by default) computing role breakdown, yearly venue trends, `recurringFirstAuthors` (span, sample titles, and 1 batched `/authors` alumni destination lookup), `frequentSeniorCoauthors` (exposing co-advisor hierarchy), and topic evolution.
   - `advisor_reputation_probe`: Targeted keyless Bing search across public reputation (`reputationHits`, Zhihu/GitHub), `alumniHits`, and graduate `thesisHits` (with `site:cas.cn` support for CAS institutes) under strict target-name relevance filtering.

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
- **3-in-1 form factor**: Works as a **DSH Cordis plugin** (`desktop` & `headless`, compatible with DeepSeek Harness `0.2.1-rc.2` through `0.3.x` Native & PTC tool registries, zero frontend UI peer deps), a standalone **MCP stdio server** (`dsh-search-bridge-mcp`), and a **CLI** (`dsh-search-bridge`).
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
# Query DBLP/OpenAlex papers (supports --openalex, --orcid, --role)
node bin/cli.mjs dblp "Xiaohu Zhou" --affiliation "Automation" --role LAST_OR_CORRESPONDING --from 2025 --to 2026 --limit 10 --json

# Audit 5-year student trajectory & senior co-authors via OpenAlex
node bin/cli.mjs audit "Bohan Zhuang" --affiliation "Zhejiang" --from 2021 --to 2026 --json

# Search Chinese university / CAS faculty pages (strictly domain-filtered)
node bin/cli.mjs faculty search "中科院自动化所 周小虎" --domains people.ucas.edu.cn,ia.cas.cn --json

# Extract emails, academic links, team/student subpages & signals
node bin/cli.mjs faculty extract "https://people.ucas.edu.cn/~xhz" --json

# Probe public reputation, alumni destinations & thesis defense records
node bin/cli.mjs reputation "高飞" --institution "浙江大学" --english "Fei Gao" --json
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
| `author` | `string` | `""` | Author name (optional if `openAlexId` or `orcid` is provided) |
| `pid` | `string` | — | Exact DBLP PID (e.g. `184/1234`) to disambiguate homonyms |
| `openAlexId` | `string` | — | OpenAlex Author ID (`A...` or URL), bypasses DBLP directly |
| `orcid` | `string` | — | ORCID (`0000-...` or URL), bypasses DBLP directly |
| `affiliationHint` | `string` | — | Keyword matched against DBLP notes or OpenAlex `last_known_institutions` + `affiliations` |
| `roleFilter` | `"ALL" \| "LAST_OR_CORRESPONDING" \| "LAST" \| "CORRESPONDING" \| "FIRST"` | `"ALL"` | Filter returned papers by author role |
| `yearFrom` / `yearTo` | `integer` | — | Inclusive publication year bounds |
| `limit` | `integer` (1–100) | `15` | Max papers returned (newest first) |

### `cn_faculty_probe`
| Parameter | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `mode` | `"search" \| "extract"` | `"search"` | Strictly domain-scoped Bing search or extract a specific URL |
| `query` | `string` | — | Required when `mode="search"` |
| `domains` | `string[]` | `["people.ucas.edu.cn","edu.cn","cas.cn","ac.cn"]` | Domain scope enforced strictly on returned URLs |
| `openAlex` | `boolean` | `false` | Also query keyless OpenAlex authors API in search mode |
| `url` | `string` | — | Required when `mode="extract"` (public HTTP/HTTPS only) |
| `maxLength` | `integer` | `12000` | Max cleaned text characters returned in extract mode |

### `advisor_student_audit`
| Parameter | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `author` / `openAlexId` / `orcid` | `string` | — | Identify advisor (at least one required) |
| `affiliationHint` | `string` | — | Disambiguation hint against OpenAlex institution history |
| `yearFrom` / `yearTo` | `integer` | `2021` / `2026` | Multi-year audit window |
| `maxWorks` | `integer` (1–200) | `120` | Max OpenAlex works fetched for aggregation |
| `includeAllCoauthors` | `boolean` | `false` | Aggregate first authors across all papers rather than only `LAST`/corresponding works |

### `advisor_reputation_probe`
| Parameter | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `advisorName` | `string` (required) | — | Advisor Chinese/primary name |
| `institution` | `string` (required) | — | Institution name (triggers `site:cas.cn` thesis check for CAS units) |
| `englishName` | `string` | — | Optional English name for alumni queries & relevance filter |
| `focus` | `"all" \| "reputation" \| "alumni" \| "thesis"` | `"all"` | Query bucket selector |
| `limitPerBucket` | `integer` (1–20) | `8` | Max deduplicated hits per bucket |

---

## Credits & License

- Built as a companion to [**DeepSeek Harness (`dsh`)**](https://github.com/deepseek-ai/deepseek-harness).
- Designed to pair cleanly with [**`@fffangchenghao/dsh-web-search`**](https://github.com/fangchenghao/dsh-web-search) (MIT) as the general 8-engine web search & page fetch layer — zero code copied, installed cleanly via upstream package reference.
- Licensed under [MIT](LICENSE).
