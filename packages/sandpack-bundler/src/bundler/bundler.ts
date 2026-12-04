import { BundlerError } from '../errors/BundlerError';
import { CachedFS } from '../FileSystem/CachedFS';
import { RegistryFS, RegistryFileFetcher } from '../FileSystem/RegistryFS';
import { IFrameParentMessageBus } from '../protocol/iframe';
import { AuthService } from '../auth/AuthService';
import { ThemeService } from '../theme/ThemeService';
import { FormFactorService } from '../formFactor/FormFactorService';
import { EditorContextService } from '../editor/EditorContextService';
import { CatalogService } from '../catalog/CatalogService';
import { MountService } from '../mounts/MountService';
import { APP_ROOT, MANIFEST_SIDECAR_PATH, underAppRoot, stripAppRoot } from '../fsLayout';
import {
  computeRequestDepMap,
  getWrapperCode,
  importedPackages,
  isTransformable,
  packageEntry,
  packageName,
  rootRuntimeDependencies,
  selectReactChain,
} from '@lofcz/transpiler/runtime';
import { cssModuleSpecifiers } from '@lofcz/transpiler/css';
import { ModuleNotFoundError } from '../errors/ModuleNotFound';
import { FetchError } from '../errors/FetchError';
import { ArtifactStore } from './artifacts/artifactStore';
import { getEmbeddedToolchain } from './artifacts/embeddedToolchain';
import { BundlerStatus, BuildProgressUpdate } from '../protocol/message-types';
import { ResolverCache, resolveAsync } from '../resolver/resolver';
import { resolveSelfHostVersion, fetchVendoredModule, SelfHostResolutionError } from './registryResolvedModules';
import { verifyVendoredFiles, decideIntegrity, type SdkIntegrity, type FileHashes } from './sdkIntegrity';
import { MountLifecycle, type MountContext } from './mountLifecycle';
import { IPackageJSON } from '../types';
import { DelayedEmitter, Emitter } from '../utils/emitter';
import { replaceHTML } from '../utils/html';
import * as logger from '../utils/logger';
import { NamedPromiseQueue } from '../utils/NamedPromiseQueue';
import { nullthrows } from '../utils/nullthrows';
import { DepMap, ModuleRegistry } from './module-registry';
import { resolveFromCdnLayout } from './module-registry/cdnLayoutResolve';
import { NodeBuiltin, providedModuleCode } from './nodeBuiltins';
import { EMPTY_SHIM } from '../resolver/utils/constants';
import { LocksetSection, validateLockset } from './module-registry/lockset';
import { collectLocalEntrySideEffects } from './sideEffectImports';
import { scanLocalImports } from './importScan';
import { Module, TranspileResult } from './module/Module';
import { HotContext } from './module/hot';
import { describeThrown } from '../error-listener/thrown-value';
import { Preset } from './presets/Preset';
import { getPreset } from './presets/registry';
import { emitPerfMarker } from './perfMarkers';
import { retryFetch, registerImmutableUrlPrefix } from '../utils/fetch'
import { basename, dirname } from '../utils/path'
import type { FrontmatterParseResult } from './frontmatter';
import { installProjectFileUrls, ProjectFileUrls } from './projectFiles';
import { assetMime } from './transforms/asset';
import { bindContext, CopyOnWrite, InMemory, mount, resolveMountConfig, fs as zenfs } from '@zenfs/core';

export type TransformationQueue = NamedPromiseQueue<Module>;
export type MetadataChange = {
  type: 'metadata-update',
  update: Record<string, Record<string, any>>
};

// Self-hosted, versioned packages the bundler resolves from an origin we control
// instead of the sandpack CDN (SDK_PACKAGING_SPEC §5). Files live under
// `<base>/v/<version>/` — the SDK's release CI publishes its `dist/` + a
// `manifest.json` there. Self-hosting makes the pinned version available the
// instant our own CI finishes (immune to npm→CDN replication lag) over an
// SRI-able origin, and is the SOLE delivery path: there is no host-injected
// singleton anymore (copy-sdk.sh / static vendoring removed). Resolution is
// implicit — see `addLocalModules`.
const SELF_HOST_BASES: Record<string, string> = {
  '@immediately-run/sdk': 'https://immediately-run.github.io/immediately-run-sdk',
};

// The version fetched for a self-hosted module when the app declares no SDK
// dependency at all (SDK_PACKAGING_SPEC §5.1(c) — a declared-but-non-concrete
// specifier fails closed instead, see resolveSelfHostVersion). Must be a
// version the SDK release CI has published to `/v/<version>/`. Bump on SDK
// releases.
const DEFAULT_SDK_VERSION = '0.11.0';

// Oldest version each self-hosted module may pin (SDK_PACKAGING_SPEC §5.1(b)).
// Pins below the floor fail closed at resolve time: 0.2.7 ships a fatal
// sandboxUtils↔runtime import cycle that infinite-loops this bundler at boot
// ("Maximum call stack size exceeded"), so booting it would crash anyway —
// fail with a clear error instead.
const SELF_HOST_FLOORS: Record<string, string> = {
  '@immediately-run/sdk': '0.2.8',
};

// Each self-host `/v/<version>/` path encodes the exact version, so its
// responses are immutable and may be served cache-first from the persistent
// (parent-side) cache. Register the `/v/` prefix so retryFetch routes it through
// that cache — and keep it in sync with the parent's IMMUTABLE_URL_ALLOWLIST
// (immediately-run-sandpack immutable-fetch-protocol.ts), which gates what the
// parent will fetch on the opaque-origin iframe's behalf.
for (const base of Object.values(SELF_HOST_BASES)) {
  registerImmutableUrlPrefix(`${base.replace(/\/$/, '')}/v/`);
}

export const DEFAULT_CODE = `
"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
`.trim()

interface IBundlerOpts {
  messageBus: IFrameParentMessageBus;
  auth: AuthService;
  theme: ThemeService;
  editorContext: EditorContextService;
  catalog: CatalogService;
  formFactor: FormFactorService;
  mounts: MountService;
}

const DEFAULT_EXTENSIONS = ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mdx'];
const SCRIPT_RE = /\.[cm]?[jt]sx?$/;
const hasOwnKey = (map: object, key: string): boolean => Object.prototype.hasOwnProperty.call(map, key);

export class Bundler {
  private lastHTML: string | null = null;
  private reloadRequested = false;
  get isReloading(): boolean {
    return this.reloadRequested;
  }
  // Public so transformers reached via `Transformer#init(bundler)` can use the
  // parent handshake — the `BabelTransformer` needs `getBabelPort()`.
  messageBus: IFrameParentMessageBus;

  // Auth/account state mirrored from the parent. App code reaches it via the
  // SDK at `module.evaluation.module.bundler.auth` (same path it already uses
  // for `messageBus` / `onMetadataChange`).
  auth: AuthService;

  // Host UI theme mirrored from the parent. Reached by app code via the SDK at
  // `module.evaluation.module.bundler.theme` (getHostTheme / useHostTheme).
  theme: ThemeService;

  // Editor context (the dirty set, §5.3) mirrored from the parent. Reached via
  // the SDK at `module.evaluation.module.bundler.editorContext` (useEditorContext).
  editorContext: EditorContextService;

  // Method catalog (§5.5) mirrored from the parent. Reached via the SDK at
  // `module.evaluation.module.bundler.catalog` (useCatalog).
  catalog: CatalogService;

  // Form factor of the rendered surface, mirrored from the parent. Reached via
  // the SDK at `module.evaluation.module.bundler.formFactor` (useFormFactor).
  formFactor: FormFactorService;

  // Mounts available to the sandbox, mirrored from the parent. Reached by app
  // code via the SDK at `module.evaluation.module.bundler.mounts`.
  mounts: MountService;

  fs: CachedFS;
  /** Pre-transpiled artifact seeding/consult/write-through (§5.1, §5.3). */
  artifactStore: ArtifactStore;
  /** The project's media files as page URLs, for paths the app names at runtime. */
  // Shared with the stylesheet transform, which names project files by these URLs.
  readonly projectFileUrls = new ProjectFileUrls();
  moduleRegistry: ModuleRegistry;

  parsedPackageJSON: IPackageJSON | null = null;
  // Map filepath => Module
  modules: Map<string, Module> = new Map();
  transformationQueue: TransformationQueue;
  resolverCache: ResolverCache = new Map();
  // Resolution-RESULT cache (specifier+dir → resolved path), distinct from
  // resolverCache (which memoizes package.json/tsconfig *content*, not results).
  // The resolution algorithm is the cold-boot cost — ~3k resolveAsync calls over the
  // precompiled node_modules closure, each re-running candidate generation + probes
  // even with cached reads. Node resolution is dir-relative, so two files in the same
  // dir resolve a given specifier identically: keying by dirname dedups them. Reset
  // per compile alongside resolverCache, so edits get fresh resolution.
  resolutionCache: Map<string, Promise<string>> = new Map();
  // R3-49d CDN-layout fast path: per-package alias-eligibility verdict (immutable
  // for the closure) + fast-hit/fall-through counters (diagnostic, logged once at
  // boot). Reset per compile alongside the resolution caches.
  private cdnLayoutEligibility: Map<string, boolean> = new Map();
  private cdnFastHits = 0;
  private cdnFallThroughs = 0;
  // Filepaths of modules whose evaluation is in progress (synchronous require
  // chain), used by Module.evaluate to detect import cycles instead of
  // recursing into a stack overflow.
  evaluationStack: string[] = [];
  hasHMR = false;
  // True until the first evaluation has succeeded.
  isFirstLoad = true;
  preset: Preset | undefined;
  private presetName: string | undefined;
  private presetImplicit: DepMap | undefined;

  // The package.json the installed and linked node_modules were resolved for;
  // null until that install is complete. A build that fails after it (a compile
  // error, a throwing first evaluation) is retried against the same install.
  private linkedPackageJSON: string | null = null;
  private packageJSONSource: string | null = null;
  private compileAttempted = false;

