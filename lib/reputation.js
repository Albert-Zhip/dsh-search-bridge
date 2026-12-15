import {bingSearch, unique} from './faculty.js';

export const REPUTATION_FOCUS_VALUES = ['all', 'reputation', 'alumni', 'thesis'];

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

const ACADEMIC_CONTEXT_RE = /大学|学院|研究所|研究院|中科院|国科大|高校|导师|教授|研究员|副研|博导|硕导|博士|硕士|研究生|直博|毕业生?|校友|评价|口碑|延毕|论文|答辩|实验室|课题组|团队|学术|科研|招收|招生|university|institute|college|school|lab|group|professor|researcher|ph\.?\s*d|master|student|alumni|graduated|publication|thesis|github\.com|scholar\.google/i;

function buildContextTerms(institution, englishName) {
  const aliases = [institution.trim().toLowerCase()];
  if (/上海交通大学/.test(institution)) aliases.push('上交', '上海交大', 'sjtu');
  if (/浙江大学/.test(institution)) aliases.push('浙大', 'zju');
  if (/复旦大学/.test(institution)) aliases.push('复旦', 'fudan');
  if (/南京大学/.test(institution)) aliases.push('南大', 'nju');
  if (/中国科学技术大学|中科大/.test(institution)) aliases.push('中科大', '科大', 'ustc');
  if (/华中科技大学|华科/.test(institution)) aliases.push('华科', '华中大', 'hust');
  if (/自动化所|自动化研究所/.test(institution)) aliases.push('自动化所', 'casia');
  if (/计算所|计算技术研究所/.test(institution)) aliases.push('计算所', 'ict');
  if (/深圳先进|SIAT/i.test(institution)) aliases.push('先进院', '深理工', 'siat');
  if (typeof englishName === 'string' && englishName.trim()) {
    aliases.push(englishName.trim().toLowerCase());
  }
  return unique(aliases.filter(Boolean));
}

function buildRelevanceTerms(advisorName, englishName) {
  const terms = [advisorName.trim().toLowerCase()];
  if (typeof englishName === 'string' && englishName.trim()) {
    const normalized = englishName.trim().toLowerCase().replace(/\s+/g, ' ');
    terms.push(normalized);
    const parts = normalized.split(' ');
    if (parts.length === 2) terms.push(`${parts[1]} ${parts[0]}`);
  }
  return unique(terms.filter(Boolean));
}

function filterRelevant(candidates, nameTerms, contextTerms, requiredHost) {
  return candidates.filter(candidate => {
    if (requiredHost) {
      const host = hostOf(candidate.url);
      if (host !== requiredHost && !host.endsWith('.' + requiredHost)) return false;
    }
    const haystack = `${candidate.title ?? ''} ${candidate.snippet ?? ''} ${candidate.url ?? ''}`.toLowerCase();
    const matchesName = nameTerms.some(term => haystack.includes(term));
    if (!matchesName) return false;
    return ACADEMIC_CONTEXT_RE.test(haystack) || contextTerms.some(term => haystack.includes(term));
  });
}

async function queryWithFallback(query, {fetchImpl, signal, nameTerms, contextTerms, requiredHost}) {
  let primaryError = null;
  try {
    const wwwHits = filterRelevant(
      await bingSearch(query, {fetchImpl, signal, host: 'www.bing.com', extraParams: {ensearch: '0'}}),
      nameTerms,
      contextTerms,
      requiredHost
    );
    if (wwwHits.length) return wwwHits;
  } catch (error) {
    if (signal.aborted) throw error;
    primaryError = error;
  }
  try {
    return filterRelevant(
      await bingSearch(query, {fetchImpl, signal, host: 'cn.bing.com'}),
      nameTerms,
      contextTerms,
      requiredHost
    );
  } catch (cnError) {
    if (primaryError) throw primaryError;
    if (signal.aborted) throw cnError;
    return [];
  }
}

function dedupAndLimit(entries, limit) {
  const seen = new Map();
  for (const {query, candidate} of entries) {
    let keyHref;
    try {
      const parsed = new URL(candidate.url);
      parsed.hash = '';
      keyHref = parsed.href;
    } catch {
      continue;
    }
    if (!seen.has(keyHref)) {
      seen.set(keyHref, {
        title: candidate.title,
        url: keyHref,
        snippet: candidate.snippet,
        sourceHost: hostOf(keyHref),
        matchedQuery: query
      });
    }
  }
  return [...seen.values()].slice(0, limit);
}

