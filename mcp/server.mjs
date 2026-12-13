#!/usr/bin/env node
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {definitions, render} from '../lib/index.js';
import metadata from '../package.json' with {type: 'json'};

export async function serve({input = process.stdin, output = process.stdout, options} = {}) {
  const lines = createInterface({input, crlfDelay: Infinity});
  const pending = new Set();
  const send = message => new Promise((done, fail) => {
    output.write(JSON.stringify({jsonrpc: '2.0', ...message}) + '\n', error => error ? fail(error) : done());
  });
  async function handle(line) {
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      return send({id: null, error: {code: -32700, message: 'Parse error'}});
    }
    if (request?.jsonrpc !== '2.0' || typeof request.method !== 'string' ||
        (Object.hasOwn(request, 'id') && !['string', 'number'].includes(typeof request.id))) {
      return send({id: null, error: {code: -32600, message: 'Invalid request'}});
    }
    const {id, method, params} = request;
    if (id === undefined) return;
    const reply = result => send({id, result});
    switch (method) {
      case 'initialize':
        return reply({protocolVersion: '2024-11-05', capabilities: {tools: {}},
          serverInfo: {name: metadata.name, version: metadata.version}});
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({tools: definitions.map(({name, description, parameters}) => ({name, description, inputSchema: parameters}))});
      case 'tools/call': {
        const tool = definitions.find(item => item.name === params?.name);
        if (!tool) return send({id, error: {code: -32602, message: 'Unknown tool'}});
        try {
          const args = params.arguments ?? {};
          if (typeof args !== 'object' || Array.isArray(args)) throw new Error('Expected an arguments object');
          if (args.timeoutMs !== undefined && (!Number.isInteger(args.timeoutMs) || args.timeoutMs < 1 || args.timeoutMs > 29000)) {
            throw new Error('timeoutMs must be an integer from 1 to 29000');
          }
          return reply({content: [{type: 'text', text: render(await tool.execute(args, options))}]});
        } catch (error) {
          return reply({isError: true, content: [{type: 'text', text: render(error.message)}]});
        }
      }
      default:
        return send({id, error: {code: -32601, message: 'Method not found'}});
    }
  }
  for await (const line of lines) {
    if (!line.trim()) continue;
    const task = handle(line).catch(error => {
      process.stderr.write(error.message + '\n');
      process.exitCode = 1;
    });
    pending.add(task);
    void task.then(() => pending.delete(task));
  }
  await Promise.all(pending);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await serve();