  // Modules this compile has tried to load: the read error when that failed,
  // else null. One that failed in an earlier compile gets a fresh attempt.
  private loadAttempts = new Map<string, BundlerError | null>();
  // Modules that went through their transform at least once.
  private transformedBefore = new WeakSet<Module>();

  // Map from module id => parent module ids
  initiators = new Map<string, Set<string>>();
  runtimes: string[] = [];

  // Resolved modules harvested from the local entry's (`src/main.tsx`)
  // side-effect imports — CSS, polyfills — applied before the app renders so a
  // default Vite scaffold "just works" (DG-2 / decision #27). Populated on the
  // first compile; evaluated in the first-load branch of the evaluate callback.
  private sideEffectModulePaths: string[] = [];

  // Transform results the boot scan produced (`scanModuleSpecifiers`), keyed by
  // path with the source they were made from; compile adopts each once.
  private bootTranspiles = new Map<string, { source: string; result: TranspileResult }>();
  private selfHostLoaders = new Map<string, () => Promise<void>>();

  private readonly mountLifecycle = new MountLifecycle();
  private onMetadataChangeEmitter = new DelayedEmitter<MetadataChange>();
  onMetadataChange = this.onMetadataChangeEmitter.event;

  private onStatusChangeEmitter = new Emitter<BundlerStatus>();
  onStatusChange = this.onStatusChangeEmitter.event;

  private scannedFiles = 0;
  private compiledFiles = 0;

  reportProgress(update: BuildProgressUpdate): void {
    this.messageBus.sendMessage('build-progress', update);
  }

  // Injectable RegistryFS lazy-fetch function (the G0-0 harness injects a network
  // spy so a test can observe lazy unpkg fetches). Undefined → RegistryFS uses its
  // built-in `retryFetch`-through-the-parent-cache default.
  private registryFetcher?: RegistryFileFetcher;
  // Guards `setupModuleMounts()` so the bundler-owned mounts are assembled exactly
  // once (it is called both from `index.ts` after construction and defensively at
  // the top of `compile()`).
  private mountsReady = false;
  private lastMetadata: Map<string, Record<string, any>> = new Map();
  // Host-pinned SDK integrity hashes (SDK_PACKAGING_SPEC §5.2), set from
  // IInitConfig before the initial compile; undefined → verification skipped.
  private sdkIntegrity?: SdkIntegrity;

  // The §5.2 dirty set: repo-relative paths in the COW writable layer (edited in
  // a previous session) + the journal's deleted set, pushed by the host on
  // register-frame. Consulted by artifact seeding so a dirty path is never seeded
  // (its `/app` content no longer matches the zip the artifact was built from).
  private dirtyPaths: Set<string> = new Set();

  /**
   * Records files the parent reported as changed. ZenFS's `Port` backend does
   * not forward watch events across the iframe boundary, so the bundler cannot
   * observe parent-side writes on its own — the parent relays the changed paths
   * (see the `fs-change` handler in `index.ts`). This invalidates the cached
   * contents and queues the paths for the next incremental compile.
   */
  markFilesChanged(paths: string[]): void {
    this.fs.markChanged(paths);
  }

  constructor(options: IBundlerOpts) {
    this.transformationQueue = new NamedPromiseQueue(true, 50);
    this.moduleRegistry = new ModuleRegistry(this);
    // R3-48 G0-4: the bundler reads + writes through a single ZenFS bound context.
    // Bind at the filesystem root (not just the repo) so module resolution can reach
    // the whole tree — `/app` (Port), `/node_modules` (CoW over RegistryFS) and
    // `/transpiled` (tmpfs) are mounts assembled by `setupModuleMounts()` before the
    // first compile; dynamic mounts (`/firestore`) appear as siblings. Repo-relative
    // reads below are anchored to `APP_ROOT` explicitly.
    this.fs = new CachedFS(bindContext({ root: '/', pwd: '/' }));
    this.artifactStore = new ArtifactStore(
      this.fs,
      getEmbeddedToolchain(),
      (appModulePath, source) => this.retranspileForSpotVerify(appModulePath, source),
    );
    this.messageBus = options.messageBus;
    this.auth = options.auth;
    this.theme = options.theme;
    this.editorContext = options.editorContext;
    this.catalog = options.catalog;
    this.formFactor = options.formFactor;
    this.mounts = options.mounts;

    // Mount-lifecycle hooks (§11.3). The MDX-frontmatter scan is the first action,
    // scoped to the app root (it skips dynamic mounts — a granted space isn't an
    // app-MDX source by default, and scanning it would be unbounded work). Future
    // post-mount behaviours register here without touching the mount sites.
    this.mountLifecycle.register({
      name: 'mdx-metadata',
      onMount: (ctx) => (ctx.isAppRoot ? this.preloadMDXMetadata() : undefined),
    });
  }

  /** Run post-mount lifecycle actions for a freshly-mounted fs (§11.3). Called by
   *  the runtime at the app-root mount (boot) and each dynamic mount. */
  runPostMount(ctx: MountContext): Promise<void> {
    return this.mountLifecycle.runMount(ctx);
  }

  /** Run pre-unmount lifecycle actions before a mount is torn down (§11.3). */
  runPreUnmount(ctx: MountContext): Promise<void> {
    return this.mountLifecycle.runUnmount(ctx);
  }

  /**
   * Inject the {@link RegistryFS} lazy-fetch function (the G0-0 harness's network
   * spy). MUST be called before {@link setupModuleMounts} mounts `/node_modules`,
   * since the fetcher is captured into the `RegistryFS` instance there.
   */
  setRegistryFetcher(fetcher: RegistryFileFetcher): void {
    this.registryFetcher = fetcher;
  }

  /**
   * Assemble the bundler-owned mount table (R3-48 G0-4, plan §G0-4 step 1):
   *
   *  - `/node_modules` = `CopyOnWrite`: a writable `InMemory` tmpfs over a read-only
   *    {@link RegistryFS} (over THIS bundler's `ModuleRegistry`). Reads are served
   *    from the registry / lazy unpkg fetch; the bundler's own writes
   *    (`registerRuntime` / `addPreloadedModule` / `addLocalModules`) land on the
   *    writable side. RegistryFS owns no journal — registry files are never deleted.
   *  - `/transpiled` = `InMemory` tmpfs (consumed in Phase 03; mounted now so the
   *    spec §3 layout is final).
   *
   * The Bundler owns this assembly (not `index.ts`) because `RegistryFS` needs this
   * bundler's `ModuleRegistry`, which is created in the constructor and circularly
   * references the bundler (plan §G0-4 note). Idempotent: safe to call from
   * `index.ts` after construction AND defensively at the top of `compile()`.
   */
  async setupModuleMounts(): Promise<void> {
    if (this.mountsReady) return;
    this.mountsReady = true;

    const nodeModulesFs = await resolveMountConfig({
      backend: CopyOnWrite,
      readable: new RegistryFS(this.moduleRegistry, this.registryFetcher),
      writable: { backend: InMemory, label: 'node_modules-writable' },
    });
    // A read must not count as a write. Updating the access time makes ZenFS
    // copy every file it reads into the writable layer, and two first reads
    // below one directory (the packages of one scope) race to create it there:
    // the loser fails with EEXIST, the resolver takes that package.json for
    // absent, and the import ends as 'Dependency "x" not collected'.
    nodeModulesFs.attributes.set('no_atime');
    await this.materializeMountPoint('/node_modules');
    mount('/node_modules', nodeModulesFs);

    const transpiledFs = await resolveMountConfig({ backend: InMemory, label: 'transpiled' });
    await this.materializeMountPoint('/transpiled');
    mount('/transpiled', transpiledFs);

    // The resolver's empty-module shim (EMPTY_SHIM = '/empty.js', resolver/utils)
    // needs a real file to read. It lives on the root tmpfs (not a mount), written
    // once the mount table exists. Replaces the former `//empty.js` MemoryFSLayer write.
    await this.fs.writeFile(EMPTY_SHIM, providedModuleCode(EMPTY_SHIM) as string);
  }

  /**
   * ZenFS routes paths through its mount table alone — a mount point is invisible to
   * `readdir` of its parent unless the dir exists in the underlying fs. Materialize
   * it first (mirrors `index.ts`'s helper); MUST run BEFORE `mount()`, or the mkdir
   * lands inside the freshly-mounted fs instead of the parent.
   */
  private async materializeMountPoint(path: string): Promise<void> {
    try {
      await zenfs.promises.mkdir(path, { recursive: true });
    } catch (err) {
      logger.error(`Failed to materialize mount point ${path}`, err);
    }
  }

  /** Reset all compilation data */
  resetModules(): void {
    this.preset = undefined;
    this.presetImplicit = undefined;
    this.modules = new Map();
    // The preset registers its runtimes again when it is initialized.
    this.runtimes = [];
    this.linkedPackageJSON = null;
    this.resolverCache = new Map();
    this.resolutionCache = new Map();
  }

  async initPreset(preset: string): Promise<void> {
    this.presetName = preset;
    if (!this.preset) {
      this.preset = getPreset(preset);
      try {
        await this.preset.init(this);
      } catch (err) {
        // Half a preset has no transformers: the next compile sets it up again.
        this.preset = undefined;
        this.runtimes = [];
        throw err;
      }
    }
  }

  async registerRuntime(id: string, code: string): Promise<void> {
    const filepath = `/node_modules/__csb_runtimes/${id}.js`;
    await this.fs.writeFile(filepath, code);
    const module = new Module(filepath, code, false, this);
    this.modules.set(filepath, module);
    this.runtimes.push(filepath);
  }

  getModule(filepath: string): Module | undefined {
    return this.modules.get(filepath);
  }

  enableHMR(): void {
    this.hasHMR = true;
  }

  getInitiators(id: string): Set<string> {
    return this.initiators.get(id) ?? new Set();
  }

