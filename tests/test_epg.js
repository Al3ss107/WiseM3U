#!/usr/bin/env node
'use strict';

/**
 * XMLTV / Native EPG tests: parser/matching plus a real addon flow.
 *
 * The mock M3U declares tvg-id="canale5.it" and its own x-tvg-url; the mock
 * XMLTV guide offers a programme around "now". The test checks:
 *   - manifest opt-in (epgProvider + catalog date extra);
 *   - meta.videos with startTime/endTime and a rich Now/Next description;
 *   - /catalog/.../date=YYYY-MM-DD.json returns metasDetailed.
 */
const http = require('http');
const net = require('net');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const epg = require(path.join(REPO, 'src', 'epg'));
const playlist = require(path.join(REPO, 'src', 'playlist'));

let pass = 0, fail = 0;
const ok = (condition, message) => {
  if (condition) { pass++; console.log('PASS ' + message); }
  else { fail++; console.log('FAIL ' + message); }
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function xmltvTime(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())} +0000`;
}

(async () => {
  // ---- parser and matching (no server needed) ----
  const now = Date.now();
  const start = now - 30 * 60 * 1000;
  const stop = now + 30 * 60 * 1000;
  const guideXml = `<?xml version="1.0" encoding="UTF-8"?>
<tv>
  <channel id="canale5.it"><display-name>Canale 5 HD.it</display-name></channel>
  <programme start="${xmltvTime(start)}" stop="${xmltvTime(stop)}" channel="canale5.it">
    <title lang="it">Test Programme</title><desc lang="it">Live test</desc><category>News</category>
  </programme>
  <programme start="${xmltvTime(stop)}" stop="${xmltvTime(stop + 30 * 60 * 1000)}" channel="canale5.it">
    <title lang="it">Next Programme</title><desc lang="it">Next test</desc><category>News</category>
  </programme>
