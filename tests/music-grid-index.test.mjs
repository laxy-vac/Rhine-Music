import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setMusicAlbums } from '../src/data.ts';

const src = new URL('../src/', import.meta.url).href;
const hooks = registerHooks({ resolve(id, ctx, next) {
  if (ctx.parentURL?.startsWith(src) && /^\.\/[\w-]+$/.test(id)) id += '.ts';
  return next(id, ctx);
} });
const { musicApplication: app } = await import('../src/music-application-state.ts');
const { getMusicCatalogGroups, getMusicEntryByKey, focusMusicEntry } = await import('../src/music-catalog.ts');
const { getMusicGridPage, paginateMusicGridGroups, revealMusicGridEntry } = await import('../src/music-grid-page.ts');
const { musicGridMarkup } = await import('../src/music-catalog-markup.ts');
const { setupMusicCatalogGrid } = await import('../src/music-catalog-grid.ts');
hooks.deregister();

function fixture(cover = '/track.png') {
  setMusicAlbums([8, 16, 3].map((length, i) => ({
    id: `a${i}`, title: `Album ${i}`, artist: `Artist ${i}`, genreId: `g${i}`, rawGenres: [], folder: '',
    coverUrl: i === 2 ? undefined : `/album${i}.png`,
    tracks: Array.from({ length }, (_, j) => ({ id: `t${i}-${j}`, albumId: `a${i}`, title: `Song ${j}`,
      trackNumber: j + 1, duration: 90, coverUrl: !i && j === 2 ? cover : undefined })),
  })));
  app.configureView({ layout: 'grid', show: 'tracks', group: 'genre', sort: 'az', gridPageSize: 10 }, '');
  app.configureCatalogFilters({});
  app.setGridPage(0);
}

test('track artwork wins, missing art falls back to the album or a request-free placeholder', () => {
  fixture('/track.png?x="&y=2');
  const focused = focusMusicEntry('track|a0|t0-2');
  const html = musicGridMarkup(focused.recordIndex);
  assert.match(html, /data-foobar-track="t0-2"[^>]*aria-pressed="true">\s*<span[^>]*><img[^>]*src="\/track.png\?x=&quot;&amp;y=2"/);
  assert.equal(html.match(/src="\/album0.png"/g).length, 7);
  app.setGridPage(2);
  const last = musicGridMarkup(focused.recordIndex);
  assert.equal(last.match(/foobar-cover-placeholder/g).length, 3);
  assert.equal(last.match(/<img /g).length, 4);
  app.configureView({ show: 'albums' });
  const albums = musicGridMarkup(focused.recordIndex);
  assert.match(albums, /src="\/album0.png"/);
  assert.doesNotMatch(albums, /track.png|data-foobar-track=/);
});

test('indexed pages match flat pagination across boundaries, filters, empty results and layout changes', () => {
  fixture();
  for (const layout of ['grid', 'shelf', 'array']) for (const gridPageSize of [10, 36]) {
    app.configureView({ layout, gridPageSize });
    const groups = getMusicCatalogGroups();
    app.setGridPage(1);
    for (const page of [-1, 0, 1.5, 2, 99, NaN]) {
      assert.deepEqual(getMusicGridPage(page), paginateMusicGridGroups(groups, gridPageSize, page));
      assert.equal(app.gridPage, 1, 'a page lookup must not change selection or position');
    }
    groups.flatMap(g => g.entryKeys).forEach((key, i) => {
      revealMusicGridEntry(key);
      assert.equal(app.gridPage, Math.floor(i / gridPageSize));
    });
  }
  app.configureView({ layout: 'grid', gridPageSize: 10 }, 'Song 12');
  const only = getMusicGridPage();
  assert.equal(only.total, 1);
  assert.deepEqual(only.groups[0].entryKeys, ['track|a1|t1-12']);
  const index = getMusicEntryByKey('track|a1|t1-12').recordIndex;
  assert.match(musicGridMarkup(index, 'track|a1|t1-1'), /data-foobar-track="t1-12"[^>]*aria-pressed="true"/);
  app.configureView({}, 'no-such-song');
  assert.deepEqual(getMusicGridPage(), paginateMusicGridGroups([], 10, 0));
  assert.match(musicGridMarkup(index), /data-action="clear-catalog-filters"/);
  app.setGridPage(1);
  revealMusicGridEntry('track|a1|t1-1');
  assert.equal(app.gridPage, 1, 'a filtered-out key cannot move the page');
});