  addInitiator(moduleId: string, initiatorId: string): void {
    const initiators = this.getInitiators(moduleId);
    initiators.add(initiatorId);
    this.initiators.set(moduleId, initiators);
  }

  async processPackageJSON(): Promise<void> {
    const foundPackageJSON = await this.fs.readFileAsync(underAppRoot('/package.json'));
    this.packageJSONSource = foundPackageJSON;
    try {
      this.parsedPackageJSON = JSON.parse(foundPackageJSON);
    } catch (err) {
      // Makes the bundler a bit more error-prone to invalid pkg.json's
      if (!this.parsedPackageJSON) {
        throw err;
      }
    }
  }

  async resolveEntryPoint(): Promise<string> {
    if (!this.parsedPackageJSON) {
      throw new BundlerError('No parsed package.json found!');
    }

    if (!this.preset) {
      throw new BundlerError('Preset has not been loaded yet');
    }

    const potentialEntries = new Set(
      [
        this.parsedPackageJSON.main,
        this.parsedPackageJSON.source,
        this.parsedPackageJSON.module,
        ...this.preset.defaultEntryPoints,
      ].filter((e) => typeof e === 'string')
    );

    for (let potentialEntry of potentialEntries) {
      if (typeof potentialEntry === 'string') {
        try {
          // Entry paths from package.json (and preset defaults) are
          // repo-relative. The bundler fs is now rooted at `/`, so anchor them
          // to `APP_ROOT`: an absolute entry like `/index.tsx` means the repo's
          // `/app/index.tsx`, and relative/bare entries resolve against an
          // `APP_ROOT` base.
          const entryPoint =
            potentialEntry[0] === '/'
              ? underAppRoot(potentialEntry)
              : potentialEntry[0] !== '.'
              ? `./${potentialEntry}`
              : potentialEntry;
          const resolvedEntryPont = await this.resolveAsync(entryPoint, underAppRoot('/index.js'));
          return resolvedEntryPont;
        } catch (err) {
          logger.debug(`Could not resolve entrypoint ${potentialEntry}`);
          logger.debug(err);
        }
      }
    }
    throw new BundlerError(
      `Could not resolve entry point, potential entrypoints: ${Array.from(potentialEntries).join(
        ', '
      )}. You can define one by changing the "main" field in package.json.`
    );
  }

  /**
   * Best-effort read of the cache zip's sidecar lockset
   * (PRETRANSPILED_ARTIFACTS_SPEC §5.4). The sidecar exists inside the mounted
   * repo only when it was loaded from a cache zip — REST loads keep their
   * manifest outside the mount — so this scopes the optimization to exactly
   * the zip path. Any read/parse/validation failure means "no lockset" and the
   * registry resolves dependencies live, as before.
   */
  private async readSidecarLockset(): Promise<LocksetSection | undefined> {
    try {
      const raw = await this.fs.readFileAsync(underAppRoot(MANIFEST_SIDECAR_PATH));
      return validateLockset((JSON.parse(raw) as { lockset?: unknown }).lockset) ?? undefined;
    } catch (err) {
      return undefined;
    }
  }

  /**
   * The app's declared DepMap: package.json dependencies minus self-hosted
   * (resolveFromRegistry) modules, plus the preset's implicit deps. It only
   * supplies versions — what installs is what the app imports.
   */
  private declaredDependencies(): DepMap {
    if (!this.parsedPackageJSON) {
      throw new BundlerError('No parsed pkg.json found!');
    }
    // Self-hosted modules are already registered as local modules by
    // addLocalModules; strip them so the CDN /dep_tree/ query never has to
    // resolve them (immune to npm→CDN replication lag). Their own transitive deps
    // are added by the preset augmentation below regardless.
    const registryResolved = this.registryResolvedNames();
    const dependencies = Object.fromEntries(
      Object.entries(rootRuntimeDependencies(this.parsedPackageJSON)).filter(([name]) => !registryResolved.has(name))
    );
    return this.requirePreset().augmentDependencies(dependencies);
  }

  private requirePreset(): Preset {
    return nullthrows(this.preset, 'Preset needs to be defined when loading node modules');
  }

  /**
   * Install the declared packages the app is known to import at boot, in one
   * request: the preset's implicit deps, every specifier recorded by seeded
   * artifacts, and the package imports a scan of the local module graph finds
   * (or the sidecar lockset's own request). Imports discovered later while
   * compiling install on demand (`resolveAsync`).
   */
  async loadNodeModules() {
    if (!this.parsedPackageJSON?.dependencies && !this.parsedPackageJSON?.peerDependencies) return;
    const declared = this.declaredDependencies();
    this.reportProgress({ phase: 'scanning', completed: 0 });
    const specifiers = [...this.artifactStore.recordedSpecifiers(), ...(await this.scanEntryImports())];
    // The preset's implicit deps are declarations only: the scan covers the
    // runtime code that imports them, with the entries it imports.
    const request = computeRequestDepMap(declared, importedPackages(specifiers), []);
    const entries: Record<string, string[]> = {};
    for (const specifier of specifiers) {
      // A Node built-in the app imports installs its browser implementation
      // with everything else, in the same request.
      const builtin = typeof specifier === 'string' ? this.moduleRegistry.builtinPackage(specifier, declared) : null;
      const target = builtin?.specifier ?? specifier;
      const name = packageName(target);
      const entry = packageEntry(target);
      if (builtin && !hasOwnKey(request, builtin.name)) request[builtin.name] = declared[builtin.name] ?? builtin.range;
      if (!name || !entry || !hasOwnKey(request, name)) continue;
      (entries[name] ??= []).includes(entry) || entries[name].push(entry);
    }

    this.reportProgress({ phase: 'resolving', item: Object.keys(request).slice(0, 8).join(', ') });
    await this.moduleRegistry.fetchManifest(declared, request, await this.readSidecarLockset(), entries);

    // Load all modules
    await this.moduleRegistry.preloadModules();
    this.reportProgress({ phase: 'linking' });
    await this.moduleRegistry.loadModuleDependencies();
  }

  /**
   * The package imports of the module graph, scanned from the roots compile
   * starts at: the runtimes, the render entry and the side-effect imports of
   * the `src/main` shim (`collectLocalEntrySideEffects`, as compile applies
   * them). Bundler-owned modules under `/node_modules` (runtimes, the HMR
   * helper, the self-hosted SDK) are part of the graph: their imports install
   * like the app's.
   */
  private async scanEntryImports(): Promise<string[]> {
    const resolveLocal = (specifier: string, from: string) => this.resolveInstalled(specifier, from, DEFAULT_EXTENSIONS);
    const readFile = (path: string) => this.fs.readFileAsync(path);
    let entryPoint: string;
    try {
      entryPoint = await this.resolveEntryPoint();
    } catch {
      return []; // compile reports the missing entry
    }
    const { sideEffectModules } = await collectLocalEntrySideEffects({ entryPoint, resolve: resolveLocal, readFile });
    return scanLocalImports({
      entries: [...this.runtimes, entryPoint, ...sideEffectModules],
      appRoot: APP_ROOT,
      alsoLocal: (path) => this.isBundlerOwned(path),
      moduleSpecifiers: (path) => this.scanModuleSpecifiers(path),
      resolveLocal,
    });
  }

  /** A `/node_modules` module the bundler supplies itself (not a CDN package). */
  private isBundlerOwned(path: string): boolean {
    return path.startsWith('/node_modules/') && !this.inCdnPackage(path);
  }

  /**
   * A module's raw dependency specifiers for the boot scan. App modules run the
   * real transform chain — the same specifiers compile will resolve — and keep
   * the result, which compile adopts instead of transforming again.
   * Stylesheets report their package imports (their transform resolves
   * `@import`s inline, so it can only run once packages are installed).
   */
  private async scanModuleSpecifiers(path: string): Promise<string[]> {
    const item = path.startsWith(APP_ROOT + '/') ? stripAppRoot(path) : undefined;
    if (item) this.reportProgress({ phase: 'scanning', item, completed: this.scannedFiles });
    const source = await this.fs.readFileAsync(path);
    if (path.endsWith('.css')) {
      const specifiers = cssModuleSpecifiers(source);
      if (item) this.reportProgress({ phase: 'scanning', item, completed: ++this.scannedFiles, done: true });
      return specifiers;
    }
    if (!isTransformable(path) && !(this.isBundlerOwned(path) && SCRIPT_RE.test(path))) return [];
    const result = await new Module(path, source, false, this).transpile();
    if (item && !result.error) this.reportProgress({ phase: 'scanning', item, completed: ++this.scannedFiles, done: true });
    this.bootTranspiles.set(path, { source, result });
    return result.dependencies;
  }

  /**
   * A package.json edit only forces a reload when it changes the version of an
   * installed package (the flat install holds one version per name). Anything
   * else — new dependencies, removed unused ones — is adopted in place.
   */
  private installedDependencyChanged(declared: DepMap): boolean {
    for (const [name, installed] of this.moduleRegistry.modules) {
      const range = declared[name];
      if (this.moduleRegistry.declaredRange(name) === range) continue;
      // A manifest that now names the installed release itself (a host pins
      // what a successful build ran with) asks for the install it already has.
      if (range !== undefined && installed.release?.name === name && installed.release.version === range) continue;
      return true;
    }
    return false;
  }

  private reportedVersions = '';

  /**
   * Tell the host which release each declared package resolved to, so it can
   * keep a material on the versions it was built with. Sent when it changes.
   */
  private reportResolvedDependencies(): void {
    const versions: Record<string, string> = {};
    for (const [name, installed] of this.moduleRegistry.modules) {
      // An alias installs another package under this name: its version is not this name's.
      if (this.moduleRegistry.isDeclared(name) && installed.release?.name === name) {
        versions[name] = installed.release.version;
      }
    }
    const reported = JSON.stringify(versions);
    if (reported === this.reportedVersions) return;
    this.reportedVersions = reported;
    this.messageBus.sendMessage('dependencies-resolved', { versions });
  }

