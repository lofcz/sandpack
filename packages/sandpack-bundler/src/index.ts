// Cache-bust marker: force a new entry hash when deploying to Priprava so
// browsers cannot keep a stale index.html → missing sandpack-bundler.*.js.
// rev: 20260725-precompiled-esm-guard
import './polyfills/coreJsTargets';
import { fs, mount, umount, configure, resolveMountConfig, bindContext } from '@zenfs/core';
import { Port } from '@zenfs/core/backends/port.js';

import { Bundler } from './bundler/bundler';
import { setCdnRoot } from './bundler/module-registry/module-cdn';
import { ErrorRecord, listenToRuntimeErrors } from './error-listener';
import { describeThrown } from './error-listener/thrown-value';
import { BundlerError } from './errors/BundlerError';
import { errorMessage } from './errors/util';
import { showErrorOverlay, clearErrorOverlay } from './errors/overlay';
import { handleEvaluate, hookConsole } from './integrations/console';
import { IFrameParentMessageBus } from './protocol/iframe';
import { AuthService } from './auth/AuthService';
import { REQUEST_AUTH_STATE_MESSAGE } from './auth/authState';
import { ThemeService } from './theme/ThemeService';
import { REQUEST_THEME_MESSAGE } from './theme/themeState';
import { EditorContextService } from './editor/EditorContextService';
import { REQUEST_EDITOR_CONTEXT_MESSAGE } from './editor/editorContextState';
import { CatalogService } from './catalog/CatalogService';
import { REQUEST_CATALOG_MESSAGE } from './catalog/catalogState';
import { FormFactorService } from './formFactor/FormFactorService';
import { REQUEST_FORM_FACTOR_MESSAGE } from './formFactor/formFactorState';
// Two compile-time strings the host handshake/telemetry stamps in (T45). Sourced
// from the SDK at build time (scripts/gen-sdk-versions.mjs) rather than imported
// from the package — no need to drag the SDK barrel into the bundle or take a
// build-time dependency on its built dist/.
import { SDK_PROTOCOL_VERSION } from './generated/sdkVersions';
import { MountService } from './mounts/MountService';
import {
  MOUNT_ADD_MESSAGE,
  MOUNT_REMOVE_MESSAGE,
  REQUEST_MOUNTS_MESSAGE,
  SandboxMount,
  asMountRemoveReason,
} from './mounts/mountState';
import { APP_ROOT, underAppRoot } from './fsLayout';
import { withReadOnlyMounts } from './FileSystem/readOnlyMounts';
import { Debouncer } from './utils/Debouncer';
import { DisposableStore } from './utils/Disposable';
import { DocumentMutationWatcher, getDocumentHeight } from './utils/document';
import { onSlowRequests, registerParentImmutableFetch, ParentImmutableFetchResult } from './utils/fetch';
import { failBabelRequests } from './bundler/transforms/babel';
import * as logger from './utils/logger';
import { readBootNonce } from './protocol/bootNonce';

const bundlerStartTime = Date.now();

/**
 * ZenFS routes paths to mounted filesystems through its mount table alone —
 * `mount(path, fs)` creates no directory entry in the parent filesystem. A
 * mount point is therefore invisible to `readdir` of its parent: app code
 * listing `/` would never see `/app` (or `/spaces/...`), only an empty
 * in-memory root. Materialize the mount point as a real (empty) directory in
 * the underlying filesystem so mounts show up in listings.
 *
 * MUST be called BEFORE `mount()` — once the mount exists, the path resolves
 * into the mounted filesystem and the mkdir would land there instead.
 */
async function materializeMountPoint(path: string): Promise<void> {
  try {
    await fs.promises.mkdir(path, { recursive: true });
  } catch (err) {
    logger.error(`Failed to materialize mount point ${path}`, err);
  }
}

