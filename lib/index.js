import {dblpAuthorPapers, OPENALEX_ROLES} from './dblp.js';
import {cnFacultyProbe} from './faculty.js';
import {advisorStudentAudit} from './audit.js';
import {advisorReputationProbe, REPUTATION_FOCUS_VALUES} from './reputation.js';
import {untrusted} from './untrusted.js';

export {dblpAuthorPapers, cnFacultyProbe, advisorStudentAudit, advisorReputationProbe};
export const name = 'dsh-search-bridge';
export const inject = ['tools'];
const string = {type: 'string'};
const integer = {type: 'integer'};
const boolean = {type: 'boolean'};
const timeoutMs = (defaultMs = 15000) => ({
  type: 'integer',
  default: defaultMs,
  description: 'Timeout in milliseconds (integer 1-29000).'
});
const schema = (properties, required = []) => ({type: 'object', properties, required, additionalProperties: false});

export const definitions = [
  {
    name: 'dblp_author_papers',
    description: 'Find DBLP, OpenAlex, or Semantic Scholar publications and verify author order, role tags, and corresponding status. Provide author name, pid, openAlexId, orcid, or semanticScholarId (plus optional seedDoi).',
    parameters: schema({
      author: string,
      pid: string,
      openAlexId: string,
      orcid: string,
      semanticScholarId: string,
      seedDoi: string,
      affiliationHint: string,
      roleFilter: {type: 'string', enum: OPENALEX_ROLES, default: 'ALL'},
      yearFrom: integer,
      yearTo: integer,
      limit: {type: 'integer', default: 15, description: 'Maximum papers to return (integer 1-100).'},
      timeoutMs: timeoutMs(15000)
    }),
    execute: dblpAuthorPapers
  },
  {
    name: 'cn_faculty_probe',
    description: 'Search domain-scoped Chinese academic pages or extract contacts, academic links, team/student subpages, admission signals, and alumni/student signals.',
    parameters: schema({
      mode: {
        type: 'string',
        enum: ['search', 'extract'],
        default: 'search',
        description: 'Use "search" for domain-scoped faculty search or "extract" for a specific public URL.'
      },
      query: {type: 'string', description: 'Search query (required when mode="search").'},
      url: {type: 'string', description: 'Public http(s) URL to extract (required when mode="extract").'},
      domains: {type: 'array', items: string, description: 'Domain allowlist for search mode.'},
      openAlex: boolean,
      maxLength: {
        type: 'integer',
        default: 12000,
        description: 'Max cleaned text characters in extract mode (integer 1-100000).'
      },
      timeoutMs: timeoutMs(15000)
    }),
    execute: cnFacultyProbe
  },
  {
    name: 'advisor_student_audit',
    description: 'Audit an advisor over a multi-year window (default 2021-2026) via OpenAlex (with Semantic Scholar fallback): recurring first authors, batched alumni latest institutions, senior co-advisors, yearly trends, and topic evolution.',
    parameters: schema({
      author: string,
      openAlexId: string,
      orcid: string,
      semanticScholarId: string,
      seedDoi: string,
      affiliationHint: string,
      yearFrom: {type: 'integer', default: 2021},
      yearTo: {type: 'integer', default: 2026},
      maxWorks: {type: 'integer', default: 120, description: 'Maximum works fetched for aggregation (integer 1-200).'},
      includeAllCoauthors: {type: 'boolean', default: false},
      timeoutMs: timeoutMs(20000)
    }),
    toolTimeoutMs: 35000,
    execute: advisorStudentAudit
  },
  {
    name: 'advisor_reputation_probe',
    description: 'Search public Bing sources for advisor reputation, Zhihu/GitHub mentions, alumni destinations, and thesis defense/graduate records with strict name filtering.',
    parameters: schema({
      advisorName: string,
      institution: string,
      englishName: string,
      focus: {type: 'string', enum: REPUTATION_FOCUS_VALUES, default: 'all'},
      limitPerBucket: {type: 'integer', default: 8, description: 'Maximum deduplicated hits per bucket (integer 1-20).'},
      timeoutMs: timeoutMs(20000)
    }, ['advisorName', 'institution']),
    toolTimeoutMs: 35000,
    execute: advisorReputationProbe
  }
];

export const render = result => untrusted(JSON.stringify(result, null, 2));

function isToolRegistered(tools, toolName) {
  if (typeof tools.has === 'function') return Boolean(tools.has(toolName));
  if (typeof tools.get !== 'function') return false;
  try {
    return tools.get(toolName) !== undefined;
  } catch (error) {
    if (error?.name === 'ToolRegistryUnavailableError' || error?.code === 'TOOL_REGISTRY_UNAVAILABLE') {
      return false;
    }
    throw error;
  }
}

export function apply(ctx, config = {}) {
  const tools = ctx.tools ?? ctx.get?.('tools');
  if (!tools?.register) return;
  for (const definition of definitions) {
    const register = toolName => tools.register({
      name: toolName,
      description: definition.description,
      parameters: definition.parameters,
      output: {
        schema: {type: 'object', additionalProperties: true},
        render: (_args, value) => [{type: 'text', text: render(value)}]
      },
      timeoutMs: definition.toolTimeoutMs ?? 30000,
      isConcurrencySafe: () => true,
      execute: (args, _exec) => definition.execute(args, config)
    });
    let dispose;
    if (isToolRegistered(tools, definition.name)) {
      dispose = register('bridge_' + definition.name);
    } else {
      try {
        dispose = register(definition.name);
      } catch (error) {
        if (error?.name !== 'ToolCompositionError' &&
            !/duplicate|already|taken|exists|registered|conflict/i.test(error?.message ?? '')) {
          throw error;
        }
        dispose = register('bridge_' + definition.name);
      }
    }
    if (typeof dispose === 'function') {
      if (ctx.effect) ctx.effect(() => dispose);
      else ctx.on?.('dispose', dispose);
    }
  }
}
