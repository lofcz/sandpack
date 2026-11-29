import { Bundler } from '../../bundler';
import { ITranspilationContext, ITranspilationResult, Transformer } from '../Transformer';

const MIME_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  mp3: 'audio/mpeg',
  mpeg: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  mp4: 'video/mp4',
  webm: 'video/webm',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  wasm: 'application/wasm',
};

export const ASSET_EXTENSIONS = Object.keys(MIME_TYPES);

/** The MIME type of a binary asset path, or undefined for any other file. */
export function assetMime(filepath: string): string | undefined {
  return MIME_TYPES[getExtension(filepath)];
}

/** The URL an imported asset becomes: its bytes as a base64 data URL. */
export function assetDataUrl(mime: string, bytes: Uint8Array): string {
  return `data:${mime};base64,${bytesToBase64(bytes)}`;
}

const getExtension = (filepath: string): string => {
  const match = /\.([^.]+)$/.exec(filepath);
  return match ? match[1].toLowerCase() : '';
};

const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  // Chunk the conversion to avoid blowing the call stack on large assets.
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunkSize)));
  }
  return btoa(binary);
};

/**
 * Turns imported binary assets (images, audio, video, fonts) into JS modules that export a base64
 * data URL, e.g. `import logo from './logo.png'` yields the URL string.
 *
 * The module source handed to transformers is read as UTF-8, which mangles
 * binary data, so we re-read the raw bytes straight from the zenfs layer.
 */
export class AssetTransformer extends Transformer {
  private bundler: Bundler | null = null;

  constructor() {
    super('asset-transformer');
  }

  async init(bundler: Bundler): Promise<void> {
    this.bundler = bundler;
  }

  async transform(ctx: ITranspilationContext, config: any): Promise<ITranspilationResult> {
    const filepath = ctx.module.filepath;
    const ext = getExtension(filepath);
    const mime = MIME_TYPES[ext];
    if (!mime) {
      throw new Error(`Unsupported asset type for ${filepath}`);
    }

    // The bundler fs is a single CachedFS over the ZenFS bound context (R3-48 G0-4);
    // re-read the raw bytes straight from the bound context (the gensync `readFile`
    // surface is UTF-8/string-only and would mangle binary data).
    if (!this.bundler) {
      throw new Error(`Cannot read asset ${filepath}: bundler unavailable`);
    }
    const contents = await this.bundler.fs.boundContext.fs.promises.readFile(filepath);
    const bytes = contents instanceof Uint8Array ? contents : new Uint8Array(contents as ArrayBuffer);
    const dataUrl = assetDataUrl(mime, bytes);

    return {
      code: `module.exports = ${JSON.stringify(dataUrl)};`,
      dependencies: new Set(),
    };
  }
}
