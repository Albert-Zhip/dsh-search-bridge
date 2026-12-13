import {decodeEntities, plain} from './untrusted.js';

const DBLP_BASE = 'https://dblp.org';
const OPENALEX_BASE = 'https://api.openalex.org';
const list = value => value == null ? [] : Array.isArray(value) ? value : [value];
const normalize = value => value.normalize('NFKC').trim().toLowerCase();
const stripNum = value => normalize(value.replace(/\s+\d{4}$/, ''));
const values = (xml, tag) => [...xml.matchAll(new RegExp('<' + tag + '\\b([^>]*)>([\\s\\S]*?)</' + tag + '>', 'g'))];
const pidOf = value => /^https?:\/\/dblp\.org\/pid\/([\w/-]+?)(?:\.html)?\/?$/.exec(value ?? '')?.[1];
const attr = (text, name) => decodeEntities(new RegExp('(?:^|\\s)' + name + '=["\x27]([^"\x27]*)["\x27]').exec(text)?.[1] ?? '');
const field = (xml, tag) => plain(values(xml, tag)[0]?.[2] ?? '');
const headers = {
  'user-agent': 'dsh-search-bridge/0.1.0 (+https://github.com/Albert-Zhip/dsh-search-bridge)',
  accept: 'application/json, application/xml, text/xml;q=0.9, */*;q=0.8'
};

class DblpUnavailableError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DblpUnavailableError';
  }
}

async function getDblp(fetchImpl, url, signal, expectedKind) {
  const response = await fetchImpl(url, {signal, headers});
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

async function queryDblp({author, pid, affiliationHint, yearFrom, yearTo, limit}, fetchImpl, signal) {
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
  const exact = candidates.filter(item => stripNum(item.name) === normalize(author));
  const pool = exact.length ? exact : candidates;
  const hinted = affiliationHint ? pool.filter(item => normalize(item.notes.join(' ')).includes(normalize(affiliationHint))) : [];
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
      (!resolvedPid || !entry.pid) && (normalize(entry.name) === normalize(name) || stripNum(entry.name) === stripNum(name)))) + 1;
    if (!authorPosition) return [];
    const totalAuthors = authorEntries.length;
    const isFirstAuthor = authorPosition === 1;
    const isLastAuthor = authorPosition === totalAuthors;
    return [{
      ...paper,
      year,
      authors: authorEntries.map(entry => entry.name),
      authorPosition,
      totalAuthors,
      isFirstAuthor,
      isLastAuthor,
      isCorresponding: null,
      roleTag: totalAuthors === 1 ? 'SOLO' : isFirstAuthor ? 'FIRST' : isLastAuthor ? 'LAST' : 'MIDDLE'
    }];
  }).sort((a, b) => b.year - a.year).slice(0, limit);
  return {source: 'dblp', author: name, pid: resolvedPid, candidates, papers};
}

