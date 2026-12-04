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

interface OxcResponse {
  code: string;
  dependencies: string[];
  errors: string[];
}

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
  const optionsJson = JSON.stringify({
    reactRefresh: hasReactRefresh(config),
    jsxRuntime: resolveJsxRuntime(config),
    inlineSourcemap: config?.sourceMaps !== false,
    compact: /node_modules/.test(filepath),
  });

  const raw = await runOxcTransform(filepath, code, optionsJson);
  const parsed = JSON.parse(raw) as OxcResponse;
  if (parsed.errors && parsed.errors.length > 0) {
    throw new Error(parsed.errors[0]);
  }

  return {
    code: parsed.code || 'module.exports = {};',
    dependencies: new Set(parsed.dependencies ?? []),
  };
}
