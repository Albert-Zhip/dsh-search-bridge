import {fetchPublic} from './ssrf.js';
import {decodeEntities, plain} from './untrusted.js';

const strip = html => html.replace(/<!--[^]*?-->|<(script|style)\b[^>]*>[^]*?<\/\1\s*>/gi, '');
const links = html => [...html.matchAll(/<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([^]*?)<\/a\s*>/gi)];
export const unique = values => [...new Set(values)];
const browserHeaders = {
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8'
};
const emails = value => {
  const normalized = value
    .replace(/\s*(?:\[dot\]|\(dot\))\s*/gi, '.')
    .replace(/([\w.%+-]+)\s*(?:\[at\]|\(at\)|#)\s*([a-z\d.-]+\.[a-z]{2,}\b)/gi, '$1@$2');
  return unique((normalized.match(/[\w.%+-]+@[a-z\d.-]+\.[a-z]{2,}\b/gi) ?? []).map(email => email.toLowerCase()));
};

export function webUrl(value, base) {
  try {
    const url = new URL(decodeEntities(value), base);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

async function htmlText(response) {
  const bytes = new Uint8Array(await response.arrayBuffer());
  const head = new TextDecoder().decode(bytes.subarray(0, 8192));
  const hint = (response.headers.get('content-type') ?? '') + ' ' +
    ([...head.matchAll(/<meta\b[^>]*>/gi)].map(match => match[0]).join(' '));
  return new TextDecoder(/charset\s*=\s*["']?\s*(gb2312|gbk|gb18030)\b/i.test(hint) ? 'gb18030' : 'utf-8').decode(bytes);
}

export function bingCandidates(html) {
  return [...strip(html).matchAll(/<li\b[^>]*class=["'][^"']*\bb_algo\b[^"']*["'][^>]*>([^]*?)(?=<li\b[^>]*class=["'][^"']*\bb_algo\b|<\/ol>|$)/gi)]
    .flatMap(([, item]) => {
      const heading = /<h2\b[^>]*>([^]*?)<\/h2>/i.exec(item);
      const link = links(heading?.[1] ?? '')[0];
      if (!link) return [];
      let url = webUrl(link[1] ?? link[2] ?? link[3]);
      if (!url) return [];
      const parsed = new URL(url);
      const encoded = parsed.searchParams.get('u');
      if (/(^|\.)bing\.com$/.test(parsed.hostname) && parsed.pathname === '/ck/a' && encoded?.startsWith('a1')) {
        url = webUrl(Buffer.from(encoded.slice(2), 'base64url').toString());
        if (!url) return [];
      }
      const snippet = plain(/<p\b[^>]*>([^]*?)<\/p>/i.exec(item)?.[1] ?? '');
      const title = plain(link[4]);
      return [{title, url, snippet, emails: emails(title + ' ' + snippet)}];
    });
}

export async function bingSearch(query, {fetchImpl = globalThis.fetch, signal, host = 'cn.bing.com', extraParams = {}} = {}) {
  const params = new URLSearchParams({q: query, ...extraParams});
  const response = await fetchImpl(`https://${host}/search?` + params, {signal, headers: browserHeaders});
  if (!response.ok) throw new Error(`Bing (${host}) returned HTTP ${response.status}`);
  return bingCandidates(await htmlText(response));
}

function matchesDomain(candidateUrl, domain) {
  try {
    const hostname = new URL(candidateUrl).hostname.toLowerCase().replace(/\.$/, '');
    const target = domain.toLowerCase().replace(/\.$/, '');
    return hostname === target || hostname.endsWith('.' + target);
  } catch {
    return false;
  }
}

async function searchDomainWithFallback(query, domain, {fetchImpl, signal}) {
  const scopedQuery = `${query} site:${domain}`;
  let cnError = null;
  try {
    const cnHits = (await bingSearch(scopedQuery, {fetchImpl, signal, host: 'cn.bing.com'}))
      .filter(candidate => matchesDomain(candidate.url, domain));
    if (cnHits.length) return cnHits;
  } catch (error) {
    if (signal.aborted) throw error;
    cnError = error;
  }
  try {
    return (await bingSearch(scopedQuery, {fetchImpl, signal, host: 'www.bing.com', extraParams: {ensearch: '0'}}))
      .filter(candidate => matchesDomain(candidate.url, domain));
  } catch (wwwError) {
    if (cnError) throw cnError;
    if (signal.aborted) throw wwwError;
    return [];
  }
}

export async function cnFacultyProbe({
  mode = 'search', query, domains = ['people.ucas.edu.cn', 'edu.cn', 'cas.cn', 'ac.cn'],
  url, maxLength = 12000, openAlex = false, timeoutMs = 15000
}, {fetchImpl = globalThis.fetch, lookupImpl} = {}) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 29000) {
    throw new Error('timeoutMs must be an integer from 1 to 29000');
  }
  const signal = AbortSignal.timeout(timeoutMs);
  if (mode === 'extract') {
    if (typeof url !== 'string' || !url.trim()) throw new Error('url is required');
    if (!Number.isInteger(maxLength) || maxLength < 1 || maxLength > 100000) throw new Error('Invalid maxLength');
    const result = await fetchPublic(url, {fetchImpl, lookupImpl, signal});
    if (!result.response.ok) throw new Error('Page returned HTTP ' + result.response.status);
    const html = strip(await htmlText(result.response));
    const title = plain(/<title\b[^>]*>([^]*?)<\/title>/i.exec(html)?.[1] ?? '');
    const lines = html.split(/<\/?(?:p|div|li|h[1-6]|br|tr|section|article)\b[^>]*>|\r?\n/i).map(plain).filter(Boolean);
    const pageNoHash = result.url.origin + result.url.pathname + result.url.search;
    const academicLinks = [];
    const teamLinks = [];
    for (const [, double, single, bare, label] of links(html)) {
      const href = webUrl(double ?? single ?? bare, result.url);
      if (!href) continue;
      const link = new URL(href);
      if ((link.origin + link.pathname + link.search) === pageNoHash && link.hash) continue;
      link.hash = '';
      const cleanHref = link.href;
      const labelText = plain(label);
      if (/^(?:scholar\.google\.[a-z.]+|(?:[\w-]+\.)*(?:dblp\.org|github\.com|orcid\.org|ucas\.edu\.cn))$/i.test(link.hostname) ||
          /(^|[\W_])labs?([\W_]|$)|实验室|课题组/i.test(link.hostname + link.pathname + ' ' + labelText)) {
        academicLinks.push(cleanHref);
      }
      const pathAndLabel = link.pathname + ' ' + labelText;
      if (/(?:^|[\W_])(people|team|members?|students?|alumni|group|labs?|pubs?|publications?|papers?|recruit(?:ing)?|join|openings?)(?:$|[\W_])/i.test(pathAndLabel) ||
          /团队|成员|学生|毕业|去向|校友|招生|论著|论文|招聘|实习/.test(pathAndLabel)) {
        teamLinks.push(cleanHref);
      }
    }
    const text = lines.join('\n');
    const mailLinks = links(html).map(([, double, single, bare]) => decodeEntities(double ?? single ?? bare)).filter(href => /^mailto:/i.test(href));
    return {
      title,
      url: result.url.href,
      emails: emails(text + ' ' + mailLinks.join(' ')),
      academicLinks: unique(academicLinks),
      teamLinks: unique(teamLinks).slice(0, 40),
      admissionSignals: unique(lines.filter(line => /招生|硕导|博导|博士|硕士|直博|名额|招收/.test(line))).slice(0, 50).map(line => line.slice(0, 1000)),
      studentSignals: unique(lines.filter(line => /毕业|去向|就业|校友|Alumni|Ph\.?D|Master|在读|已毕业|入职|博后|Postdoc|延毕|国奖|优博|实习|联培|联合培养|算力|GPU|卡/i.test(line)))
        .slice(0, 60)
        .map(line => line.slice(0, 1000)),
      text: text.slice(0, maxLength)
    };
  }
  if (mode !== 'search' || typeof query !== 'string' || !query.trim()) throw new Error('search mode requires query');
  if (!Array.isArray(domains) || !domains.length || domains.some(domain => !/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(domain))) {
    throw new Error('domains must be a nonempty array of domain names');
  }
  const domainList = unique(domains).slice(0, 4);
  const sources = domainList.map(domain => searchDomainWithFallback(query, domain, {fetchImpl, signal}));
  if (openAlex) sources.push(fetchImpl('https://api.openalex.org/authors?' + new URLSearchParams({search: query, 'per-page': 5}), {signal, headers: {'user-agent': 'dsh-search-bridge/0.2.0'}}).then(async response => {
    if (!response.ok) throw new Error('OpenAlex returned HTTP ' + response.status);
    const {results = []} = await response.json();
    return results.flatMap(author => {
      const url = webUrl(author.id);
      const snippet = (author.last_known_institutions ?? []).map(item => item.display_name).filter(Boolean).join(', ');
      return url ? [{title: author.display_name, url, snippet, emails: []}] : [];
    });
  }));
  const results = await Promise.allSettled(sources);
  const warnings = results.flatMap(result => result.status === 'rejected' ? [String(result.reason)] : []);
  if (warnings.length === results.length) throw new Error(warnings.join('; '));
  const candidates = new Map();
  for (const result of results) {
    if (result.status !== 'fulfilled') continue;
    for (const candidate of result.value) {
      const key = new URL(candidate.url);
      key.hash = '';
      const previous = candidates.get(key.href);
      if (previous) previous.emails = unique([...previous.emails, ...candidate.emails]);
      else candidates.set(key.href, candidate);
    }
  }
  return {query, candidates: [...candidates.values()], warnings};
}