class SandpackInstance {
  private messageBus: IFrameParentMessageBus;
  private authService: AuthService;
  private themeService: ThemeService;
  private editorContextService: EditorContextService;
  private catalogService: CatalogService;
  private formFactorService: FormFactorService;
  private mountService: MountService;
  private disposableStore = new DisposableStore();
  private bundler!: Bundler;
  private compileDebouncer = new Debouncer(50);
  // The repo's Port-backed fs (mounted at /app); kept so it can also be
  // dual-mounted at its canonical /mnt/{hash} address (§11.2, handleRepoMount).
  private repoPortFs?: Awaited<ReturnType<typeof resolveMountConfig>>;
  private template!: string;
  private lastHeight: number = 0;
  private resizePollingTimer: NodeJS.Timer | undefined;
  private resizeRafId: number | null = null;
  private mutationWatcher = new DocumentMutationWatcher(() => this.sendResizeEvent(), 300);
  private readyPromise: Promise<void>;

  constructor() {
    this.messageBus = new IFrameParentMessageBus();
    // Created before the bundler (and before bootstrap awaits the fs port) so an
    // `auth-state` message that arrives early is captured rather than dropped.
    this.authService = new AuthService(this.messageBus);
    // Likewise for the host theme, so a `theme` message that arrives early is
    // captured rather than dropped (baseline `theme:read`, §5.4).
    this.themeService = new ThemeService(this.messageBus);
    // Editor context (the dirty set, §5.3) — captured early so an `editor-context`
    // message arriving before the bundler exists isn't dropped. Elevated
    // `editor:read`; the parent only sends it to iframes that hold the capability.
    this.editorContextService = new EditorContextService(this.messageBus);
    // Method catalog (§5.5) — captured early; baseline catalog:read.
    this.catalogService = new CatalogService(this.messageBus);
    // Form factor of the rendered surface, for responsive app layout (§5.4.1).
    this.formFactorService = new FormFactorService(this.messageBus);
    // Descriptor cache for mounts the parent announces. The actual zenfs
    // mount/umount of the transferred port is done in `handleParentMessage`.
    this.mountService = new MountService();

    // Bridge immutable module fetches to the parent's persistent cache. This
    // iframe's opaque origin has no CacheStorage of its own; the parent
    // answers over `protocol-immutable-fetch` (see sandpack-client's
    // immutable-fetch-protocol.ts). Only consulted by retryFetch for
    // registered immutable URL prefixes, with a timeout fallback to a direct
    // fetch when the parent predates the protocol.
    registerParentImmutableFetch(
      (url, integrity) =>
        this.messageBus.protocolRequest('immutable-fetch', 'fetch', [url, integrity]) as Promise<ParentImmutableFetchResult>,
    );

    // A download that takes long is progress, not silence: name what is being
    // waited on so the host shows it and does not take the build for stalled.
    // The fetch layer bounds every request, so this cannot go on forever.
    const stopSlowRequestReports = onSlowRequests((waiting) => {
      this.messageBus.sendMessage('build-progress', {
        phase: 'dependencies',
        item: waiting[0].subject ?? waiting[0].url,
      });
    });
    this.disposableStore.add({ dispose: stopSlowRequestReports });

    this.readyPromise = this.bootstrap().catch((err) => {
      // The host is waiting for a build: one that cannot start has failed.
      this.messageBus.sendMessage('start', { firstLoad: true });
      this.reportBuildFailure(err, 'Preview failed to start');
      this.messageBus.sendMessage('status', { status: 'done' });
      throw err;
    });
    // Reported above; whoever waits on readiness handles the rejection again.
    this.readyPromise.catch(() => undefined);
  }