  /**
   * The package a failed resolution should install, and the entry of it: a
   * bare import of a package that isn't installed yet. `range` is its version
   * when the app does not declare it:
   *  - a Node built-in installs its browser implementation, pinned;
   *  - code the CDN did not resolve — app sources, the self-hosted SDK,
   *    runtimes — installs only what the app declares;
   *  - a file of a CDN package that the bundler compiles itself (one outside
   *    the closure the CDN computed, so `/dep_tree` never saw its imports)
   *    installs what its own package.json declares, as npm would have, and
   *    what the transform put there (the preset's implicit dependencies, such
   *    as the polyfills Babel injects). Anything else such a file names stays
   *    uninstalled: a package's tooling files may require the app's build tools.
   */
  private installableImport(
    specifier: string,
    filename: string,
    err: unknown
  ): { name: string; entry: string; range?: string } | null {
    if (!(err instanceof ModuleNotFoundError)) return null;
    const builtin = this.moduleRegistry.builtinPackage(specifier);
    const target = builtin?.specifier ?? specifier;
    const name = packageName(target);
    if (!name || this.moduleRegistry.modules.has(name)) return null;
    const entry = packageEntry(target) ?? '.';
    if (builtin) return { name, entry, range: builtin.range };
    const owner = this.owningPackage(filename);
    if (owner === null) {
      if (this.moduleRegistry.isDeclared(name)) return { name, entry };
      err.message += ` — "${name}" is not listed in package.json dependencies`;
      return null;
    }
    const range = this.moduleRegistry.rangeDeclaredBy(owner, name);
    if (range !== undefined) return { name, entry, range };
    return this.moduleRegistry.isDeclared(name) && hasOwnKey(this.implicitDependencies(), name) ? { name, entry } : null;
  }

  /** The packages the preset's own output imports (`augmentDependencies`). */
  private implicitDependencies(): DepMap {
    if (!this.preset) return {};
    return (this.presetImplicit ??= this.preset.augmentDependencies({}));
  }

  /** The CDN-installed package `filename` is a file of, if it is one. */
  private owningPackage(filename: string): string | null {
    const at = filename.lastIndexOf('/node_modules/');
    if (at < 0) return null;
    const owner = packageName(filename.slice(at + '/node_modules/'.length));
    return owner !== null && this.moduleRegistry.modules.has(owner) ? owner : null;
  }

  /** Whether `filename` is a file of a CDN-installed package. */
  private inCdnPackage(filename: string): boolean {
    return this.owningPackage(filename) !== null;
  }

  /** Drop every cache entry for a package a failed install rolled back. */
  forgetNodeModule(name: string): void {
    const prefix = `/node_modules/${name}/`;
    for (const path of [...this.resolverCache.keys()]) {
      if (path.startsWith(prefix)) this.resolverCache.delete(path);
    }
    for (const path of [...this.modules.keys()]) {
      if (path.startsWith(prefix)) this.modules.delete(path);
    }
    this.fs.forgetPrefix(prefix);
  }

  /** Drop cached absences under `/node_modules` after an install. */
  forgetMissingNodeModules(): void {
    for (const [path, content] of this.resolverCache) {
      if (content === false && path.includes('/node_modules/')) this.resolverCache.delete(path);
    }
    this.fs.forgetMissing('/node_modules/');
  }

  async resolveAsync(
    specifier: string,
    filename: string,
    extensions: string[] = DEFAULT_EXTENSIONS
  ): Promise<string> {
    // An install in flight may have made a package visible before its
    // dependency closure; code outside CDN packages waits for it to settle (a
    // CDN package's own imports run inside that install and must not).
    if (packageName(this.moduleRegistry.builtinPackage(specifier)?.specifier ?? specifier) && !this.inCdnPackage(filename)) {
      const idle = this.moduleRegistry.whenIdle();
      if (idle) {
        await idle.catch(() => undefined);
        this.forgetMissingNodeModules();
      }
    }
    try {
      return await this.inlined(await this.resolveInstalled(specifier, filename, extensions));
    } catch (err) {
      const install = this.installableImport(specifier, filename, err);
      if (!install) throw err;
      try {
        await this.moduleRegistry.ensureEntries(install.name, [install.entry], install.range);
      } catch (installError) {
        // The app's own imports report the install failure. A package's file
        // may import what cannot be installed (an optional or Node-only
        // dependency): that is the import that was not found, with the reason.
        // A transport failure is neither: the build fails and is retried.
        const transport = installError instanceof FetchError && installError.failure !== 'http';
        if (transport || !this.inCdnPackage(filename)) throw installError;
        (err as Error).message += ` (installing "${install.name}@${install.range ?? this.moduleRegistry.declaredRange(install.name)}" failed: ${describeThrown(installError)})`;
        throw err;
      }
      this.forgetMissingNodeModules();
      return this.inlined(await this.resolveInstalled(specifier, filename, extensions));
    }
  }

  /**
   * A resolution that lands on a file of a CDN package that is listed but not
   * inlined — a deep import added after install, or a file the CDN's entry
   * resolution did not predict — expands the package with that file as an
   * entry, so its closure and the packages it imports load first.
   */
  private async inlined(path: string): Promise<string> {
    const at = path.lastIndexOf('/node_modules/');
    if (at < 0 || !SCRIPT_RE.test(path)) return path;
    const rest = path.slice(at + '/node_modules/'.length);
    const name = packageName(rest);
    const nodeModule = name ? this.moduleRegistry.modules.get(name) : undefined;
    if (!name || !nodeModule) return path;
    const file = rest.slice(name.length + 1);
    if (typeof nodeModule.files[file] !== 'number') return path;
    await this.moduleRegistry.ensureEntries(name, [`./${file}`]);
    this.forgetMissingNodeModules();
    return path;
  }

  /** Resolve without expanding CDN packages; materialize bundled platform modules on demand. */
  async resolveInstalled(
    specifier: string,
    filename: string,
    extensions: string[] = DEFAULT_EXTENSIONS
  ): Promise<string> {
    // A Node built-in is not a package to look up in node_modules. A package
    // of that name the app declares is the app's choice (then this is null).
    const builtin = this.moduleRegistry.builtin(specifier);
    if (builtin) return this.resolveBuiltin(builtin, specifier, filename, extensions);
    // A provided module's path is its id; there is no file behind it.
    if (specifier[0] === '/' && providedModuleCode(specifier) !== undefined) return specifier;
    return this.resolveModule(specifier, filename, extensions);
  }

  /**
   * What a Node built-in loads for the file that imports it, in webpack's
   * order: what that file's own package says it is in a browser (the
   * `browser` field: `{ "crypto": false }`), else the module the bundler
   * provides, else the npm package that implements it.
   */
  private resolveBuiltin(builtin: NodeBuiltin, specifier: string, filename: string, extensions: string[]): Promise<string> {
    const key = `${dirname(filename)}\0builtin\0${specifier}\0${extensions.join(',')}`;
    const cached = this.resolutionCache.get(key);
    if (cached) return cached;
    const promise = (async () => {
      const name = packageName(specifier);
      if (name !== null) {
        // The resolver applies the package's own mapping. Without one it looks
        // for an npm package of the built-in's name, which is not the built-in
        // (the CDN installs whatever is published under a name code requires).
        const mapped = await this.resolveModule(specifier, filename, extensions).catch(() => null);
        if (mapped !== null && !mapped.startsWith(`/node_modules/${name}/`)) return mapped;
      }
      if (builtin.path !== undefined) return builtin.path;
      return this.resolveModule(builtin.package.specifier, filename, extensions);
    })();
    this.resolutionCache.set(key, promise);
    promise.catch(() => this.resolutionCache.delete(key));
    return promise;
  }

  private async resolveModule(specifier: string, filename: string, extensions: string[]): Promise<string> {
    const moduleName = packageName(specifier.startsWith('/node_modules/')
      ? specifier.slice('/node_modules/'.length) : specifier);
    const load = moduleName ? this.selfHostLoaders.get(moduleName) : undefined;
    if (load) await load();
    // Resolution result is a pure function of (specifier, the dir chain from
    // `filename` up, extensions) for the FS snapshot of this compile — node
    // resolution is dir-relative, so two files in the same dir resolve a specifier
    // identically. Memoize on that key to avoid re-running the algorithm for every
    // edge across the closure (the cold-boot cost). Cache the promise so concurrent
    // identical resolutions share one run; drop it on rejection so a miss isn't
    // cached as a permanent failure.
    const key = `${dirname(filename)}\0${specifier}\0${extensions.join(',')}`;
    const cached = this.resolutionCache.get(key);
    if (cached) return cached;
    // R3-49d: resolve relative imports inside precompiled node_modules packages
    // directly from the CDN module layout, skipping the resolution algorithm
    // entirely. Null = the fast path can't/shouldn't handle it → fall through to
    // the full resolver below (correctness degrades gracefully, never breaks).
    const fast = resolveFromCdnLayout(
      specifier,
      filename,
      extensions,
      this.moduleRegistry.modules,
      this.cdnLayoutEligibility,
    );
    if (fast !== null) {
      this.cdnFastHits++;
      const fastPromise = Promise.resolve(fast);
      this.resolutionCache.set(key, fastPromise);
      return fastPromise;
    }
    this.cdnFallThroughs++;
    const promise = resolveAsync(specifier, {
      filename,
      extensions,
      isFile: this.fs.isFile,
      readFile: this.fs.readFile,
      resolverCache: this.resolverCache,
    });
    this.resolutionCache.set(key, promise);
    promise.catch(() => this.resolutionCache.delete(key));
    try {
      return await promise;
    } catch (err) {
      // Resolution failure is re-thrown for the caller to handle. Some callers
      // probe for *optional* files (e.g. the `src/main`/`main` local-entry
      // convention in collectLocalEntrySideEffects) and catch this as expected
      // control flow — so logging at `error` here spams the console (and the
      // operator security-events stream) for a non-error. Genuine unresolved
      // imports on the compile path are surfaced + logged at the compile
      // boundary (runCompile's catch → show-error overlay). Keep the resolver
      // trace at `debug` only.
      logger.debug('resolveAsync failed', err);
      throw err;
    }
  }

