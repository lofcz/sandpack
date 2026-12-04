// Lazy-loaded classic worker chunk for `.md`/`.mdx` compilation.
// Loaded via `importScripts('mdx-worker-chunk.js')` only when a material
// actually requests `mdx-compile`, keeping non-MDX worker downloads free of
// `@mdx-js/mdx` + remark (~650 KB raw / 142 KB br-11).
import { compileMdx } from '../src/mdx/compile';

(self as unknown as { __irCompileMdx: typeof compileMdx }).__irCompileMdx = compileMdx;
