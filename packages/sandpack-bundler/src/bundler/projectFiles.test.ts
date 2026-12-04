import { CSSTransformer } from './transforms/css';
import { ITranspilationContext } from './transforms/Transformer';
import { linkProjectCssUrls, projectAssetPath, ProjectFileUrls } from './projectFiles';

const FONT = Uint8Array.from([0, 1, 2, 3]);
const PICTURE = Uint8Array.from([137, 80, 78, 71]);
const files: Record<string, Uint8Array> = {
  '/app/kit/fonts/Kit.woff2': FONT,
  '/app/images/fox.png': PICTURE,
  '/app/images/hříbě.png': PICTURE,
};
const fs = {
  isFileAsync: async (path: string) => path in files,
  readBytesAsync: async (path: string) => files[path],
};

it('finds the project media file a URL names, relative to its file or to the project root', () => {
  expect(projectAssetPath('./fonts/Kit.woff2', '/app/kit/theme.css')).toBe('/app/kit/fonts/Kit.woff2');
  expect(projectAssetPath('../images/fox.png?v=2#x', '/app/kit/theme.css')).toBe('/app/images/fox.png');
  expect(projectAssetPath('images/fox.png', '/app/index.html')).toBe('/app/images/fox.png');
  expect(projectAssetPath('/images/fox.png', '/app/kit/theme.css')).toBe('/app/images/fox.png');
  expect(projectAssetPath('images/h%C5%99%C3%ADb%C4%9B.png', '/app/index.html')).toBe('/app/images/hříbě.png');
  for (const url of ['https://x.test/a.png', '//cdn/a.png', 'data:image/png;base64,AA==', 'blob:x', '#glow', '', '../../etc/a.png', 'App.tsx', '/node_modules/x/a.png']) {
    expect(projectAssetPath(url, '/app/index.html')).toBeNull();
  }
});

it("points an app stylesheet's project files at page URLs, one per file, whatever the files weigh", async () => {
  const source = '@font-face { font-family: Kit; src: url(./fonts/Kit.woff2) format("woff2"); }\n.a { background: url("../images/fox.png") no-repeat; }\n.b { background: url(./missing.png); mask: url(#m); }\n.c { background: url(/images/fox.png); }';
  const urls = new ProjectFileUrls();
  const code = await linkProjectCssUrls(source, '/app/kit/theme.css', fs, urls);
  const [font] = /url\((blob:[^)]+)\) format\("woff2"\)/.exec(code)!.slice(1);
  const pictures = [...code.matchAll(/url\((blob:[^)]+)\)(?! format)/g)].map((match) => match[1]);
  expect(pictures).toHaveLength(2);
  expect(pictures[0]).toBe(pictures[1]);
  expect(font).not.toBe(pictures[0]);
  expect(await (await fetch(font)).arrayBuffer()).toEqual(FONT.buffer);
  expect(code).toContain('url(./missing.png)');
  expect(code).toContain('url(#m)');
  expect(code).not.toContain('base64');
  // Linked already: a second pass has nothing left to place.
  expect(await linkProjectCssUrls(code, '/app/kit/theme.css', fs, urls)).toBe(code);
  expect(await linkProjectCssUrls('.a { color: red }', '/app/styles.css', fs, urls)).toBe('.a { color: red }');
});

const cssContext = (code: string, text: Record<string, string> = {}) => {
  const loads: string[] = [];
  const ctx = {
    code,
    module: {
      id: '/app/styles.css',
      filepath: '/app/styles.css',
      bundler: {
        moduleRegistry: { modules: new Map() },
        projectFileUrls: new ProjectFileUrls(),
        fs: { ...fs, readFileAsync: async (path: string) => text[path] },
        resolveAsync: async (specifier: string, importer: string) => new URL(specifier, `file://${importer}`).pathname,
      },
    },
  } as unknown as ITranspilationContext;
  const transformer = new CSSTransformer();
  const getLoader = transformer.getLoader.bind(transformer);
  transformer.getLoader = () => {
    loads.push('engine');
    return getLoader();
  };
  return { ctx, transformer, loads };
};