  /** Sources reach the bundler through the mounted filesystem: say which read failed, and how. */
  private sourceReadError(action: string, path: string, cause: unknown): BundlerError {
    const error = new BundlerError(
      `Failed to ${action} source for "${path}": the file could not be read from the workspace filesystem (${describeThrown(cause)}).`,
      path
    );
    this.loadAttempts.set(path, error);
    return error;
  }

  /** The read error that kept `path` out of the current build, if one did. */
  loadFailure(path: string): BundlerError | undefined {
    return this.loadAttempts.get(path) ?? undefined;
  }

  /**
   * Start transforming a module nothing waits for yet. Its failure belongs to
   * the compile, which reports it when it reaches the module
   * (moduleFinishedPromise), not to an unhandled rejection.
   */
  private transformInBackground(path: string): void {
    this.transformModule(path).catch((err) => {
      logger.debug(`Transform of ${path} failed`, err);
    });
  }

  private async _transformModule(path: string): Promise<Module> {
    let module = this.modules.get(path);
    const attempted = this.loadAttempts.has(path);
    this.loadAttempts.set(path, null);
    if (module) {
      if (module.compiled != null) {
        return Promise.resolve(module);
      } else if (attempted && module.compilationError != null) {
        // It failed in this compile already; every importer asks for it again.
        return module;
      } else {
        // compilation got reset, we re-read the source to ensure it's the latest version.
        // reset happens mostly when we receive changes from the editor, so this ensures we actually output the changes...
        try {
          module.source = await this.fs.readFileAsync(path);
        } catch (cause) {
          throw this.sourceReadError('re-read', path, cause);
        }
        if (this.transformedBefore.has(module)) {
          // An error of an earlier compile, and what the previous version
          // imported, say nothing about this one.
          module.compilationError = null;
          module.dependencies = new Set();
          module.dependencyMap = new Map();
          module.dependencyErrors = new Map();
        }
      }
    } else {
      const provided = this.providedModule(path);
      if (provided) return provided;
      // §5.3 consult: a covered app source may already be transpiled in
      // `/transpiled` (seeded at boot, or written through earlier this session). A
      // HIT skips the Babel chain entirely — a seeded module is never transpiled
      // live (the §9 "zero babel transforms" criterion). Continue graph traversal
      // from the index's deps exactly as a precompiled CDN module does.
      if (isTransformable(path)) {
        const hit = await this.artifactStore.consult(path, () => this.fs.readFileAsync(path));
        if (hit) {
          const seededModule = new Module(path, hit.content, true, this);
          this.modules.set(path, seededModule);
          await Promise.all(hit.deps.map((dep) => seededModule.addDependency(dep)));
          for (const dep of seededModule.dependencies) {
            this.transformInBackground(dep);
          }
          return seededModule;
        }
      }
      // FAIL FAST + CLEARLY at the original load: a source that cannot be read (the
      // file is missing, or the filesystem request failed or timed out) is reported
      // here with the underlying error, instead of degrading into a misleading
      // "has not been transpiled" thrown much later at require()/evaluate time.
      let content: string;
      try {
        content = await this.fs.readFileAsync(path);
      } catch (cause) {
        throw this.sourceReadError('load', path, cause);
      }
      module = new Module(path, content, false, this);
      this.modules.set(path, module);
    }
    if (path.endsWith('.mdx')) {
      await this.refreshMetadata(path, module.source);
    }
    const progressItem = path.startsWith(APP_ROOT + '/') ? stripAppRoot(path) : undefined;
    if (progressItem) this.reportProgress({ phase: 'compiling', item: progressItem, completed: this.compiledFiles });
    this.transformedBefore.add(module);
    const scanned = this.bootTranspiles.get(path);
    this.bootTranspiles.delete(path);
    if (scanned && scanned.source === module.source && module.compiled == null && module.compilationError == null) {
      await module.adopt(scanned.result);
    } else {
      await module.compile();
    }
    if (progressItem && !module.compilationError) {
      this.reportProgress({ phase: 'compiling', item: progressItem, completed: ++this.compiledFiles, done: true });
    }
    // §5.3 write-through: cache a live-transpiled covered source so an in-session
    // re-read that didn't reset THIS module hits the tmpfs instead of the chain.
    if (module.compiled != null && module.compilationError == null && isTransformable(path)) {
      await this.artifactStore.writeThrough(path, module.compiled, [...module.dependencyMap.keys()], module.source);
    }
    for (let dep of module.dependencies) {
      const resolvedDependency = await this.resolveAsync(dep, module.filepath);
      this.transformInBackground(resolvedDependency);
    }
    return module;
  }

  /**
   * A module the bundler provides itself (the empty module, the Node built-ins
   * without an npm implementation): its code is CommonJS already, so it
   * neither reads a file nor compiles.
   */
  providedModule(path: string): Module | undefined {
    let module = this.modules.get(path);
    if (!module) {
      const code = providedModuleCode(path);
      if (code === undefined) return undefined;
      module = new Module(path, code, true, this);
      this.modules.set(path, module);
    }
    return module;
  }

  /** Transform file at a certain absolute path */
  async transformModule(path: string): Promise<Module> {
    let module = this.modules.get(path);
    if (module && module.compiled != null) {
      return Promise.resolve(module);
    }
    return this.transformationQueue.addEntry(path, () => {
      return this._transformModule(path);
    });
  }

  async moduleFinishedPromise(id: string, moduleIds: Set<string> = new Set(), importer?: string): Promise<any> {
    if (moduleIds.has(id)) return;

    const foundPromise = this.transformationQueue.getItem(id);
    if (foundPromise) {
      await foundPromise;
    }

    let asset = this.modules.get(id);
    // A module that is missing, or failed in an earlier compile, gets one fresh
    // attempt per compile: what stopped it (a file not written yet, a package
    // not installed, a read or transform that timed out) may be gone by now.
    if ((!asset || asset.compilationError != null || asset.compiled == null) && !this.loadAttempts.has(id)) {
      if (asset) {
        asset.compilationError = null;
        asset.compiled = null;
      }
      asset = await this.transformModule(id);
    }
    const requiredBy = importer ? ` (imported by "${importer}")` : '';
    if (!asset) {
      throw (
        this.loadFailure(id) ??
        new BundlerError(`Module "${id}"${requiredBy} is not part of the build: it was never loaded.`, id)
      );
    } else {
      if (asset.compilationError != null) {
        throw asset.compilationError;
      } else if (asset.compiled == null) {
        throw (
          this.loadFailure(id) ??
          new BundlerError(`Module "${id}"${requiredBy} has no compiled output: its transform did not finish.`, id)
        );
      }
    }

    moduleIds.add(id);

    for (const dep of asset.dependencies) {
      if (!moduleIds.has(dep)) {
        try {
          await this.moduleFinishedPromise(dep, moduleIds, id);
        } catch (err) {
          logger.debug(`Failed awaiting transpilation ${dep} required by ${id}`);

          throw err;
        }
      }
    }
  }

  private getNodeModuleFiles(moduleName: string, code?: string, packageJSON?: string): [string, string][] {
    return [
      [`/node_modules/${moduleName}/package.json`, packageJSON ?? JSON.stringify({
        name: moduleName,
        main: "./index.js",
      })],
      [`/node_modules/${moduleName}/index.js`, code ?? DEFAULT_CODE]
    ]
  }

  async addPreloadedModule(moduleName: string, code?: string, packageJSON?: string): Promise<void> {
    const files = this.getNodeModuleFiles(moduleName, code, packageJSON);
    const manifest = files.filter(([filename, _]) => basename(filename) === 'package.json')
    if (manifest.length !== 1) {
      throw Error('addPreloadedModule did not find manifest for ' + moduleName);
    }
    const parsedPackageJSON: any = JSON.parse(manifest[0][1]);
    for (let [filepath, contents] of files) {
      await this.fs.writeFile(filepath, contents);
      if (filepath.endsWith('.js')) {
        const module = new Module(filepath, contents, false, this);
        this.modules.set(filepath, module);
      }
    }
  }

  async fetchSource(url: string, integrity?: string): Promise<string> {
    // `pinnedSri` makes the immutable cache integrity-aware for this URL: it
    // never serves or persists bytes that don't match (cache-poisoning
    // prevention). Undefined for unpinned URLs (cached by URL as before).
    return await (await retryFetch(url, { pinnedSri: integrity })).text()
  }

  /**
   * Best-effort read of the app's package.json (used by `addLocalModules`, which
   * runs before `processPackageJSON`). Returns `''` on any failure so callers
   * treat it as "no opt-in" and the default injection path is preserved.
   */
  private async readPackageJsonRaw(): Promise<string> {
    try {
      return await this.fs.readFileAsync(underAppRoot('/package.json'));
    } catch {
      return '';
    }
  }

