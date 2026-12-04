import { transformFile, TRANSPILER_VERSION } from '@lofcz/transpiler';

import { createBundlerHarness, type BundlerHarness } from '../testHarness/bundlerHarness';
import { EMBEDDED_TOOLCHAIN_HASH } from './embeddedToolchainHash';

// Dedicated module realm for the one-per-realm babel loopback so spotVerify()
// exercises the initialized preset's BabelTransformer worker chain (browser path).
const UTIL_SOURCE = `export const x = 42;\n`;
const APP_SOURCE = `export function App() { return <div>hello</div>; }\n`;
const COMMIT = 'd'.repeat(40);
const EMPTY_DIRTY = { dirtySet: new Set<string>(), writableLayer: new Set<string>() };

describe('ArtifactStore.spotVerify via preset Babel worker (browser path)', () => {
  let h: BundlerHarness;
  afterEach(() => h?.teardown());

  it('re-transpiles .ts and .tsx through the preset Babel worker and matches pre-transpiled artifacts byte-for-byte', async () => {
    const utilTransform = await transformFile({ path: '/app/src/util.ts', code: UTIL_SOURCE });
    const appTransform = await transformFile({ path: '/app/src/App.tsx', code: APP_SOURCE });
    if ('error' in utilTransform || 'error' in appTransform) {
      throw new Error('fixture failed to transform');
    }

    h = await createBundlerHarness(
      {
        'package.json': JSON.stringify({ name: 'g26-worker', main: 'src/App.tsx' }),
        'src/util.ts': UTIL_SOURCE,
        'src/App.tsx': APP_SOURCE,
        '.tinkerable/contribute-manifest.json': JSON.stringify({
          schemaVersion: 1,
          commitSha: COMMIT,
          entries: [
            { path: 'src/util.ts', sha: 'sha-util', type: 'blob' },
            { path: 'src/App.tsx', sha: 'sha-app', type: 'blob' },
          ],
        }),
        '.tinkerable/artifacts/index.json': JSON.stringify({
          schemaVersion: 1,
          toolchain: {
            transpiler: '@lofcz/transpiler',
            version: TRANSPILER_VERSION,
            toolchainHash: EMBEDDED_TOOLCHAIN_HASH,
            preset: 'react',
          },
          files: {
            '/src/util.ts': { srcSha: 'sha-util', out: 'transpiled/src/util.ts.js', deps: [] },
            '/src/App.tsx': { srcSha: 'sha-app', out: 'transpiled/src/App.tsx.js', deps: [] },
          },
        }),
        '.tinkerable/artifacts/transpiled/src/util.ts.js': utilTransform.code,
        '.tinkerable/artifacts/transpiled/src/App.tsx.js': appTransform.code,
      },
      { forCompile: true },
    );

    expect((await h.bundler.artifactStore.seed(EMPTY_DIRTY)).seeded).toBe(2);
    expect(await h.bundler.artifactStore.consult('/app/src/util.ts')).not.toBeNull();
    expect(await h.bundler.artifactStore.consult('/app/src/App.tsx')).not.toBeNull();

    const babelTransformer = h.bundler.preset!.getTransformer('babel-transformer')!;
    const transformSpy = rs.spyOn(babelTransformer, 'transform');

    const verdict = await h.bundler.artifactStore.spotVerify(2);
    expect(verdict.tampered).toBe(false);
    expect(verdict.sampled).toBe(2);
    expect(transformSpy).toHaveBeenCalledTimes(2);
    expect(h.babel.transformRequests.sort()).toEqual(['/app/src/App.tsx', '/app/src/util.ts']);
  });
});