  /**
   * End a build for the host the way a compile error does: the error to show,
   * then `done`. Anything that stops a build goes through here, so the host
   * never waits out its stall timer for an error that already happened.
   */
  private reportBuildFailure(error: unknown, fallbackTitle: string): void {
    logger.error(error);
    const details = (typeof error === 'object' && error !== null ? error : {}) as Partial<BundlerError>;
    const failure = {
      title: details.title || fallbackTitle,
      message: describeThrown(error),
      path: details.path,
      line: details.line,
      column: details.column,
      stack: typeof details.stack === 'string' ? details.stack : undefined,
    };
    showErrorOverlay(failure);
    this.messageBus.sendMessage('action', errorMessage(failure as BundlerError));
    this.messageBus.sendMessage('done', { compilatonError: true });
  }

  private async bootstrap() {
    // Set up the compile/refresh handler immediately so any 'compile' message
    // that arrives while we wait for the port is queued, not dropped.
    const disposeOnMessage = this.messageBus.onMessage((msg) => {
      this.handleParentMessage(msg);
    });
    this.disposableStore.add(disposeOnMessage);

    // Send 'initialized' now — the parent waits for this before it sends
    // 'register-frame' with the MessagePort in the transferable list.
    // Echo the boot nonce of the navigation that loaded this page so the host
    // can tell it from an overtaken navigation's page.
    this.messageBus.sendMessage('initialized', readBootNonce());

    // SDK_PACKAGING_SPEC §4: publish the runtime-discovery global so a
    // bundled-from-npm SDK can find the runtime + transport without injection
    // (additive — injection is still the active path in phase 1). §6: announce the
    // (vendored) SDK version + protocol so the host can record + version-check it
    // (T45); inert while every frame announces the same version.
    (globalThis as { __immediatelyRun__?: unknown }).__immediatelyRun__ = {
      runtimeVersion: SDK_PROTOCOL_VERSION,
      protocolVersion: SDK_PROTOCOL_VERSION,
      transport: this.messageBus,
      // Default to the legacy /app path; upgraded to the canonical /mnt/{hash}
      // path when the host answers `request-repo-mount` (FILE_SHARING §11.2).
      appMountPath: APP_ROOT,
    };
    this.announceHandshake();

    // Wait for the MessagePort transferred in the 'register-frame' handshake.
    // Any `fs.promises.*` call in the iframe will be forwarded to the parent
    // via zenfs's Port RPC.
    const fsPort = await this.messageBus.getFsPort();

    // Registration is complete (the fs port rides on `register-frame`, so
    // `parentId` is now set). Ask the parent to push the current auth state, in
    // case it settled before we were listening. The parent also pushes
    // unprompted on every change.
    this.messageBus.sendMessage(REQUEST_AUTH_STATE_MESSAGE);
    // Ask the parent to push the current host theme too.
    this.messageBus.sendMessage(REQUEST_THEME_MESSAGE);
    this.messageBus.sendMessage(REQUEST_EDITOR_CONTEXT_MESSAGE);
    this.messageBus.sendMessage(REQUEST_CATALOG_MESSAGE);
    // ...and the current form factor.
    this.messageBus.sendMessage(REQUEST_FORM_FACTOR_MESSAGE);
    // Likewise ask the parent to (re-)announce any mounts that already exist.
    this.messageBus.sendMessage(REQUEST_MOUNTS_MESSAGE);

    // The zenfs `Port` backend accepts any WebMessagePort-shaped object; the
    // DOM `MessagePort` satisfies this structurally even though TS's union
    // also includes `WebSocket`.


    await configure({
      onlySyncOnClose: true,
      disableAccessChecks: true,
      disableAsyncCache: true,
      log: {
        enabled: true,
        level: "debug",
        dumpBacklog: true,
        // A logger output sink, not stray logging — keep the global no-console
        // policy strict (console.debug stays blocked elsewhere).
        // eslint-disable-next-line no-console
        output: console.debug
      }
    });
    // Generous RPC timeout: each `fs.*` call here is an RPC round-trip to the
    // parent, served on the parent's main thread. During rapid edits the parent
    // is busy (React re-renders, editor work), so a tight timeout makes reads
    // spuriously time out — and the late response then throws "Invalid RPC id"
    // (a timed-out request is removed before its response arrives), breaking the
    // preview. 30s is a safety net for genuinely lost messages, not normal load.
    const portfs = await resolveMountConfig({ backend: Port, port: fsPort as any, disableAsyncCache: true, timeout: 30000 });
    portfs.attributes.set('no_atime', true);
    await materializeMountPoint(APP_ROOT);
    mount(APP_ROOT, portfs);
    // Keep the repo fs object so we can ADDITIONALLY dual-mount it at its uniform
    // /mnt/{hash} address when the host answers `request-repo-mount` (§11.2). The
    // /app mount above is the critical one and is untouched by that.
    this.repoPortFs = portfs;

    // Now that `repoPortFs` is set, ask the parent for the repo's canonical
    // /mnt/{hash} address so we can ADDITIONALLY dual-mount the app fs there
    // (§11.2). This MUST follow the `repoPortFs` assignment above: the host's
    // answer races back fast (a SHA-256), and an earlier request would let
    // `handleRepoMount` arrive before `repoPortFs` exists and silently no-op.
    // Best-effort: if the host doesn't answer (older host), the app keeps
    // working at /app unchanged.
    this.messageBus.sendMessage('request-repo-mount');

    // Expose the shared filesystem to code running in the sandbox, rooted at the
    // project root (so `/app/src/App.tsx` maps to the parent's
    // `/repository/${provider}/${namespace}/${repository}/${ref}/src/App.tsx`). The
    // preloaded `fs` module re-exports this, so an app's `fs.promises.writeFile`
    // goes to the parent over the Port — which the parent observes at its
    // `attachFS` hook and reflects in the editor. Async APIs only: the Port
    // bridge is request/response and can't service synchronous fs calls.
    // App-facing hardening (R3-48 G0-3 + G0-4): the bundler-owned mounts
    // `/node_modules` and `/transpiled` are now reachable on this shared fs, but
    // their contents belong to the bundler. Wrap the bound fs so any app-code write
    // under those prefixes fails `EROFS` (incl. new-file creation); `/app` writes
    // still cross the Port to the parent.
    (globalThis as any).__sandpackSharedFs = withReadOnlyMounts(
      bindContext({
        root: '/',
        pwd: APP_ROOT,
      }).fs,
      ['/node_modules', '/transpiled'],
    );

    // Zenfs is ready — safe to create the bundler (CachedFS starts a
    // filesystem watcher that requires zenfs to be configured).
    this.bundler = new Bundler({
      messageBus: this.messageBus,
      auth: this.authService,
      theme: this.themeService,
      editorContext: this.editorContextService,
      catalog: this.catalogService,
      formFactor: this.formFactorService,
      mounts: this.mountService,
    });

    // Assemble the bundler-owned mount table (`/node_modules` CoW over RegistryFS,
    // `/transpiled` tmpfs, the `/empty.js` shim) before any compile — the preset's
    // `registerRuntime` writes under `/node_modules` during `initPreset`, which runs
    // before `compile()`. The Bundler owns this assembly because RegistryFS needs the
    // bundler's ModuleRegistry (plan §G0-4 note). Idempotent with the compile() guard.
    await this.bundler.setupModuleMounts();

    this.bundler.onStatusChange((newStatus) => {
      this.messageBus.sendMessage('status', { status: newStatus });
    });

    listenToRuntimeErrors(this.bundler, (runtimeError: ErrorRecord) => {
      // Where the error is in the material's own code: frames of packages and
      // of the bundler itself map to no source position.
      const stackFrame =
        runtimeError.stackFrames.find((frame) => frame._originalLineNumber != null) ??
        runtimeError.stackFrames[0] ??
        {};

      this.messageBus.sendMessage('action', {
        action: 'show-error',

        title: 'Runtime Exception',
        line: stackFrame._originalLineNumber,
        column: stackFrame._originalColumnNumber,
        path: (runtimeError.error as { path?: string }).path ?? stackFrame._originalFileName ?? undefined,
        message: runtimeError.error.message,
        payload: { frames: runtimeError.stackFrames, stack: runtimeError.error.stack },
      });
    });

    // Console logic
    hookConsole((log) => {
      this.messageBus.sendMessage('console', { log });
    });
    this.messageBus.onMessage((data: any) => {
      if (typeof data === 'object' && data.type === 'evaluate') {
        const result = handleEvaluate(data.command);
        if (result) {
          this.messageBus.sendMessage('console', result);
        }
      }
    });

    // Bootstrap config (template/logLevel) was delivered on the same
    // `register-frame` message that gave us the fs port, so this resolves
    // immediately. There is no `compile` message anymore — the bundler drives
    // its own initial build and rebuilds when the parent relays an `fs-change`.
    const initConfig = await this.messageBus.getInitConfig();
    if (initConfig.logLevel != null) {
      logger.setLogLevel(initConfig.logLevel);
    }
    // Pin the self-hosted CDN before any dep_tree/package fetch.
    if (initConfig.sandpackCdnRoot) {
      setCdnRoot(initConfig.sandpackCdnRoot);
    }
    this.template = initConfig.template;
    // Host-pinned SDK integrity (SDK_PACKAGING_SPEC §5.2): hand it to the bundler
    // so addLocalModules verifies self-hosted SDK bytes before evaluation.
    this.bundler.setSdkIntegrity(initConfig.sdkIntegrity);
    // The §5.2 dirty set: paths the seeding path must never seed from artifacts.
    this.bundler.setDirtyPaths(initConfig.dirtyPaths);
    // The §5.7 parent distrust mark: treat this zip's artifact section as absent.
    if (initConfig.distrustArtifacts) {
      this.bundler.artifactStore.markDistrusted();
    }
    // R3-49b ZenFS batch hydration: warm the bundler's read caches from the host's
    // bulk snapshot BEFORE the first compile, so `/app` source + bundled
    // `/node_modules` packages are read from memory instead of one Port round-trip
    // per file (loadNodeModules — ~99% of cold boot). Coherence is unchanged: a
    // later edit invalidates the entry via the relayed `fs-change`/`markChanged`.
    if (initConfig.fsSnapshot?.length) {
      const n = this.bundler.fs.hydrate(initConfig.fsSnapshot);
      // console.info (not logger.debug): visible regardless of Sandpack log level,
      // matching the host [ir-perf:hydrate]/[ir-perf:boot] perf-log convention.
      // eslint-disable-next-line no-console
      console.info(`[ir-perf:hydrate] warmed ${n} files from the host snapshot`);
    }
    if (initConfig.appPaths?.length) {
      this.bundler.fs.hydrateAppPaths(initConfig.appPaths);
    }

    // Kick off the initial compile immediately (no 50 ms edit debounce on cold boot),
    // through the debouncer so any fs-change arriving mid-boot queues behind it.
    this.compileDebouncer.runNow(() => this.runCompile());
  }

