import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';
import {apply, definitions, inject} from '../lib/index.js';
import {help, main} from '../bin/cli.mjs';

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));

test('DSH Cordis apply() declares tools inject, registers all 4 tools, uses fallback names on collision, and renders DSH content parts', () => {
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
  assert.ok(registered.has('advisor_student_audit'));
  assert.ok(registered.has('advisor_reputation_probe'));

  const auditTool = registered.get('advisor_student_audit');
  assert.equal(auditTool.timeoutMs, 35000);

  const facultyTool = registered.get('cn_faculty_probe');
  assert.equal(facultyTool.isConcurrencySafe(), true);
  const rendered = facultyTool.output.render({query: 'ignored'}, {ok: true});
  assert.ok(Array.isArray(rendered));
  assert.equal(rendered[0].type, 'text');
  assert.match(rendered[0].text, /<untrusted-web-content>/);
  assert.match(rendered[0].text, /"ok": true/);

  for (const effect of effects) effect()();
  assert.deepEqual(
    disposed.sort(),
    ['advisor_reputation_probe', 'advisor_student_audit', 'bridge_dblp_author_papers', 'cn_faculty_probe']
  );
});

test('MCP stdio server handles initialize, tools/list for 4 tools, invalid tool, and drains cleanly on EOF', async () => {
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
  assert.equal(responses[0].result.serverInfo.version, '0.2.1');
  assert.deepEqual(
    responses[1].result.tools.map(t => t.name).sort(),
    ['advisor_reputation_probe', 'advisor_student_audit', 'cn_faculty_probe', 'dblp_author_papers']
  );
  assert.equal(responses[2].error.code, -32602);
});

test('CLI help exposes audit and reputation commands and validates missing arguments', async () => {
  assert.match(help, /dsh-search-bridge audit/);
  assert.match(help, /dsh-search-bridge reputation/);
  assert.match(help, /--openalex/);
  assert.match(help, /--s2-id/);
  assert.match(help, /--seed-doi/);
  await main(['--help']);
  await assert.rejects(() => main(['reputation', '高飞']), /dsh-search-bridge reputation/);
  await assert.rejects(() => main(['audit']), /dsh-search-bridge audit/);
});

test('DSH 0.3.0-rc.2 compatibility: apply() survives ToolRegistryUnavailableError on tools.get and falls back on duplicate register', () => {
  const registered = new Map();
  const disposed = [];
  const effects = [];

  const tools = {
    get() {
      const err = new Error('The selected tool registry is unavailable.');
      err.name = 'ToolRegistryUnavailableError';
      err.code = 'TOOL_REGISTRY_UNAVAILABLE';
      throw err;
    },
    register(def) {
      if (def.name === 'dblp_author_papers') {
        const err = new Error('tool "dblp_author_papers" is already registered');
        err.name = 'ToolCompositionError';
        throw err;
      }
      registered.set(def.name, def);
      return () => disposed.push(def.name);
    }
  };

  apply({tools, effect: fn => effects.push(fn)}, {});

  assert.ok(registered.has('bridge_dblp_author_papers'));
  assert.ok(registered.has('cn_faculty_probe'));
  assert.ok(registered.has('advisor_student_audit'));
  assert.ok(registered.has('advisor_reputation_probe'));

  for (const effect of effects) effect()();
  assert.deepEqual(
    disposed.sort(),
    ['advisor_reputation_probe', 'advisor_student_audit', 'bridge_dblp_author_papers', 'cn_faculty_probe']
  );
});

test('All tool parameter schemas stay within DSH 0.3.0-rc.2 supported JSON Schema subset', () => {
  const disallowed = new Set(['minimum', 'maximum', 'if', 'then', 'else']);

  function checkNode(node, path) {
    assert.equal(typeof node, 'object', `${path} must be object`);
    assert.notEqual(node, null, `${path} must not be null`);
    for (const key of Object.keys(node)) {
      assert.equal(disallowed.has(key), false, `${path}.${key} is not supported in DSH 0.3 tools schema`);
    }
    if (Object.hasOwn(node, 'enum')) {
      assert.equal(typeof node.type, 'string', `${path} with enum must declare type`);
    }
    if (node.properties) {
      for (const [prop, child] of Object.entries(node.properties)) {
        checkNode(child, `${path}.properties.${prop}`);
      }
    }
    if (node.items) checkNode(node.items, `${path}.items`);
    if (Array.isArray(node.oneOf)) {
      node.oneOf.forEach((branch, i) => checkNode(branch, `${path}.oneOf[${i}]`));
    }
  }

  for (const def of definitions) {
    checkNode(def.parameters, `${def.name}.parameters`);
  }
});
