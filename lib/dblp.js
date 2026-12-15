import {decodeEntities, plain} from './untrusted.js';
import {
  fetchS2AuthorPapers,
  normalizeDoi,
  normalizeS2AuthorId,
  parseS2Paper,
  resolveS2Author
} from './s2.js';

const DBLP_BASE = 'https://dblp.org';
const OPENALEX_BASE = 'https://api.openalex.org';
export const OPENALEX_ROLES = ['ALL', 'LAST_OR_CORRESPONDING', 'LAST', 'CORRESPONDING', 'FIRST'];
export const WORK_SELECT_FIELDS = 'id,doi,title,display_name,publication_year,type,primary_location,authorships,cited_by_count';
export const AUDIT_WORK_SELECT_FIELDS = `${WORK_SELECT_FIELDS},primary_topic`;

const list = value => value == null ? [] : Array.isArray(value) ? value : [value];
export const normalizeName = value => String(value ?? '').normalize('NFKC').trim().toLowerCase();
const stripNum = value => normalizeName(String(value ?? '').replace(/\s+\d{4}$/, ''));
const values = (xml, tag) => [...xml.matchAll(new RegExp('<' + tag + '\\b([^>]*)>([\\s\\S]*?)</' + tag + '>', 'g'))];
const pidOf = value => /^https?:\/\/dblp\.org\/pid\/([\w/-]+?)(?:\.html)?\/?$/.exec(value ?? '')?.[1];
const attr = (text, name) => decodeEntities(new RegExp('(?:^|\\s)' + name + '=["\x27]([^"\x27]*)["\x27]').exec(text)?.[1] ?? '');
const field = (xml, tag) => plain(values(xml, tag)[0]?.[2] ?? '');
export const openAlexHeaders = {
  'user-agent': 'dsh-search-bridge/0.2.1 (+https://github.com/Albert-Zhip/dsh-search-bridge)',
  accept: 'application/json, application/xml, text/xml;q=0.9, */*;q=0.8'
};

export function isFallbackableOpenAlexError(error) {
  return error instanceof Error && /OpenAlex .* returned HTTP (?:429|403|5\d\d)/.test(error.message);
}

class DblpUnavailableError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DblpUnavailableError';
  }
}

export function withOpenAlexKey(params) {
  const apiKey = process.env.OPENALEX_API_KEY?.trim();
  if (apiKey) params.set('api_key', apiKey);
  return params;
}

export function normalizeOpenAlexId(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Invalid OpenAlex ID');
  const match = /^(?:https?:\/\/openalex\.org\/)?(A\d+)\/?$/i.exec(value.trim());
  if (!match) throw new Error('Invalid OpenAlex ID');
  return match[1].toUpperCase();
}

export function normalizeOrcid(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Invalid ORCID');
  const match = /^(?:https?:\/\/orcid\.org\/)?(\d{4}-\d{4}-\d{4}-\d{3}[\dX])\/?$/i.exec(value.trim());
  if (!match) throw new Error('Invalid ORCID');
  return match[1].toUpperCase();
}

export function extractOpenAlexAffiliations(item) {
  const lastKnown = list(item?.last_known_institutions)
    .map(inst => inst?.display_name)
    .filter(Boolean);
  const historyMap = new Map();
  for (const entry of list(item?.affiliations)) {
    const name = entry?.institution?.display_name;
    if (!name) continue;
    const years = list(entry?.years).filter(y => Number.isInteger(y));
    const existing = historyMap.get(name);
    if (existing) existing.years = [...new Set([...existing.years, ...years])].sort((a, b) => b - a);
    else historyMap.set(name, {name, years: [...new Set(years)].sort((a, b) => b - a)});
  }
  const history = [...historyMap.values()].sort((a, b) => (b.years[0] ?? 0) - (a.years[0] ?? 0));
  const allNames = [...new Set([...lastKnown, ...history.map(item => item.name)])];
  return {lastKnown: [...new Set(lastKnown)], allNames, history};
}

