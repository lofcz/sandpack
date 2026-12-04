/* tslint:disable */
/* eslint-disable */

export class TransformOutput {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    take_code(): string;
    take_dependencies(): string[];
    take_errors(): string[];
    readonly code: string;
    readonly dependencies: string[];
    readonly errors: string[];
}

export function transform_source(filename: string, code: string, flags: number): TransformOutput;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_transformoutput_free: (a: number, b: number) => void;
    readonly transform_source: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly transformoutput_code: (a: number) => [number, number];
    readonly transformoutput_dependencies: (a: number) => [number, number];
    readonly transformoutput_errors: (a: number) => [number, number];
    readonly transformoutput_take_code: (a: number) => [number, number];
    readonly transformoutput_take_dependencies: (a: number) => [number, number];
    readonly transformoutput_take_errors: (a: number) => [number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_drop_slice: (a: number, b: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;

export function __wbg_reset(): void;
