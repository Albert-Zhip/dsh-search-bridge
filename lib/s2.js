import {plain} from './untrusted.js';

const S2_BASE = 'https://api.semanticscholar.org/graph/v1';
export const S2_VERSION = '0.2.1';

const list = value => value == null ? [] : Array.isArray(value) ? value : [value];
const normalizeName = value => String(value ?? '').normalize('NFKC').trim().toLowerCase();
export const compactName = value => normalizeName(value).replace(/[\s\-_.]+/g, '');

function nameVariants(author) {
  const norm = normalizeName(author);
  const base = compactName(norm);
  if (!base) return [];
  const variants = new Set([base]);
  const tokens = norm.split(/[\s,]+/).filter(Boolean);
  if (tokens.length >= 2) {
    variants.add(compactName(tokens[tokens.length - 1] + tokens.slice(0, -1).join('')));
    variants.add(compactName(tokens.slice(1).join('') + tokens[0]));
  }
  return [...variants];
}

export function nameMatches(candidateName, targetAuthor) {
  const candidateCompact = compactName(candidateName);
  if (!candidateCompact) return false;
  return nameVariants(targetAuthor).includes(candidateCompact);
}

export function s2Headers() {
  const headers = {
    'user-agent': `dsh-search-bridge/${S2_VERSION} (+https://github.com/Albert-Zhip/dsh-search-bridge)`,
    accept: 'application/json'
  };
  const apiKey = process.env.SEMANTIC_SCHOLAR_API_KEY?.trim();
  if (apiKey) headers['x-api-key'] = apiKey;
  return headers;
}

export function normalizeS2AuthorId(value) {
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) {
    throw new Error('Invalid Semantic Scholar author ID');
  }
  return value.trim();
}

export function normalizeDoi(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('Invalid DOI');
  }
  const cleaned = value.trim().replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i, '');
  if (!/^10\.\d{4,9}\/\S+$/i.test(cleaned)) {
    throw new Error('Invalid DOI');
  }
  return cleaned;
}

function sleepWithSignal(ms, signal) {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new Error('Aborted'));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error('Aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener?.('abort', onAbort, {once: true});
  });
}

function retryDelayMs(res, attempt) {
  const raw = res?.headers?.get?.('retry-after');
  if (raw !== null && raw !== undefined && /^\d+(?:\.\d+)?$/.test(String(raw).trim())) {
    return Math.min(4000, Math.max(0, Math.round(Number(raw) * 1000)));
  }
  return attempt === 0 ? 1500 : 3000;
}

export async function fetchS2Json(url, fetchImpl = globalThis.fetch, signal) {
  const headers = s2Headers();
  for (let attempt = 0; attempt <= 2; attempt++) {
    const res = await fetchImpl(url, {signal, headers});
    if (res.status === 429 && attempt < 2) {
      if (signal?.aborted) throw signal.reason ?? new Error('Aborted');
      await sleepWithSignal(retryDelayMs(res, attempt), signal);
      continue;
    }
    if (!res.ok) {
      throw new Error(`Semantic Scholar returned HTTP ${res.status}`);
    }
    return await res.json();
  }
  throw new Error('Semantic Scholar returned HTTP 429');
}

function mapS2Candidate(item) {
  const affiliations = list(item?.affiliations)
    .map(entry => typeof entry === 'string' ? entry : entry?.name)
    .filter(Boolean);
  const samplePapers = list(item?.papers)
    .slice(0, 3)
    .map(paper => ({
      title: plain(paper?.title ?? ''),
      year: Number.isInteger(paper?.year) ? paper.year : null
    }))
    .filter(paper => paper.title);
  const authorId = item?.authorId != null ? String(item.authorId) : '';
  return {
    name: item?.name ?? '',
    semanticScholarId: authorId,
    url: item?.url ?? (authorId ? `https://www.semanticscholar.org/author/${authorId}` : ''),
    worksCount: item?.paperCount ?? 0,
    hIndex: item?.hIndex ?? null,
    affiliations,
    samplePapers,
    notes: [...affiliations, ...samplePapers.map(paper => `${paper.year ?? ''}: ${paper.title}`.trim())]
  };
}