function mapOpenAlexCandidate(item) {
  const affInfo = extractOpenAlexAffiliations(item);
  const shortId = (item?.id ?? '').replace(/^https?:\/\/openalex\.org\//i, '').toUpperCase();
  const rawOrcid = item?.orcid ?? item?.ids?.orcid ?? '';
  const orcid = rawOrcid ? rawOrcid.replace(/^https?:\/\/orcid\.org\//i, '').toUpperCase() : null;
  return {
    name: item?.display_name ?? '',
    openAlexId: shortId,
    orcid,
    url: item?.id ?? '',
    worksCount: item?.works_count ?? 0,
    lastKnownInstitutions: affInfo.lastKnown,
    affiliations: affInfo.allNames,
    affiliationHistory: affInfo.history,
    notes: affInfo.allNames
  };
}

export async function resolveOpenAlexAuthor(
  {author = '', openAlexId, orcid, affiliationHint},
  fetchImpl = globalThis.fetch,
  signal
) {
  if (openAlexId) {
    const query = withOpenAlexKey(new URLSearchParams()).toString();
    const url = `${OPENALEX_BASE}/authors/${openAlexId}${query ? `?${query}` : ''}`;
    const res = await fetchImpl(url, {signal, headers: openAlexHeaders});
    if (!res.ok) throw new Error(`OpenAlex author returned HTTP ${res.status}`);
    const item = await res.json();
    const candidate = mapOpenAlexCandidate(item);
    return {selected: candidate, candidates: [candidate], ambiguous: false};
  }
  if (orcid) {
    const query = withOpenAlexKey(new URLSearchParams()).toString();
    const url = `${OPENALEX_BASE}/authors/https://orcid.org/${orcid}${query ? `?${query}` : ''}`;
    const res = await fetchImpl(url, {signal, headers: openAlexHeaders});
    if (!res.ok) throw new Error(`OpenAlex author returned HTTP ${res.status}`);
    const item = await res.json();
    const candidate = mapOpenAlexCandidate(item);
    return {selected: candidate, candidates: [candidate], ambiguous: false};
  }

  const authorParams = withOpenAlexKey(new URLSearchParams({search: author, 'per-page': '10'}));
  const authorRes = await fetchImpl(`${OPENALEX_BASE}/authors?${authorParams}`, {signal, headers: openAlexHeaders});
  if (!authorRes.ok) throw new Error(`OpenAlex authors returned HTTP ${authorRes.status}`);
  const authorData = await authorRes.json();
  const candidates = list(authorData?.results).map(mapOpenAlexCandidate);
  if (!candidates.length) {
    return {selected: undefined, candidates: [], ambiguous: false};
  }
  const exact = candidates.filter(c => normalizeName(c.name) === normalizeName(author));
  const pool = exact.length ? exact : candidates;
  const hinted = affiliationHint
    ? pool.filter(c => normalizeName(c.affiliations.join(' ')).includes(normalizeName(affiliationHint)))
    : [];
  const selected = hinted.length >= 1 ? hinted[0] : (pool.length === 1 ? pool[0] : undefined);
  return {
    selected,
    candidates,
    ambiguous: !selected && pool.length > 1
  };
}

export async function fetchOpenAlexWorks(
  {openAlexId, yearFrom, yearTo, maxWorks = 100, select = WORK_SELECT_FIELDS},
  fetchImpl = globalThis.fetch,
  signal
) {
  const filters = [`authorships.author.id:${openAlexId}`];
  if (yearFrom !== undefined && yearTo !== undefined) filters.push(`publication_year:${yearFrom}-${yearTo}`);
  else if (yearFrom !== undefined) filters.push(`publication_year:>${yearFrom - 1}`);
  else if (yearTo !== undefined) filters.push(`publication_year:<${yearTo + 1}`);

  const works = [];
  const seenIds = new Set();
  let totalMatchingWorks = null;
  const pageSize = Math.min(100, maxWorks);
  const maxPages = Math.max(1, Math.ceil(maxWorks / pageSize));

  for (let page = 1; page <= maxPages && works.length < maxWorks; page++) {
    const workParams = withOpenAlexKey(new URLSearchParams({
      filter: filters.join(','),
      sort: 'publication_year:desc',
      'per-page': String(pageSize),
      ...(select ? {select} : {}),
      ...(page > 1 ? {page: String(page)} : {})
    }));
    const worksRes = await fetchImpl(`${OPENALEX_BASE}/works?${workParams}`, {signal, headers: openAlexHeaders});
    if (!worksRes.ok) throw new Error(`OpenAlex works returned HTTP ${worksRes.status}`);
    const worksData = await worksRes.json();
    if (totalMatchingWorks === null && Number.isInteger(worksData?.meta?.count)) {
      totalMatchingWorks = worksData.meta.count;
    }
    const batch = list(worksData?.results);
    for (const work of batch) {
      const workKey = work?.id ?? `${work?.doi ?? ''}::${work?.title ?? ''}::${work?.publication_year ?? ''}`;
      if (workKey && seenIds.has(workKey)) continue;
      if (workKey) seenIds.add(workKey);
      works.push(work);
      if (works.length >= maxWorks) break;
    }
    if (batch.length < pageSize || batch.length === 0) break;
    if (totalMatchingWorks !== null && works.length >= totalMatchingWorks) break;
  }

  const sliced = works.slice(0, maxWorks);
  return {
    works: sliced,
    totalMatchingWorks: totalMatchingWorks ?? sliced.length
  };
}

export function parseOpenAlexWork(work, {openAlexId, authorName}) {
  const authorships = list(work?.authorships);
  const targetId = openAlexId ? openAlexId.toLowerCase() : '';
  const targetName = normalizeName(authorName);
  const authorIndex = authorships.findIndex(a => {
    const id = (a?.author?.id ?? '').toLowerCase();
    if (targetId && id && id.endsWith('/' + targetId)) return true;
    return Boolean(targetName) && normalizeName(a?.author?.display_name ?? '') === targetName;
  });
  const authorPosition = authorIndex + 1;
  if (!authorPosition) return null;
  const matched = authorships[authorIndex];
  const totalAuthors = authorships.length;
  const isFirstAuthor = authorPosition === 1;
  const isLastAuthor = authorPosition === totalAuthors;
  const isCorresponding = typeof matched?.is_corresponding === 'boolean' ? matched.is_corresponding : null;
  const venue = work?.primary_location?.source?.display_name ?? work?.host_venue?.display_name ?? '';
  const ee = [...new Set([work?.doi, work?.primary_location?.landing_page_url].filter(Boolean))];
  return {
    type: work?.type ?? '',
    title: plain(work?.title ?? work?.display_name ?? ''),
    year: work?.publication_year ?? null,
    venue,
    authors: authorships.map(a => a?.author?.display_name ?? '').filter(Boolean),
    authorPosition,
    totalAuthors,
    isFirstAuthor,
    isLastAuthor,
    isCorresponding,
    roleTag: totalAuthors === 1 ? 'SOLO' : isFirstAuthor ? 'FIRST' : isLastAuthor ? 'LAST' : 'MIDDLE',
    ee,
    dblpUrl: work?.id ?? ''
  };
}

function matchesRoleFilter(paper, roleFilter) {
  switch (roleFilter) {
    case 'LAST_OR_CORRESPONDING':
      return Boolean(paper.isLastAuthor || paper.isCorresponding === true);
    case 'LAST':
      return Boolean(paper.isLastAuthor);
    case 'CORRESPONDING':
      return paper.isCorresponding === true;
    case 'FIRST':
      return Boolean(paper.isFirstAuthor);
    case 'ALL':
    default:
      return true;
  }
}

async function getDblp(fetchImpl, url, signal, expectedKind) {
  const response = await fetchImpl(url, {signal, headers: openAlexHeaders});
  const contentType = response.headers?.get?.('content-type') ?? '';
  if (response.status === 202 || /text\/html/i.test(contentType)) {
    throw new DblpUnavailableError(`DBLP returned HTTP ${response.status} HTML challenge`);
  }
  if (!response.ok) {
    throw new DblpUnavailableError(`DBLP returned HTTP ${response.status}`);
  }
  const body = await response.text();
  if (/^\s*<!doctype\s+html\b|^\s*<html\b/i.test(body)) {
    throw new DblpUnavailableError('DBLP returned an HTML challenge page');
  }
  if (expectedKind === 'json') {
    try {
      return JSON.parse(body);
    } catch {
      throw new DblpUnavailableError('DBLP returned non-JSON payload');
    }
  }
  return body;
}

async function dblpSearch(fetchImpl, type, q, h, signal) {
  const url = DBLP_BASE + '/search/' + type + '/api?' + new URLSearchParams({q, format: 'json', h: String(h)});
  const data = await getDblp(fetchImpl, url, signal, 'json');
  return list(data?.result?.hits?.hit).map(hit => hit?.info).filter(Boolean);
}

function xmlPapers(xml) {
  if (!/<dblpperson\b/.test(xml) || !/<\/dblpperson>/.test(xml)) {
    throw new DblpUnavailableError('Malformed DBLP person XML');
  }
  return values(xml, 'r').flatMap(([, , record]) => {
    const entry = /^\s*<(\w+)\b([^>]*)>([\s\S]*?)<\/\1>\s*$/.exec(record);
    if (!entry) return [];
    const [, type, attributes, body] = entry;
    const key = attr(attributes, 'key');
    return [{
      type,
      title: field(body, 'title'),
      year: field(body, 'year'),
      venue: field(body, 'journal') || field(body, 'booktitle') || field(body, 'publisher') || field(body, 'school'),
      authorEntries: values(body, 'author').map(([, attrs, name]) => ({name: plain(name), pid: attr(attrs, 'pid')})),
      ee: values(body, 'ee').map(([, , url]) => plain(url)),
      dblpUrl: key ? DBLP_BASE + '/rec/' + key : ''
    }];
  });
}

async function queryDblp({author, pid, affiliationHint, roleFilter, yearFrom, yearTo, limit}, fetchImpl, signal) {
  const candidates = pid ? [] : (await dblpSearch(fetchImpl, 'author', author, 20, signal)).map(info => {
    const notes = list(info.notes?.note ?? info.notes).map(note => typeof note === 'string' ? note : note?.text).filter(Boolean);
    return {
      name: info.author ?? '',
      pid: pidOf(info.url),
      url: info.url,
      notes,
      affiliations: list(info.notes?.note).filter(note => note?.['@type'] === 'affiliation').map(note => note.text)
    };
  });
  const exact = candidates.filter(item => stripNum(item.name) === normalizeName(author));
  const pool = exact.length ? exact : candidates;
  const hinted = affiliationHint ? pool.filter(item => normalizeName(item.notes.join(' ')).includes(normalizeName(affiliationHint))) : [];
  const selected = hinted.length === 1 ? hinted[0] : pool.length === 1 ? pool[0] : undefined;
  if (!pid && pool.length > 1 && !selected) return {source: 'dblp', author, candidates, papers: [], ambiguous: true};
  const resolvedPid = pid ?? selected?.pid;
  const name = selected?.name || author;
  let records;
  if (resolvedPid) {
    try {
      records = xmlPapers(await getDblp(fetchImpl, DBLP_BASE + '/pid/' + resolvedPid + '.xml', signal, 'xml'));
    } catch (error) {
      if (signal.aborted || error instanceof DblpUnavailableError) throw error;
    }
  }
  if (!records) {
    records = (await dblpSearch(fetchImpl, 'publ', 'author:' + name.trim().replace(/\s+/g, '_') + ':', 1000, signal)).map(info => ({
      title: plain(info.title ?? ''),
      year: info.year,
      venue: info.venue ?? '',
      type: info.type ?? '',
      authorEntries: list(info.authors?.author).map(entry => typeof entry === 'string'
        ? {name: entry} : {name: entry?.text ?? '', pid: entry?.['@pid']}),
      ee: list(info.ee),
      dblpUrl: info.url ?? ''
    }));
  }
  const papers = records.flatMap(({authorEntries, ...paper}) => {
    const year = Number(paper.year);
    if (!paper.title || !year || (yearFrom !== undefined && year < yearFrom) || (yearTo !== undefined && year > yearTo)) return [];
    const authorIndex = authorEntries.findIndex(entry => resolvedPid && entry.pid === resolvedPid);
    const authorPosition = (authorIndex >= 0 ? authorIndex : authorEntries.findIndex(entry =>
      (!resolvedPid || !entry.pid) && (normalizeName(entry.name) === normalizeName(name) || stripNum(entry.name) === stripNum(name)))) + 1;
    if (!authorPosition) return [];
    const totalAuthors = authorEntries.length;
    const isFirstAuthor = authorPosition === 1;
    const isLastAuthor = authorPosition === totalAuthors;
    const item = {
      ...paper,
      year,
      authors: authorEntries.map(entry => entry.name),
      authorPosition,
      totalAuthors,
      isFirstAuthor,
      isLastAuthor,
      isCorresponding: null,
      roleTag: totalAuthors === 1 ? 'SOLO' : isFirstAuthor ? 'FIRST' : isLastAuthor ? 'LAST' : 'MIDDLE'
    };
    return matchesRoleFilter(item, roleFilter) ? [item] : [];
  }).sort((a, b) => b.year - a.year).slice(0, limit);
  return {source: 'dblp', author: name, pid: resolvedPid, candidates, papers};
}

async function queryOpenAlex(
  {author, openAlexId, orcid, affiliationHint, roleFilter, yearFrom, yearTo, limit},
  fetchImpl,
  signal,
  fallbackReason
) {
  const {selected, candidates, ambiguous} = await resolveOpenAlexAuthor(
    {author, openAlexId, orcid, affiliationHint},
    fetchImpl,
    signal
  );
  if (!selected) {
    return {
      source: 'openalex',
      fallbackReason,
      author,
      candidates,
      papers: [],
      ...(ambiguous ? {ambiguous: true} : {})
    };
  }

  const fetchMax = roleFilter === 'ALL' ? limit : 100;
  const {works} = await fetchOpenAlexWorks(
    {openAlexId: selected.openAlexId, yearFrom, yearTo, maxWorks: fetchMax, select: WORK_SELECT_FIELDS},
    fetchImpl,
    signal
  );
  const papers = works
    .map(work => parseOpenAlexWork(work, {openAlexId: selected.openAlexId, authorName: selected.name}))
    .filter(Boolean)
    .filter(paper => matchesRoleFilter(paper, roleFilter))
    .slice(0, limit);

  return {
    source: 'openalex',
    fallbackReason,
    author: selected.name,
    openAlexId: selected.openAlexId,
    ...(selected.orcid ? {orcid: selected.orcid} : {}),
    ...(roleFilter !== 'ALL' ? {roleFilter} : {}),
    candidates,
    papers
  };
}

async function querySemanticScholar(
  {author, semanticScholarId, seedDoi, affiliationHint, roleFilter, yearFrom, yearTo, limit},
  fetchImpl,
  signal,
  fallbackReason
) {
  const {selected, candidates, ambiguous} = await resolveS2Author(
    {author, semanticScholarId, seedDoi, affiliationHint},
    fetchImpl,
    signal
  );
  if (!selected) {
    return {
      source: 'semanticscholar',
      fallbackReason,
      author,
      candidates,
      papers: [],
      ...(ambiguous ? {ambiguous: true} : {})
    };
  }

  const fetchMax = roleFilter === 'ALL' ? limit : 100;
  const {papers: rawPapers} = await fetchS2AuthorPapers(
    {authorId: selected.semanticScholarId, yearFrom, yearTo, maxWorks: fetchMax},
    fetchImpl,
    signal
  );
  const papers = rawPapers
    .map(paper => parseS2Paper(paper, {authorId: selected.semanticScholarId, authorName: selected.name}))
    .filter(Boolean)
    .filter(paper => matchesRoleFilter(paper, roleFilter))
    .slice(0, limit);
  const warnings = roleFilter === 'CORRESPONDING'
    ? ['Semantic Scholar fallback does not provide isCorresponding metadata; use LAST or ALL instead']
    : [];

  return {
    source: 'semanticscholar',
    fallbackReason,
    author: selected.name,
    semanticScholarId: selected.semanticScholarId,
    ...(roleFilter !== 'ALL' ? {roleFilter} : {}),
    candidates,
    papers,
    ...(warnings.length ? {warnings} : {})
  };
}

export async function dblpAuthorPapers(
  {
    author = '',
    pid,
    openAlexId,
    orcid,
    semanticScholarId,
    seedDoi,
    affiliationHint,
    roleFilter = 'ALL',
    yearFrom,
    yearTo,
    limit = 15,
    timeoutMs = 15000
  },
  {fetchImpl = globalThis.fetch} = {}
) {
  if (openAlexId === undefined && orcid === undefined && semanticScholarId === undefined &&
      (typeof author !== 'string' || !author.trim())) {
    throw new Error('author is required unless openAlexId, orcid, or semanticScholarId is provided');
  }
  if (author !== undefined && typeof author !== 'string') throw new Error('author must be a string');
  const normalizedOpenAlexId = openAlexId !== undefined ? normalizeOpenAlexId(openAlexId) : undefined;
  const normalizedOrcid = orcid !== undefined ? normalizeOrcid(orcid) : undefined;
  const normalizedS2Id = semanticScholarId !== undefined ? normalizeS2AuthorId(semanticScholarId) : undefined;
  const normalizedSeedDoi = seedDoi !== undefined ? normalizeDoi(seedDoi) : undefined;
  if (!OPENALEX_ROLES.includes(roleFilter)) {
    throw new Error(`Invalid roleFilter; expected one of ${OPENALEX_ROLES.join(', ')}`);
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new Error('limit must be an integer from 1 to 100');
  }
  if (pid !== undefined && !/^[\w-]+(?:\/[\w-]+)*$/.test(pid)) throw new Error('Invalid DBLP PID');
  if ([yearFrom, yearTo].some(year => year !== undefined && !Number.isInteger(year)) ||
      (yearFrom !== undefined && yearTo !== undefined && yearFrom > yearTo)) {
    throw new Error('Invalid year range');
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 29000) {
    throw new Error('timeoutMs must be an integer from 1 to 29000');
  }
  const signal = AbortSignal.timeout(timeoutMs);
  if (normalizedOpenAlexId || normalizedOrcid) {
    try {
      return await queryOpenAlex(
        {author, openAlexId: normalizedOpenAlexId, orcid: normalizedOrcid, affiliationHint, roleFilter, yearFrom, yearTo, limit},
        fetchImpl,
        signal,
        normalizedOpenAlexId ? 'Direct OpenAlex ID lookup' : 'Direct ORCID lookup'
      );
    } catch (oaError) {
      const canFallbackToS2 = Boolean(normalizedS2Id || normalizedSeedDoi || (typeof author === 'string' && author.trim()));
      if (signal.aborted || !isFallbackableOpenAlexError(oaError) || !canFallbackToS2) throw oaError;
      return await querySemanticScholar(
        {author, semanticScholarId: normalizedS2Id, seedDoi: normalizedSeedDoi, affiliationHint, roleFilter, yearFrom, yearTo, limit},
        fetchImpl,
        signal,
        `${oaError.message}; fell back to Semantic Scholar`
      );
    }
  }
  if (normalizedS2Id) {
    return await querySemanticScholar(
      {author, semanticScholarId: normalizedS2Id, seedDoi: normalizedSeedDoi, affiliationHint, roleFilter, yearFrom, yearTo, limit},
      fetchImpl,
      signal,
      'Direct Semantic Scholar ID lookup'
    );
  }
  try {
    return await queryDblp({author, pid, affiliationHint, roleFilter, yearFrom, yearTo, limit}, fetchImpl, signal);
  } catch (error) {
    if (signal.aborted || !(error instanceof DblpUnavailableError)) throw error;
    const reason1 = error.message + '; fell back to OpenAlex';
    try {
      return await queryOpenAlex(
        {author, affiliationHint, roleFilter, yearFrom, yearTo, limit},
        fetchImpl,
        signal,
        reason1
      );
    } catch (oaError) {
      if (signal.aborted || !isFallbackableOpenAlexError(oaError)) throw oaError;
      return await querySemanticScholar(
        {author, semanticScholarId: normalizedS2Id, seedDoi: normalizedSeedDoi, affiliationHint, roleFilter, yearFrom, yearTo, limit},
        fetchImpl,
        signal,
        `${reason1}; ${oaError.message}; fell back to Semantic Scholar`
      );
    }
  }
}
