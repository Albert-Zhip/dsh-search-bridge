import {
  AUDIT_WORK_SELECT_FIELDS,
  extractOpenAlexAffiliations,
  fetchOpenAlexWorks,
  isFallbackableOpenAlexError,
  normalizeName,
  normalizeOpenAlexId,
  normalizeOrcid,
  openAlexHeaders,
  parseOpenAlexWork,
  resolveOpenAlexAuthor,
  withOpenAlexKey
} from './dblp.js';
import {
  fetchS2AuthorPapers,
  nameMatches,
  normalizeDoi,
  normalizeS2AuthorId,
  parseS2Paper,
  resolveS2Author
} from './s2.js';

const OPENALEX_BASE = 'https://api.openalex.org';
const shortIdOf = id => (id ?? '').replace(/^https?:\/\/openalex\.org\//i, '').toUpperCase() || null;

function topCounts(map, limit) {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit);
}

function firstAuthorAffiliation(authorship) {
  const inst = authorship?.institutions?.[0]?.display_name;
  if (inst) return inst;
  const raw = authorship?.raw_affiliation_strings?.[0];
  return raw ? String(raw).trim() : null;
}

function buildAuditCaveats(source) {
  const base = [
    'OpenAlex is_corresponding metadata is frequently omitted for IEEE and many conference proceedings; LAST author position is tracked alongside isCorresponding.',
    'recurringFirstAuthors is a co-authorship proxy rather than an official university student/alumni roster.'
  ];
  if (source === 'semanticscholar') {
    base.push('Semantic Scholar fallback lacks isCorresponding, primary_topic topicEvolution, and post-graduation alumni institution lookups.');
  }
  return base;
}

function createEmptyAudit({source, candidates, ambiguous, yearFrom, yearTo, warnings = []}) {
  const midYear = Math.floor((yearFrom + yearTo) / 2);
  const earlyRange = `${yearFrom}-${midYear}`;
  const recentRange = midYear < yearTo ? `${midYear + 1}-${yearTo}` : `${yearTo}-${yearTo}`;
  return {
    source,
    advisor: null,
    candidates,
    ambiguous,
    window: {yearFrom, yearTo, fetchedWorks: 0, totalMatchingWorks: 0},
    roleBreakdown: {last: 0, corresponding: 0, lastOrCorresponding: 0, first: 0, middle: 0, solo: 0},
    yearlyTrend: [],
    recurringFirstAuthors: [],
    frequentSeniorCoauthors: [],
    topicEvolution: {
      earlyPeriod: {range: earlyRange, topics: []},
      recentPeriod: {range: recentRange, topics: []}
    },
    warnings,
    caveats: buildAuditCaveats(source)
  };
}

