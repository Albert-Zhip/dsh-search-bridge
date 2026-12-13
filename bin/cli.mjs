#!/usr/bin/env node
import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {dblpAuthorPapers, cnFacultyProbe, render} from '../lib/index.js';
import {serve} from '../mcp/server.mjs';

const help = [
  'dsh-search-bridge dblp "<author>" [--pid ...] [--affiliation "..."] [--from YEAR] [--to YEAR] [--limit N] [--json]',
  'dsh-search-bridge faculty search "<query>" [--domains edu.cn,cas.cn] [--json]',
  'dsh-search-bridge faculty extract "<url>" [--json]',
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
  const options = {json: {type: 'boolean'}};
  if (command === 'dblp') {
    for (const option of ['pid', 'affiliation', 'from', 'to', 'limit']) options[option] = {type: 'string'};
  } else if (mode === 'search') {
    options.domains = {type: 'string'};
  } else if (mode !== 'extract') {
    throw new Error(help);
  }
  const {values, positionals} = parseArgs({args, options, allowPositionals: true});
  if (positionals.length !== 1) throw new Error(help);
  const [input] = positionals;
  const number = key => {
    if (values[key] === undefined) return undefined;
    if (!/^\d+$/.test(values[key])) throw new Error('--' + key + ' requires an integer');
    return Number(values[key]);
  };
  const result = command === 'dblp'
    ? await dblpAuthorPapers({author: input, pid: values.pid, affiliationHint: values.affiliation, yearFrom: number('from'), yearTo: number('to'), limit: number('limit')})
    : await cnFacultyProbe({mode, query: input, url: input, domains: values.domains?.split(',').map(value => value.trim())});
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