</tv>`;

  const parsed = epg.parseXmltv(guideXml);
  ok(parsed && parsed.programmes === 2, 'parser reads both programmes');
  ok(epg.match(parsed, { name: 'CANALE 5 (1)' }).id === 'canale5.it', 'matches by normalized channel name');
  ok(epg.match(parsed, { tvgId: 'canale5.it' }).id === 'canale5.it', 'matches by tvg-id');
  ok(epg.programmesBetween(parsed, { name: 'CANALE 5 (1)' }, now - 20 * 60 * 1000, now + 20 * 60 * 1000).length === 1, 'programme overlaps the requested window');
  const block = epg.descriptionBlock(parsed, { name: 'CANALE 5 (1)' }, now);
  ok(block.includes('IN ONDA ORA') && block.includes('Test Programme'), 'description exposes the current programme');
  ok(block.includes('Live test'), 'description includes the synopsis');
  ok(block.startsWith('IN ONDA ORA') && !block.startsWith('Live'), 'description starts with the current programme (no redundant header)');
  ok(!block.includes('**') && !block.includes('*News*') && !block.split('\n').includes('News'), 'description is plain text without category/channel header');
  ok(/IN ONDA ORA \(\d{2}:\d{2}-\d{2}:\d{2}\): Test Programme/.test(block), 'description shows the programme time range');
  ok(block.includes('A SEGUIRE') && block.includes('Next Programme') && block.includes('Next test'), 'description exposes the next programme');
  const englishBlock = epg.descriptionBlock(
    epg.parseXmltv(guideXml.replace(/lang="it"/g, 'lang="en"')),
    { name: 'CANALE 5 (1)' },
    now
  );
  ok(englishBlock.includes('ON NOW') && englishBlock.includes('UP NEXT'), 'EPG labels follow the XMLTV language');
  ok(epg.__test.cleanUrl('https://github.com/o/r/blob/main/epg.xml') === 'https://raw.githubusercontent.com/o/r/main/epg.xml', 'GitHub blob URL converted to raw');
  ok(epg.__test.formatClock(Date.UTC(2026, 0, 1, 9, 0), 120) === '11:00', 'description uses the guide timezone, not the container timezone');
  const legacy = '**Live**\n*Sport*\n**SKY SPORT F1**\n\nIN ONDA ORA: Test';
  ok(playlist.__test.stripLegacyDescriptionHeader(legacy, 'SKY SPORT F1') === 'IN ONDA ORA: Test',
    'legacy Live/category/channel header is stripped at the API boundary');
  const current = 'IN ONDA ORA: Test\nSynopsis';
  ok(playlist.__test.stripLegacyDescriptionHeader(current, 'SKY SPORT F1') === current,
    'current plain-text EPG block is left untouched');

  // ---- integration ----
  const appPort = await freePort();
  const epgPort = await freePort();
  const base = `http://127.0.0.1:${appPort}`;
  const token = 'epg-test';
  const epgUrl = `http://127.0.0.1:${epgPort}/epg.xml`;
  const api = async (pathname, options = {}) => {
    const sep = pathname.includes('?') ? '&' : '?';
    const res = await fetch(`${base}${pathname}${sep}token=${token}`, {
      headers: { 'Content-Type': 'application/json' }, ...options,
    });
    const type = res.headers.get('content-type') || '';
    return { status: res.status, body: type.includes('json') ? await res.json() : await res.text() };
  };

  const overrideXml = guideXml.replace('Test Programme', 'Override Programme');
  const guideServer = http.createServer((req, res) => {
    if (req.url.startsWith('/override.xml')) {
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.end(overrideXml);
      return;
    }
    if (req.url.startsWith('/epg.xml')) {
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.end(guideXml);
      return;
    }
    res.statusCode = 404;
    res.end('not found');
  });
  await new Promise((resolve) => guideServer.listen(epgPort, '127.0.0.1', resolve));

  const listServer = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'audio/x-mpegurl');
    res.end([
      `#EXTM3U x-tvg-url="${epgUrl}"`,
      '#EXTINF:-1 tvg-id="canale5.it" tvg-name="Canale 5" group-title="Mediaset",CANALE 5 (1)',
      'http://127.0.0.1:9/canale5.m3u8',
      '',
    ].join('\n'));
  });
  const listPort = await freePort();
  await new Promise((resolve) => listServer.listen(listPort, '127.0.0.1', resolve));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-epg-'));
  const app = spawn('node', [path.join(REPO, 'src', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(appPort), HOST: '127.0.0.1',
      CONFIG_FILE: path.join(dir, 'config.json'),
      CACHE_DIR: path.join(dir, 'cache'),
      ADMIN_TOKEN: token, LOG_LEVEL: 'error',
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  });

  let up = false;
  for (let i = 0; i < 80 && !up; i++) {
    try { up = (await fetch(`${base}/healthz`)).ok; } catch (_) { /* starting */ }
    if (!up) await sleep(100);
  }
  ok(up, 'server started');
  if (!up) { app.kill(); guideServer.close(); listServer.close(); process.exit(1); }

  try {
    const added = await api('/api/lists', {
      method: 'POST',
      body: JSON.stringify({ url: `http://127.0.0.1:${listPort}/list.m3u`, name: 'EPG list' }),
    });
    const listId = added.body.list && added.body.list.id;
    ok(added.status === 200 && listId, 'list added');

    let state = null;
    for (let i = 0; i < 80; i++) {
      state = await api(`/api/lists/${listId}/state`);
      if (state.body.status === 'ready') break;
      await sleep(100);
    }
    ok(state && state.body.status === 'ready', 'list downloaded');

    let cfg = (await api('/api/config')).body;

    // 1) No global EPG and no list EPG: the source's x-tvg-url is used.
    const manifestDetected = await api('/manifest.json');
    ok(manifestDetected.body.behaviorHints && manifestDetected.body.behaviorHints.epgProvider === true, 'detected EPG opts in to Native EPG');
    const catalogDetected = manifestDetected.body.catalogs.find((c) => c.id === `wise:${listId}`);
    ok(catalogDetected && (catalogDetected.extra || []).some((e) => e.name === 'date'), 'detected EPG adds the date extra');

    const preview = await api(`/catalog/tv/wise:${listId}.json`);
    ok(preview.status === 200 && Array.isArray(preview.body.metas) && preview.body.metas.length === 1, 'channel catalog still returns metas');
    ok(!String(preview.body.metas[0].description || '').includes('Mediaset'), 'catalog description no longer appends the group');
    const metaId = preview.body.metas[0].id;

    let meta = await api(`/meta/tv/${encodeURIComponent(metaId)}.json`);
    ok(meta.status === 200 && meta.body.meta, 'meta returned');
    const detailDescription = String(meta.body.meta.description || '');
    ok(!detailDescription.includes('Protocol:') && !detailDescription.includes('List:') && !detailDescription.includes('Mediaset'), 'channel description has no path/protocol/list footer');
    const metaHttp = await fetch(`${base}/meta/tv/${encodeURIComponent(metaId)}.json?token=${token}`);
    ok(metaHttp.headers.get('cache-control') === 'no-store', 'channel metadata is served with Cache-Control: no-store');
    ok(String(meta.body.meta.description || '').includes('IN ONDA ORA') && String(meta.body.meta.description || '').includes('Test Programme'), 'detected EPG provides the current programme');

    // 2) Global EPG is the fallback when the list has none.
    let saved = await api('/api/config', {
      method: 'PUT',
      body: JSON.stringify({
        baseRev: cfg.rev,
        settings: { ...cfg.settings, epgUrl },
        lists: cfg.lists,
        reason: 'global EPG',
      }),
    });
    ok(saved.status === 200 && saved.body.settings.epgUrl === epgUrl, 'EPG URL saved in the general settings');
    cfg = saved.body;
    meta = await api(`/meta/tv/${encodeURIComponent(metaId)}.json`);
    ok(String(meta.body.meta.description || '').includes('IN ONDA ORA') && String(meta.body.meta.description || '').includes('Test Programme'), 'global EPG is used when the list has none');

    // 3) The list EPG overrides the global one.
    const overrideUrl = `http://127.0.0.1:${epgPort}/override.xml`;
    cfg.lists[0].options.epgUrl = overrideUrl;
    saved = await api('/api/config', {
      method: 'PUT',
      body: JSON.stringify({
        baseRev: cfg.rev,
        settings: cfg.settings,
        lists: cfg.lists,
        reason: 'list EPG',
      }),
    });
    ok(saved.status === 200 && saved.body.lists[0].options.epgUrl === overrideUrl, 'list EPG saved');
    cfg = saved.body;

    const manifest = await api('/manifest.json');
    ok(manifest.body.behaviorHints && manifest.body.behaviorHints.epgProvider === true, 'manifest opts in to Native EPG');
    const catalog = manifest.body.catalogs.find((c) => c.id === `wise:${listId}`);
    ok(catalog && (catalog.extra || []).some((e) => e.name === 'date'), 'catalog declares the date extra');

    meta = await api(`/meta/tv/${encodeURIComponent(metaId)}.json`);
    ok(meta.status === 200 && meta.body.meta, 'meta returned with the list EPG');
    ok(meta.body.meta.behaviorHints && meta.body.meta.behaviorHints.hasScheduledVideos === true, 'meta advertises scheduled videos');
    ok(Array.isArray(meta.body.meta.videos) && meta.body.meta.videos.length >= 1, 'meta contains programme videos');
    const video = meta.body.meta.videos && meta.body.meta.videos[0];
    ok(video && video.startTime && video.endTime && Date.parse(video.endTime) > Date.parse(video.startTime), 'programme has valid start/end times');
    ok(String(meta.body.meta.description || '').includes('Override Programme'), 'list EPG overrides the global one');

    const playlist = await fetch(`${base}/playlist.m3u`).then((res) => res.text());
    ok(playlist.includes(overrideUrl) && !playlist.includes(epgUrl), 'M3U header carries the list EPG only');

    const programmeStream = await api(`/stream/tv/${encodeURIComponent(video.id)}.json`);
    ok(programmeStream.status === 200 && programmeStream.body.streams.length === 1, 'programme id still resolves to the channel stream');

    const search = await api(`/catalog/tv/wise:${listId}/search=canale.json`);
    ok(search.status === 200 && String(search.body.metas[0].description || '').includes('Override Programme'), 'search result uses the list EPG');

    // 4) Empty list EPG + empty global: back to the detected EPG.
    cfg.lists[0].options.epgUrl = '';
    cfg.settings.epgUrl = '';
    saved = await api('/api/config', {
      method: 'PUT',
      body: JSON.stringify({ baseRev: cfg.rev, settings: cfg.settings, lists: cfg.lists, reason: 'detected EPG' }),
    });
    ok(saved.status === 200, 'empty EPGs saved');
    meta = await api(`/meta/tv/${encodeURIComponent(metaId)}.json`);
    ok(String(meta.body.meta.description || '').includes('IN ONDA ORA') && String(meta.body.meta.description || '').includes('Test Programme'), 'both empty falls back to the detected EPG');

    const day = new Date().toISOString().slice(0, 10);
    const dated = await api(`/catalog/tv/wise:${listId}/date=${day}.json`);
    ok(dated.status === 200 && Array.isArray(dated.body.metasDetailed), 'dated catalog returns metasDetailed');
    const detailed = dated.body.metasDetailed && dated.body.metasDetailed[0];
    ok(detailed && Array.isArray(detailed.videos) && detailed.videos.length >= 1, 'dated catalog contains programme videos');
    ok(detailed && detailed.behaviorHints && detailed.behaviorHints.hasScheduledVideos === true, 'dated rows advertise scheduled videos');
  } finally {
    app.kill();
    guideServer.close();
    listServer.close();
  }

  console.log('');
  console.log(fail === 0 ? `ALL EPG TESTS PASSED (${pass})` : `${fail} EPG TESTS FAILED`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