// Narrow DOM double: a markup assignment always replaces every node, so card
// identity, focus and the number of full renders are observable without a GUI.
function gridHost(t) {
  const node = (classes, dataset) => {
    const names = new Set(classes.split(' '));
    return { dataset, names, classList: { add: n => names.add(n), remove: n => names.delete(n) },
      setAttribute(k, v) { this[k] = v; }, removeAttribute(k) { delete this[k]; },
      focus() { document.activeElement = this; }, getBoundingClientRect: () => ({ top: 10, bottom: 40 }) };
  };
  const host = {
    renders: 0, cards: [], groups: [], scrollTop: 0, addEventListener() {},
    getClientRects: () => [{}], getBoundingClientRect: () => ({ top: 0, bottom: 100 }),
    contains(el) { return this.cards.includes(el); },
    set innerHTML(html) {
      this.renders++;
      this.cards = []; this.groups = []; document.activeElement = null;
      for (const [, classes, body] of html.matchAll(/<section class="([^"]+)"[^>]*>([\s\S]*?)<\/section>/g)) {
        const group = node(classes, {}); this.groups.push(group);
        for (const [, cls, foobarEntry, track, pressed] of body.matchAll(/<button[^>]*class="([^"]+)"[^>]*data-foobar-entry="([^"]+)" data-foobar-track="([^"]+)"[^>]*aria-pressed="(\w+)"/g)) {
          const card = node(cls, { foobarEntry, track });
          card.closest = () => group; card['aria-pressed'] = pressed; this.cards.push(card);
        }
      }
    },
    querySelectorAll() { return this.cards; },
    querySelector(s) {
      if (s === '.foobar-catalog-group.is-current') return this.groups.find(g => g.names.has('is-current'));
      if (s.includes('[aria-pressed="true"]')) return this.cards.find(c => c['aria-pressed'] === 'true');
      if (s.includes('[aria-current="true"]')) return this.cards.find(c => c['aria-current'] === 'true');
      return this.cards.find(c => s === `[data-foobar-entry="${c.dataset.foobarEntry}"]` || s === `[data-foobar-track="${c.dataset.track}"]`);
    },
  };
  globalThis.document = { createElement: () => host };
  globalThis.CSS = { escape: key => key };
  t.after(() => { delete globalThis.document; delete globalThis.CSS; });
  return host;
}

test('same-page selection preserves nodes, focus, scroll and playing status; refresh and paging rebuild', t => {
  fixture();
  const host = gridHost(t);
  const grid = setupMusicCatalogGrid({ append() {} });
  const select = key => grid.update('grid', focusMusicEntry(key).recordIndex, false);
  select('track|a0|t0-2');
  const first = host.cards[2];
  first.focus(); grid.setPlaying('t0-2'); host.scrollTop = 29;
  select('track|a1|t1-0');
  assert.equal(host.renders, 1);
  assert.equal(host.cards[2], first);
  assert.equal(document.activeElement, first);
  assert.equal(first['aria-current'], 'true');
  assert.equal(first['aria-pressed'], 'false');
  assert.equal(first.names.has('is-selected'), false);
  assert.equal(host.cards[8]['aria-pressed'], 'true');
  assert.ok(host.cards[8].names.has('is-selected'));
  assert.deepEqual(host.groups.map(g => g.names.has('is-current')), [false, true]);
  grid.update('grid', 1, true); host.scrollTop = 0;
  select('track|a1|t1-0');
  assert.equal(host.scrollTop, 29);
  assert.equal(host.renders, 1);
  fixture('/updated.png'); select('track|a1|t1-0');
  assert.equal(host.renders, 2);
  assert.equal(document.activeElement, host.cards[2]);
  assert.equal(host.cards[2]['aria-current'], 'true');
  app.setGridPage(1); select('track|a1|t1-0');
  assert.equal(app.gridPage, 1);
  assert.equal(host.scrollTop, 0);
  assert.equal(host.renders, 3);
  assert.ok(host.groups[0].names.has('is-current'));
  assert.ok(host.cards.every(c => c['aria-pressed'] === 'false'));
  select('track|a1|t1-10');
  assert.equal(host.renders, 3);
  assert.equal(host.cards[8]['aria-pressed'], 'true');
  select('track|a0|t0-1');
  assert.equal(app.gridPage, 0);
  assert.equal(host.renders, 4);
  assert.equal(host.cards[2]['aria-current'], 'true');
  grid.setPlaying();
  assert.equal(host.cards[2]['aria-current'], undefined);
});
