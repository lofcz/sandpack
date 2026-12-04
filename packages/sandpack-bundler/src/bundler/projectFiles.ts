import { APP_ROOT, underAppRoot } from '../fsLayout';
import type { CachedFS } from '../FileSystem/CachedFS';
import { assetMime } from './transforms/asset';
import { rewriteCssUrls } from './transforms/css/package-urls';

/**
 * The project media file (image, audio, video, font) a URL written in the app
 * names, as a sandbox path, or null. A relative URL is read against `from`, a
 * root-relative one against the project root, as a dev server serves an app's
 * files; scheme, protocol-relative and fragment URLs are not project files.
 */
export function projectAssetPath(url: string, from: string): string | null {
  if (!url || /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(url)) return null;
  const clean = url.split(/[?#]/)[0];
  if (!clean) return null;
  let path: string;
  try {
    const dir = from.slice(0, from.lastIndexOf('/') + 1);
    path = decodeURIComponent(new URL(clean.startsWith('/') ? APP_ROOT + clean : clean, `file://${dir}`).pathname);
  } catch {
    return null;
  }
  if (!path.startsWith(`${APP_ROOT}/`) || path.includes('/node_modules/')) return null;
  return assetMime(path) ? path : null;
}

type ProjectFileReader = Pick<CachedFS, 'isFileAsync' | 'readBytesAsync'>;

/**
 * An app stylesheet's `url()`s that name project files, as page URLs of those
 * files. The preview injects stylesheets into its own page, where a relative
 * `url()` would resolve against the bundler, not the project. The stylesheet
 * keeps its size whatever the files weigh, and the page loads only the files it
 * uses: of a kit's nine font faces, the ones the material is set in.
 */
export async function linkProjectCssUrls(
  source: string,
  filePath: string,
  fs: ProjectFileReader,
  urls: ProjectFileUrls,
): Promise<string> {
  const wanted = new Set<string>();
  rewriteCssUrls(source, (url) => {
    const path = projectAssetPath(url, filePath);
    if (path) wanted.add(path);
    return url;
  });
  if (wanted.size === 0) return source;
  const linked = new Map<string, string>();
  for (const path of wanted) {
    const url = await urls.hold(path, fs);
    if (url) linked.set(path, url);
  }
  return rewriteCssUrls(source, (url) => {
    const path = projectAssetPath(url, filePath);
    return (path && linked.get(path)) || url;
  });
}

interface ProjectFile {
  bytes: Uint8Array;
  url: string;
}

/**
 * The project's media files as URLs of this page, so an app may name its own
 * files at runtime (`<img src="images/fox.png">`, a path kept in data) the way
 * a dev server serves them. Rebuilt before each evaluation from the bytes the
 * file system already holds; a file keeps its URL until its bytes change.
 */
export class ProjectFileUrls {
  private files = new Map<string, ProjectFile>();
  // URLs written into compiled stylesheets. A stylesheet is not compiled again
  // when a file it names changes, so its URLs stay valid for the life of the page.
  private held = new Set<string>();

  private fileOf(path: string, mime: string, bytes: Uint8Array): ProjectFile {
    const known = this.files.get(path);
    if (known && known.bytes === bytes) return known;
    return { bytes, url: URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime })) };
  }

  private release(file: ProjectFile): void {
    if (!this.held.has(file.url)) URL.revokeObjectURL(file.url);
  }

  /** The page URL of the project media file at `path` for a stylesheet to keep, or null when there is no such file. */
  async hold(path: string, fs: ProjectFileReader): Promise<string | null> {
    const mime = assetMime(path);
    if (!mime || !(await fs.isFileAsync(path))) return null;
    const known = this.files.get(path);
    const file = this.fileOf(path, mime, await fs.readBytesAsync(path));
    if (known && known !== file) this.release(known);
    this.files.set(path, file);
    this.held.add(file.url);
    return file.url;
  }

  async refresh(fs: CachedFS): Promise<void> {
    const entries = (await fs.boundContext.fs.promises.readdir(APP_ROOT, { recursive: true })) as string[];
    const next = new Map<string, ProjectFile>();
    for (const entry of entries) {
      const path = underAppRoot(`/${entry}`);
      const mime = assetMime(path);
      if (!mime || path.includes('/node_modules/') || !(await fs.isFileAsync(path))) continue;
      next.set(path, this.fileOf(path, mime, await fs.readBytesAsync(path)));
    }
    for (const [path, file] of this.files) if (next.get(path) !== file) this.release(file);
    this.files = next;
  }

  /** The page URL of the project file `value` names, or null to keep `value`. */
  resolve(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const path = projectAssetPath(value.trim(), `${APP_ROOT}/index.html`);
    return path ? (this.files.get(path)?.url ?? null) : null;
  }
}

const INSTALLED = Symbol.for('sandpack.projectFileUrls');
const MEDIA_ATTRIBUTES = new Set(['src', 'poster']);

/**
 * Media elements given a project path load that file: `src` and `poster` set
 * as attributes (as React sets them) or as properties. Installed once per page.
 */
export function installProjectFileUrls(urls: ProjectFileUrls): void {
  if (typeof HTMLImageElement === 'undefined') return;
  const global = globalThis as unknown as Record<symbol, boolean>;
  if (global[INSTALLED]) return;
  global[INSTALLED] = true;
  const isMedia = (element: Element) =>
    element instanceof HTMLImageElement || element instanceof HTMLSourceElement || element instanceof HTMLMediaElement;
  const setAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (this: Element, name: string, value: string) {
    const url = MEDIA_ATTRIBUTES.has(name.toLowerCase()) && isMedia(this) ? urls.resolve(value) : null;
    return setAttribute.call(this, name, url ?? value);
  };
  const properties: [object, string][] = [
    [HTMLImageElement.prototype, 'src'],
    [HTMLSourceElement.prototype, 'src'],
    [HTMLMediaElement.prototype, 'src'],
    [HTMLVideoElement.prototype, 'poster'],
  ];
  for (const [prototype, property] of properties) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, property);
    const set = descriptor?.set;
    if (!descriptor || !set) continue;
    Object.defineProperty(prototype, property, {
      ...descriptor,
      set(this: Element, value: unknown) {
        set.call(this, urls.resolve(value) ?? value);
      },
    });
  }
}