function aggregateAuditEntries({
  entries,
  yearFrom,
  yearTo,
  includeAllCoauthors,
  includeS2Ids = false,
  seniorLimit = 15
}) {
  const midYear = Math.floor((yearFrom + yearTo) / 2);
  const earlyRange = `${yearFrom}-${midYear}`;
  const recentRange = midYear < yearTo ? `${midYear + 1}-${yearTo}` : `${yearTo}-${yearTo}`;

  const roleBreakdown = {last: 0, corresponding: 0, lastOrCorresponding: 0, first: 0, middle: 0, solo: 0};
  const yearMap = new Map();
  const firstAuthorMap = new Map();
  const seniorCoauthorMap = new Map();
  const earlyTopics = new Map();
  const recentTopics = new Map();

  for (const {parsed, authorships, topicName, isTarget} of entries) {
    if (!parsed) continue;

    if (parsed.isLastAuthor) roleBreakdown.last++;
    if (parsed.isCorresponding === true) roleBreakdown.corresponding++;
    if (parsed.isLastAuthor || parsed.isCorresponding === true) roleBreakdown.lastOrCorresponding++;
    if (parsed.roleTag === 'SOLO') {
      roleBreakdown.solo++;
      roleBreakdown.first++;
    } else if (parsed.isFirstAuthor) {
      roleBreakdown.first++;
    } else if (!parsed.isLastAuthor) {
      roleBreakdown.middle++;
    }

    const year = parsed.year;
    if (Number.isInteger(year)) {
      let bucket = yearMap.get(year);
      if (!bucket) {
        bucket = {year, total: 0, lastOrCorresponding: 0, first: 0, middle: 0, venueCounts: new Map()};
        yearMap.set(year, bucket);
      }
      bucket.total++;
      if (parsed.isLastAuthor || parsed.isCorresponding === true) bucket.lastOrCorresponding++;
      else if (parsed.isFirstAuthor) bucket.first++;
      else bucket.middle++;
      if (parsed.venue) {
        bucket.venueCounts.set(parsed.venue, (bucket.venueCounts.get(parsed.venue) ?? 0) + 1);
      }
      if (topicName) {
        const targetTopics = year <= midYear ? earlyTopics : recentTopics;
        targetTopics.set(topicName, (targetTopics.get(topicName) ?? 0) + 1);
      }
    }

    if (authorships.length >= 2 && (includeAllCoauthors || parsed.isLastAuthor || parsed.isCorresponding === true)) {
      const firstAuth = authorships[0];
      if (firstAuth && !isTarget(firstAuth)) {
        const firstName = firstAuth.name?.trim();
        if (firstName) {
          const key = firstAuth.openAlexId || firstAuth.semanticScholarId || normalizeName(firstName);
          let entry = firstAuthorMap.get(key);
          if (!entry) {
            entry = {
              name: firstName,
              openAlexId: firstAuth.openAlexId ?? null,
              ...(includeS2Ids ? {semanticScholarId: firstAuth.semanticScholarId ?? null} : {}),
              firstAuthorPapers: 0,
              firstYear: year ?? null,
              lastYear: year ?? null,
              venues: new Set(),
              sampleTitles: [],
              latestPaperAffiliation: null,
              latestAffiliationYear: -1,
              latestKnownInstitutions: []
            };
            firstAuthorMap.set(key, entry);
          }
          entry.firstAuthorPapers++;
          if (Number.isInteger(year)) {
            entry.firstYear = entry.firstYear === null ? year : Math.min(entry.firstYear, year);
            entry.lastYear = entry.lastYear === null ? year : Math.max(entry.lastYear, year);
          }
          if (parsed.venue) entry.venues.add(parsed.venue);
          if (parsed.title && entry.sampleTitles.length < 3 && !entry.sampleTitles.includes(parsed.title)) {
            entry.sampleTitles.push(parsed.title);
          }
          const aff = firstAuth.affiliation;
          const affYear = Number.isInteger(year) ? year : 0;
          if (aff && affYear >= entry.latestAffiliationYear) {
            entry.latestPaperAffiliation = aff;
            entry.latestAffiliationYear = affYear;
          }
        }
      }
    }

    const totalAuth = authorships.length;
    for (let i = 0; i < totalAuth; i++) {
      const coauthor = authorships[i];
      if (isTarget(coauthor)) continue;
      const coName = coauthor.name?.trim();
      if (!coName) continue;
      const key = coauthor.openAlexId || coauthor.semanticScholarId || normalizeName(coName);
      let entry = seniorCoauthorMap.get(key);
      if (!entry) {
        entry = {
          name: coName,
          openAlexId: coauthor.openAlexId ?? null,
          ...(includeS2Ids ? {semanticScholarId: coauthor.semanticScholarId ?? null} : {}),
          coauthoredCount: 0,
          timesAsLast: 0,
          timesAdvisorWasLast: 0,
          years: new Set()
        };
        seniorCoauthorMap.set(key, entry);
      }
      entry.coauthoredCount++;
      if (i === totalAuth - 1) entry.timesAsLast++;
      if (parsed.isLastAuthor) entry.timesAdvisorWasLast++;
      if (Number.isInteger(year)) entry.years.add(year);
    }
  }

  const yearlyTrend = [...yearMap.values()]
    .sort((a, b) => a.year - b.year)
    .map(({year, total, lastOrCorresponding, first, middle, venueCounts}) => ({
      year,
      total,
      lastOrCorresponding,
      first,
      middle,
      topVenues: topCounts(venueCounts, 3).map(([venue, count]) => ({venue, count}))
    }));

  const recurringFirstAuthors = [...firstAuthorMap.values()]
    .sort((a, b) =>
      b.firstAuthorPapers - a.firstAuthorPapers ||
      (b.lastYear ?? 0) - (a.lastYear ?? 0) ||
      ((b.lastYear ?? 0) - (b.firstYear ?? 0)) - ((a.lastYear ?? 0) - (a.firstYear ?? 0))
    )
    .slice(0, 30)
    .map(({venues, latestAffiliationYear: _ignored, ...item}) => ({
      ...item,
      spanYears: item.firstYear !== null && item.lastYear !== null ? (item.lastYear - item.firstYear + 1) : 0,
      venues: [...venues].slice(0, 10)
    }));

  const frequentSeniorCoauthors = [...seniorCoauthorMap.values()]
    .sort((a, b) => b.coauthoredCount - a.coauthoredCount || b.timesAsLast - a.timesAsLast)
    .slice(0, seniorLimit)
    .map(item => ({...item, years: [...item.years].sort((a, b) => a - b)}));

  return {
    roleBreakdown,
    yearlyTrend,
    recurringFirstAuthors,
    frequentSeniorCoauthors,
    topicEvolution: {
      earlyPeriod: {
        range: earlyRange,
        topics: topCounts(earlyTopics, 8).map(([topic, count]) => ({topic, count}))
      },
      recentPeriod: {
        range: recentRange,
        topics: topCounts(recentTopics, 8).map(([topic, count]) => ({topic, count}))
      }
    }
  };
}

