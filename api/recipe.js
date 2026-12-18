// Reads a recipe link and returns its title and ingredient lines.
// Recipe sites: schema.org Recipe JSON-LD (what almost every recipe site publishes).
// TikTok: the caption from the public video page (oEmbed as a fallback).
// Anything else: the page's description, split into lines for the app to sort through.
const dns = require('dns').promises;
const net = require('net');

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';
const MAX = 3_000_000;

function privateIp(ip) {
  if (net.isIPv6(ip)) return ip === '::1' || /^f[cd]/i.test(ip) || /^fe80/i.test(ip) || /^::ffff:(10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(ip);
  return /^(10\.|127\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip);
}
async function safeUrl(raw) {
  let u; try { u = new URL(raw); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) return null;
  if (u.port && !['80', '443'].includes(u.port)) return null;
  try { const addrs = await dns.lookup(u.hostname, { all: true }); if (!addrs.length || addrs.some(a => privateIp(a.address))) return null; } catch { return null; }
  return u;
}
async function get(url, depth = 0) {
  const u = await safeUrl(url); if (!u) throw Object.assign(new Error('bad_url'), { code: 400 });
  const r = await fetch(u, { redirect: 'manual', headers: { 'User-Agent': UA, Accept: 'text/html,application/json;q=0.9,*/*;q=0.8' }, signal: AbortSignal.timeout(8000) });
  if (r.status >= 300 && r.status < 400 && r.headers.get('location') && depth < 4) return get(new URL(r.headers.get('location'), u).href, depth + 1);
  if (!r.ok) throw Object.assign(new Error('fetch_' + r.status), { code: 502 });
  const buf = await r.arrayBuffer(); if (buf.byteLength > MAX) throw Object.assign(new Error('too_big'), { code: 413 });
  return { text: new TextDecoder().decode(buf), url: r.url || u.href };
}
const decode = s => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&(frac12|frac14|frac34|frac13|frac23|frac18|ndash|mdash|rsquo|lsquo|rdquo|ldquo|hellip|deg|times);/g, (_, n) => ({ frac12: '½', frac14: '¼', frac34: '¾', frac13: '⅓', frac23: '⅔', frac18: '⅛', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…', deg: '°', times: '×' })[n]).replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();

function findRecipe(node) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) { for (const n of node) { const r = findRecipe(n); if (r) return r; } return null; }
  const t = node['@type']; if ((Array.isArray(t) ? t : [t]).some(x => String(x).toLowerCase() === 'recipe') && node.recipeIngredient) return node;
  for (const k of ['@graph', 'mainEntity', 'itemListElement', 'item']) { const r = findRecipe(node[k]); if (r) return r; }
  return null;
}
function fromJsonLd(html) {
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi; let m;
  while ((m = re.exec(html))) {
    try { const r = findRecipe(JSON.parse(m[1].trim())); if (r) return { title: decode(r.name), lines: [].concat(r.recipeIngredient).map(decode).filter(Boolean) }; } catch { }
  }
  return null;
}
const meta = (html, name) => { const m = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]*content=["']([^"']*)["']`, 'i')) || html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${name}["']`, 'i')); return m ? decode(m[1]) : ''; };
const captionLines = c => String(c || '').replace(/#[\p{L}\d_]+/gu, ' ').split(/\n|•|·|\u2022|;|(?<=\D)\s*,\s*|\s-\s|\s\d+[.)]\s/u).map(s => s.trim()).filter(s => s && s.length < 90);

module.exports = async (req, res) => {
  try {
    const raw = String((req.query || {}).url || '').trim().slice(0, 600);
    if (!raw) return res.status(400).json({ error: 'missing_url' });
    const u = await safeUrl(raw); if (!u) return res.status(400).json({ error: 'bad_url' });
    const host = u.hostname.replace(/^www\./, '');
    res.setHeader('Cache-Control', 's-maxage=86400, stale-while-revalidate=604800');
    if (/(^|\.)tiktok\.com$/.test(host)) {
      // The public video page carries the caption in its embedded page data.
      let cap = '', author = '';
      try {
        const { text: page } = await get(u.href);
        const m = page.match(/<script[^>]+id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/);
        if (m) { try { const it = JSON.parse(m[1]).__DEFAULT_SCOPE__['webapp.video-detail'].itemInfo.itemStruct; cap = String(it.desc || ''); author = it.author && it.author.uniqueId || ''; } catch { } }
        if (!cap) { const d = page.match(/"desc":"((?:[^"\\]|\\.)*)"/); if (d) { try { cap = JSON.parse('"' + d[1] + '"'); } catch { } } }
      } catch { }
      if (!cap) {
        try { const { text } = await get('https://www.tiktok.com/oembed?url=' + encodeURIComponent(u.href)); const j = JSON.parse(text); cap = String(j.title || ''); author = author || j.author_name || ''; } catch { }
      }
      const first = cap.replace(/#[\p{L}\d_]+/gu, '').split(/\n|\s{2,}|\bingredients?\b/i)[0].replace(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/gu, '').trim();
      return res.status(200).json({ source: 'tiktok', title: first && first.length < 70 ? first : (author ? `@${author}` : 'TikTok recipe'), caption: cap.slice(0, 2200), lines: captionLines(cap), structured: false });
    }
    const { text: html } = await get(u.href);
    const r = fromJsonLd(html);
    if (r && r.lines.length) return res.status(200).json({ source: host, title: r.title || meta(html, 'og:title'), lines: r.lines.slice(0, 60), structured: true });
    const desc = meta(html, 'og:description') || meta(html, 'description');
    return res.status(200).json({ source: host, title: meta(html, 'og:title') || decode((html.match(/<title>([^<]*)/i) || [])[1]), caption: desc.slice(0, 2200), lines: captionLines(desc), structured: false });
  } catch (e) {
    return res.status(e.code || 500).json({ error: e.message || 'failed' });
  }
};

module.exports._parse = { fromJsonLd, captionLines };