  // SDK_PACKAGING_SPEC §6 — announce the wire protocol the SDK speaks so the host
  // can version-check it (T45). The SDK *package* version is deliberately NOT sent:
  // it gated nothing (the protocol is the compatibility contract) and, baked from
  // the sandbox's build-time SDK checkout, it didn't even reflect the per-app SDK
  // version that actually resolved (resolveSelfHostVersion).
  private announceHandshake() {
    this.messageBus.sendMessage('sdk-handshake', {
      protocolVersion: SDK_PROTOCOL_VERSION,
    });
  }

  handleParentMessage(message: any) {
    switch (message.type) {
      // The host (re)asks for the handshake on (re)mount — reply so it never misses
      // it even if the frame booted before the host was listening.
      case 'request-handshake':
        this.announceHandshake();
        break;
      case 'babel-worker-error':
        failBabelRequests(String(message.message ?? message.url ?? 'unknown reason'));
        break;
      case 'fs-change':
        // The parent observed writes to the shared filesystem and relayed the
        // changed paths (zenfs's Port backend can't forward watch events, so we
        // can't see them ourselves). The parent reports them repo-relative
        // (`/index.tsx`); the bundler fs is rooted at `/`, so anchor them to
        // `APP_ROOT`. Gate on `readyPromise` so changes relayed during bootstrap
        // (before the bundler exists) are applied once it's ready rather than
        // throwing.
        this.readyPromise
          .then(() => {
            const paths = (message.paths ?? []).map((p: string) => underAppRoot(p));
            this.bundler.markFilesChanged(paths);
            this.compileDebouncer.debounce(() => this.runCompile());
          })
          .catch((err) => {
            // The host waits for a build after every change: say that there is none.
            this.messageBus.sendMessage('start', { firstLoad: true });
            this.reportBuildFailure(err, 'Preview failed to start');
            this.messageBus.sendMessage('status', { status: 'done' });
          });
        break;
      case MOUNT_ADD_MESSAGE:
        this.readyPromise.then(() => this.handleMountAdd(message)).catch(logger.error);
        break;
      case MOUNT_REMOVE_MESSAGE:
        this.readyPromise.then(() => this.handleMountRemove(message)).catch(logger.error);
        break;
      case 'repo-mount':
        // Additive + best-effort (§11.2): never blocks readiness or boot.
        this.handleRepoMount(message).catch(logger.error);
        break;
      case 'refresh':
        this.messageBus.requestRefresh();
        break;
    }
  }

