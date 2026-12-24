import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  getLightboxItemKey,
  reconcilePinnedLightboxState,
  reconcileSelectedArtifactId,
  resolvePinnedLightboxIndex,
} from '../../web/src/lightboxState.js';

describe('APM-17: Lightbox & log viewer state persistence across 5s background refreshes', () => {
  it('1. getLightboxItemKey prefers non-empty artifact id and falls back to src', () => {
    assert.equal(
      getLightboxItemKey({ id: 'art-1', src: '/api/artifacts/art-1' }),
      'art-1',
    );
    assert.equal(
      getLightboxItemKey({ id: '  ', src: '/api/artifacts/fallback.png' }),
      '/api/artifacts/fallback.png',
    );
    assert.equal(
      getLightboxItemKey({ src: '/api/artifacts/qr.png' }),
      '/api/artifacts/qr.png',
    );
  });

  it('2. resolvePinnedLightboxIndex keeps active image pinned across fresh array references, prepends, appends & reorders', () => {
    const initial = [
      { id: 'img-1', src: '/a/1.png', filename: '01.png' },
      { id: 'img-2', src: '/a/2.png', filename: '02.png' },
      { id: 'img-3', src: '/a/3.png', filename: '03.png' },
    ];
    const activeKey = getLightboxItemKey(initial[1]); // image 2/3

    // Identical content in a brand-new array/object references (typical 5s poll)
    const polledClone = initial.map((x) => ({ ...x }));
    assert.equal(resolvePinnedLightboxIndex(polledClone, activeKey), 1);

    // New image prepended during active agent run -> index shifts smoothly to keep same image
    const withPrepended = [
      { id: 'img-0', src: '/a/0.png', filename: '00.png' },
      ...polledClone,
    ];
    assert.equal(resolvePinnedLightboxIndex(withPrepended, activeKey), 2);

    // New image appended -> index stays 1
    const withAppended = [
      ...polledClone,
      { id: 'img-4', src: '/a/4.png', filename: '04.png' },
    ];
    assert.equal(resolvePinnedLightboxIndex(withAppended, activeKey), 1);

    // Only returns null if active image was genuinely deleted or closed
    const withoutImg2 = polledClone.filter((x) => x.id !== 'img-2');
    assert.equal(resolvePinnedLightboxIndex(withoutImg2, activeKey), null);
    assert.equal(resolvePinnedLightboxIndex(polledClone, null), null);
  });

  it('3. reconcilePinnedLightboxState updates gallery items while preserving pinned image and safely closes on deletion', () => {
    const v1 = [
      { id: 'qr-1', src: '/t/qr-1.png', filename: 'qr-1.png', sizeBytes: 1200 },
      { id: 'qr-2', src: '/t/qr-2.png', filename: 'qr-2.png', sizeBytes: 1500 },
    ];
    const openState = { items: v1, activeKey: 'qr-2' };

    const v2 = [
      { id: 'qr-0', src: '/t/qr-0.png', filename: 'qr-0.png', sizeBytes: 900 },
      { id: 'qr-1', src: '/t/qr-1.png', filename: 'qr-1.png', sizeBytes: 1200 },
      { id: 'qr-2', src: '/t/qr-2.png', filename: 'qr-2.png', sizeBytes: 1500 },
    ];

    const reconciled = reconcilePinnedLightboxState(openState, v2);
    assert.ok(reconciled);
    assert.equal(reconciled.activeKey, 'qr-2');
    assert.equal(reconciled.activeIndex, 2);
    assert.equal(reconciled.items.length, 3);

    // Deleting qr-2 safely closes the lightbox
    const v3 = v2.filter((item) => item.id !== 'qr-2');
    assert.equal(reconcilePinnedLightboxState(openState, v3), null);
    assert.equal(reconcilePinnedLightboxState(null, v2), null);
  });

  it('4. reconcileSelectedArtifactId preserves active log file across background refreshes and falls back only when removed', () => {
    const logs = [{ id: 'log-build' }, { id: 'log-e2e' }];
    // Preserves second selected log file across new array reference
    assert.equal(
      reconcileSelectedArtifactId('log-e2e', logs.map((x) => ({ ...x }))),
      'log-e2e',
    );
    // Preserves selection when a new log artifact is added
    assert.equal(
      reconcileSelectedArtifactId('log-e2e', [{ id: 'log-new' }, ...logs]),
      'log-e2e',
    );
    // Falls back to first log file when previously selected artifact was deleted
    assert.equal(
      reconcileSelectedArtifactId('log-deleted', logs),
      'log-build',
    );
    // Empty list returns null
    assert.equal(reconcileSelectedArtifactId('log-e2e', []), null);
  });

  it('5. regression guard: App.tsx and detail views avoid inline onProjectResolved churn and unconditional lightbox resets', () => {
    const webSrcRoot = path.resolve(import.meta.dirname, '../../web/src');
    const appSrc = fs.readFileSync(path.join(webSrcRoot, 'App.tsx'), 'utf8');
    const taskDetailSrc = fs.readFileSync(
      path.join(webSrcRoot, 'components/TaskDetailPage.tsx'),
      'utf8',
    );
    const testRunDetailSrc = fs.readFileSync(
      path.join(webSrcRoot, 'components/TestRunDetailView.tsx'),
      'utf8',
    );

    // App.tsx must pass memoized handleProjectResolved, never inline arrow functions
    assert.equal(
      /onProjectResolved=\{\s*\(pid\)\s*=>/.test(appSrc),
      false,
      'App.tsx must not pass inline onProjectResolved arrow functions that re-trigger child load effects every 5s',
    );
    assert.ok(
      appSrc.includes('onProjectResolved={handleProjectResolved}'),
      'App.tsx must pass stable handleProjectResolved callback',
    );

    // TaskDetailPage loadDetail & TestRunDetailView loadRunDetail must not depend on parent callback identity
    assert.equal(
      /\[onProjectResolved\]/.test(taskDetailSrc),
      false,
      'TaskDetailPage loadDetail must not depend on [onProjectResolved]',
    );
    assert.equal(
      /\[onProjectResolved\]/.test(testRunDetailSrc),
      false,
      'TestRunDetailView loadRunDetail must not depend on [onProjectResolved]',
    );

    // TaskDetailPage must pin lightbox by artifact key rather than resetting lightbox on textArtifacts change
    assert.ok(
      taskDetailSrc.includes('lightboxArtifactKey'),
      'TaskDetailPage must pin lightbox by stable artifact key',
    );
    assert.ok(
      taskDetailSrc.includes('resolvePinnedLightboxIndex'),
      'TaskDetailPage must resolve pinned lightbox index from artifact key',
    );
  });
});