it('compiles a stylesheet that only names its own files without the CSS engine', async () => {
  const { ctx, transformer, loads } = cssContext('@font-face { font-family: Kit; src: url(kit/fonts/Kit.woff2); }\n.app { background: url(images/fox.png); }');
  const result = await transformer.transform(ctx, {});
  if (result instanceof Error) throw result;
  expect(loads).toEqual([]);
  expect(result.code).toMatch(/src: url\(blob:[^)]+\);/);
  expect(result.code).toMatch(/background: url\(blob:[^)]+\);/);
  expect(result.code).not.toContain('Kit.woff2');
});

it('runs through the CSS loader for app files that import others, keeping @import resolution', async () => {
  const { ctx, transformer, loads } = cssContext('@import "./kit/theme.css"; .app { background: url(images/fox.png); }', {
    '/app/kit/theme.css': '@font-face { font-family: Kit; src: url(fonts/Kit.woff2); }',
  });
  const result = await transformer.transform(ctx, {});
  if (result instanceof Error) throw result;
  expect(loads).toEqual(['engine']);
  expect([...result.code.matchAll(/url\("?blob:/g)]).toHaveLength(2);
  expect(result.code).not.toContain('fonts/Kit.woff2');
  expect(result.code).not.toContain('base64');
});

it('keeps the URL a stylesheet was given when the file changes, and gives the changed file a new one', async () => {
  const bytes: Record<string, Uint8Array> = { '/app/fonts/Kit.woff2': FONT };
  const cached = {
    boundContext: { fs: { promises: { readdir: async () => ['fonts', 'fonts/Kit.woff2'] } } },
    isFileAsync: async (path: string) => path in bytes,
    readBytesAsync: async (path: string) => bytes[path],
  };
  const urls = new ProjectFileUrls();
  const held = (await urls.hold('/app/fonts/Kit.woff2', cached))!;
  await urls.refresh(cached as never);
  expect(urls.resolve('fonts/Kit.woff2')).toBe(held);
  bytes['/app/fonts/Kit.woff2'] = Uint8Array.from([9, 9]);
  await urls.refresh(cached as never);
  expect(urls.resolve('fonts/Kit.woff2')).not.toBe(held);
  // The stylesheet compiled before the change still shows the bytes it named.
  expect(await (await fetch(held)).arrayBuffer()).toEqual(FONT.buffer);
  expect(await urls.hold('/app/fonts/Missing.woff2', cached)).toBeNull();
  expect(await urls.hold('/app/App.tsx', cached)).toBeNull();
});

it('serves project media files at their paths as page URLs, renewed when their bytes change', async () => {
  const bytes: Record<string, Uint8Array> = { '/app/images/fox.png': PICTURE };
  const cached = {
    boundContext: { fs: { promises: { readdir: async () => ['App.tsx', 'images', 'images/fox.png', 'node_modules/x/a.png'] } } },
    isFileAsync: async (path: string) => path in bytes,
    readBytesAsync: async (path: string) => bytes[path],
  };
  const urls = new ProjectFileUrls();
  await urls.refresh(cached as never);
  const first = urls.resolve('images/fox.png');
  expect(first).toMatch(/^blob:/);
  expect(urls.resolve('./images/fox.png')).toBe(first);
  expect(urls.resolve('/images/fox.png')).toBe(first);
  expect(urls.resolve('images/other.png')).toBeNull();
  expect(urls.resolve('https://x.test/images/fox.png')).toBeNull();
  expect(urls.resolve(42)).toBeNull();
  await urls.refresh(cached as never);
  expect(urls.resolve('images/fox.png')).toBe(first);
  bytes['/app/images/fox.png'] = Uint8Array.from([1]);
  await urls.refresh(cached as never);
  expect(urls.resolve('images/fox.png')).not.toBe(first);
});