  // The parent announced a new mount and transferred a `MessagePort` for its
  // filesystem (surfaced as `message.ports` by `IFrameParentMessageBus`). Mount
  // it at the descriptor's absolute path so app code can read/write it, then
  // record the descriptor for polling/subscription.
  private async handleMountAdd(message: any): Promise<void> {
    const mountDescriptor: SandboxMount | undefined = message.mount;
    const port: MessagePort | undefined = message.ports && message.ports[0];
    if (!mountDescriptor || !port) {
      logger.error('mount-add missing descriptor or port', message);
      return;
    }
    port.start();
    const mountfs = await resolveMountConfig({
      backend: Port,
      port: port as any,
      disableAsyncCache: true,
      timeout: 30000,
    });
    mountfs.attributes.set('no_atime', true);
    // Re-mounting the same path: drop the previous mount first.
    try {
      umount(mountDescriptor.path);
    } catch {
      /* not previously mounted — fine */
    }
    await materializeMountPoint(mountDescriptor.path);
    mount(mountDescriptor.path, mountfs);
    this.mountService.add(mountDescriptor);
    // Post-mount lifecycle hooks (§11.3) — best-effort, never blocks the mount.
    // (No registered action targets non-app-root mounts today; this is the hook
    // point for future ones.)
    await this.bundler.runPostMount({
      path: mountDescriptor.path,
      isAppRoot: false,
      uri: mountDescriptor.id,
      type: mountDescriptor.type,
    });
  }

