import { ensureOxc, runOxcTransform } from './oxc-runtime';

export { ensureOxc };

export interface ITransformData {
  code: string;
  filepath: string;
  config: any;
}

export interface BabelTransformResult {
  code: string;
  dependencies: Set<string>;
}

const FLAG_REACT_REFRESH = 1 << 0;
const FLAG_CLASSIC_JSX = 1 << 1;
const FLAG_INLINE_SOURCEMAP = 1 << 2;
const FLAG_COMPACT = 1 << 3;

function entryName(entry: unknown): string | null {
  if (typeof entry === 'string') return entry;
  if (Array.isArray(entry) && typeof entry[0] === 'string') return entry[0];
  return null;
}

function entryOptions(entry: unknown): Record<string, unknown> | null {
  if (Array.isArray(entry) && entry[1] && typeof entry[1] === 'object') {
    return entry[1] as Record<string, unknown>;
  }
  return null;
}

function hasReactRefresh(config: any): boolean {
  if (!Array.isArray(config?.plugins)) return false;
  for (const plugin of config.plugins) {
    const name = entryName(plugin);
    if (name && name.includes('react-refresh')) return true;
  }
  return false;
}

function resolveJsxRuntime(config: any): 'automatic' | 'classic' {
  if (!Array.isArray(config?.presets)) return 'automatic';
  for (const preset of config.presets) {
    const name = entryName(preset);
    if (name === 'react' || name === '@babel/preset-react') {
      const opts = entryOptions(preset);
      if (opts?.runtime === 'classic') return 'classic';
      return 'automatic';
    }
  }
  return 'automatic';
}

/**
 * Per-file JS/TS/JSX/TSX compiler backed by our single-threaded Oxc WASM crate
 * (`crates/oxc-transpiler-wasm`). Keeps the `transformBabel` export name and
 * signature so every consumer (worker, CLI, sandbox bundler) stays source-compatible.
 */
export async function transformBabel({
  code,
  filepath,
  config,
}: ITransformData): Promise<BabelTransformResult> {
  let flags = 0;
  if (hasReactRefresh(config)) flags |= FLAG_REACT_REFRESH;
  if (resolveJsxRuntime(config) === 'classic') flags |= FLAG_CLASSIC_JSX;
  if (config?.sourceMaps !== false) flags |= FLAG_INLINE_SOURCEMAP;
  if (/node_modules/.test(filepath)) flags |= FLAG_COMPACT;

  const result = await runOxcTransform(filepath, code, flags);
  if (result.errors.length > 0) {
    throw new Error(result.errors[0]);
  }

  return {
    code: result.code || 'module.exports = {};',
    dependencies: new Set(result.dependencies),
  };
}