async function queryOpenAlex({author, affiliationHint, yearFrom, yearTo, limit}, fetchImpl, signal, fallbackReason) {
  const apiKey = process.env.OPENALEX_API_KEY?.trim();
  const withKey = params => {
    if (apiKey) params.set('api_key', apiKey);
    return params;
  };
  const authorParams = withKey(new URLSearchParams({search: author, 'per-page': '10'}));
  const authorRes = await fetchImpl(OPENALEX_BASE + '/authors?' + authorParams, {signal, headers});
  if (!authorRes.ok) throw new Error(`OpenAlex authors returned HTTP ${authorRes.status}`);
  const authorData = await authorRes.json();
  const candidates = list(authorData?.results).map(item => {
    const affiliations = list(item.last_known_institutions).map(inst => inst?.display_name).filter(Boolean);
    const shortId = (item.id ?? '').replace(/^https?:\/\/openalex\.org\//i, '');
    return {
      name: item.display_name ?? '',
      openAlexId: shortId,
      url: item.id ?? '',
      worksCount: item.works_count ?? 0,
      affiliations,
      notes: affiliations
    };
  });
  if (!candidates.length) {
    return {source: 'openalex', fallbackReason, author, candidates: [], papers: []};
  }
  const exact = candidates.filter(c => normalize(c.name) === normalize(author));
  const pool = exact.length ? exact : candidates;
  const hinted = affiliationHint
    ? pool.filter(c => normalize(c.affiliations.join(' ')).includes(normalize(affiliationHint)))
    : [];
  const selected = hinted.length === 1 ? hinted[0] : (hinted.length > 1 ? hinted[0] : pool[0]);
  const filters = [`authorships.author.id:${selected.openAlexId}`];
  if (yearFrom !== undefined && yearTo !== undefined) filters.push(`publication_year:${yearFrom}-${yearTo}`);
  else if (yearFrom !== undefined) filters.push(`publication_year:>${yearFrom - 1}`);
  else if (yearTo !== undefined) filters.push(`publication_year:<${yearTo + 1}`);

  const workParams = withKey(new URLSearchParams({
    filter: filters.join(','),
    sort: 'publication_year:desc',
    'per-page': String(limit)
  }));
  const worksRes = await fetchImpl(OPENALEX_BASE + '/works?' + workParams, {signal, headers});
  if (!worksRes.ok) throw new Error(`OpenAlex works returned HTTP ${worksRes.status}`);
  const worksData = await worksRes.json();
  const papers = list(worksData?.results).flatMap(work => {
    const authorships = list(work.authorships);
    const authorIndex = authorships.findIndex(a =>
      (a?.author?.id ?? '').toLowerCase().endsWith('/' + selected.openAlexId.toLowerCase()) ||
      normalize(a?.author?.display_name ?? '') === normalize(selected.name)
    );
    const authorPosition = authorIndex + 1;
    if (!authorPosition) return [];
    const matched = authorships[authorIndex];
    const totalAuthors = authorships.length;
    const isFirstAuthor = authorPosition === 1;
    const isLastAuthor = authorPosition === totalAuthors;
    const venue = work?.primary_location?.source?.display_name ?? work?.host_venue?.display_name ?? '';
    const ee = [...new Set([work.doi, work?.primary_location?.landing_page_url].filter(Boolean))];
    return [{
      type: work.type ?? '',
      title: plain(work.title ?? work.display_name ?? ''),
      year: work.publication_year ?? null,
      venue,
      authors: authorships.map(a => a?.author?.display_name ?? '').filter(Boolean),
      authorPosition,
      totalAuthors,
      isFirstAuthor,
      isLastAuthor,
      isCorresponding: typeof matched?.is_corresponding === 'boolean' ? matched.is_corresponding : null,
      roleTag: totalAuthors === 1 ? 'SOLO' : isFirstAuthor ? 'FIRST' : isLastAuthor ? 'LAST' : 'MIDDLE',
      ee,
      dblpUrl: work.id ?? ''
    }];
  });
  return {
    source: 'openalex',
    fallbackReason,
    author: selected.name,
    openAlexId: selected.openAlexId,
    candidates,
    papers
  };
}

export async function dblpAuthorPapers(
  {author, pid, affiliationHint, yearFrom, yearTo, limit = 15, timeoutMs = 15000},
  {fetchImpl = globalThis.fetch} = {}
) {
  if (typeof author !== 'string' || !author.trim()) throw new Error('author is required');
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error('limit must be an integer from 1 to 50');
  if (pid !== undefined && !/^[\w-]+(?:\/[\w-]+)*$/.test(pid)) throw new Error('Invalid DBLP PID');
  if ([yearFrom, yearTo].some(year => year !== undefined && !Number.isInteger(year)) ||
      (yearFrom !== undefined && yearTo !== undefined && yearFrom > yearTo)) {
    throw new Error('Invalid year range');
  }
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    return await queryDblp({author, pid, affiliationHint, yearFrom, yearTo, limit}, fetchImpl, signal);
  } catch (error) {
    if (signal.aborted || !(error instanceof DblpUnavailableError)) throw error;
    return await queryOpenAlex(
      {author, affiliationHint, yearFrom, yearTo, limit},
      fetchImpl,
      signal,
      error.message + '; fell back to OpenAlex'
    );
  }
}