  private async handleMountRemove(message: any): Promise<void> {
    const id: string | undefined = message.id;
    const path: string | undefined = message.path;
    // Why the mount went away (AM2-4) — normalized: an absent or unknown reason
    // (older host) reads as 'revoked'. Surfaced via MountService → the SDK.
    const reason = asMountRemoveReason(message.reason);
    if (id == null && path == null) {
      // Genuinely malformed — the message references no mount at all.
      logger.error('mount-remove missing id/path', message);
      return;
    }
    const target = this.mountService.getMounts().find((m) => (m.id ?? m.path) === (id ?? path));
    const mountPath = target?.path ?? path;
    if (!mountPath) {
      // Asked to drop a mount we never mounted. Benign and EXPECTED at boot: the
      // matching `mount-add` can be dropped before the bundler connects (the
      // host's sandpack dispatch is a no-op while the client is idle, then
      // recovered via the `request-mounts` replay), and a teardown — including a
      // dev StrictMode double-invoke — can dispatch the `mount-remove` in
      // between. Unmounting nothing is a no-op, so log at debug rather than error
      // so it never trips the dev runtime-error overlay.
      logger.debug('mount-remove for an unknown mount; ignoring', id ?? path);
      return;
    }
    // Pre-unmount lifecycle hooks (§11.3) — best-effort; let an action drop what
    // it added before the fs goes away.
    await this.bundler.runPreUnmount({
      path: mountPath,
      isAppRoot: false,
      uri: target?.id,
      type: target?.type,
    });
    try {
      umount(mountPath);
      // Drop the placeholder directory materialized at mount time so the
      // unmounted path doesn't linger as an empty dir in listings.
      // Non-recursive on purpose: if anything was written here outside the
      // mount's lifetime, leave it alone.
      await fs.promises.rmdir(mountPath).catch(() => {
        /* not empty or already gone — fine */
      });
    } catch (err) {
      logger.error(`Failed to umount ${mountPath}`, err);
    }
    this.mountService.remove(id ?? mountPath, reason);
  }

