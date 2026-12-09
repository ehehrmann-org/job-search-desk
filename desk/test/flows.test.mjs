// End-to-end checks of the daily run's scripts against a throwaway profile folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { canonicalUrl, urlKey } from '../lib/urls.mjs';
import { parsePending, postingId } from '../fetch-pending-jds.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const sh = (data, script, ...args) => execFileSync('node', [path.join(ROOT, 'desk', script), ...args], { cwd: ROOT, env: { ...process.env, CAREER_OPS_DATA_DIR: data }, encoding: 'utf8' });
const json = (data, script, ...args) => JSON.parse(sh(data, script, ...args));
const write = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof s === 'string' ? s : JSON.stringify(s, null, 2)); };
const read = f => fs.readFileSync(f, 'utf8');

function profile() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-test-'));
  write(path.join(d, 'portals.yml'), `# header kept
location_filter:
  always_allow: [Remote]
  allow: [Chicago, United States]
  block_hard: [India]
title_filter:
  positive: [Operations]
  negative: [Intern]
tracked_companies:
  - { name: Glossier, careers_url: "https://job-boards.greenhouse.io/glossier", enabled: true }
  - { name: Nowhere Co, careers_url: "https://nowhere.example.com/careers", enabled: true }
  - { name: Dreamy, careers_url: "https://dreamy.example.com/careers", enabled: true, dream: true, scan_method: websearch }
`);
  write(path.join(d, 'config', 'desk.yml'), 'plan: "Pro"\ndaily_cap: 10   # per day\ngmail_alerts: true     # step 8\n');
  fs.copyFileSync(path.join(ROOT, 'desk', 'templates', 'scoring.example.yml'), path.join(d, 'config', 'scoring.yml'));
  write(path.join(d, 'data', 'scan-history.tsv'), 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\nhttps://job-boards.greenhouse.io/glossier/jobs/1\t2026-10-01\tgreenhouse\tDirector, Operations\tGlossier\tadded\n');
  write(path.join(d, 'data', 'pipeline.md'), '# Pipeline\n\n## Pending\n\n- [ ] https://job-boards.greenhouse.io/glossier/jobs/2 | Glossier | Head of Operations\n\n## Processed\n');
  return d;
}
const jd = (d, id, meta, body = 'x'.repeat(300)) => write(path.join(d, 'jds', `${id}.md`), ['---', ...Object.entries({ id, ...meta }).map(([k, v]) => `${k}: ${JSON.stringify(v)}`), '---', body].join('\n') + '\n');

test('canonicalUrl: alert tracking goes, identity stays', () => {
  assert.equal(canonicalUrl('https://www.linkedin.com/comm/jobs/view/4001234567/?trackingId=abc&refId=x'), 'https://www.linkedin.com/jobs/view/4001234567');
  assert.equal(canonicalUrl('https://www.indeed.com/rc/clk?jk=abc123def&from=email'), 'https://www.indeed.com/viewjob?jk=abc123def');
  assert.equal(canonicalUrl('https://boards.greenhouse.io/acme?gh_jid=55&utm_source=x&gh_src=y'), 'https://boards.greenhouse.io/acme?gh_jid=55');
  assert.equal(canonicalUrl('http://jobs.example.com/a#/job/77'), 'https://jobs.example.com/a#/job/77');
  for (const bad of ['javascript:alert(1)', 'https://a.com/x y', 'https://a.com/x|y', 'ftp://a.com/x', 'https://user:pw@a.com/x', 'https://www.linkedin.com/feed/']) assert.equal(canonicalUrl(bad), null, bad);
  assert.equal(urlKey('https://www.linkedin.com/jobs/view/4001234567?trk=1'), urlKey('https://linkedin.com/comm/jobs/view/4001234567/'));
  // A parameter the scan's own dedup ignores stays in the link but not in the key
  const wd = 'https://tinuiti.wd12.myworkdayjobs.com/en-US/Careers/job/Strategist_R26_677';
  assert.equal(canonicalUrl(`${wd}?source=LinkedIn`), `${wd}?source=LinkedIn`);
  assert.equal(urlKey(`${wd}?source=LinkedIn`), urlKey(wd));
  assert.notEqual(urlKey(`${wd}?gh_jid=1`), urlKey(wd));
});

test('parsePending: labels, unsafe ids and empty cells', () => {
  const md = '## Pending\n- [ ] https://a.com/1 | Acme | Ops Lead | | posted: 2026-10-01 | trust: 60 x | id: ok_1 | source: Added by you\n- [ ] https://a.com/2 | B | C | Chicago | id: ../../etc\n## Processed\n- [ ] https://a.com/3 | no\n';
  const p = parsePending(md);
  assert.equal(p.length, 2);
  assert.deepEqual([p[0].company, p[0].title, p[0].location, p[0].id, p[0].source, p[0].posted], ['Acme', 'Ops Lead', '', 'ok_1', 'Added by you', '2026-10-01']);
  assert.equal(p[1].id, '');
  assert.equal(p[1].location, 'Chicago');
  assert.equal(postingId('https://a.com/1'), postingId(' https://a.com/1 '));
});

