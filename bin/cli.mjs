#!/usr/bin/env node
import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {dblpAuthorPapers, cnFacultyProbe, advisorStudentAudit, advisorReputationProbe, render} from '../lib/index.js';
import {serve} from '../mcp/server.mjs';

export const help = [
  'dsh-search-bridge dblp ["<author>"] [--pid ...] [--openalex A...] [--orcid ...] [--s2-id ID] [--seed-doi DOI] [--affiliation "..."] [--role ALL|LAST_OR_CORRESPONDING|LAST|CORRESPONDING|FIRST] [--from YEAR] [--to YEAR] [--limit N] [--timeout MS] [--json]',
  'dsh-search-bridge faculty search "<query>" [--domains edu.cn,cas.cn] [--openalex] [--timeout MS] [--json]',
  'dsh-search-bridge faculty extract "<url>" [--max-length N] [--timeout MS] [--json]',
  'dsh-search-bridge audit ["<author>"] [--openalex A...] [--orcid ...] [--s2-id ID] [--seed-doi DOI] [--affiliation "..."] [--from YEAR] [--to YEAR] [--max-works N] [--all-coauthors] [--timeout MS] [--json]',
  'dsh-search-bridge reputation "<advisorName>" --institution "<inst>" [--english "<name>"] [--focus all|reputation|alumni|thesis] [--limit N] [--timeout MS] [--json]',
  'dsh-search-bridge mcp'
].join('\n');

export async function main(argv = process.argv.slice(2)) {
  const [command, ...args] = argv;
  if (!command || args.includes('--help') || ['-h', '--help'].includes(command)) {
    console.log(help);
    return;
  }
  if (command === 'mcp' && !args.length) return serve();
  const mode = command === 'faculty' ? args.shift() : undefined;
  const options = {json: {type: 'boolean'}, timeout: {type: 'string'}};
  if (command === 'dblp') {
    for (const option of ['pid', 'openalex', 'orcid', 's2-id', 'seed-doi', 'affiliation', 'role', 'from', 'to', 'limit']) options[option] = {type: 'string'};
  } else if (command === 'faculty' && mode === 'search') {
    options.domains = {type: 'string'};
    options.openalex = {type: 'boolean'};
  } else if (command === 'faculty' && mode === 'extract') {
    options['max-length'] = {type: 'string'};
  } else if (command === 'audit') {
    for (const option of ['openalex', 'orcid', 's2-id', 'seed-doi', 'affiliation', 'from', 'to', 'max-works']) options[option] = {type: 'string'};
    options['all-coauthors'] = {type: 'boolean'};
  } else if (command === 'reputation') {
    for (const option of ['institution', 'english', 'focus', 'limit']) options[option] = {type: 'string'};
  } else {
    throw new Error(help);
  }

  const {values, positionals} = parseArgs({args, options, allowPositionals: true});
  const number = key => {
    if (values[key] === undefined) return undefined;
    if (!/^\d+$/.test(values[key])) throw new Error('--' + key + ' requires an integer');
    return Number(values[key]);
  };

  let result;
  if (command === 'dblp') {
    if (positionals.length > 1 || (positionals.length === 0 && !values.openalex && !values.orcid && !values['s2-id'])) {
      throw new Error(help);
    }
    result = await dblpAuthorPapers({
      author: positionals[0] ?? '',
      pid: values.pid,
      openAlexId: values.openalex,
      orcid: values.orcid,
      semanticScholarId: values['s2-id'],
      seedDoi: values['seed-doi'],
      affiliationHint: values.affiliation,
      roleFilter: values.role,
      yearFrom: number('from'),
      yearTo: number('to'),
      limit: number('limit'),
      timeoutMs: number('timeout')
    });
  } else if (command === 'faculty') {
    if (positionals.length !== 1) throw new Error(help);
    const [input] = positionals;
    result = await cnFacultyProbe({
      mode,
      query: input,
      url: input,
      domains: values.domains?.split(',').map(value => value.trim()),
      openAlex: Boolean(values.openalex),
      maxLength: number('max-length'),
      timeoutMs: number('timeout')
    });
  } else if (command === 'audit') {
    if (positionals.length > 1 || (positionals.length === 0 && !values.openalex && !values.orcid && !values['s2-id'])) {
      throw new Error(help);
    }
    result = await advisorStudentAudit({
      author: positionals[0] ?? '',
      openAlexId: values.openalex,
      orcid: values.orcid,
      semanticScholarId: values['s2-id'],
      seedDoi: values['seed-doi'],
      affiliationHint: values.affiliation,
      yearFrom: number('from'),
      yearTo: number('to'),
      maxWorks: number('max-works'),
      includeAllCoauthors: Boolean(values['all-coauthors']),
      timeoutMs: number('timeout')
    });
  } else if (command === 'reputation') {
    if (positionals.length !== 1 || !values.institution) throw new Error(help);
    result = await advisorReputationProbe({
      advisorName: positionals[0],
      institution: values.institution,
      englishName: values.english,
      focus: values.focus,
      limitPerBucket: number('limit'),
      timeoutMs: number('timeout')
    });
  }

  console.log(values.json ? JSON.stringify(result, null, 2) : render(result));
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
