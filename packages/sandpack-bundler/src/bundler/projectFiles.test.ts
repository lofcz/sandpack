import { CSSTransformer } from './transforms/css';
import { ITranspilationContext } from './transforms/Transformer';
import { inlineProjectCssUrls, projectAssetPath, ProjectFileUrls } from './projectFiles';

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

it("inlines an app stylesheet's project files as the data URLs their imports give", async () => {
  const source = '@font-face { font-family: Kit; src: url(./fonts/Kit.woff2) format("woff2"); }\n.a { background: url("../images/fox.png") no-repeat; }\n.b { background: url(./missing.png); mask: url(#m); }';
  const code = await inlineProjectCssUrls(source, '/app/kit/theme.css', fs);
  expect(code).toContain(`url(data:font/woff2;base64,${Buffer.from(FONT).toString('base64')}) format("woff2")`);
  expect(code).toContain(`url(data:image/png;base64,${Buffer.from(PICTURE).toString('base64')}) no-repeat`);
  expect(code).toContain('url(./missing.png)');
  expect(code).toContain('url(#m)');
  expect(await inlineProjectCssUrls('.a { color: red }', '/app/styles.css', fs)).toBe('.a { color: red }');
});

it('runs through the CSS loader for app files, keeping @import resolution', async () => {
  const text: Record<string, string> = { '/app/kit/theme.css': '@font-face { font-family: Kit; src: url(fonts/Kit.woff2); }' };
  const ctx = {
    code: '@import "./kit/theme.css"; .app { background: url(images/fox.png); }',
    module: {
      id: '/app/styles.css',
      filepath: '/app/styles.css',
      bundler: {
        moduleRegistry: { modules: new Map() },
        fs: { ...fs, readFileAsync: async (path: string) => text[path] },
        resolveAsync: async (specifier: string, importer: string) => new URL(specifier, `file://${importer}`).pathname,
      },
    },
  } as unknown as ITranspilationContext;
  const result = await new CSSTransformer().transform(ctx, {});
  if (result instanceof Error) throw result;
  expect(result.code).toContain('url("data:font/woff2;base64,');
  expect(result.code).toContain('url("data:image/png;base64,');
  expect(result.code).not.toContain('fonts/Kit.woff2');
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