async function auditWithSemanticScholar(
  {author, semanticScholarId, seedDoi, affiliationHint, yearFrom, yearTo, maxWorks, includeAllCoauthors, fallbackError},
  fetchImpl,
  signal
) {
  const warnings = fallbackError
    ? [`OpenAlex unavailable (${fallbackError.message}); fell back to Semantic Scholar (isCorresponding, topicEvolution, and post-graduation alumni affiliations unavailable in S2 fallback)`]
    : [];

  const {selected, candidates, ambiguous} = await resolveS2Author(
    {author, semanticScholarId, seedDoi, affiliationHint},
    fetchImpl,
    signal
  );
  if (!selected) {
    return createEmptyAudit({source: 'semanticscholar', candidates, ambiguous, yearFrom, yearTo, warnings});
  }

  const {papers, totalMatchingWorks} = await fetchS2AuthorPapers(
    {authorId: selected.semanticScholarId, yearFrom, yearTo, maxWorks},
    fetchImpl,
    signal
  );
  const advisorS2Id = selected.semanticScholarId;
  const isTarget = entry => Boolean(
    (advisorS2Id && entry.semanticScholarId && entry.semanticScholarId === advisorS2Id) ||
    nameMatches(entry.name, selected.name)
  );

  const entries = papers.map(paper => ({
    parsed: parseS2Paper(paper, {authorId: selected.semanticScholarId, authorName: selected.name}),
    authorships: (paper?.authors ?? []).map(a => ({
      name: a?.name ?? '',
      openAlexId: null,
      semanticScholarId: a?.authorId != null ? String(a.authorId) : null,
      affiliation: null
    })),
    topicName: null,
    isTarget
  }));

  const metrics = aggregateAuditEntries({
    entries,
    yearFrom,
    yearTo,
    includeAllCoauthors,
    includeS2Ids: true,
    seniorLimit: 20
  });

  return {
    source: 'semanticscholar',
    advisor: {
      name: selected.name,
      openAlexId: null,
      semanticScholarId: selected.semanticScholarId,
      orcid: null,
      worksCount: selected.worksCount,
      affiliations: selected.affiliations
    },
    candidates,
    ambiguous: false,
    window: {yearFrom, yearTo, fetchedWorks: papers.length, totalMatchingWorks},
    ...metrics,
    warnings,
    caveats: buildAuditCaveats('semanticscholar')
  };
}

