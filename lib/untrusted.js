export function untrusted(value) {
  const content = String(value).replace(/<\/?untrusted-web-content\b[^>]*>/gi, tag => tag.replaceAll('<', '&lt;').replaceAll('>', '&gt;'));
  return '<untrusted-web-content>\n' + content + '\n</untrusted-web-content>';
}

export function decodeEntities(value) {
  const entities = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
    nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ',
    middot: '·', ndash: '–', mdash: '—', hellip: '…'
  };
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, key) => {
    const lower = key.toLowerCase();
    if (!key.startsWith('#')) return Object.hasOwn(entities, lower) ? entities[lower] : entity;
    const code = key[1].toLowerCase() === 'x' ? Number.parseInt(key.slice(2), 16) : Number(key.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });
}

export function plain(value) {
  return decodeEntities(value.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
}