export async function resolveS2Author(
  {author = '', semanticScholarId, seedDoi, affiliationHint},
  fetchImpl = globalThis.fetch,
  signal
) {
  const authorFields = 'authorId,name,affiliations,paperCount,hIndex,url';
  if (semanticScholarId) {
    const data = await fetchS2Json(
      `${S2_BASE}/author/${semanticScholarId}?fields=${authorFields}`,
      fetchImpl,
      signal
    );
    const selected = mapS2Candidate(data);
    return {selected, candidates: [selected], ambiguous: false};
  }

  if (seedDoi) {
    const paper = await fetchS2Json(
      `${S2_BASE}/paper/DOI:${encodeURIComponent(seedDoi)}?fields=title,year,authors`,
      fetchImpl,
      signal
    );
    const paperAuthors = list(paper?.authors);
    const matches = paperAuthors.filter(item => nameMatches(item?.name ?? '', author));
    if (matches.length === 1 && matches[0]?.authorId != null) {
      const profile = await fetchS2Json(
        `${S2_BASE}/author/${String(matches[0].authorId)}?fields=${authorFields}`,
        fetchImpl,
        signal
      );
      const selected = mapS2Candidate(profile);
      return {selected, candidates: [selected], ambiguous: false};
    }
    const candidates = paperAuthors.map(item => mapS2Candidate({
      authorId: item?.authorId,
      name: item?.name,
      papers: paper?.title ? [{title: paper.title, year: paper.year}] : []
    }));
    return {selected: undefined, candidates, ambiguous: true};
  }

  const searchParams = new URLSearchParams({
    query: author,
    limit: '10',
    fields: `${authorFields},papers.title,papers.year`
  });
  const searchData = await fetchS2Json(`${S2_BASE}/author/search?${searchParams}`, fetchImpl, signal);
  const candidates = list(searchData?.data).map(mapS2Candidate);
  if (!candidates.length) {
    return {selected: undefined, candidates: [], ambiguous: false};
  }

  const exact = candidates.filter(candidate => nameMatches(candidate.name, author));
  const pool = exact.length ? exact : candidates;
  const hint = normalizeName(affiliationHint);
  const hinted = hint
    ? pool.filter(candidate => {
        const text = normalizeName([
          ...candidate.affiliations,
          ...candidate.samplePapers.map(paper => paper.title)
        ].join(' '));
        return text.includes(hint);
      })
    : [];

  const selected = hinted.length === 1
    ? hinted[0]
    : (!hinted.length && pool.length === 1 ? pool[0] : undefined);

  return {
    selected,
    candidates,
    ambiguous: !selected && pool.length > 1
  };
}

export async function fetchS2AuthorPapers(
  {authorId, yearFrom, yearTo, maxWorks = 100},
  fetchImpl = globalThis.fetch,
  signal
) {
  const fields = 'paperId,title,year,venue,authors,externalIds,publicationTypes,citationCount';
  const rawPapers = [];
  const seenIds = new Set();

  for (let page = 0; page < 3; page++) {
    const offset = page * 100;
    const params = new URLSearchParams({
      fields,
      limit: '100',
      offset: String(offset)
    });
    const data = await fetchS2Json(`${S2_BASE}/author/${authorId}/papers?${params}`, fetchImpl, signal);
    const batch = list(data?.data);
    for (const paper of batch) {
      const key = paper?.paperId ?? `${paper?.title ?? ''}::${paper?.year ?? ''}`;
      if (key && seenIds.has(key)) continue;
      if (key) seenIds.add(key);
      rawPapers.push(paper);
    }
    if (batch.length < 100 || data?.next == null) break;
  }

  const hasYearBounds = yearFrom !== undefined || yearTo !== undefined;
  const filtered = rawPapers.filter(paper => {
    const year = Number.isInteger(paper?.year) ? paper.year : null;
    if (hasYearBounds && year === null) return false;
    if (yearFrom !== undefined && year < yearFrom) return false;
    if (yearTo !== undefined && year > yearTo) return false;
    return true;
  }).sort((a, b) => (b?.year ?? 0) - (a?.year ?? 0));

  return {
    papers: filtered.slice(0, maxWorks),
    totalMatchingWorks: filtered.length
  };
}

export function parseS2Paper(paper, {authorId, authorName}) {
  const authors = list(paper?.authors);
  const targetId = authorId != null ? String(authorId) : '';
  const authorIndex = authors.findIndex(item => {
    if (targetId && item?.authorId != null && String(item.authorId) === targetId) return true;
    return nameMatches(item?.name ?? '', authorName);
  });
  const authorPosition = authorIndex + 1;
  if (!authorPosition) return null;

  const totalAuthors = authors.length;
  const isFirstAuthor = authorPosition === 1;
  const isLastAuthor = authorPosition === totalAuthors;
  const doi = paper?.externalIds?.DOI ? String(paper.externalIds.DOI).trim() : '';
  const dblp = paper?.externalIds?.DBLP ? String(paper.externalIds.DBLP).trim() : '';
  return {
    type: list(paper?.publicationTypes)[0] ?? '',
    title: plain(paper?.title ?? ''),
    year: Number.isInteger(paper?.year) ? paper.year : null,
    venue: plain(paper?.venue ?? ''),
    authors: authors.map(item => item?.name ?? '').filter(Boolean),
    authorPosition,
    totalAuthors,
    isFirstAuthor,
    isLastAuthor,
    isCorresponding: null,
    roleTag: totalAuthors === 1 ? 'SOLO' : isFirstAuthor ? 'FIRST' : isLastAuthor ? 'LAST' : 'MIDDLE',
    ee: doi ? [`https://doi.org/${doi}`] : [],
    dblpUrl: dblp ? `https://dblp.org/rec/${dblp}` : ''
  };
}