  /**
   * The host reported the repo's canonical `/mnt/{hash}` address (§11.2). ADD a
   * second mount of the existing app fs there (the repo is dual-mounted at `/app`
   * AND `/mnt/{hash}`) and surface the canonical path to the SDK via
   * `__immediatelyRun__.appMountPath` (read by `getAppMountPath()`). Strictly
   * additive + best-effort: `/app` (the bundler root) is never touched, and any
   * failure here leaves the app fully working at `/app`.
   */
  private repoDualMounted = false;
  private async handleRepoMount(message: { path?: string; uri?: string }): Promise<void> {
    const path = message?.path;
    if (this.repoDualMounted || !path || typeof path !== 'string' || !this.repoPortFs) return;
    // Defense in depth (review H4): the sandbox independently rejects a path that
    // isn't a clean `/mnt/...` address before materializing/mounting it.
    if (!path.startsWith('/mnt/') || path.split('/').includes('..')) {
      logger.error('repo-mount: refused non-/mnt or traversing path', path);
      return;
    }
    try {
      await materializeMountPoint(path);
      mount(path, this.repoPortFs);
      this.repoDualMounted = true;
      const g = (globalThis as { __immediatelyRun__?: { appMountPath?: string } }).__immediatelyRun__;
      if (g) g.appMountPath = path;
      logger.debug(`repo dual-mounted at ${path} (uri ${message.uri ?? '?'})`);
    } catch (err) {
      // Best-effort: /app remains the live mount; the /mnt alias is a convenience.
      logger.error('repo-mount: dual-mount failed (app keeps working at /app)', err);
    }
  }

  private flushResizeEvent = () => {
    const height = getDocumentHeight();

    if (this.lastHeight !== height) {
      this.messageBus.sendMessage('resize', { height });
    }

    this.lastHeight = height;
  };

  sendResizeEvent = () => {
    if (typeof requestAnimationFrame === 'function') {
      if (this.resizeRafId !== null) return;
      this.resizeRafId = requestAnimationFrame(() => {
        this.resizeRafId = null;
        this.flushResizeEvent();
      });
      return;
    }

    this.flushResizeEvent();
  };

  initResizeEvent() {
    const resizePolling = () => {
      if (this.resizePollingTimer) {
        clearInterval(this.resizePollingTimer as NodeJS.Timeout);
      }

      this.resizePollingTimer = setInterval(this.sendResizeEvent, 300);
    };

    resizePolling();

    /**
     * Ideally we should only use a `MutationObserver` to trigger a resize event,
     * however, we noted that it's not 100% reliable, so we went for polling strategy as well
     */
    this.mutationWatcher.start();
  }

