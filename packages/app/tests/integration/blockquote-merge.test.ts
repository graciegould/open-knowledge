import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getMetrics } from '@inkeep/open-knowledge-server';
import { afterEach, describe, expect, test } from 'vitest';
import { createWatcherDouble } from '../../../server/src/watcher-double.test-helper';
import {
  agentWriteMd,
  createTestClient,
  createTestServer,
  pollUntil,
  type TestClient,
  type TestServer,
} from './test-harness';

let server: TestServer | undefined;
let client: TestClient | undefined;

afterEach(async () => {
  await client?.cleanup();
  client = undefined;
  await server?.cleanup();
  server = undefined;
});

function page(...quoteLines: string[]): string {
  return ['## 5.2 Docker', '', ...quoteLines, '', 'After the quote.', ''].join('\n');
}

const SAVED = page('> ### 5.3 Google Cloud', '>', '> > ### 5.4 CI/CD');

function liveText(s: TestServer, docName: string): string {
  return s.instance.hocuspocus.documents.get(docName)?.getText('source').toString() ?? '';
}

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

async function openSaved(docName: string): Promise<{ s: TestServer; c: TestClient; file: string }> {
  const s = await createTestServer({
    gitEnabled: true,
    watcherBackend: createWatcherDouble().backend,
    debounce: 300_000,
    maxDebounce: 600_000,
  });
  server = s;
  const file = join(s.contentDir, `${docName}.md`);
  await agentWriteMd(s.port, SAVED, { docName, position: 'replace' });
  await pollUntil(
    () => existsSync(file) && readFileSync(file, 'utf-8') === SAVED,
    10_000,
    25,
    'the seeded document to reach disk',
  );
  const c = await createTestClient(s.port, docName);
  client = c;
  await pollUntil(() => c.ytext.toString() === SAVED);
  return { s, c, file };
}

async function typeAtEndOfLineContaining(
  s: TestServer,
  c: TestClient,
  docName: string,
  marker: string,
  typed: string,
): Promise<void> {
  c.doc.transact(() => {
    const text = c.ytext.toString();
    c.ytext.insert(text.indexOf('\n', text.indexOf(marker)), typed);
  });
  await pollUntil(() => liveText(s, docName) === c.ytext.toString());
}

async function flushPendingStore(s: TestServer, docName: string): Promise<void> {
  const id = `onStoreDocument-${docName}`;
  if (s.instance.hocuspocus.debouncer.isDebounced(id)) {
    await s.instance.hocuspocus.debouncer.executeNow(id);
  }
}

async function outsideWriteLands(
  s: TestServer,
  c: TestClient,
  docName: string,
  file: string,
  outside: string,
  expected: string,
): Promise<void> {
  writeFileSync(file, outside);
  await s.instance.recheckDisk();
  await pollUntil(() => liveText(s, docName) === expected, 10_000, 25, 'the merge live');
  await pollUntil(() => c.ytext.toString() === expected, 5_000, 25, 'the merge on the client');
  await flushPendingStore(s, docName);
  await pollUntil(() => readFileSync(file, 'utf-8') === expected, 5_000, 25, 'the merge on disk');
}

describe('an outside edit to a blockquote being typed in here', () => {
  test('a paragraph appended outside lands under the nested heading typed here, in one quote', async () => {
    const docName = `quote-merge-${randomUUID()}`;
    const { s, c, file } = await openSaved(docName);
    const bothKeptBefore = getMetrics().reconcileBothKept;

    await typeAtEndOfLineContaining(s, c, docName, '5.4 CI/CD', ' pipeline');
    await outsideWriteLands(
      s,
      c,
      docName,
      file,
      page('> ### 5.3 Google Cloud', '>', '> > ### 5.4 CI/CD', '> >', '> > Agent added this line.'),
      page(
        '> ### 5.3 Google Cloud',
        '>',
        '> > ### 5.4 CI/CD pipeline',
        '> >',
        '> > Agent added this line.',
      ),
    );

    expect(getMetrics().reconcileBothKept).toBe(bothKeptBefore);
    expect(s.instance.conflicts.list()).toEqual([]);
  }, 60_000);

  test('six rounds of typing against a stale outside rewrite leave exactly one quote', async () => {
    const docName = `quote-merge-rounds-${randomUUID()}`;
    const { s, c, file } = await openSaved(docName);
    const bothKeptBefore = getMetrics().reconcileBothKept;

    for (let round = 1; round <= 6; round++) {
      const stale = readFileSync(file, 'utf-8');
      await typeAtEndOfLineContaining(s, c, docName, '5.4 CI/CD', 'x');
      await outsideWriteLands(
        s,
        c,
        docName,
        file,
        stale.replace(/> ### 5\.3 Google Cloud[^\n]*/, `> ### 5.3 Google Cloud v${round}`),
        page(`> ### 5.3 Google Cloud v${round}`, '>', `> > ### 5.4 CI/CD${'x'.repeat(round)}`),
      );
    }

    expect(occurrences(liveText(s, docName), '5.3 Google Cloud')).toBe(1);
    expect(getMetrics().reconcileBothKept).toBe(bothKeptBefore);
    expect(s.instance.conflicts.list()).toEqual([]);
  }, 120_000);

  test('the same nested heading changed on both sides is kept twice inside the one quote', async () => {
    const docName = `quote-collision-${randomUUID()}`;
    const { s, c, file } = await openSaved(docName);
    const bothKeptBefore = getMetrics().reconcileBothKept;

    await typeAtEndOfLineContaining(s, c, docName, '5.4 CI/CD', ' pipeline');
    await outsideWriteLands(
      s,
      c,
      docName,
      file,
      page('> ### 5.3 Google Cloud', '>', '> > ### 5.4 Deploys'),
      page(
        '> ### 5.3 Google Cloud',
        '>',
        '> > ### 5.4 CI/CD pipeline',
        '> >',
        '> > ### 5.4 Deploys',
      ),
    );

    expect(getMetrics().reconcileBothKept).toBe(bothKeptBefore + 1);
    expect(s.instance.conflicts.list()).toEqual([]);
  }, 60_000);
});
