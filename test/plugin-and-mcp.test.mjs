import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';
import {apply, inject} from '../lib/index.js';

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));

test('DSH Cordis apply() declares tools inject, registers tools, uses fallback names on collision, and renders DSH content parts', () => {
  assert.deepEqual(inject, ['tools']);
  const registered = new Map();
  const disposed = [];
  const effects = [];

  // Pre-occupy dblp_author_papers to verify fallback naming
  registered.set('dblp_author_papers', {existing: true});

  const tools = {
    has: name => registered.has(name),
    get: name => registered.get(name),
    register: def => {
      registered.set(def.name, def);
      return () => disposed.push(def.name);
    }
  };

  const ctx = {
    tools,
    get: service => service === 'tools' ? tools : undefined,
    effect: fn => effects.push(fn)
  };

  apply(ctx, {});

  assert.ok(registered.has('bridge_dblp_author_papers'));
  assert.ok(registered.has('cn_faculty_probe'));

  const facultyTool = registered.get('cn_faculty_probe');
  assert.equal(facultyTool.isConcurrencySafe(), true);
  const rendered = facultyTool.output.render({query: 'ignored'}, {ok: true});
  assert.ok(Array.isArray(rendered));
  assert.equal(rendered[0].type, 'text');
  assert.match(rendered[0].text, /<untrusted-web-content>/);
  assert.match(rendered[0].text, /"ok": true/);

  for (const effect of effects) effect()();
  assert.deepEqual(disposed.sort(), ['bridge_dblp_author_papers', 'cn_faculty_probe']);
});

test('MCP stdio server handles initialize, tools/list, invalid tool, and drains cleanly on EOF', async () => {
  const serverPath = join(rootDir, 'mcp', 'server.mjs');
  const child = spawn(process.execPath, [serverPath], {stdio: ['pipe', 'pipe', 'pipe']});

  const requests = [
    {jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2024-11-05', capabilities: {}, clientInfo: {name: 'test', version: '1.0'}}},
    {jsonrpc: '2.0', id: 2, method: 'tools/list', params: {}},
    {jsonrpc: '2.0', id: 3, method: 'tools/call', params: {name: 'nonexistent', arguments: {}}}
  ];

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk.toString(); });
  child.stderr.on('data', chunk => { stderr += chunk.toString(); });

  for (const req of requests) {
    child.stdin.write(JSON.stringify(req) + '\n');
  }
  child.stdin.end();

  const exitCode = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });

  assert.equal(exitCode, 0, 'stderr: ' + stderr);
  const responses = stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  assert.equal(responses.length, 3);
  assert.equal(responses[0].result.serverInfo.name, 'dsh-search-bridge');
  assert.deepEqual(responses[1].result.tools.map(t => t.name).sort(), ['cn_faculty_probe', 'dblp_author_papers']);
  assert.equal(responses[2].error.code, -32602);
});