  /**
   * Fetch a module's `manifest.json` + listed files from `baseUrl` and register
   * them as local modules under `/node_modules/<moduleName>/`. The manifest's
   * file list is generated alongside the files (by the SDK release CI's
   * build-selfhost.mjs), so it cannot drift from the directory contents.
   */
  private async vendorModuleFrom(
    moduleName: string,
    baseUrl: string,
    expectedHashes?: FileHashes,
  ): Promise<void> {
    const vendored = await fetchVendoredModule(
      moduleName,
      baseUrl,
      (url, integrity) => this.fetchSource(url, integrity),
      expectedHashes,
    );
    // SDK_PACKAGING_SPEC §5.2: when the host pinned hashes for this version,
    // verify the fetched bytes BEFORE writing/registering anything — fail the
    // boot closed on any mismatch (a tampered self-host origin must not run).
    if (expectedHashes) {
      const prefix = `/node_modules/${moduleName}/`;
      const result = await verifyVendoredFiles(
        vendored.map((v) => ({ rel: v.path.startsWith(prefix) ? v.path.slice(prefix.length) : v.path, content: v.content })),
        expectedHashes,
      );
      if (!result.ok) {
        console.warn(`[security] sdk-integrity:mismatch ${moduleName}`, {
          mismatches: result.mismatches,
          missing: result.missing,
        });
        throw new SelfHostResolutionError(
          `${moduleName} failed integrity verification (${[...result.mismatches, ...result.missing].join(', ')}). ` +
            `The self-hosted SDK bytes do not match the host-pinned hashes. ` +
            `(SDK_PACKAGING_SPEC §5.2: verification fails closed.)`,
        );
      }
    }
    for (const { path, content, isModule } of vendored) {
      await this.fs.writeFile(path, content);
      if (isModule) {
        this.modules.set(path, new Module(path, content, false, this));
      }
    }
  }

  /** Host-pinned SDK integrity (SDK_PACKAGING_SPEC §5.2), set from IInitConfig
   *  before the initial compile. Undefined → verification skipped (not wired). */
  setSdkIntegrity(integrity: SdkIntegrity | undefined): void {
    this.sdkIntegrity = integrity;
  }

  /** The §5.2 dirty set, set from IInitConfig before the initial compile.
   *  Undefined/empty → nothing dirty (every artifact eligible). */
  setDirtyPaths(paths: string[] | undefined): void {
    this.dirtyPaths = new Set(paths ?? []);
  }

  /** True if a repo-relative path is dirty (must not be seeded from artifacts). */
  isDirtyPath(repoRelPath: string): boolean {
    return this.dirtyPaths.has(repoRelPath);
  }

  /** Schedule §5.7 spot-verification at idle so it never competes with boot/input. */
  private scheduleSpotVerify(): void {
    const ric = (globalThis as { requestIdleCallback?: (cb: () => void) => void }).requestIdleCallback;
    if (typeof ric === 'function') {
      ric(() => void this.runSpotVerify());
    } else {
      setTimeout(() => void this.runSpotVerify(), 0);
    }
  }

  /**
   * Re-transpile one consumed app module for §5.7 spot-verification using the
   * bundler's already-initialized Babel/Oxc worker chain (avoiding a browser
   * dynamic import of `@lofcz/transpiler` which pulls in Node-only `oxc-runtime`).
   * Returns `null` if the preset hasn't been initialized yet (e.g. Node unit tests).
   */
  private async retranspileForSpotVerify(
    appModulePath: string,
    source: string,
  ): Promise<{ code: string } | { error: string } | null> {
    const babelTransformer = this.preset?.getTransformer('babel-transformer');
    if (!babelTransformer) {
      return null;
    }

    const chain = selectReactChain(appModulePath);
    if (!chain) {
      return { error: `No transformer for ${appModulePath}` };
    }

    let code = source;
    if (chain.variant === 'react-refresh' && chain.mdx) {
      const mdxTransformer = this.preset?.getTransformer('mdx-transformer');
      if (!mdxTransformer) {
        return { error: `MDX transformer not found for ${appModulePath}` };
      }
      const mdxResult = await mdxTransformer.transform(
        { module: new Module(appModulePath, source, false, this), code },
        {},
      );
      if (mdxResult instanceof BundlerError) {
        return { error: mdxResult.message };
      }
      code = mdxResult.code;
    }

    const babelResult = await babelTransformer.transform(
      { module: new Module(appModulePath, code, false, this), code },
      chain.babelConfig,
    );
    if (babelResult instanceof BundlerError) {
      return { error: babelResult.message };
    }

    let outCode = babelResult.code;
    if (chain.variant === 'react-refresh') {
      outCode = getWrapperCode(outCode);
    }
    return { code: outCode };
  }

  /**
   * Run §5.7 spot-verification: re-transpile a random sample of consumed artifacts
   * and byte-compare. On a mismatch, the store discards the whole section (live
   * transpile from here) and we report the verdict to the parent, which persists
   * the distrust mark for this `(coords, commitSha)` so later boots don't re-consume.
   */
  async runSpotVerify(): Promise<void> {
    const verdict = await this.artifactStore.spotVerify();
    if (!verdict.tampered) return;
    // §8.14 security event (logged here; the actionable channel is the message below).
    logger.warn(
      `Artifact spot-verify mismatch at ${verdict.path} — all artifacts discarded for this session (UI_AS_APPS §8.14).`,
    );
    this.messageBus.sendMessage('artifact-distrust', {
      commitSha: this.artifactStore.getCommitSha(),
      reason: 'spot-verify-mismatch',
    });
  }

  async addLocalModules(): Promise<void> {
    // Resolve each self-hosted module (the SDK) from its versioned gh-pages
    // location and register its files as local modules. IMPLICIT (no opt-in):
    // the app's pinned dependency version wins, else DEFAULT_SDK_VERSION — so the
    // SDK always resolves as a plain dependency with no `resolveFromRegistry`
    // ceremony. This is the SOLE delivery path; the host-injected singleton
    // (copy-sdk.sh vendoring) is gone. Read package.json directly because this
    // runs before `processPackageJSON`.
    const raw = await this.readPackageJsonRaw();
    for (const [moduleName, base] of Object.entries(SELF_HOST_BASES)) {
      // Fails closed (SelfHostResolutionError) on a below-floor or
      // non-concrete pin — surfaced as a boot error, never a silent
      // substitute (SDK_PACKAGING_SPEC §5.1).
      const version = resolveSelfHostVersion(
        raw,
        moduleName,
        DEFAULT_SDK_VERSION,
        SELF_HOST_FLOORS[moduleName] ?? '0.0.0',
      );
      const baseUrl = `${base.replace(/\/$/, '')}/v/${version}`;
      logger.debug(`Resolving ${moduleName}@${version} from self-host ${baseUrl}`);
      // SDK_PACKAGING_SPEC §5.2: a MISSING manifest entry for the resolved
      // version must fail closed, exactly like a hash mismatch — otherwise an
      // attacker who can influence the resolved version (or strip a version from
      // a tampered origin) sidesteps verification by landing on an unpinned one.
      // `decideIntegrity` enforces this only once the host has wired integrity;
      // with no host pin, verification is intentionally skipped (the guarantee
      // is inactive — see sdkIntegrity.ts module note), not failed.
      const decision = decideIntegrity(this.sdkIntegrity, moduleName, version);
      if (decision.action === 'fail-closed') {
        console.warn(`[security] sdk-integrity:missing-version ${moduleName}@${version}`);
        throw new SelfHostResolutionError(
          `${moduleName}@${version} has no host-pinned integrity entry. ` +
            `The host delivered an SDK integrity manifest but it does not cover the resolved version. ` +
            `(SDK_PACKAGING_SPEC §5.2: a missing manifest entry fails closed.)`,
        );
      }
      // Validate the pin at boot as before, but fetch only if the module graph
      // reaches this package. Ordinary workspaces must not wait for an unused
      // SDK hosted on a different origin. Resolution during the import scan also
      // uses this loader, so the SDK's own dependencies enter the initial graph.
      let pending: Promise<void> | undefined;
      this.selfHostLoaders.set(moduleName, () => {
        if (!pending) {
          pending = this.vendorModuleFrom(
            moduleName,
            baseUrl,
            decision.action === 'verify' ? decision.hashes : undefined,
          ).then(() => this.forgetMissingNodeModules()).catch(error => {
            pending = undefined;
            throw error;
          });
        }
        return pending;
      });
    }
  }

  /**
   * Names resolved from a self-hosted versioned location (those `addLocalModules`
   * registered as local modules). They must be removed from the dependency map
   * before the sandpack-CDN `/dep_tree/` query — otherwise an SDK version not yet
   * replicated npm→CDN would fail resolution for the whole app. Mirrors the CLI
   * lockset's `computeDeclaredDepMap` stripping so the lockset echo-match still
   * holds. Self-hosting is implicit, so every `SELF_HOST_BASES` key is stripped.
   */
  private registryResolvedNames(): Set<string> {
    return new Set(Object.keys(SELF_HOST_BASES));
  }

  async preloadMDXMetadata(): Promise<void> {
    const zenFsLayer = this.fs;
    // Scan only the repo (`APP_ROOT`), not the whole filesystem — dynamic mounts
    // (e.g. `/firestore`) and virtual node_modules aren't sources of app MDX.
    const mdxFiles = (await zenFsLayer.boundContext.fs.promises.readdir(APP_ROOT, {recursive: true})).map(
      i => underAppRoot('/' + i)).filter(p => p.endsWith('.mdx'));
    if (mdxFiles.length === 0) return;
    await Promise.all(mdxFiles.map(async (filepath) => {
      const source = await zenFsLayer.readFileAsync(filepath);
      await this.refreshMetadata(filepath, source);
    }));
  }


  /**
   * Lazily extracts MDX frontmatter metadata when a file is (re-)read during
   * compilation. Fires `onMetadataChange` if the parsed metadata differs from
   * the last value observed for the same path.
   */
  private async refreshMetadata(path: string, source: string): Promise<void> {
    if (!path.endsWith('.mdx')) {
      return;
    }
    let parsed: FrontmatterParseResult | null = null;
    try {
      const { parseFrontmatter } = await import('./frontmatter');
      const parseResult = parseFrontmatter(source);
      if (Object.keys(parseResult.data).length > 0) {
        parsed = parseResult;
      }
    } catch (e) {
      console.warn(`Error parsing metadata for ${path}`, e);
    }
    const next = parsed ? parsed.data : undefined;
    // Metadata is keyed by the repo-relative path apps and the URL space use
    // (the bundler fs is rooted at `/`, so module paths are `/app/...`).
    const publicPath = stripAppRoot(path);
    const prev = this.lastMetadata.get(publicPath);

    const prevKey = prev ? JSON.stringify(prev) : undefined;
    const nextKey = next ? JSON.stringify(next) : undefined;
    if (prevKey === nextKey) {
      return;
    }

    if (next) {
      this.lastMetadata.set(publicPath, next);
    } else {
      this.lastMetadata.delete(publicPath);
    }
    this.onMetadataChangeEmitter.fire({
      type: 'metadata-update',
      update: { [publicPath]: next ?? {} },
    });
  }