function interleaveByQuery(queryGroups) {
  const mixed = [];
  const maxLen = Math.max(0, ...queryGroups.map(group => group.candidates.length));
  for (let i = 0; i < maxLen; i++) {
    for (const {query, candidates} of queryGroups) {
      if (i < candidates.length) mixed.push({query, candidate: candidates[i]});
    }
  }
  return mixed;
}

export async function advisorReputationProbe(
  {
    advisorName,
    institution,
    englishName,
    focus = 'all',
    limitPerBucket = 8,
    timeoutMs = 20000
  },
  {fetchImpl = globalThis.fetch} = {}
) {
  if (typeof advisorName !== 'string' || !advisorName.trim()) throw new Error('advisorName is required');
  if (typeof institution !== 'string' || !institution.trim()) throw new Error('institution is required');
  if (englishName !== undefined && typeof englishName !== 'string') throw new Error('englishName must be a string');
  if (!REPUTATION_FOCUS_VALUES.includes(focus)) {
    throw new Error(`Invalid focus; expected one of ${REPUTATION_FOCUS_VALUES.join(', ')}`);
  }
  if (!Number.isInteger(limitPerBucket) || limitPerBucket < 1 || limitPerBucket > 20) {
    throw new Error('limitPerBucket must be an integer from 1 to 20');
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 29000) {
    throw new Error('timeoutMs must be an integer from 1 to 29000');
  }

  const name = advisorName.trim();
  const inst = institution.trim();
  const cleanEnglish = englishName?.trim() || null;
  const nameTerms = buildRelevanceTerms(name, cleanEnglish);
  const contextTerms = buildContextTerms(inst, cleanEnglish);
  const signal = AbortSignal.timeout(timeoutMs);

  const buckets = {
    reputation: focus === 'all' || focus === 'reputation'
      ? [
          `"${name}" "${inst}" (评价 OR 口碑 OR 延毕 OR 避雷 OR 怎么样)`,
          `site:zhihu.com "${name}" "${inst}"`,
          `site:github.com "${name}" "${inst}"`
        ]
      : [],
    alumni: focus === 'all' || focus === 'alumni'
      ? [
          `"${name}" "${inst}" (毕业去向 OR 毕业生 OR 博士生 OR 博士后)`,
          ...(cleanEnglish ? [`"${cleanEnglish}" (alumni OR "Ph.D." OR graduated OR joined)`] : [])
        ]
      : [],
    thesis: focus === 'all' || focus === 'thesis'
      ? [
          `"${name}" "${inst}" (博士学位论文 OR 博士论文答辩 OR 学位论文)`,
          ...(/中科院|中国科学院|自动化所|计算所|深圳先进|CAS|CASIA|ICT|SIAT/i.test(inst)
            ? [`site:cas.cn "${name}" (学位论文 OR 博士答辩 OR 毕业生)`]
            : [])
        ]
      : []
  };

  const tasks = [];
  for (const [bucketName, queries] of Object.entries(buckets)) {
    for (const query of queries) {
      const siteMatch = /\bsite:([^\s]+)/i.exec(query);
      const requiredHost = siteMatch ? siteMatch[1].toLowerCase().replace(/^www\./, '') : null;
      tasks.push(
        queryWithFallback(query, {fetchImpl, signal, nameTerms, contextTerms, requiredHost}).then(
          candidates => ({bucketName, query, candidates}),
          error => { throw new Error(`[${bucketName}] ${error.message}`); }
        )
      );
    }
  }

  const settled = await Promise.allSettled(tasks);
  const warnings = settled.flatMap(item => item.status === 'rejected' ? [String(item.reason?.message ?? item.reason)] : []);
  const grouped = {reputation: [], alumni: [], thesis: []};
  for (const item of settled) {
    if (item.status !== 'fulfilled') continue;
    const {bucketName, query, candidates} = item.value;
    grouped[bucketName].push({query, candidates});
  }

  return {
    advisorName: name,
    institution: inst,
    englishName: cleanEnglish,
    focus,
    reputationHits: dedupAndLimit(interleaveByQuery(grouped.reputation), limitPerBucket),
    alumniHits: dedupAndLimit(interleaveByQuery(grouped.alumni), limitPerBucket),
    thesisHits: dedupAndLimit(interleaveByQuery(grouped.thesis), limitPerBucket),
    warnings,
    caveats: [
      'Anonymous forum/community search snippets are unverified third-party clues that must be corroborated via student interviews or primary pages.',
      'Relevant-name filtering reduces namesake noise, but common Chinese names should still be checked against the returned URL and snippet context.'
    ]
  };
}
