// Posting links: one clean spelling per posting, and a key for "have we seen this one?".
// Alert emails wrap job links in tracking (LinkedIn /comm/ paths, trackingId, refId,
// Indeed rc/clk redirects); the same job then arrives under several spellings.
import fs from 'node:fs';
import path from 'node:path';
import { normalizeUrl } from '../../url-key.mjs';
import { readFrontMatter } from './frontmatter.mjs';

const STRIP = [/^utm_/i, /^trk/i, /^trackingid$/i, /^refid$/i, /^gh_src$/i, /^lever-(source|origin)/i, /^fbclid$/i, /^gclid$/i, /^mc_[ce]id$/i, /^igshid$/i, /^_hs/i];
// Names the scan's own dedup (scan.mjs DEDUP_STRIP_PARAMS) also ignores. They stay in the stored
// link and only leave the comparison key, so a link the scan saved is not counted as new here.
const KEY_STRIP = new Set(['source', 'src', 'ref', 'lang', 'locale', 'language', 'rltr']);

/**
 * A clean, openable link for a posting, or null when the text is not a usable http(s) link.
 * LinkedIn and Indeed links reduce to their job id; elsewhere tracking parameters go and
 * everything that identifies the posting (path, other parameters, #/job/<id> routes) stays.
 */
export function canonicalUrl(raw) {
  const s = String(raw ?? '').trim();
  if (!s || s.length > 2000 || /[\s|<>"'`\\[\]{}]/.test(s)) return null;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (host === 'linkedin.com' || host.endsWith('.linkedin.com')) {
    const m = u.pathname.match(/\/jobs\/view\/(?:[^/]*-)?(\d{6,})\/?$/);
    const cur = u.searchParams.get('currentJobId');
    const id = m ? m[1] : cur && /^\d{6,}$/.test(cur) ? cur : null;
    return id ? `https://www.linkedin.com/jobs/view/${id}` : null;
  }
  if (host === 'indeed.com' || host.endsWith('.indeed.com')) {
    const jk = u.searchParams.get('jk') || u.searchParams.get('vjk');
    return jk && /^[\w-]{6,40}$/.test(jk) ? `https://www.indeed.com/viewjob?jk=${jk}` : null;
  }
  for (const k of [...u.searchParams.keys()]) if (STRIP.some(re => re.test(k))) u.searchParams.delete(k);
  if (!/^#\/jobs?\//i.test(u.hash)) u.hash = '';
  u.protocol = 'https:';
  return u.toString();
}

/** Comparison key: '' means "no key", which never matches anything. */
export function urlKey(raw) {
  const c = canonicalUrl(raw);
  const key = normalizeUrl(c || String(raw ?? '').trim());
  let u;
  try { u = new URL(key); } catch { return key; }
  for (const k of [...u.searchParams.keys()]) if (KEY_STRIP.has(k.toLowerCase())) u.searchParams.delete(k);
  return u.toString();
}

/**
 * Key for "the same role, reposted": company plus title without a trailing location tag.
 * Job sites carry one opening as many listings that differ only in the city in brackets
 * ("General Manager (Remote, Dallas)", "General Manager (Remote, Tampa)"), each with its own
 * link, so the link key alone lets every copy through. '' when company or title is missing.
 */
export function roleKey(company, title) {
  const norm = s => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
  let t = String(title ?? '').trim();
  for (let i = 0; i < 3 && /\([^()]*\)\s*$/.test(t); i++) t = t.replace(/\s*\([^()]*\)\s*$/, '');
  t = t.replace(/\s*[-–|,]\s*(remote|hybrid|on-?site)\b.*$/i, '');
  const c = norm(company).replace(/\b(inc|llc|ltd|co|corp|corporation|company|gmbh)\b/g, '').trim();
  const r = norm(t);
  return c && r ? `${c}|${r}` : '';
}

/** Role keys of postings that got through in the last `days` days (scan history rows carry company and title). */
export function recentRoleKeys(dataDir, days = 30, parse) {
  const keys = new Set();
  const hist = path.join(dataDir, 'data', 'scan-history.tsv');
  if (!fs.existsSync(hist)) return keys;
  const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  for (const line of fs.readFileSync(hist, 'utf8').split('\n')) {
    if (!line || line.startsWith('url\t')) continue;
    const row = parse(line);
    if (!row.first_seen || row.first_seen < since) continue;
    // Only roles that got through: a copy filtered for its location may come back as a remote one.
    if (/^skipped_/.test(row.status) && row.status !== 'skipped_repost') continue;
    const k = roleKey(row.company, row.title);
    if (k) keys.add(k);
  }
  return keys;
}

/** Every posting link already known: scan history, the pipeline, saved descriptions. */
export function seenKeys(dataDir) {
  const keys = new Set();
  const add = u => { const k = urlKey(u); if (k) keys.add(k); };
  const hist = path.join(dataDir, 'data', 'scan-history.tsv');
  if (fs.existsSync(hist)) for (const line of fs.readFileSync(hist, 'utf8').split('\n')) add(line.split('\t')[0]);
  const pipe = path.join(dataDir, 'data', 'pipeline.md');
  if (fs.existsSync(pipe)) for (const m of fs.readFileSync(pipe, 'utf8').matchAll(/^\s*- \[[ x!]\] (\S+)/gim)) add(m[1]);
  const jds = path.join(dataDir, 'jds');
  if (fs.existsSync(jds)) for (const f of fs.readdirSync(jds).filter(f => f.endsWith('.md'))) {
    try { add(readFrontMatter(path.join(jds, f)).meta.url); } catch { /* unreadable file: not a known link */ }
  }
  return keys;
}
