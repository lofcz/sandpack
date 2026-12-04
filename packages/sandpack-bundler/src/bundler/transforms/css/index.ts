import { CompilationError } from '../../../errors/CompilationError';
import { ITranspilationContext, ITranspilationResult, Transformer } from '../Transformer';
import type * as CssLoader from './css-loader';
import { analyzeCss, cssModuleSpecifiers } from '@lofcz/transpiler/css';
import { pageCssUrls } from './urls';

const BROWSER_URL_RE = /^(?:https?:|data:|blob:|\/\/|#)/i;

function hasBundledImport(css: string): boolean {
  return cssModuleSpecifiers(css).some(
    (target) => target !== '@tailwindcss/browser' && !BROWSER_URL_RE.test(target),
  );
}

export class CSSTransformer extends Transformer {
  private _loader: null | Promise<typeof CssLoader> = null;

  constructor() {
    super('css-transformer');
  }

  getLoader(): Promise<typeof CssLoader> {
    if (this._loader) {
      return this._loader;
    }
    this._loader = import('./css-loader');
    return this._loader;
  }

  async transform(ctx: ITranspilationContext, _config: unknown): Promise<ITranspilationResult> {
    try {
      const written = ctx.code ?? '';
      let analysis = analyzeCss(written);
      if (analysis.requiresResolution) {
        // A stylesheet that only names its own files (a kit's fonts) or a
        // package's is ready for the page once those references are placed: the
        // engine, and the download of it, is for stylesheets that import others.
        const placed = await pageCssUrls(written, ctx.module.filepath, ctx.module.bundler);
        if (placed !== written) analysis = analyzeCss(placed);
      }
      // The loader owns parsing the complete CSS import graph, including compiler
      // directives in imported stylesheets. Pass the original source into it.
      // A CSS module's class names are renamed by the engine.
      const needsBundling =
        (analysis as { requiresBundling?: boolean }).requiresBundling ??
        (analysis.requiresResolution && hasBundledImport(analysis.css));
      if (needsBundling || ctx.module.filepath.endsWith('.module.css')) {
        return await (await this.getLoader()).default(ctx);
      }
      const ready = analysis.requiresTailwind && !analysis.tailwindImports.length
        ? `@import "tailwindcss";\n${analysis.css}`
        : analysis.css;
      return { code: ready, dependencies: new Set<string>() };
    } catch (err) {
      // Loader already returns CompilationError; this covers init/import failures.
      return new CompilationError(err as Error, ctx.module.filepath);
    }
  }
}
