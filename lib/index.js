import {dblpAuthorPapers} from './dblp.js';
import {cnFacultyProbe} from './faculty.js';
import {untrusted} from './untrusted.js';

export {dblpAuthorPapers, cnFacultyProbe};
export const name = 'dsh-search-bridge';
export const inject = ['tools'];
const string = {type: 'string'};
const integer = {type: 'integer'};
const timeoutMs = {type: 'integer', minimum: 1, maximum: 29000, default: 15000};
const schema = (properties, required = []) => ({type: 'object', properties, required, additionalProperties: false});
export const definitions = [
  {
    name: 'dblp_author_papers',
    description: 'Find DBLP publications and verify author order and position. Use a PID to resolve ambiguous names.',
    parameters: schema({author: string, pid: string, affiliationHint: string, yearFrom: integer, yearTo: integer,
      limit: {type: 'integer', minimum: 1, maximum: 50, default: 15}, timeoutMs}, ['author']),
    execute: dblpAuthorPapers
  },
  {
    name: 'cn_faculty_probe',
    description: 'Search for public faculty pages or extract published contacts, academic links, and admission signals.',
    parameters: {...schema({mode: {enum: ['search', 'extract'], default: 'search'}, query: string, url: string,
      domains: {type: 'array', items: string}, openAlex: {type: 'boolean'}, maxLength: integer, timeoutMs}),
      if: {properties: {mode: {const: 'extract'}}, required: ['mode']}, then: {required: ['url']}, else: {required: ['query']}},
    execute: cnFacultyProbe
  }
];

export const render = result => untrusted(JSON.stringify(result, null, 2));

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
      timeoutMs: 30000,
      isConcurrencySafe: () => true,
      execute: (args, _exec) => definition.execute(args, config)
    });
    let dispose;
    if (tools.has?.(definition.name) || tools.get?.(definition.name)) {
      dispose = register('bridge_' + definition.name);
    } else {
      try {
        dispose = register(definition.name);
      } catch (error) {
        if (!/duplicate|already|taken|exists|registered/i.test(error.message)) throw error;
        dispose = register('bridge_' + definition.name);
      }
    }
    if (typeof dispose === 'function') {
      if (ctx.effect) ctx.effect(() => dispose);
      else ctx.on?.('dispose', dispose);
    }
  }
}