  /**
   * Returns the set of paths that changed since the last compile (as reported
   * by the zenfs watcher). Also invalidates the corresponding modules so the
   * transform queue re-reads them.
   */
  private collectChangedFiles(): string[] {
    // The bundler writes these outputs itself. They invalidate read caches but
    // must never trigger a source rebuild (or a reload after an unchanged edit).
    return this.fs.drainPendingChanges().filter(
      (path) => path !== '/transpiled' && !path.startsWith('/transpiled/'),
    );
  }

  /**
   * Ask the host to navigate the iframe and return `null` so `runCompile`
   * does not emit a false terminal `done`/`success` for the aborted compile.
   */
  requestReload(reason: string): null {
    if (this.reloadRequested) return null;
    this.reloadRequested = true;
    logger.debug(reason);
    this.onStatusChangeEmitter.fire('reloading');
    this.messageBus.requestRefresh();
    return null;
  }

  /** `null` means the page is reloading — caller must not treat it as success. */
  async compile(): Promise<(() => any) | null> {
    if (this.reloadRequested) return null;
    if (!this.preset) {
      throw new BundlerError('Cannot compile before preset has been initialized');
    }

    // A build that failed before its first evaluation is retried in place, as an
    // incremental compile. It starts over only when there is no linked install
    // to keep, or package.json is no longer the one that install was made for.
    if (this.isFirstLoad && this.compileAttempted && !(await this.linkedInstallIsCurrent())) {
      // `/transpiled` outlives the modules: what the previous attempt wrote
      // there for a file edited since is not that file's output any more.
      for (const path of this.collectChangedFiles()) {
        this.artifactStore.invalidate(path);
      }
      this.resetModules();
      await this.initPreset(nullthrows(this.presetName, 'Preset has not been initialized'));
    }
    this.compileAttempted = true;
    const cold = this.linkedPackageJSON === null;

    // ir.sandbox.boot (R3-46, LOAD_PROFILING_SPEC §3 phase 3): the sandbox is
    // constructed + preset-initialized and the FIRST compile is beginning. This is
    // the earliest in-sandbox instant the bus is guaranteed live, so it brackets
    // "iframe create → ready" (ir.open → here) from the compile-prep + node-module
    // load that follows (here → ir.deps) — the stretch where cold boot spends most
    // of its time. Only on a cold start; incremental recompiles are not boot.
    if (cold) {
      emitPerfMarker(this.messageBus, 'ir.sandbox.boot');
    }

    // First-load boot sub-phase timing (R3-46 diagnostic): the ir.sandbox.boot→ir.deps
    // span is where cold boot spends most of its time, but it bundles several awaits
    // (module-mount setup, SDK vendoring, MDX scan, package.json parse, node-module
    // load). Lap each so the hot one is visible in the console on the next live run;
    // the /app source-read + transpile cost lives in the separate ir.deps→ir.transpile
    // span. Lapping is a no-op off the first load.
    const bootNow = (): number =>
      typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();
    const bootPhases: Array<[string, number]> = [];
    let bootLast = bootNow();
    const bootLap = (name: string): void => {
      if (!cold) return;
      bootPhases.push([name, Math.round(bootNow() - bootLast)]);
      bootLast = bootNow();
    };

    // Ensure the bundler-owned mounts (`/node_modules`, `/transpiled`) exist before
    // the first read/write. Idempotent — `index.ts` already calls this after
    // construction; this guard covers the harness path (and any direct `compile()`).
    this.scannedFiles = 0;
    this.compiledFiles = 0;
    this.reportProgress({ phase: 'preparing' });
    await this.setupModuleMounts();
    bootLap('setupModuleMounts');

    this.onStatusChangeEmitter.fire('installing-dependencies');

    // TODO: Have more fine-grained cache invalidation for the resolver
    // Reset resolver cache
    this.resolverCache = new Map();
    this.resolutionCache = new Map();
    this.cdnLayoutEligibility = new Map();
    this.cdnFastHits = 0;
    this.cdnFallThroughs = 0;
    this.loadAttempts = new Map();

    let changedFiles: string[] = [];
    if (!cold) {
      changedFiles = this.collectChangedFiles();
    }
    const pkgJsonChanged = changedFiles.find((f) => f === underAppRoot('/package.json'));
    if (cold || pkgJsonChanged) {
      this.fs.resetCache();
    } else {
      this.fs.resetAppCache();
    }
    // Nothing has run yet on a first-load retry: there is no update to skip and no HMR to miss.
    if (!cold && !this.isFirstLoad) {
      logger.debug('Started incremental compilation');

      if (!changedFiles.length) {
        logger.debug('Skipping compilation, no changes detected');
        return () => { };
      }

      // If it's a change and we don't have any hmr modules we simply reload the
      // application. package.json is exempt: it can't be hot-applied anyway and
      // is handled below (`pkgJsonChanged` re-checks the dependencies and
      // reloads only if they actually changed). Without the exemption, a no-op
      // package.json rewrite by the parent (addPackageJSONIfNeeded runs on
      // every register-frame handshake) arrives as an fs-change right after
      // boot — before the app evaluated and registered HMR — and forces a
      // reload, whose handshake rewrites package.json again: an infinite
      // reload loop.
      const changesNeedingHMR = changedFiles.filter((f) => f !== underAppRoot('/package.json'));
      if (!this.hasHMR && changesNeedingHMR.length) {
        return this.requestReload('HMR is not enabled, doing a full page refresh');
      }
    } else if (cold) {
      // First load: files are read lazily from zenfs as the bundler traverses
      // from the entrypoint. Node built-ins resolve through `nodeBuiltins` when
      // something imports them; nothing is written up front for them.
      await this.addLocalModules();
      bootLap('addLocalModules');
      // Drain any spurious watcher events that fired during bootstrap so they
      // aren't interpreted as user-driven changes later.
      this.fs.drainPendingChanges();
      // Fire the app-root mount lifecycle (§11.3) — runs the MDX-metadata scan
      // (and any future post-mount actions). Replaces the former direct
      // preloadMDXMetadata() call; behaviour is unchanged (MDX is app-root-scoped).
      await this.runPostMount({ path: APP_ROOT, isAppRoot: true });
      bootLap('runPostMount');
    }

    if (changedFiles.length) {
      if (this.isFirstLoad) {
        this.discardEvaluations(changedFiles);
      }
      const promises = [];
      for (let changedFile of changedFiles) {
        const module = this.getModule(changedFile);
        // A transform an earlier compile left running read the previous source.
        const stale = this.transformationQueue.getItem(changedFile);
        if (module) {
          if (this.isFirstLoad) {
            // Not an update of a running app: recompile it, without the HMR
            // bookkeeping (and the reload) resetCompilation implies.
            this.discardCompilation(module);
          } else {
            module.resetCompilation();
          }
          if (this.reloadRequested) {
            void Promise.allSettled(promises);
            return null;
          }
        }
        if (module || stale) {
          promises.push(this.recompileChanged(changedFile, stale));
        }
      }
      await Promise.all(promises);
      if (this.reloadRequested) return null;
    }

    if (cold || pkgJsonChanged) {
      logger.debug('Loading node modules');
      await this.processPackageJSON();
      bootLap('processPackageJSON');

      if (cold) {
        // §5.1 seed `/transpiled` from the cache zip's pre-transpiled artifacts
        // before installing node modules: their recorded specifiers are the boot
        // install's import set, and covered sources are consulted (not
        // transpiled) during traversal. Absent/invalid/stamp-mismatched artifacts
        // are a no-op (live boot).
        const seedResult = await this.artifactStore.seed({
          dirtySet: this.dirtyPaths,
          writableLayer: this.dirtyPaths,
        });
        if (seedResult.securityReject) {
          // §8.14: a seeding input was present in the writable layer — the whole
          // section is rejected (live transpile for everything this session).
          logger.warn(`Artifact seeding rejected (${seedResult.securityReject}); live transpiling.`);
        } else if (seedResult.seeded > 0) {
          logger.debug(`Seeded ${seedResult.seeded} pre-transpiled artifacts into /transpiled`);
        }
        bootLap('seedArtifacts');

        await this.loadNodeModules();
        bootLap('loadNodeModules');
        // From here on a failed build keeps what was installed and linked.
        this.linkedPackageJSON = this.packageJSONSource;
      } else {
        const declared = this.declaredDependencies();
        if (this.installedDependencyChanged(declared)) {
          return this.requestReload('Dependencies changed, reloading');
        }
        this.moduleRegistry.setDeclared(declared);
      }

      // R3-46 diagnostic: one console line breaking down the boot→deps span by
      // sub-phase, so the next live run shows which await dominates cold boot.
      if (cold) {
        const total = bootPhases.reduce((sum, [, ms]) => sum + ms, 0);
        const breakdown = bootPhases.map(([n, ms]) => `${n} ${ms}ms`).join(' · ');
        // eslint-disable-next-line no-console
        console.info(`[ir-perf:boot] ${breakdown} → ir.deps (Σ ${total}ms)`);
        // R3-49d: CDN-layout fast-path coverage (fast hits skip resolveAsync;
        // fall-throughs ran the full resolver).
        // eslint-disable-next-line no-console
        console.info(`[ir-perf:cdn-resolve] fastHits ${this.cdnFastHits} · fallThroughs ${this.cdnFallThroughs}`);
      }

      // ir.deps (R3-46): node-module resolution finished. depCount is the declared
      // dependency count; the host orders marks by timestamp and derives the phase
      // duration from the surrounding marks.
      emitPerfMarker(this.messageBus, 'ir.deps', {
        depCount: Object.keys(this.parsedPackageJSON?.dependencies || {}).length,
      });
    }

    this.onStatusChangeEmitter.fire('transpiling');

    // Transform runtimes
    if (this.isFirstLoad) {
      for (const runtime of this.runtimes) {
        await this.transformModule(runtime);
        await this.moduleFinishedPromise(runtime);
      }
    }

    // Resolve entrypoints
    const resolvedEntryPoint = await this.resolveEntryPoint();
    logger.debug('Resolved entrypoint:', resolvedEntryPoint);

    // Transform entrypoint and deps
    const entryModule = await this.transformModule(resolvedEntryPoint);
    await this.moduleFinishedPromise(resolvedEntryPoint);
    logger.debug('Bundling finished, manifest:');
    logger.debug(this.modules);

    entryModule.isEntry = true;

    // DG-2 / decision #27: a default Vite scaffold parks global CSS (and
    // polyfills) in `src/main.tsx` — the local-dev render shim immediately.run
    // never executes (the render entry is the URL-selected `App.tsx`). Harvest
    // that file's *side-effect* imports and fold the resolved modules into the
    // graph so they're applied, WITHOUT running its `render()` call. First load
    // only; the modules then live in the graph and HMR like any other.
    if (this.isFirstLoad) {
      const { sideEffectModules } = await collectLocalEntrySideEffects({
        entryPoint: resolvedEntryPoint,
        resolve: (specifier, from) => this.resolveAsync(specifier, from),
        readFile: (path) => this.fs.readFileAsync(path),
        onWarn: (message, err) => {
          logger.debug(message);
          if (err) logger.debug(err);
        },
      });
      const applied: string[] = [];
      for (const path of sideEffectModules) {
        try {
          await this.transformModule(path);
          await this.moduleFinishedPromise(path);
          applied.push(path);
        } catch (err) {
          // A side-effect import that fails to compile degrades to the pre-#27
          // behaviour (not applied) rather than failing the whole compile.
          logger.error(`Failed compiling local-entry side-effect module ${path}`);
          logger.error(err);
        }
      }
      this.sideEffectModulePaths = applied;
      // The graph is compiled; scan results it never reached are stale.
      this.bootTranspiles.clear();
    }

    // The app may name its own pictures at runtime; they load from the bytes the file system holds.
    // On incremental builds with no changed asset files, skip the recursive /app readdir over ZenFS IPC.
    if (cold || this.isFirstLoad || changedFiles.some((p) => Boolean(assetMime(p)))) {
      try {
        await this.projectFileUrls.refresh(this.fs);
        installProjectFileUrls(this.projectFileUrls);
      } catch (err) {
        logger.error('Failed mapping project files');
        logger.error(err);
      }
    }

    this.messageBus.sendMessage('state', { state: { transpiledModules: this.transpiledModulesState(entryModule) } });
    this.reportResolvedDependencies();

    // ir.transpile (R3-46): the babel transform pass is complete and the compiled
    // module graph has been forwarded. moduleCount is the size of that graph.
    emitPerfMarker(this.messageBus, 'ir.transpile', { moduleCount: this.modules.size });

    return () => {
      if (this.reloadRequested) return;
      // Evaluate
      logger.debug('Evaluating...');

      if (this.isFirstLoad) {
        for (const runtime of this.runtimes) {
          const module = this.modules.get(runtime);
          if (!module) {
            throw new BundlerError(`Runtime ${runtime} is not defined`);
          } else {
            logger.debug(`Loading runtime ${runtime}...`);
            module.evaluate();
          }
        }

        // Apply the local entry's side effects (CSS/polyfills — DG-2) before
        // the app renders. A failure here degrades the app (e.g. unstyled)
        // rather than crashing it, matching the pre-#27 behaviour.
        for (const path of this.sideEffectModulePaths) {
          const module = this.modules.get(path);
          if (!module) continue;
          try {
            module.evaluate();
          } catch (err) {
            logger.error(`Failed evaluating local-entry side-effect module ${path}`);
            logger.error(err);
          }
        }

        entryModule.evaluate();

        // ir.eval (R3-46): first-load module evaluation finished — the last
        // bundler phase before the app's own root render (the SDK then marks
        // ir.fmp/ir.interactive). moduleCount is the evaluated graph size. Marked
        // only on first load: the canonical request→interactive boot stream.
        emitPerfMarker(this.messageBus, 'ir.eval', { moduleCount: this.modules.size });

        this.isFirstLoad = false;
        // §5.7 mandatory spot-verification: on a boot that consumed artifacts,
        // verify a random sample at idle — never blocking boot or input handling.
        if (this.artifactStore.consumedCount() > 0) {
          this.scheduleSpotVerify();
        }
      } else {
        this.applyHotUpdate();
      }
    };
  }