  private async runCompile() {
    try {
      await this.build();
    } catch (error: unknown) {
      // Preset setup, the HTML entry, anything else outside compile and
      // evaluation: the build is over and the host must hear it.
      this.reportBuildFailure(error, 'Build failed');
      this.messageBus.sendMessage('status', { status: 'done' });
    }
  }

  private async build() {
    logger.debug(logger.logFactory('Init'));

    // -- FileSystem
    const initStartTimeFileSystem = Date.now();
    logger.debug(logger.logFactory('FileSystem'));

    this.messageBus.sendMessage('start', {
      firstLoad: this.bundler.isFirstLoad,
    });

    // A new compile supersedes whatever error is currently on screen; clear it
    // optimistically. A failure below re-shows the overlay, a success leaves
    // the running app visible.
    clearErrorOverlay();

    this.messageBus.sendMessage('status', { status: 'initializing' });

    logger.debug(logger.logFactory('FileSystem', `finished in ${Date.now() - initStartTimeFileSystem}ms`));

    // --- Load preset
    logger.groupCollapsed(logger.logFactory('Preset and transformers'));
    const initStartTime = Date.now();
    try {
      await this.bundler.initPreset(this.template);
      logger.debug(logger.logFactory('Preset and transformers', `finished in ${Date.now() - initStartTime}ms`));
    } finally {
      logger.groupEnd();
    }

    // --- Bundling / Compiling
    // Terminal ok is ONLY after evaluate succeeds (`success` + `done` with
    // compilatonError:false). Transpile-only `done` before eval was removed so
    // hosts do not need a post-evaluate grace timeout. A dep/HTML reload returns
    // null from compile() after emitting status:reloading — do not settle.
    logger.groupCollapsed(logger.logFactory('Bundling'));
    const bundlingStartTime = Date.now();
    let evaluate: (() => unknown) | null | undefined;
    let compileFailed = false;
    try {
      evaluate = await this.bundler.compile();
    } catch (error: unknown) {
      compileFailed = true;
      this.reportBuildFailure(error, 'Build failed');
    } finally {
      logger.debug(logger.logFactory('Bundling', `finished in  ${Date.now() - bundlingStartTime}ms`));
      logger.groupEnd();
    }

    if (compileFailed) {
      logger.debug(logger.logFactory('Finished', `in ${Date.now() - bundlerStartTime}ms`));
      this.messageBus.sendMessage('status', { status: 'done' });
      return;
    }

    // Page is reloading (deps / HTML / non-HMR edit) — no terminal ok/error.
    if (evaluate === null) {
      return;
    }

    // --- Replace HTML (may itself trigger reloading)
    await this.bundler.replaceHTML();
    if (this.bundler.isReloading) return;

    // --- Evaluation
    if (evaluate) {
      this.messageBus.sendMessage('status', { status: 'evaluating' });

      try {
        logger.groupCollapsed(logger.logFactory('Evaluation'));
        const evalStartTime = Date.now();

        evaluate();
        if (this.bundler.isReloading) return;

        // Terminal ok: evaluate finished without throwing.
        this.messageBus.sendMessage('success');
        this.messageBus.sendMessage('done', { compilatonError: false });

        logger.debug(logger.logFactory('Evaluation', `finished in ${Date.now() - evalStartTime}ms`));
        logger.groupEnd();
      } catch (error: unknown) {
        this.reportBuildFailure(error, 'Evaluation error');
      }

      this.initResizeEvent();
    }

    logger.debug(logger.logFactory('Finished', `in ${Date.now() - bundlerStartTime}ms`));
    this.messageBus.sendMessage('status', { status: 'done' });
  }

  dispose() {
    this.mutationWatcher.stop();
    if (this.resizePollingTimer) {
      clearInterval(this.resizePollingTimer as NodeJS.Timeout);
      this.resizePollingTimer = undefined;
    }
    if (this.resizeRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.resizeRafId);
      this.resizeRafId = null;
    }
    this.disposableStore.dispose();
  }
}

// @ts-ignore
window['sandpack'] = new SandpackInstance();
