// Server-side proxy for Kroger's public API (Ralphs is a Kroger banner).
// Needs KROGER_CLIENT_ID and KROGER_CLIENT_SECRET set in Vercel → Project → Settings → Environment Variables.
let tok = null, exp = 0;
async function token() {
  if (tok && Date.now() < exp - 60000) return tok;
  const id = process.env.KROGER_CLIENT_ID, sec = process.env.KROGER_CLIENT_SECRET;
  if (!id || !sec) throw Object.assign(new Error('not_configured'), { code: 503 });
  const r = await fetch('https://api.kroger.com/v1/connect/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Basic ' + Buffer.from(id + ':' + sec).toString('base64') },
    body: 'grant_type=client_credentials&scope=product.compact'
  });
  if (!r.ok) throw Object.assign(new Error('auth_failed_' + r.status), { code: 502 });
  const j = await r.json(); tok = j.access_token; exp = Date.now() + (j.expires_in || 1800) * 1000; return tok;
}
async function K(path) {
  const r = await fetch('https://api.kroger.com/v1' + path, { headers: { Accept: 'application/json', Authorization: 'Bearer ' + await token() } });
  if (!r.ok) throw Object.assign(new Error('kroger_' + r.status), { code: 502 });
  return r.json();
}
module.exports = async (req, res) => {
  try {
    const q = req.query || {};
    if (q.op === 'status') { await token(); return res.status(200).json({ ok: true }); }
    if (q.op === 'locations') {
      const lat = Number(q.lat), lng = Number(q.lng), rad = Math.min(50, Number(q.r) || 20);
      if (!isFinite(lat) || !isFinite(lng)) return res.status(400).json({ error: 'bad_coords' });
      const out = [];
      for (const chain of ['RALPHS', 'FOOD4LESS']) {
        try {
          const j = await K(`/locations?filter.lat.near=${lat}&filter.lon.near=${lng}&filter.radiusInMiles=${rad}&filter.limit=50&filter.chain=${chain}`);
          for (const l of j.data || []) out.push({ id: l.locationId, chain: l.chain, name: l.name, addr: l.address && l.address.addressLine1, city: l.address && l.address.city,
            lat: l.geolocation && l.geolocation.latitude, lng: l.geolocation && l.geolocation.longitude });
        } catch (e) { if (e.message === 'not_configured') throw e; }
      }
      res.setHeader('Cache-Control', 's-maxage=86400, stale-while-revalidate=604800');
      return res.status(200).json({ stores: out });
    }
    if (q.op === 'items') {
      const loc = String(q.loc || '').replace(/[^0-9A-Za-z]/g, '').slice(0, 12);
      const terms = String(q.q || '').split('|').map(t => t.trim()).filter(t => t.length >= 2).slice(0, 40);
      if (!loc || !terms.length) return res.status(400).json({ error: 'bad_request' });
      await token();
      const items = {}; let i = 0;
      const worker = async () => {
        while (i < terms.length) {
          const t = terms[i++];
          try {
            const j = await K(`/products?filter.term=${encodeURIComponent(t.slice(0, 60))}&filter.locationId=${loc}&filter.limit=8`);
            const p = (j.data || []).find(p => p.aisleLocations && p.aisleLocations.length);
            if (p) { const a = p.aisleLocations[0];
              items[t] = { product: p.description, brand: p.brand, aisle: a.number, desc: a.description, side: a.side, shelf: a.shelfNumber, bay: a.bayNumber };
            } else items[t] = null;
          } catch (e) { items[t] = null; }
        }
      };
      await Promise.all(Array.from({ length: 5 }, worker));
      res.setHeader('Cache-Control', 's-maxage=21600, stale-while-revalidate=86400');
      return res.status(200).json({ items });
    }
    res.status(400).json({ error: 'bad_op' });
  } catch (e) { res.status(e.code || 500).json({ error: e.message }); }
};
