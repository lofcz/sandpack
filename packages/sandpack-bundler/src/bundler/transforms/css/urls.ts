import type { Bundler } from '../../bundler';
import { linkProjectCssUrls } from '../../projectFiles';
import { packageCssBase, rebasePackageCssUrls } from './package-urls';

/**
 * A stylesheet whose `url()`s name what the page can load: a package's files
 * on the npm file origin, the project's own files as page URLs. Each file's
 * `url()`s are relative to that file, so this runs per file, before any
 * bundling. References it cannot place are left as written.
 */
export function pageCssUrls(
  source: string,
  filePath: string,
  bundler: Pick<Bundler, 'moduleRegistry' | 'fs' | 'projectFileUrls'>,
): Promise<string> | string {
  const packageBase = packageCssBase(filePath, bundler.moduleRegistry);
  if (packageBase) return rebasePackageCssUrls(source, packageBase);
  return linkProjectCssUrls(source, filePath, bundler.fs, bundler.projectFileUrls);
}
