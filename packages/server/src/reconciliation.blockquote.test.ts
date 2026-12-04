import { describe, expect, test } from 'vitest';
import { checkMergeOutput, reconcile, splitMarkdownBlocks } from './reconciliation';

const docName = 'blockquote-doc';
const cleanMerge = { dedupSkipped: false } as const;

function doc(...lines: string[]): string {
  return `${lines.join('\n')}\n`;
}

function crlf(md: string): string {
  return md.replaceAll('\n', '\r\n');
}

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

const NESTED_BASE = doc(
  '## 5.2 Docker',
  '',
  '> ### 5.3 Google Cloud',
  '>',
  '> > ### 5.4 CI/CD',
  '',
  'After the quote.',
);
const NESTED_TYPED_HERE = NESTED_BASE.replace('> > ### 5.4 CI/CD', '> > ### 5.4 CI/CD pipeline');

describe('edits to different parts of one blockquote merge into a single quote', () => {
  test('an inner heading typed here and an outer heading changed outside both land once', () => {
    const theirs = NESTED_BASE.replace('> ### 5.3 Google Cloud', '> ### 5.3 Google Cloud Platform');
    expect(reconcile({ docName, base: NESTED_BASE, ours: NESTED_TYPED_HERE, theirs })).toEqual({
      kind: 'merged',
      newContent: doc(
        '## 5.2 Docker',
        '',
        '> ### 5.3 Google Cloud Platform',
        '>',
        '> > ### 5.4 CI/CD pipeline',
        '',
        'After the quote.',
      ),
      mergedBlocks: 3,
    });
  });

  test('a paragraph appended outside to the nested quote lands under the heading typed here', () => {
    const theirs = NESTED_BASE.replace(
      '> > ### 5.4 CI/CD',
      '> > ### 5.4 CI/CD\n> >\n> > Agent added this line.',
    );
    expect(reconcile({ docName, base: NESTED_BASE, ours: NESTED_TYPED_HERE, theirs })).toEqual({
      kind: 'merged',
      newContent: doc(
        '## 5.2 Docker',
        '',
        '> ### 5.3 Google Cloud',
        '>',
        '> > ### 5.4 CI/CD pipeline',
        '> >',
        '> > Agent added this line.',
        '',
        'After the quote.',
      ),
      mergedBlocks: 3,
    });
  });

  test('two paragraphs of a flat quote changed on different sides merge', () => {
    expect(
      reconcile({
        docName,
        base: doc('> One.', '>', '> Two.', '>', '> Three.'),
        ours: doc('> One, here.', '>', '> Two.', '>', '> Three.'),
        theirs: doc('> One.', '>', '> Two.', '>', '> Three, outside.'),
      }),
    ).toEqual({
      kind: 'merged',
      newContent: doc('> One, here.', '>', '> Two.', '>', '> Three, outside.'),
      mergedBlocks: 1,
    });
  });

  test('a paragraph one side deleted and the other left alone stays deleted', () => {
    expect(
      reconcile({
        docName,
        base: doc('> One.', '>', '> Two.', '>', '> Three.'),
        ours: doc('> One.', '>', '> Three.'),
        theirs: doc('> One.', '>', '> Two.', '>', '> Three, outside.'),
      }),
    ).toMatchObject({ kind: 'merged', newContent: doc('> One.', '>', '> Three, outside.') });
  });

  test('six rounds of typing here against a stale outside rewrite never grow a second quote', () => {
    let agreed = NESTED_BASE;
    for (let round = 1; round <= 6; round++) {
      const ours = agreed.replace(/(> > ### 5\.4 CI\/CD[^\n]*)/, '$1x');
      const theirs = agreed.replace(
        /> ### 5\.3 Google Cloud[^\n]*/,
        `> ### 5.3 Google Cloud v${round}`,
      );
      const outcome = reconcile({ docName, base: agreed, ours, theirs });
      if (outcome.kind !== 'merged') throw new Error(`round ${round}: ${outcome.kind}`);
      agreed = outcome.newContent;
    }
    expect(agreed).toBe(
      doc(
        '## 5.2 Docker',
        '',
        '> ### 5.3 Google Cloud v6',
        '>',
        '> > ### 5.4 CI/CDxxxxxx',
        '',
        'After the quote.',
      ),
    );
    expect(occurrences(agreed, '5.3 Google Cloud')).toBe(1);
  });
});

describe('a collision inside a blockquote keeps both versions of only the colliding part', () => {
  test('the same nested heading changed on both sides is kept twice inside the nested quote', () => {
    const theirs = NESTED_BASE.replace('> > ### 5.4 CI/CD', '> > ### 5.4 Deploys');
    expect(reconcile({ docName, base: NESTED_BASE, ours: NESTED_TYPED_HERE, theirs })).toEqual({
      kind: 'both-kept',
      newContent: doc(
        '## 5.2 Docker',
        '',
        '> ### 5.3 Google Cloud',
        '>',
        '> > ### 5.4 CI/CD pipeline',
        '> >',
        '> > ### 5.4 Deploys',
        '',
        'After the quote.',
      ),
      kept: [
        {
          blockIndex: 1,
          base: '> > ### 5.4 CI/CD',
          ours: '> > ### 5.4 CI/CD pipeline',
          theirs: '> > ### 5.4 Deploys',
          landed: 'both',
        },
      ],
    });
  });

  test('the same paragraph of a flat quote changed on both sides is kept twice, its siblings once', () => {
    expect(
      reconcile({
        docName,
        base: doc('# T', '', '> One.', '>', '> Two.', '>', '> Three.'),
        ours: doc('# T', '', '> One.', '>', '> Two, here.', '>', '> Three.'),
        theirs: doc('# T', '', '> One.', '>', '> Two, outside.', '>', '> Three, outside.'),
      }),
    ).toEqual({
      kind: 'both-kept',
      newContent: doc(
        '# T',
        '',
        '> One.',
        '>',
        '> Two, here.',
        '>',
        '> Two, outside.',
        '>',
        '> Three, outside.',
      ),
      kept: [
        {
          blockIndex: 1,
          base: '> Two.',
          ours: '> Two, here.',
          theirs: '> Two, outside.',
          landed: 'both',
        },
      ],
    });
  });

  test('a quoted paragraph deleted here and changed outside is restored inside the quote', () => {
    expect(
      reconcile({
        docName,
        base: doc('> One.', '>', '> Two.', '>', '> Three.'),
        ours: doc('> One, here.', '>', '> Three.'),
        theirs: doc('> One.', '>', '> Two, outside.', '>', '> Three.'),
      }),
    ).toEqual({
      kind: 'both-kept',
      newContent: doc('> One, here.', '>', '> Two, outside.', '>', '> Three.'),
      kept: [
        { blockIndex: 0, base: '> Two.', ours: '', theirs: '> Two, outside.', landed: 'theirs' },
      ],
    });
  });

  test('a single-paragraph quote changed on both sides keeps both versions in one quote', () => {
    expect(
      reconcile({
        docName,
        base: doc('# T', '', '> Shared.'),
        ours: doc('# T', '', '> Shared, here.'),
        theirs: doc('# T', '', '> Shared, outside.'),
      }),
    ).toMatchObject({
      kind: 'both-kept',
      newContent: doc('# T', '', '> Shared, here.', '>', '> Shared, outside.'),
    });
  });
});

describe('quote marker spelling', () => {
  test('each line keeps the marker spacing its own side wrote', () => {
    expect(
      reconcile({
        docName,
        base: doc('>one', '>', '> two', '> ', '>three'),
        ours: doc('>one here', '>', '> two', '> ', '>three'),
        theirs: doc('>one', '>', '> two', '> ', '>three outside'),
      }),
    ).toEqual({
      kind: 'merged',
      newContent: doc('>one here', '>', '> two', '> ', '>three outside'),
      mergedBlocks: 1,
    });
  });

  test('a side that only respaced the markers does not collide with a real edit', () => {
    expect(
      reconcile({
        docName,
        base: doc('>one', '>', '>two'),
        ours: doc('> one', '>', '> two here'),
        theirs: doc('>one', '>', '>two', '>', '>three outside'),
      }),
    ).toEqual({
      kind: 'merged',
      newContent: doc('>one', '>', '> two here', '>', '>three outside'),
      mergedBlocks: 1,
    });
  });

  test('nested markers written without spaces are read at their depth', () => {
    expect(
      reconcile({
        docName,
        base: doc('>outer', '>', '>>inner one', '>>', '>>inner two'),
        ours: doc('>outer', '>', '>>inner one here', '>>', '>>inner two'),
        theirs: doc('>outer', '>', '>>inner one', '>>', '>>inner two outside'),
      }),
    ).toMatchObject({
      kind: 'merged',
      newContent: doc('>outer', '>', '>>inner one here', '>>', '>>inner two outside'),
    });
  });
});

describe('fenced code inside a blockquote', () => {
  const fenced = (intro: string, second: string): string =>
    doc(`> ${intro}`, '>', '> ```js', '> first();', '>', `> ${second}`, '> ```', '>', '> Outro.');

  test('a fence with a blank quoted line stays one block and merges beside an edited sibling', () => {
    expect(
      reconcile({
        docName,
        base: fenced('Intro.', 'second();'),
        ours: fenced('Intro, here.', 'second();'),
        theirs: fenced('Intro.', 'second(outside);'),
      }),
    ).toEqual({
      kind: 'merged',
      newContent: fenced('Intro, here.', 'second(outside);'),
      mergedBlocks: 1,
    });
  });

  test('a fence changed on both sides is kept twice whole, inside the one quote', () => {
    const outcome = reconcile({
      docName,
      base: fenced('Intro.', 'second();'),
      ours: fenced('Intro.', 'second(here);'),
      theirs: fenced('Intro.', 'second(outside);'),
    });
    expect(outcome).toMatchObject({
      kind: 'both-kept',
      newContent: doc(
        '> Intro.',
        '>',
        '> ```js',
        '> first();',
        '>',
        '> second(here);',
        '> ```',
        '>',
        '> ```js',
        '> first();',
        '>',
        '> second(outside);',
        '> ```',
        '>',
        '> Outro.',
      ),
    });
  });
});

describe('line endings inside a blockquote', () => {
  test('an all-CRLF quote merges with CRLF throughout', () => {
    expect(
      reconcile({
        docName,
        base: crlf(NESTED_BASE),
        ours: crlf(NESTED_TYPED_HERE),
        theirs: crlf(
          NESTED_BASE.replace('> ### 5.3 Google Cloud', '> ### 5.3 Google Cloud Platform'),
        ),
      }),
    ).toMatchObject({
      kind: 'merged',
      newContent: crlf(
        doc(
          '## 5.2 Docker',
          '',
          '> ### 5.3 Google Cloud Platform',
          '>',
          '> > ### 5.4 CI/CD pipeline',
          '',
          'After the quote.',
        ),
      ),
    });
  });

  test('a CRLF collision inside a one-paragraph quote separates the versions with a CRLF quote line', () => {
    expect(
      reconcile({
        docName,
        base: crlf(doc('# T', '', '> Shared.')),
        ours: crlf(doc('# T', '', '> Shared, here.')),
        theirs: crlf(doc('# T', '', '> Shared, outside.')),
      }),
    ).toMatchObject({
      kind: 'both-kept',
      newContent: crlf(doc('# T', '', '> Shared, here.', '>', '> Shared, outside.')),
    });
  });

  test('an outside rewrite from CRLF to LF converts the merged quote to LF', () => {
    expect(
      reconcile({
        docName,
        base: crlf(doc('> One.', '>', '> Two.')),
        ours: crlf(doc('> One, here.', '>', '> Two.')),
        theirs: doc('> One.', '>', '> Two, outside.'),
      }),
    ).toMatchObject({ kind: 'merged', newContent: doc('> One, here.', '>', '> Two, outside.') });
  });
});

describe('quotes the merge does not look inside keep both whole versions', () => {
  const bothWhole = (base: string, ours: string, theirs: string): void => {
    const outcome = reconcile({ docName, base, ours, theirs });
    expect(outcome).toMatchObject({ kind: 'both-kept' });
    if (outcome.kind !== 'both-kept') return;
    expect(splitMarkdownBlocks(outcome.newContent)).toEqual([
      ...splitMarkdownBlocks(ours),
      ...splitMarkdownBlocks(theirs),
    ]);
  };

  test('a lazy continuation line on any side', () => {
    bothWhole(
      doc('> One', 'lazy tail.', '>', '> Two.'),
      doc('> One here', 'lazy tail.', '>', '> Two.'),
      doc('> One', 'lazy tail.', '>', '> Two, outside.'),
    );
    bothWhole(
      doc('> One.', '>', '> Two.'),
      doc('> One, here.', '>', '> Two.'),
      doc('> One.', '>', '> Two, outside', 'lazy tail.'),
    );
  });

  test('a block that is a quote on only one side', () => {
    bothWhole(doc('Plain.'), doc('> Quoted here.'), doc('Plain, outside.'));
  });

  test('a quote whose saved version held no text', () => {
    bothWhole(doc('>'), doc('> Here.'), doc('> Outside.'));
  });

  test('each side deleting a different paragraph, which would empty the quote', () => {
    bothWhole(doc('> One.', '>', '> Two.'), doc('> One.'), doc('> Two.'));
  });

  test('an unclosed fence, whose merged quote would not read back as the blocks it was built from', () => {
    bothWhole(
      doc('> One.', '> Two.', '> ```', '> code'),
      doc('> One.', '> Two, here.', '> ```', '> code'),
      doc('> One.', '> Two.', '>', '> Inserted outside.', '>', '> ```', '> code'),
    );
  });

  test('an indented nested marker, which is kept twice inside the outer quote', () => {
    expect(
      reconcile({
        docName,
        base: doc('> Outer.', '>', '>  > Inner one.', '>  >', '>  > Inner two.'),
        ours: doc('> Outer.', '>', '>  > Inner one, here.', '>  >', '>  > Inner two.'),
        theirs: doc('> Outer.', '>', '>  > Inner one.', '>  >', '>  > Inner two, outside.'),
      }),
    ).toMatchObject({
      kind: 'both-kept',
      newContent: doc(
        '> Outer.',
        '>',
        '>  > Inner one, here.',
        '>  >',
        '>  > Inner two.',
        '>',
        '>  > Inner one.',
        '>  >',
        '>  > Inner two, outside.',
      ),
    });
  });
});

describe('the check on a quote merged from both sides', () => {
  const sides = {
    ...cleanMerge,
    base: doc('# T', '', '> One.', '>', '> Two.', '>', '> Three.', '', 'Tail.'),
    ours: doc('# T', '', '> One, here.', '>', '> Two.', '>', '> Three.', '', 'Tail.'),
    theirs: doc('# T', '', '> One.', '>', '> Two.', '>', '> Three, outside.', '', 'Tail.'),
  };
  const merged = doc(
    '# T',
    '',
    '> One, here.',
    '>',
    '> Two.',
    '>',
    '> Three, outside.',
    '',
    'Tail.',
  );

  test('accepts the merged quote, and the two whole versions one after the other', () => {
    expect(checkMergeOutput({ ...sides, newContent: merged })).toBeNull();
    expect(
      checkMergeOutput({
        ...sides,
        newContent: doc(
          '# T',
          '',
          '> One, here.',
          '>',
          '> Two.',
          '>',
          '> Three.',
          '',
          '> One.',
          '>',
          '> Two.',
          '>',
          '> Three, outside.',
          '',
          'Tail.',
        ),
      }),
    ).toBeNull();
  });

  test("refuses a quote that dropped the outside side's paragraph", () => {
    expect(checkMergeOutput({ ...sides, newContent: sides.ours })).toEqual({
      check: 'side-bytes',
      side: 'theirs',
      sideBlockIndex: 1,
    });
  });

  test("refuses a quote that dropped this side's paragraph", () => {
    expect(checkMergeOutput({ ...sides, newContent: sides.theirs })).toEqual({
      check: 'side-bytes',
      side: 'ours',
      sideBlockIndex: 1,
    });
  });

  test('refuses a merged quote that repeats a paragraph inside it', () => {
    expect(
      checkMergeOutput({
        ...sides,
        newContent: merged.replace('> Two.', '> Two.\n>\n> One, here.'),
      }),
    ).toEqual({ check: 'side-bytes', side: 'ours', sideBlockIndex: 1 });
  });

  test('refuses a merged quote that altered an untouched paragraph inside it', () => {
    expect(checkMergeOutput({ ...sides, newContent: merged.replace('> Two.', '> Two!') })).toEqual({
      check: 'side-bytes',
      side: 'ours',
      sideBlockIndex: 1,
    });
  });

  test('refuses a merged quote that altered the bytes of a changed paragraph', () => {
    expect(
      checkMergeOutput({
        ...sides,
        newContent: merged.replace('> Three, outside.', '>Three, outside.'),
      }),
    ).toEqual({ check: 'side-bytes', side: 'ours', sideBlockIndex: 1 });
  });

  test('refuses the merged quote landing twice', () => {
    expect(
      checkMergeOutput({
        ...sides,
        newContent: merged.replace(
          'Tail.',
          '> One, here.\n>\n> Two.\n>\n> Three, outside.\n\nTail.',
        ),
      }),
    ).toEqual({ check: 'single-occurrence', outputBlockIndex: 2 });
  });

  test('refuses the merged quote beside a whole copy of one side', () => {
    expect(
      checkMergeOutput({
        ...sides,
        newContent: merged.replace('Tail.', '> One, here.\n>\n> Two.\n>\n> Three.\n\nTail.'),
      }),
    ).not.toBeNull();
  });

  test('accepts a nested collision kept twice inside the quote and refuses it without the outside version', () => {
    const nested = {
      ...cleanMerge,
      base: NESTED_BASE,
      ours: NESTED_TYPED_HERE,
      theirs: NESTED_BASE.replace('> > ### 5.4 CI/CD', '> > ### 5.4 Deploys'),
    };
    const keptInside = NESTED_TYPED_HERE.replace(
      '> > ### 5.4 CI/CD pipeline',
      '> > ### 5.4 CI/CD pipeline\n> >\n> > ### 5.4 Deploys',
    );
    expect(checkMergeOutput({ ...nested, newContent: keptInside })).toBeNull();
    expect(checkMergeOutput({ ...nested, newContent: NESTED_TYPED_HERE })).toEqual({
      check: 'side-bytes',
      side: 'theirs',
      sideBlockIndex: 1,
    });
  });
});