  /**
   * Run the modules an update made dirty. A module that invalidates itself (its
   * exports changed shape) is created once more and the update goes on to its
   * importers, so the pass repeats until nothing is left to run.
   */
  private applyHotUpdate(): void {
    const recreated = new Set<Module>();
    for (;;) {
      for (const module of this.modules.values()) {
        if (this.reloadRequested) return;
        if (module.hot.hmrConfig?.isDirty()) {
          module.evaluate();
        }
      }
      if (this.reloadRequested) return;

      const invalidated = [...this.modules.values()].filter((module) => module.hot.hmrConfig?.invalidated);
      if (!invalidated.length) return;
      for (const module of invalidated) {
        module.hot.hmrConfig?.setInvalidated(false);
        // Created again and invalid again: it would never settle in place.
        if (recreated.has(module)) {
          this.requestReload(`${module.filepath} invalidated itself again after it was recreated, reloading`);
          return;
        }
        recreated.add(module);
        module.evaluation = null;
        // Every module that ran against the old exports runs again, with the
        // code it already has. One that does not accept updates cannot be
        // patched in place.
        for (const initiator of module.initiators) {
          const importer = this.modules.get(initiator);
          if (!importer?.evaluation || !importer.dependencies.has(module.filepath)) continue;
          if (!importer.isHot()) {
            this.requestReload(`${module.filepath} was invalidated and ${initiator} does not accept updates, reloading`);
            return;
          }
          importer.evaluation = null;
          importer.hot.hmrConfig?.setDirty(true);
        }
      }
      for (const module of invalidated) {
        module.evaluate();
      }
    }
  }

  /** Every module's compiled code, keyed as the host's `state` message expects. */
  private transpiledModulesState(entryModule: Module) {
    const transpiledModules: Record<
      string,
      { source: { isEntry: boolean; fileName: string; compiledCode: string | null } }
    > = {};
    for (const [name, value] of this.modules) {
      // TODO: adds trailing for backwards compatibility
      transpiledModules[name + ':'] = {
        source: {
          isEntry: entryModule.filepath === value.filepath,
          fileName: value.filepath,
          compiledCode: value.compiled,
        },
      };
    }
    return transpiledModules;
  }

  private discardCompilation(module: Module): void {
    module.compilationError = null;
    module.compiled = null;
    this.artifactStore.invalidate(module.filepath);
  }

  /** Transform a changed file from its current source; `stale` is a transform of its previous source still in flight. */
  private async recompileChanged(path: string, stale: Promise<Module> | undefined): Promise<void> {
    try {
      if (stale) {
        await stale.catch(() => undefined);
        const module = this.modules.get(path);
        if (module) this.discardCompilation(module);
      }
      await this.transformModule(path);
    } catch (err) {
      // A file that is gone is no longer part of the build; whatever still
      // imports it reports the failed read.
      if (await this.fs.isFileAsync(path)) throw err;
      this.modules.delete(path);
    }
  }

  /**
   * Whether the linked node_modules can serve another attempt at the first
   * build: they exist, and package.json is byte for byte the one they were
   * resolved for (dependencies, entry and resolution fields all live there).
   */
  private async linkedInstallIsCurrent(): Promise<boolean> {
    if (this.linkedPackageJSON === null) return false;
    try {
      return (await this.fs.readFileAsync(underAppRoot('/package.json'))) === this.linkedPackageJSON;
    } catch {
      return false;
    }
  }

  /**
   * Before a first-load retry: forget the evaluations of the changed modules
   * and of everything that imports them, so they run again as a first run
   * instead of as a hot update of a build that never came up.
   */
  private discardEvaluations(paths: string[]): void {
    const pending = [...paths];
    const seen = new Set<string>();
    while (pending.length) {
      const path = pending.pop() as string;
      if (seen.has(path)) continue;
      seen.add(path);
      pending.push(...this.getInitiators(path));
      const module = this.modules.get(path);
      if (!module) continue;
      try {
        module.hot.hmrConfig?.callDisposeHandler();
      } catch (err) {
        logger.error(err);
      }
      module.hot = new HotContext(module);
      module.evaluation = null;
    }
  }

  // TODO: Support template languages...
  async getHTMLEntry(): Promise<string> {
    let content = undefined;
    for (const filepath of [underAppRoot('/index.html'), underAppRoot('/public/index.html')]) {
      try {
        content = await this.fs.readFileAsync(filepath);
      } catch (err) {
      }
      if (content) {
        return content;
      }
    }
    // fall back to preset default
    if (!this.preset) {
      throw new BundlerError('Bundler has not been initialized with a preset');
    }
    return this.preset.defaultHtmlBody;
  }

  async replaceHTML() {
    const html = (await this.getHTMLEntry()) ?? '<div id="root"></div>';
    if (this.lastHTML) {
      if (this.lastHTML !== html) {
        this.requestReload('HTML entry changed, reloading');
      }
      return;
    } else {
      this.lastHTML = html;
      replaceHTML(html);
    }
  }
}