export async function advisorStudentAudit(
  {
    author = '',
    openAlexId,
    orcid,
    semanticScholarId,
    seedDoi,
    affiliationHint,
    yearFrom = 2021,
    yearTo = 2026,
    maxWorks = 120,
    includeAllCoauthors = false,
    timeoutMs = 20000
  },
  {fetchImpl = globalThis.fetch} = {}
) {
  if (openAlexId === undefined && orcid === undefined && semanticScholarId === undefined &&
      (typeof author !== 'string' || !author.trim())) {
    throw new Error('author, openAlexId, orcid, or semanticScholarId is required');
  }
  if (author !== undefined && typeof author !== 'string') throw new Error('author must be a string');
  const normalizedOpenAlexId = openAlexId !== undefined ? normalizeOpenAlexId(openAlexId) : undefined;
  const normalizedOrcid = orcid !== undefined ? normalizeOrcid(orcid) : undefined;
  const normalizedS2Id = semanticScholarId !== undefined ? normalizeS2AuthorId(semanticScholarId) : undefined;
  const normalizedSeedDoi = seedDoi !== undefined ? normalizeDoi(seedDoi) : undefined;
  if ([yearFrom, yearTo].some(year => year !== undefined && !Number.isInteger(year)) ||
      (yearFrom !== undefined && yearTo !== undefined && yearFrom > yearTo)) {
    throw new Error('Invalid year range');
  }
  if (!Number.isInteger(maxWorks) || maxWorks < 1 || maxWorks > 200) {
    throw new Error('maxWorks must be an integer from 1 to 200');
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 29000) {
    throw new Error('timeoutMs must be an integer from 1 to 29000');
  }

  const signal = AbortSignal.timeout(timeoutMs);
  if (normalizedS2Id && !normalizedOpenAlexId && !normalizedOrcid) {
    return await auditWithSemanticScholar(
      {author, semanticScholarId: normalizedS2Id, seedDoi: normalizedSeedDoi, affiliationHint, yearFrom, yearTo, maxWorks, includeAllCoauthors},
      fetchImpl,
      signal
    );
  }

  let selected;
  let candidates;
  let ambiguous;
  let works;
  let totalMatchingWorks;
  try {
    ({selected, candidates, ambiguous} = await resolveOpenAlexAuthor(
      {author, openAlexId: normalizedOpenAlexId, orcid: normalizedOrcid, affiliationHint},
      fetchImpl,
      signal
    ));
    if (!selected) {
      return createEmptyAudit({source: 'openalex', candidates, ambiguous, yearFrom, yearTo});
    }
    ({works, totalMatchingWorks} = await fetchOpenAlexWorks(
      {openAlexId: selected.openAlexId, yearFrom, yearTo, maxWorks, select: AUDIT_WORK_SELECT_FIELDS},
      fetchImpl,
      signal
    ));
  } catch (oaError) {
    const canFallbackToS2 = Boolean(normalizedS2Id || normalizedSeedDoi || (typeof author === 'string' && author.trim()));
    if (signal.aborted || !isFallbackableOpenAlexError(oaError) || !canFallbackToS2) throw oaError;
    return await auditWithSemanticScholar(
      {
        author,
        semanticScholarId: normalizedS2Id,
        seedDoi: normalizedSeedDoi,
        affiliationHint,
        yearFrom,
        yearTo,
        maxWorks,
        includeAllCoauthors,
        fallbackError: oaError
      },
      fetchImpl,
      signal
    );
  }

  const advisorNormName = normalizeName(selected.name);
  const advisorIdLower = selected.openAlexId.toLowerCase();
  const isTarget = entry => Boolean(
    (advisorIdLower && entry.openAlexId && entry.openAlexId.toLowerCase() === advisorIdLower) ||
    (advisorNormName && normalizeName(entry.name ?? '') === advisorNormName)
  );

  const entries = works.map(work => ({
    parsed: parseOpenAlexWork(work, {openAlexId: selected.openAlexId, authorName: selected.name}),
    authorships: (work?.authorships ?? []).map(a => ({
      name: a?.author?.display_name ?? '',
      openAlexId: shortIdOf(a?.author?.id),
      semanticScholarId: null,
      affiliation: firstAuthorAffiliation(a)
    })),
    topicName: work?.primary_topic?.display_name ?? null,
    isTarget
  }));

  const metrics = aggregateAuditEntries({
    entries,
    yearFrom,
    yearTo,
    includeAllCoauthors,
    includeS2Ids: false,
    seniorLimit: 15
  });

  const warnings = [];
  const topIds = [...new Set(metrics.recurringFirstAuthors.slice(0, 15).map(item => item.openAlexId).filter(Boolean))];
  if (topIds.length) {
    try {
      const batchParams = withOpenAlexKey(new URLSearchParams({
        filter: `openalex_id:${topIds.join('|')}`,
        select: 'id,display_name,works_count,last_known_institutions,affiliations',
        'per-page': '25'
      }));
      const batchRes = await fetchImpl(`${OPENALEX_BASE}/authors?${batchParams}`, {signal, headers: openAlexHeaders});
      if (!batchRes.ok) {
        warnings.push(`Batched alumni lookup returned HTTP ${batchRes.status}`);
      } else {
        const batchData = await batchRes.json();
        const instById = new Map();
        for (const profile of batchData?.results ?? []) {
          const pid = shortIdOf(profile?.id);
          if (!pid) continue;
          const affInfo = extractOpenAlexAffiliations(profile);
          const best = affInfo.lastKnown.length ? affInfo.lastKnown : affInfo.allNames.slice(0, 3);
          instById.set(pid, best);
        }
        for (const student of metrics.recurringFirstAuthors) {
          if (student.openAlexId && instById.has(student.openAlexId)) {
            student.latestKnownInstitutions = instById.get(student.openAlexId);
          }
        }
      }
    } catch (error) {
      if (signal.aborted) warnings.push('Batched alumni lookup timed out');
      else warnings.push(`Batched alumni lookup failed: ${error.message}`);
    }
  }

  return {
    source: 'openalex',
    advisor: {
      name: selected.name,
      openAlexId: selected.openAlexId,
      orcid: selected.orcid,
      worksCount: selected.worksCount,
      affiliations: selected.affiliationHistory
    },
    candidates,
    ambiguous: false,
    window: {yearFrom, yearTo, fetchedWorks: works.length, totalMatchingWorks},
    ...metrics,
    warnings,
    caveats: buildAuditCaveats('openalex')
  };
}