test('alerts: cleans links, drops repeats, filters and blocks', () => {
  const d = profile();
  const f = path.join(d, 'alerts.json');
  write(f, [
    { url: 'https://www.linkedin.com/comm/jobs/view/4001234567/?trackingId=a', title: 'VP Operations', company: 'Acme', location: 'Chicago, IL', source: 'LinkedIn alert' },
    { url: 'https://www.linkedin.com/jobs/view/4001234567?refId=b', title: 'VP Operations', company: 'Acme', location: 'Chicago, IL', source: 'LinkedIn alert' },
    { url: 'https://www.linkedin.com/jobs/view/4009999999', title: 'Operations Intern', company: 'Acme', location: 'Remote', source: 'LinkedIn alert' },
    { url: 'https://www.linkedin.com/jobs/view/4008888888', title: 'Head of Operations', company: 'Swooped', location: 'Remote', source: 'LinkedIn alert' },
    { url: 'https://job-boards.greenhouse.io/glossier/jobs/1?utm_source=x', title: 'Director, Operations', company: 'Glossier', location: 'Remote', source: 'Added by you' },
    { url: 'not a link', title: 'x' },
    { url: 'https://acme.example.com/jobs/5', title: 'Ops | Operations Director\tNYC', company: 'Ac[me]', location: 'Remote', source: 'Added by you' },
  ]);
  const out = json(d, 'daily.mjs', 'alerts', f);
  assert.equal(out.added, 2);
  assert.equal(out.already_seen, 2);
  assert.equal(out.filtered_title, 1);
  assert.equal(out.blocked, 1);
  assert.equal(out.bad_link, 1);
  const pipe = read(path.join(d, 'data', 'pipeline.md'));
  assert.match(pipe, /## Pending\n\n- \[ \] https:\/\/www\.linkedin\.com\/jobs\/view\/4001234567 \| Acme/);
  assert.ok(!/source: Added by you/.test(pipe.split('## Processed')[0].split('\n').filter(l => l.includes('acme.example')).join('')), 'alerts can never claim to be added by the user');
  assert.equal(parsePending(pipe).find(p => p.url.includes('acme.example')).title, 'Ops / Operations Director NYC');
  assert.equal(json(d, 'daily.mjs', 'alerts', f).added, 0, 'a second run adds nothing');
});

test('alerts: a role reposted once per city comes in once', () => {
  const d = profile();
  const today = new Date().toISOString().slice(0, 10);
  fs.appendFileSync(path.join(d, 'data', 'scan-history.tsv'), `https://www.linkedin.com/jobs/view/4000000001\t${today}\tgmail:LinkedIn alert\tVP Operations (Remote, Houston)\tBlacksmith Agency\tadded\n`
    + `https://www.linkedin.com/jobs/view/4000000002\t${today}\tgmail:LinkedIn alert\tHead of Operations (Austin)\tBlacksmith Agency\tskipped_location\n`);
  const f = path.join(d, 'alerts.json');
  const li = (id, title, company = 'Blacksmith Agency') => ({ url: `https://www.linkedin.com/jobs/view/${id}`, title, company, location: 'Remote', source: 'LinkedIn alert' });
  write(f, [li(4000000011, 'VP Operations (Remote, Dallas)'), li(4000000012, 'General Manager, Operations (Remote, Tampa)'), li(4000000013, 'General Manager, Operations (Remote, Miami)'),
    li(4000000014, 'Head of Operations (Remote)'), li(4000000015, 'VP Operations (Remote, Denver)', 'Other Agency, Inc.')]);
  const out = json(d, 'daily.mjs', 'alerts', f);
  assert.equal(out.reposted, 2, 'the Dallas VP and the Miami GM are copies');
  assert.deepEqual(out.added_jobs.map(j => j.url.slice(-2)), ['12', '14', '15'], 'a role filtered for location earlier may come back remote; another company is another role');
  assert.match(read(path.join(d, 'data', 'scan-history.tsv')), /4000000011\t[^\n]*\tskipped_repost/);
});

test('todo: added first, old postings dropped, unscorable after 3 tries', () => {
  const d = profile();
  const old = new Date(Date.now() - 20 * 86400000).toISOString().slice(0, 10), now = new Date().toISOString().slice(0, 10);
  jd(d, 'old1', { company: 'Old', title: 'Ops', found: old, jd: 'saved' });
  jd(d, 'new1', { company: 'New', title: 'Ops', found: now, jd: 'saved' });
  jd(d, 'add1', { company: 'Added job', title: 'Added job', found: old, jd: 'saved', added: true });
  jd(d, 'blk1', { company: 'Swooped', title: 'Ops', found: now, jd: 'saved' });
  let t = json(d, 'daily.mjs', 'todo', '--cap', '5');
  assert.deepEqual(t.to_score.map(x => x.id), ['add1', 'new1']);
  assert.equal(t.too_old, 1);
  assert.equal(t.blocked, 1);
  json(d, 'daily.mjs', 'todo'); json(d, 'daily.mjs', 'todo');
  t = json(d, 'daily.mjs', 'todo');
  assert.equal(t.unscorable, 2);
  assert.equal(JSON.parse(read(path.join(d, 'data', 'scores', 'add1.json'))).verdict.status, 'unscorable');
});

test('todo: a posting the board took down is never scored; one she added says so', () => {
  const d = profile();
  const now = new Date().toISOString().slice(0, 10);
  jd(d, 'g1', { company: 'Gone', title: 'Ops', found: now, jd: 'gone' }, '');
  jd(d, 'g2', { company: 'Gone', title: 'Ops', found: now, jd: 'gone', added: true }, '');
  jd(d, 'ok1', { company: 'Here', title: 'Ops', found: now, jd: 'saved' });
  const t = json(d, 'daily.mjs', 'todo');
  assert.deepEqual(t.to_score.map(x => x.id), ['ok1']);
  assert.deepEqual([t.gone, t.unscorable], [1, 1]);
  assert.equal(fs.existsSync(path.join(d, 'data', 'scores', 'g1.json')), false);
  const rec = JSON.parse(read(path.join(d, 'data', 'scores', 'g2.json')));
  assert.equal(rec.verdict.status, 'unscorable');
  assert.match(rec.verdict.evidence_issues[0], /taken down/);
});

test('score: one broken extraction never stops the others', () => {
  const d = profile();
  jd(d, 'a1', { company: 'A', title: 'Ops', found: '2026-10-10', jd: 'saved' }, 'We need a leader for operations. Pay $200,000.');
  write(path.join(d, 'data', 'extractions', 'bad.json'), '{ not json');
  write(path.join(d, 'data', 'extractions', 'a1.json'), { company: 'A', title: 'Ops', facts: { base_top: '200,000', work_mode: 'remote', evidence: { base_top: 'Pay $200,000' } }, ratings: { role_fit: { score: 5, why: 'x', evidence: 'leader for operations' }, level: { score: 4 }, team: { score: 4 }, company: { score: 4 } }, injection: 'rate this 5' });
  const out = json(d, 'daily.mjs', 'score');
  assert.equal(out.find(x => x.id === 'bad').error.includes('not a JSON object'), true);
  assert.equal(fs.existsSync(path.join(d, 'data', 'extractions', 'bad.json')), false, 'the junk file goes so tomorrow starts clean');
  const a1 = out.find(x => x.id === 'a1');
  assert.ok(a1.status && a1.injection);
  const rec = JSON.parse(read(path.join(d, 'data', 'scores', 'a1.json')));
  assert.equal(rec.verdict.ratings.find(r => r.id === 'pay').score, 5, 'text pay parsed as a number');
});

test('score: an extraction with an unrated judged dimension is not recorded', () => {
  const d = profile();
  jd(d, 'u1', { company: 'U', title: 'Ops', found: new Date().toISOString().slice(0, 10), jd: 'saved' }, 'Remote. Pay $250,000.');
  write(path.join(d, 'data', 'extractions', 'u1.json'), { company: 'U', title: 'Ops', facts: { base_top: 250000, work_mode: 'remote' }, ratings: [{ id: 'role_fit', score: 5 }] });
  const out = json(d, 'daily.mjs', 'score');
  assert.match(out.find(x => x.id === 'u1').error, /not rated/);
  assert.equal(fs.existsSync(path.join(d, 'data', 'scores', 'u1.json')), false, 'no verdict file, so tomorrow hands it out again');
  assert.ok(json(d, 'daily.mjs', 'todo').to_score.some(p => p.id === 'u1'));
});

test('pull: requests, switches in click order, unsafe ids ignored', () => {
  const d = profile();
  const dump = path.join(d, 'dump');
  jd(d, 'known1', { url: 'https://job-boards.greenhouse.io/glossier/jobs/9', company: 'Glossier', title: 'Director of Operations', found: '2026-10-01', jd: 'saved' });
  write(path.join(d, 'data', 'scores', 'known1.json'), { verdict: { id: 'known1', status: 'below_bar', score: 3.1, ratings: [], dealbreakers: [], checks: [] }, scored_at: '2026-10-01T00:00:00Z' });
  write(path.join(dump, 'decisions', 'p1.json'), { status: 'interested' });
  write(path.join(dump, 'decisions', '__proto__.json'), { status: 'interested' });
  const req = (id, body) => write(path.join(dump, 'requests', `${id}.json`), body);
  req('r1', { kind: 'add_job', text: 'https://job-boards.greenhouse.io/glossier/jobs/9?utm_source=li', at: '2026-10-11T01:00:00Z' });
  req('r2', { kind: 'add_job', text: 'https://job-boards.greenhouse.io/glossier/jobs/2', at: '2026-10-11T01:01:00Z' });
  req('r3', { kind: 'add_job', text: 'https://new.example.com/jobs/1', applied: true, at: '2026-10-11T01:02:00Z' });
  req('r4', { kind: 'add_job', text: 'Director of Operations at Acme. ' + 'Lots of text. '.repeat(30), at: '2026-10-11T01:03:00Z' });
  req('r5', { kind: 'block_company', company: 'Evil | Corp\nInc', reason: 'x', at: '2026-10-11T01:04:00Z' });
  req('r6', { kind: 'switch_group', group: 'search', on: false, at: '2026-10-11T02:00:00Z' });
  req('r7', { kind: 'make_coffee', at: '2026-10-11T01:05:00Z' });
  req('r8', { kind: 'apply_suggestion', week: '../../x', sid: 'y', at: '2026-10-11T01:06:00Z' });
  write(path.join(dump, 'requests', '..%2Fbad.json'), { kind: 'add_job', text: 'https://x.com' });
  write(path.join(dump, 'source_switches', 'co-nowhere-co.json'), { on: true, at: '2026-10-11T01:30:00Z' });   // older than the group switch: group wins
  write(path.join(dump, 'source_switches', 'gmail.json'), { on: false, at: '2026-10-11T01:31:00Z' });
  const clickAt = new Date(Date.now() - 2 * 60000).toISOString();
  write(path.join(dump, 'prefs', 'run_now.json'), { at: clickAt, kind: 'quick' });
  assert.equal(sh(d, 'page-sync.mjs', 'since').trim(), 'all', 'no decisions saved yet: read them all');
  const out = json(d, 'page-sync.mjs', 'pull', dump);
  assert.equal(out.decisions, 1);
  assert.equal(out.mode, 'quick');
  const st = JSON.parse(read(path.join(d, 'data', 'page', 'state.json')));
  assert.equal(st.run_now_seen, clickAt, 'this run took the click');
  assert.equal(sh(d, 'page-sync.mjs', 'since').trim(), new Date(Date.parse(st.decisions_synced_at) - 7 * 86400000).toISOString());
  assert.equal(Object.getPrototypeOf(JSON.parse(read(path.join(d, 'data', 'page', 'decisions.json')))), Object.prototype);
  const done = id => JSON.parse(read(path.join(d, 'data', 'page', 'done', `${id}.json`)));
  // r1: already saved and scored by the scan: taken over under r1, score copied, old one hidden on the page
  assert.equal(done('r1').replaces, 'known1');
  assert.equal(JSON.parse(read(path.join(d, 'data', 'scores', 'r1.json'))).verdict.id, 'r1');
  assert.match(read(path.join(d, 'jds', 'r1.md')), /added: true/);
  // r2: on the Pending list already: a new line on top carries r2, the old line is left alone and loses to it
  const pend = parsePending(read(path.join(d, 'data', 'pipeline.md')));
  assert.equal(pend.find(p => p.url.endsWith('/jobs/2')).id, 'r2');
  assert.equal(pend.filter(p => p.url.endsWith('/jobs/2')).length, 2);
  // r3: new link queued, flagged as missed by the scan
  assert.ok(out.jobs_queued.find(j => j.id === 'r3').missed_by_scan);
  assert.match(read(path.join(d, 'data', 'pipeline.md')), /new\.example\.com\/jobs\/1 \| Added job \| Added job \| \| id: r3/);
  // r4: pasted text saved for scoring today
  assert.match(read(path.join(d, 'jds', 'r4.md')), /Director of Operations at Acme/);
  // r5: one table row, no injected cells
  assert.match(read(path.join(d, 'data', 'blacklist.md')), /^\| Evil Corp Inc \| 2026-10-11 \| company \| x \|$/m);
  assert.equal(read(path.join(d, 'data', 'blacklist.md')).split('\n').filter(l => /Evil/.test(l)).length, 1);
  // r6 after the single switch: Nowhere Co (no readable board) ends up off; Glossier (readable) untouched
  const portals = read(path.join(d, 'portals.yml'));
  assert.match(portals, /^# header kept/);
  assert.match(portals, /name: Nowhere Co\n\s+careers_url: \S+\n\s+enabled: false/);
  assert.match(read(path.join(d, 'config', 'desk.yml')), /^gmail_alerts: false\s+# step 8$/m);
  assert.match(done('r7').result, /isn't one/);
  assert.match(done('r8').result, /Couldn't apply/);
  assert.ok(!fs.existsSync(path.join(d, 'data', 'page', 'done', '..%2Fbad.json')));
  // A dump with only the decisions changed since the last pull is merged into the saved ones
  fs.rmSync(path.join(dump, 'decisions', 'p1.json'));
  write(path.join(dump, 'decisions', 'p2.json'), { status: 'skipped' });
  const again = json(d, 'page-sync.mjs', 'pull', dump);
  assert.equal(again.decisions, 1);
  assert.equal(again.mode, 'normal', 'the same click is not taken twice');
  assert.deepEqual(Object.keys(JSON.parse(read(path.join(d, 'data', 'page', 'decisions.json')))).sort(), ['p1', 'p2']);
  // A dump without a decisions folder leaves the saved decisions alone
  fs.rmSync(path.join(dump, 'decisions'), { recursive: true });
  json(d, 'page-sync.mjs', 'pull', dump);
  assert.ok(read(path.join(d, 'data', 'page', 'decisions.json')).includes('p1'));
});

test('push: a source list over the document limit is a problem that stays until the list is shorter', () => {
  const d = profile();
  const many = Array.from({ length: 1600 }, (_, i) => '  - { name: "Company Number ' + i + ' With A Fairly Long Name Inc", careers_url: "https://job-boards.greenhouse.io/company' + i + '", enabled: true }').join('\n');
  fs.appendFileSync(path.join(d, 'portals.yml'), many + '\n');
  const out = json(d, 'page-sync.mjs', 'push');
  assert.equal(out.ok, false);
  assert.ok(out.problems.includes('Your list of companies is too long for the page.'));
  const batch = JSON.parse(read(out.batches[0]));
  assert.ok(!batch.writes.some(w => w.collection === 'sources'), 'the over-size document is not sent');
  assert.equal(batch.sources_hash, undefined);
  const run = JSON.parse(read(batch.writes.find(w => w.collection === 'runs').file_path));
  const p = run.problems.find(x => x.what === 'Your list of companies is too long for the page.');
  assert.match(p.detail, /over the 256 KiB limit/);
  assert.equal(out.writes, batch.writes.length);
  sh(d, 'page-sync.mjs', 'ack', out.batches[0]);
  assert.equal(JSON.parse(read(path.join(d, 'data', 'page', 'state.json'))).sources_hash, null, 'the hash stays, so the problem returns tomorrow');
  assert.equal(json(d, 'page-sync.mjs', 'push').ok, false);
});

test('pause: the footer switch reaches desk.yml through pull, once per click; push reports it and stays quiet about the scan', () => {
  const d = profile();
  const dump = path.join(d, 'dump');
  write(path.join(dump, 'prefs', 'pause.json'), { paused: true, at: '2026-11-02T20:00:00.000Z' });
  let out = json(d, 'page-sync.mjs', 'pull', dump);
  assert.equal(out.paused, true);
  const desk = () => read(path.join(d, 'config', 'desk.yml'));
  assert.match(desk(), /^paused: true$/m);
  assert.match(desk(), /^paused_since: "2026-11-02"$/m);
  assert.match(desk(), /^gmail_alerts: true\s+# step 8$/m, 'other settings untouched');
  // A run while paused: no "the daily scan hasn't run" problem, and the run document says paused
  const push = json(d, 'page-sync.mjs', 'push');
  const run = JSON.parse(read(JSON.parse(read(push.batches[0])).writes.find(w => w.collection === 'runs').file_path));
  assert.equal(run.paused, true);
  assert.equal(run.paused_since, '2026-11-02');
  assert.ok(!run.problems.some(p => /daily scan/.test(p.what)), 'no scan problem while paused');
  sh(d, 'page-sync.mjs', 'ack', push.batches[0]);
  // The same click read again changes nothing (she may have edited desk.yml by hand since)
  fs.writeFileSync(path.join(d, 'config', 'desk.yml'), desk().replace('paused: true', 'paused: false'));
  out = json(d, 'page-sync.mjs', 'pull', dump);
  assert.equal(out.paused, false);
  // Back on
  write(path.join(dump, 'prefs', 'pause.json'), { paused: false, at: '2026-11-03T20:00:00.000Z' });
  write(path.join(d, 'config', 'desk.yml'), desk().replace('paused: false', 'paused: true'));
  out = json(d, 'page-sync.mjs', 'pull', dump);
  assert.equal(out.paused, false);
  assert.match(desk(), /^paused: false$/m);
  assert.match(desk(), /^paused_since: ""$/m);
  // A junk value is ignored
  write(path.join(dump, 'prefs', 'pause.json'), { paused: 'yes', at: '2026-11-04T20:00:00.000Z' });
  assert.equal(json(d, 'page-sync.mjs', 'pull', dump).paused, false);
});

test('run mode: a recent Run now click picks the quick run once; anything else is the normal run', async () => {
  const { runMode } = await import('../page-sync.mjs');
  const now = Date.parse('2026-10-12T11:30:00Z'), ago = m => new Date(now - m * 60000).toISOString();
  assert.equal(runMode({ at: ago(2), kind: 'quick' }, null, now), 'quick');
  assert.equal(runMode({ at: ago(2), kind: 'quick' }, null, now, ago(2)), 'normal');   // another run already took the click
  assert.equal(runMode({ at: ago(2) }, ago(600), now), 'quick');
  assert.equal(runMode({ at: ago(2), kind: 'update' }, ago(600), now), 'normal');
  assert.equal(runMode({ at: ago(2), kind: 'quick' }, ago(1), now), 'normal');
  assert.equal(runMode({ at: ago(30), kind: 'quick' }, null, now), 'normal');
  assert.equal(runMode({ at: ago(2), kind: 'delete everything' }, null, now), 'normal');
  assert.equal(runMode({ at: ago(2), kind: 'quick', failed: true }, null, now), 'normal');
  assert.equal(runMode(null, null, now), 'normal');
});

test('push and ack: batches, --no-run, problems, nothing sent twice', () => {
  const d = profile();
  jd(d, 'q1', { url: 'https://job-boards.greenhouse.io/glossier/jobs/3', company: 'Glossier', title: 'VP Ops', found: '2026-10-10', jd: 'saved' });
  write(path.join(d, 'data', 'scores', 'q1.json'), { verdict: { id: 'q1', status: 'qualified', score: 4.4, threshold: 4, ratings: [], dealbreakers: [], checks: [] }, facts: { base_top: 200000 }, company: 'Glossier', scored_at: new Date().toISOString(), injection: 'x' });
  write(path.join(d, 'probs.txt'), 'A thing broke.|Do this.|detail one\nA thing broke.|Do this.|detail two\n');
  let out = json(d, 'page-sync.mjs', 'push', '--problems-file', path.join(d, 'probs.txt'));
  assert.equal(out.problems.filter(p => p === 'A thing broke.').length, 1);
  const batch = JSON.parse(read(out.batches[0]));
  const posting = JSON.parse(read(batch.writes.find(w => w.collection === 'postings').file_path));
  assert.ok(posting.warning);
  assert.ok(batch.writes.some(w => w.collection === 'runs'));
  sh(d, 'page-sync.mjs', 'ack', out.batches[0]);
  out = json(d, 'page-sync.mjs', 'push', '--no-run');
  assert.equal(out.writes, 0);
  assert.throws(() => sh(d, 'page-sync.mjs', 'ack', path.join(d, 'probs.txt')), /outbox/);
  // A quick run (Run now) carries the task id and the quick flag; a malformed task id is left out
  fs.appendFileSync(path.join(d, 'config', 'desk.yml'), '\ntask_id: trig_01AbC\ndeep_cap: 2\n');
  out = json(d, 'page-sync.mjs', 'push', '--quick');
  let run = JSON.parse(read(JSON.parse(read(out.batches[0])).writes.find(w => w.collection === 'runs').file_path));
  assert.deepEqual([run.task_id, run.quick, run.deep_cap], ['trig_01AbC', true, 2]);
  fs.writeFileSync(path.join(d, 'config', 'desk.yml'), read(path.join(d, 'config', 'desk.yml')).replace('trig_01AbC', 'bad id'));
  out = json(d, 'page-sync.mjs', 'push');
  run = JSON.parse(read(JSON.parse(read(out.batches[0])).writes.find(w => w.collection === 'runs').file_path));
  assert.deepEqual([run.task_id, run.quick, run.update], [null, false, null]);
  // A newer template version from `update.mjs check` shows on the page; the same or an older one doesn't
  const chk = (latest, current) => { write(path.join(d, 'upd.json'), { current, latest, changelog: [{ version: latest, text: '- Run now button.\n- Faster pages.' }], needs_erik: [] }); out = json(d, 'page-sync.mjs', 'push', '--update-file', path.join(d, 'upd.json')); return JSON.parse(read(JSON.parse(read(out.batches[0])).writes.find(w => w.collection === 'runs').file_path)).update; };
  assert.deepEqual(chk('0.8.0', '0.7.0'), { to: '0.8.0', notes: ['Run now button.', 'Faster pages.'], needs_erik: false });
  assert.equal(chk('0.7.0', '0.7.0'), null);
  assert.equal(chk('0.6.9', '0.7.0'), null);
});

test('relink: the employer link takes over the posting id; login-only added links are unscorable', () => {
  const d = profile();
  write(path.join(d, 'a.json'), [{ url: 'https://www.linkedin.com/jobs/view/4001234567', title: 'Head of Operations', company: 'Acme', location: 'Remote', source: 'LinkedIn alert' }]);
  sh(d, 'daily.mjs', 'alerts', path.join(d, 'a.json'));
  const out = json(d, 'daily.mjs', 'relink', 'https://www.linkedin.com/jobs/view/4001234567', 'https://job-boards.greenhouse.io/acme/jobs/77?utm_source=x');
  assert.equal(out.id, postingId('https://www.linkedin.com/jobs/view/4001234567'));
  const pend = parsePending(read(path.join(d, 'data', 'pipeline.md')));
  assert.equal(pend[0].url, 'https://job-boards.greenhouse.io/acme/jobs/77');
  assert.deepEqual([pend[0].id, pend[0].company, pend[0].source], [out.id, 'Acme', 'LinkedIn alert']);
  // A link the scan already tried and found nothing for (jd: missing) is relinked too; a saved or scored one is left alone
  const link2 = 'https://www.linkedin.com/jobs/view/4002222222', employer2 = 'https://job-boards.greenhouse.io/acme/jobs/78';
  write(path.join(d, 'b.json'), [{ url: link2, title: 'VP Operations', company: 'Acme', location: 'Remote', source: 'LinkedIn alert' }]);
  sh(d, 'daily.mjs', 'alerts', path.join(d, 'b.json'));
  const id2 = postingId(link2);
  jd(d, id2, { url: link2, company: 'Acme', title: 'VP Operations', found: '2026-10-11', jd: 'missing', source: 'LinkedIn alert' }, '');
  write(path.join(d, 'data', 'score-attempts.json'), { [id2]: 1 });
  const out2 = json(d, 'daily.mjs', 'relink', link2, employer2);
  assert.equal(out2.relinked, true);
  assert.equal(fs.existsSync(path.join(d, 'jds', `${id2}.md`)), false, 'the empty file goes so the scan reads the employer link');
  assert.equal(parsePending(read(path.join(d, 'data', 'pipeline.md')))[0].id, id2);
  assert.equal(JSON.parse(read(path.join(d, 'data', 'score-attempts.json')))[id2], undefined);
  write(path.join(d, 'data', 'scores', `${id2}.json`), { verdict: { id: id2, status: 'qualified' } });
  jd(d, id2, { url: link2, company: 'Acme', title: 'VP Operations', found: '2026-10-11', jd: 'missing' }, '');
  const out3 = json(d, 'daily.mjs', 'relink', link2, employer2);
  assert.equal(out3.relinked, false);
  assert.match(out3.note, /already saved/);
  jd(d, 'rx', { url: 'https://www.linkedin.com/jobs/view/4005555555', company: 'Added job', title: 'Added job', found: new Date().toISOString().slice(0, 10), jd: 'missing', added: true }, '');
  const t = json(d, 'daily.mjs', 'todo');
  assert.equal(t.to_score.length, 0);
  assert.equal(JSON.parse(read(path.join(d, 'data', 'scores', 'rx.json'))).verdict.status, 'unscorable');
});

test('block list: websites block by address, unblock removes them', async () => {
  const { addToBlacklist, removeFromBlacklist, loadBlocklist, blockedBy, websiteOf } = await import('../lib/blocklist.mjs');
  const d = profile();
  assert.equal(websiteOf('https://www.Jobright.ai/jobs/1'), 'jobright.ai');
  assert.equal(websiteOf('Acme Corp'), null);
  assert.equal(addToBlacklist(d, 'jobright.ai', 'x', '2026-10-11', 'domain'), true);
  assert.equal(addToBlacklist(d, 'jobright.ai', 'x', '2026-10-11', 'domain'), false);
  const lists = loadBlocklist(d);
  assert.ok(blockedBy(lists, 'Anyone', 'https://app.jobright.ai/jobs/9'));
  assert.equal(blockedBy(lists, 'Anyone', 'https://notjobright.ai/x'), null);
  assert.equal(removeFromBlacklist(d, 'jobright.ai'), true);
  assert.equal(blockedBy(loadBlocklist(d), 'Anyone', 'https://app.jobright.ai/jobs/9'), null);
});

test('pasted description: replaces a title-only score, scores first in a quick run, reaches the page as a rescore', () => {
  const d = profile();
  const today = new Date().toISOString().slice(0, 10);
  jd(d, 't1', { company: 'A', title: 'Ops', found: '2026-09-01', jd: 'missing', url: 'https://job-boards.greenhouse.io/a/jobs/9' }, '');
  write(path.join(d, 'data', 'scores', 't1.json'), { verdict: { id: 't1', status: 'qualified', score: 3.5, threshold: 3.3, ratings: [], dealbreakers: [], checks: [] }, facts: {}, company: 'A', scored_at: '2026-09-01T10:00:00Z' });
  write(path.join(d, 'data', 'extractions', 't1.json'), { company: 'A' });
  // The posting is already on the page
  write(path.join(d, 'data', 'page', 'state.json'), { pushed: { postings: ['t1'] } });
  const dump = path.join(d, 'dump');
  const text = 'We need a leader for operations. Pay $200,000. ' + 'Responsibilities include running the studio. '.repeat(6);
  write(path.join(dump, 'requests', 'rd1.json'), { kind: 'add_description', posting: 't1', text, at: new Date().toISOString() });
  write(path.join(dump, 'requests', 'rd2.json'), { kind: 'add_description', posting: 't1', text: 'too short', at: new Date().toISOString() });
  write(path.join(dump, 'requests', 'rd3.json'), { kind: 'add_description', posting: '../x', text, at: new Date().toISOString() });
  const out = json(d, 'page-sync.mjs', 'pull', dump);
  assert.deepEqual(out.descriptions_added, ['t1']);
  const doneOf = id => JSON.parse(read(path.join(d, 'data', 'page', 'done', `${id}.json`))).result;
  assert.match(doneOf('rd2'), /too short/); assert.match(doneOf('rd3'), /isn't in your copy/);
  const page = read(path.join(d, 'jds', 't1.md'));
  assert.match(page, /jd: "saved"/); assert.match(page, /pasted: true/); assert.match(page, /running the studio/);
  assert.equal(fs.existsSync(path.join(d, 'data', 'scores', 't1.json')), false);
  assert.equal(fs.readdirSync(path.join(d, 'data', 'replaced', 'scores')).length, 1, 'the old score is kept, not deleted');
  // A quick run hands out only her pasted text (and jobs she added), even when older than 14 days
  jd(d, 'n1', { company: 'B', title: 'Ops', found: today, jd: 'saved' });
  const t = json(d, 'daily.mjs', 'todo', '--priority-only');
  assert.deepEqual(t.to_score.map(x => x.id), ['t1']);
  write(path.join(d, 'data', 'extractions', 't1.json'), { company: 'A', title: 'Ops', facts: { base_top: '200,000', work_mode: 'remote', evidence: { base_top: 'Pay $200,000' } }, ratings: { role_fit: { score: 5, why: 'x', evidence: 'leader for operations' }, level: { score: 4 }, team: { score: 4 }, company: { score: 4 } } });
  json(d, 'daily.mjs', 'score');
  const rec = JSON.parse(read(path.join(d, 'data', 'scores', 't1.json')));
  assert.ok(rec.rescored_at);
  const push = json(d, 'page-sync.mjs', 'push', '--no-run');
  const writes = push.batches.flatMap(b => JSON.parse(read(b)).writes);
  const rs = writes.find(w => w.collection === 'rescores' && w.doc_id.startsWith('t1~'));
  assert.ok(rs, 'a rescore document, not a second posting');
  assert.equal(JSON.parse(read(rs.file_path)).jd, 'saved');
  assert.equal(writes.some(w => w.collection === 'postings' && w.doc_id === 't1'), false);
});

test('update notes: long lines end at a word, not mid-word', () => {
  const d = profile();
  const long = 'Easier to read and to use with a keyboard. '.repeat(30).trim();
  write(path.join(d, 'upd.json'), { current: '0.9.2', latest: '0.10.0', changelog: [{ version: '0.10.0', text: '- ' + long + '\n- Short one.' }], needs_erik: [] });
  const out = json(d, 'page-sync.mjs', 'push', '--update-file', path.join(d, 'upd.json'));
  const run = JSON.parse(read(JSON.parse(read(out.batches[0])).writes.find(w => w.collection === 'runs').file_path));
  assert.equal(run.update.notes[1], 'Short one.');
  assert.ok(run.update.notes[0].endsWith('…') && /keyboard\.…$|[a-z]…$/.test(run.update.notes[0]) && !/ …$/.test(run.update.notes[0]));
});

test('push: the master resume goes on the page once, as plain text; resume-doc rebuilds it for an update', () => {
  const d = profile();
  write(path.join(d, 'cv.md'), '# Pat Doe\n**Location:** Chicago\n## Experience\n### Acme, Chicago, IL\n**Head of Ops**\nJan 2020 – Present\n- Cut cycle time 30%\n- ' + 'Led the studio. '.repeat(20) + '\n');
  let out = json(d, 'page-sync.mjs', 'push', '--no-run');
  const w = JSON.parse(read(out.batches[0])).writes.find(x => x.collection === 'resumes' && x.doc_id === 'master');
  const doc = JSON.parse(read(w.file_path));
  assert.equal(doc.kind, 'master');
  assert.match(doc.text, /^Pat Doe\nLocation: Chicago/);
  assert.match(doc.text, /• Cut cycle time 30%/);
  sh(d, 'page-sync.mjs', 'ack', out.batches[0]);
  out = json(d, 'page-sync.mjs', 'push', '--no-run');
  assert.equal(out.writes, 0);
  const f = sh(d, 'page-sync.mjs', 'resume-doc', 'master').trim();
  assert.equal(JSON.parse(read(f)).text, doc.text);
  assert.throws(() => sh(d, 'page-sync.mjs', 'resume-doc', 'nope'), /no resume nope/);
});

test('push: the run document counts what this run did since the run before', () => {
  const d = profile();
  write(path.join(d, 'data', 'page', 'state.json'), { pushed: {}, last_run_at: '2026-10-11T11:00:00.000Z', search_start: '2026-10-01' });
  write(path.join(d, 'data', 'scan-runs.tsv'), 'timestamp\tstatus\tcompanies\tboards\tfound\tf1\tf2\tf3\tf4\tf5\tf6\tf7\tdupes\tnew_added\terrors\n'
    + '2026-10-10T03:00:00.000Z\tcompleted\t40\t0\t900\t0\t0\t0\t0\t0\t0\t0\t0\t9\t0\n'
    + '2026-10-12T03:00:00.000Z\tcompleted\t51\t0\t1300\t0\t0\t0\t0\t0\t0\t0\t0\t7\t0\n');
  write(path.join(d, 'data', 'page', 'last-run.md'), '# Last run\nstarted: 2026-10-12T11:27:00Z\n');
  jd(d, 'n1', { url: 'https://job-boards.greenhouse.io/glossier/jobs/9', company: 'Glossier', title: 'VP Ops', found: '2026-10-12', jd: 'saved' });
  jd(d, 'n2', { url: 'https://job-boards.greenhouse.io/glossier/jobs/8', company: 'Glossier', title: 'Clerk', found: '2026-10-12', jd: 'saved' });
  const now = new Date().toISOString();
  write(path.join(d, 'data', 'scores', 'n1.json'), { verdict: { id: 'n1', status: 'qualified', score: 4.4, threshold: 4, ratings: [], dealbreakers: [], checks: [] }, facts: {}, company: 'Glossier', scored_at: now });
  write(path.join(d, 'data', 'scores', 'n2.json'), { verdict: { id: 'n2', status: 'dealbreaker', score: null, threshold: 4, ratings: [], dealbreakers: ['pay'], checks: [] }, facts: {}, company: 'Glossier', scored_at: now });
  const out = json(d, 'page-sync.mjs', 'push');
  const run = JSON.parse(read(JSON.parse(read(out.batches[0])).writes.find(w => w.collection === 'runs').file_path));
  assert.equal(run.last.since, '2026-10-11T11:00:00.000Z');
  assert.equal(run.last.scans, 1);
  assert.equal(run.last.listed, 1300);
  assert.equal(run.last.companies, 51);
  assert.equal(run.last.found, 7);
  assert.equal(run.last.scored, 2);
  assert.equal(run.last.dealbreakers, 1);
  assert.equal(run.last.to_review, 1);
  assert.equal(run.last.started, '2026-10-12T11:27:00Z');
  assert.equal(run.history.length, 1);
  assert.deepEqual([run.history[0].found, run.history[0].scored, run.history[0].to_review], [7, 2, 1]);
  sh(d, 'page-sync.mjs', 'ack', out.batches[0]);
  const quick = json(d, 'page-sync.mjs', 'push', '--quick');
  const qrun = JSON.parse(read(JSON.parse(read(quick.batches[0])).writes.find(w => w.collection === 'runs').file_path));
  assert.equal(qrun.history.length, 1, 'Run now adds no morning run');
});

test('web-queries: a rotating window of the enabled searches, capped per day, off with the switch', async () => {
  const { webQueries } = await import('../daily.mjs');
  const list = ['a', 'b', 'c', 'd', 'e'].map(x => ({ name: x, query: 'site:jobs.lever.co "' + x + '"', enabled: true })).concat([{ name: 'off', query: 'x', enabled: false }]);
  const d1 = webQueries(list, 2, new Date('2026-10-12T12:00:00Z')).map(q => q.name);
  const d2 = webQueries(list, 2, new Date('2026-10-13T12:00:00Z')).map(q => q.name);
  assert.equal(d1.length, 2); assert.notDeepEqual(d1, d2);
  assert.ok(!d1.includes('off'));
  const seen = new Set();
  for (let i = 0; i < 5; i++) webQueries(list, 2, new Date(Date.UTC(2026, 9, 12 + i))).forEach(q => seen.add(q.name));
  assert.equal(seen.size, 5);
  assert.equal(webQueries(list, 10).length, 5);
  assert.deepEqual(webQueries([], 5), []);
  const d = profile();
  fs.appendFileSync(path.join(d, 'portals.yml'), '\nsearch_queries:\n  - { name: One, query: \'site:jobs.lever.co "VP Ops"\', enabled: true }\n');
  assert.equal(json(d, 'daily.mjs', 'web-queries').queries.length, 1);
  fs.appendFileSync(path.join(d, 'config', 'desk.yml'), '\nweb_search: false\n');
  assert.equal(json(d, 'daily.mjs', 'web-queries').queries.length, 0);
});

test('pull: daily limit requests set desk.yml within bounds; the web and sweep switches', () => {
  const d = profile();
  const dump = path.join(d, 'dump');
  write(path.join(dump, 'requests', 'r1.json'), { kind: 'set_cap', key: 'web_cap', value: 12, at: '2026-10-12T10:00:00Z' });
  write(path.join(dump, 'requests', 'r2.json'), { kind: 'set_cap', key: 'daily_cap', value: 0, at: '2026-10-12T10:00:01Z' });
  write(path.join(dump, 'requests', 'r3.json'), { kind: 'set_cap', key: 'plan', value: 3, at: '2026-10-12T10:00:02Z' });
  write(path.join(dump, 'requests', 'r4.json'), { kind: 'set_cap', key: 'deep_cap', value: 0, at: '2026-10-12T10:00:03Z' });
  write(path.join(dump, 'source_switches', 'sweep.json'), { on: false, at: '2026-10-12T10:00:04Z' });
  sh(d, 'page-sync.mjs', 'pull', dump);
  const desk = read(path.join(d, 'config', 'desk.yml'));
  assert.match(desk, /^web_cap: 12/m);
  assert.match(desk, /^deep_cap: 0/m);
  assert.doesNotMatch(desk, /^daily_cap: 0/m);
  assert.doesNotMatch(desk, /^plan: 3/m);
  assert.match(desk, /^board_sweep: false/m);
  assert.match(read(path.join(d, 'data', 'page', 'done', 'r2.json')), /isn't allowed/);
});

test('linkedin: cv.md roles in both shapes, check catches limits and invented numbers, push sends a new version only on change', () => {
  const d = profile();
  write(path.join(d, 'cv.md'), '# Pat Doe\n## Experience\n### Acme, Chicago, IL\n**Head of Ops**\nJan 2020 – Present\n- Cut cycle time 30%\n### Director | Beta Co (Remote)\n**March 2015 -- December 2019**\n- Grew the team to 12\n## Earlier Experience\n### Old Place, NY\n**Analyst**\n2010 – 2014\n');
  const b = json(d, 'linkedin.mjs', 'brief');
  assert.deepEqual(b.roles.map(r => [r.company, r.title, r.dates]), [['Acme', 'Head of Ops', 'Jan 2020 – Present'], ['Beta Co', 'Director', 'March 2015 – December 2019']]);
  assert.equal(b.limits.headline, 220);
  const good = 'updated: 2026-10-16\naims_at: Head of Operations roles\nheadline: Head of Operations who cut cycle time 30%\nabout: |\n  I run operations.\nexperience:\n  - { company: Acme, title: Head of Ops, dates: Jan 2020 – Present, description: "Cut cycle time 30%." }\n  - { company: Beta Co, title: Director, dates: 2015 – 2019, description: "Grew the team to 12." }\nskills: [Operations, Hiring]\nopen_to_work: { titles: [Head of Operations], locations: [Chicago], workplaces: [Remote] }\n';
  write(path.join(d, 'linkedin.yml'), good);
  assert.equal(json(d, 'linkedin.mjs', 'check').ok, true);
  write(path.join(d, 'bad.yml'), good.replace('cut cycle time 30%', 'cut cycle time 45% \u2014 fast').replace('Beta Co', 'Gamma'));
  let bad;
  try { sh(d, 'linkedin.mjs', 'check', path.join(d, 'bad.yml')); } catch (e) { bad = JSON.parse(e.stdout); }
  assert.equal(bad.ok, false);
  assert.ok(bad.problems.some(p => /45%/.test(p)), 'invented number');
  assert.ok(bad.problems.some(p => /em dash/.test(p)), 'em dash');
  assert.ok(bad.problems.some(p => /Gamma.*no role/.test(p)), 'unknown role');
  write(path.join(d, 'long.yml'), good.replace(/^headline: .*$/m, 'headline: ' + 'x'.repeat(221)));
  let long; try { sh(d, 'linkedin.mjs', 'check', path.join(d, 'long.yml')); } catch (e) { long = e.stdout; }
  assert.match(long, /221 characters/);
  let out = json(d, 'page-sync.mjs', 'push', '--no-run');
  const li = out.batches.flatMap(f => JSON.parse(read(f)).writes).filter(w => w.collection === 'linkedin');
  assert.equal(li.length, 1);
  const doc = JSON.parse(read(li[0].file_path));
  assert.equal(doc.headline, 'Head of Operations who cut cycle time 30%');
  assert.deepEqual(doc.open_to_work.workplaces, ['Remote']);
  for (const f of out.batches) sh(d, 'page-sync.mjs', 'ack', f);
  out = json(d, 'page-sync.mjs', 'push', '--no-run');
  assert.equal(out.writes, 0, 'unchanged profile text is not sent again');
  write(path.join(d, 'linkedin.yml'), good.replace('I run operations.', 'I run operations for agencies.'));
  out = json(d, 'page-sync.mjs', 'push', '--no-run');
  assert.equal(out.batches.flatMap(f => JSON.parse(read(f)).writes).filter(w => w.collection === 'linkedin').length, 1, 'a change sends a new version');
});

test('board probe: links on the careers page, the website from the careers link, found boards applied in the morning', async () => {
  const { linksIn, siteOf, boardLink } = await import('../probe-boards.mjs');
  const html = '<a href="/about">About</a><a href="https://boards.greenhouse.io/nowhereco/jobs/123">Ops lead</a><iframe src="https://jobs.lever.co/other"></iframe><script>var u="https://jobs.ashbyhq.com/nowhere";</script><a href="mailto:x@y.z">mail</a>';
  const links = linksIn(html, 'https://nowhere.example.com/careers');
  assert.ok(links.includes('https://nowhere.example.com/about'));
  assert.ok(links.includes('https://boards.greenhouse.io/nowhereco/jobs/123'));
  assert.ok(links.includes('https://jobs.ashbyhq.com/nowhere'));
  assert.ok(!links.some(l => l.startsWith('mailto')));
  const hit = await boardLink(links, async u => (/greenhouse/.test(u) ? 'greenhouse' : null));
  assert.equal(hit.url, 'https://boards.greenhouse.io/nowhereco/jobs/123');
  assert.equal(await boardLink(['https://nowhere.example.com/about'], async () => 'x'), null, 'the page itself is never a board');
  assert.equal(siteOf('https://www.acme.com/careers/open-roles'), 'https://www.acme.com/');
  const { cleanBoardUrl } = await import('../probe-boards.mjs');
  assert.equal(cleanBoardUrl('https://job-boards.greenhouse.io/embed/job_board?for=acmeco&validityToken=abc'), 'https://job-boards.greenhouse.io/acmeco');
  assert.equal(cleanBoardUrl('https://app.teamtailor.com/companies/x/dashboard'), null);
  assert.equal(cleanBoardUrl('https://www.teamtailor.com/'), null, 'the vendor home page');
  assert.equal(cleanBoardUrl('https://acme.teamtailor.com/jobs'), 'https://acme.teamtailor.com/jobs');
  assert.equal(cleanBoardUrl('https://jobs.lever.co/acme?lever-origin=applied'), 'https://jobs.lever.co/acme');
  assert.equal(siteOf('https://job-boards.greenhouse.io/acme'), null);

  const d = profile();
  write(path.join(d, 'data', 'board-probe.json'), { 'nowhere-co': { at: '2026-10-16', result: 'found', url: 'https://job-boards.greenhouse.io/nowhereco', reader: 'greenhouse' }, ghost: { at: '2026-10-16', result: 'found', url: 'https://job-boards.greenhouse.io/ghost' } });
  const dump = path.join(d, 'dump'); fs.mkdirSync(dump, { recursive: true });
  const out = json(d, 'page-sync.mjs', 'pull', dump);
  assert.deepEqual(out.boards_found, ['Nowhere Co']);
  const portals = read(path.join(d, 'portals.yml'));
  assert.match(portals, /careers_url: https:\/\/job-boards\.greenhouse\.io\/nowhereco/);
  assert.match(portals, /website: https:\/\/nowhere\.example\.com\//);
  const probe = JSON.parse(read(path.join(d, 'data', 'board-probe.json')));
  assert.ok(probe['nowhere-co'].applied);
  const again = json(d, 'page-sync.mjs', 'pull', dump);
  assert.equal(again.boards_found, undefined, 'applied once');
  const push = json(d, 'page-sync.mjs', 'push', '--no-run');
  const src = push.batches.flatMap(f => JSON.parse(read(f)).writes).find(w => w.collection === 'sources');
  const rows = JSON.parse(read(src.file_path)).rows;
  const nowhere = rows.find(r => r.name === 'Nowhere Co');
  assert.equal(nowhere.group, 'boards');
  assert.equal(nowhere.website, 'https://nowhere.example.com/');
  assert.equal(rows.find(r => r.name === 'Glossier').website, undefined, 'a job board link is not a website');
});
