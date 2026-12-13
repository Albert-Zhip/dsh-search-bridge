import {lookup} from 'node:dns/promises';
import {isIP} from 'node:net';
import http from 'node:http';
import https from 'node:https';

function publicAddress(address) {
  if (isIP(address) === 6) {
    // Only global unicast. Exclude transition and special-purpose ranges.
    const [first, second] = address.split(':').map(part => Number.parseInt(part, 16));
    return first >= 0x2000 && first <= 0x3fff && first !== 0x2002 &&
      !(first === 0x2001 && (second < 0x200 || second === 0xdb8)) && first !== 0x3fff;
  }
  if (isIP(address) !== 4) return false;
  const [a, b, c] = address.split('.').map(Number);
  return a > 0 && a < 224 && a !== 10 && a !== 127 &&
    !(a === 100 && b >= 64 && b <= 127) && !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && (b === 168 || (b === 0 && c <= 2))) &&
    !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) &&
    !(a === 203 && b === 0 && c === 113);
}

export async function validatePublicUrl(input, {lookupImpl = lookup} = {}) {
  const url = new URL(input);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Expected a public HTTP(S) URL without credentials');
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const family = isIP(hostname);
  if (!family && (!hostname.includes('.') || /\.(localhost|local|internal)$/i.test(hostname))) {
    throw new Error('Expected a public hostname');
  }
  const addresses = family ? [{address: hostname, family}] : await lookupImpl(hostname, {all: true});
  if (!addresses.length || addresses.some(({address}) => !publicAddress(address))) {
    throw new Error('URL resolves to a non-public address');
  }
  return {url, addresses};
}

export async function fetchPublic(input, {fetchImpl, lookupImpl, signal} = {}) {
  for (let redirects = 0; redirects <= 5; redirects++) {
    const {url, addresses} = await validatePublicUrl(input, {lookupImpl});
    const response = fetchImpl && fetchImpl !== globalThis.fetch
      ? await fetchImpl(url.href, {redirect: 'manual', signal})
      : await pinnedRequest(url, addresses, signal);
    const location = response.headers.get('location');
    if (![301, 302, 303, 307, 308].includes(response.status) || !location) return {response, url};
    await response.body?.cancel();
    input = new URL(location, url);
  }
  throw new Error('Too many redirects');
}

function pinnedRequest(url, addresses, signal) {
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const request = transport.get(url, {
      agent: false,
      signal,
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8'
      },
      lookup(_host, options, callback) {
        if (options.all) callback(null, addresses);
        else callback(null, addresses[0].address, addresses[0].family);
      }
    }, response => {
      const headers = new Headers(response.headers);
      const chunks = [];
      let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 4 * 1024 * 1024) response.destroy(new Error('Page exceeds 4 MiB'));
        else chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => resolve({
        status: response.statusCode,
        ok: response.statusCode >= 200 && response.statusCode < 300,
        headers,
        arrayBuffer: async () => Buffer.concat(chunks)
      }));
    });
    request.on('error', reject);
  });
}
