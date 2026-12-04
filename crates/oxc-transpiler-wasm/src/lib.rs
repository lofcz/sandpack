//! Single-threaded `wasm32-unknown-unknown` Oxc transpiler for `@lofcz/transpiler`.
//!
//! Runs in classic Web Workers (no COOP/COEP / `SharedArrayBuffer`) and in Node/CLI
//! with byte-identical output.

mod cjs;
mod helpers;

use std::collections::BTreeSet;
use std::path::Path;

use oxc_allocator::Allocator;
use oxc_codegen::{Codegen, CodegenOptions};
use oxc_parser::{ParseOptions, Parser};
use oxc_semantic::SemanticBuilder;
use oxc_span::SourceType;
use oxc_transformer::{
    EnvOptions, HelperLoaderMode, HelperLoaderOptions, JsxOptions, JsxRuntime, Module,
    ReactRefreshOptions, TransformOptions, Transformer, TypeScriptOptions,
};
use wasm_bindgen::prelude::*;

#[derive(Default, Clone, Copy)]
pub struct TransformRequestOptions {
    /// Enable React Fast Refresh (`$RefreshReg$` / `$RefreshSig$`).
    pub react_refresh: bool,
    /// Use classic JSX runtime (`React.createElement`) instead of automatic (`react/jsx-runtime`).
    pub classic_jsx: bool,
    /// Append inline base64 source map (`//# sourceMappingURL=...`).
    pub inline_sourcemap: bool,
    /// Compact/minified whitespace (used for `/node_modules/`).
    pub compact: bool,
}

impl TransformRequestOptions {
    pub const FLAG_REACT_REFRESH: u32 = 1 << 0;
    pub const FLAG_CLASSIC_JSX: u32 = 1 << 1;
    pub const FLAG_INLINE_SOURCEMAP: u32 = 1 << 2;
    pub const FLAG_COMPACT: u32 = 1 << 3;

    pub fn from_flags(flags: u32) -> Self {
        Self {
            react_refresh: (flags & Self::FLAG_REACT_REFRESH) != 0,
            classic_jsx: (flags & Self::FLAG_CLASSIC_JSX) != 0,
            inline_sourcemap: (flags & Self::FLAG_INLINE_SOURCEMAP) != 0,
            compact: (flags & Self::FLAG_COMPACT) != 0,
        }
    }
}

#[wasm_bindgen]
#[derive(Debug)]
pub struct TransformOutput {
    code: String,
    dependencies: Vec<String>,
    errors: Vec<String>,
}

#[wasm_bindgen]
impl TransformOutput {
    #[wasm_bindgen(getter)]
    pub fn code(&self) -> String {
        self.code.clone()
    }

    pub fn take_code(&mut self) -> String {
        std::mem::take(&mut self.code)
    }

    #[wasm_bindgen(getter)]
    pub fn dependencies(&self) -> Vec<String> {
        self.dependencies.clone()
    }

    pub fn take_dependencies(&mut self) -> Vec<String> {
        std::mem::take(&mut self.dependencies)
    }

    #[wasm_bindgen(getter)]
    pub fn errors(&self) -> Vec<String> {
        self.errors.clone()
    }

    pub fn take_errors(&mut self) -> Vec<String> {
        std::mem::take(&mut self.errors)
    }
}

fn source_type_for_path(filename: &str) -> SourceType {
    let bytes = filename.as_bytes();
    let n = bytes.len();
    if n >= 4 && bytes[n - 4..].eq_ignore_ascii_case(b".tsx") {
        SourceType::tsx()
    } else if (n >= 3 && bytes[n - 3..].eq_ignore_ascii_case(b".ts"))
        || (n >= 4
            && (bytes[n - 4..].eq_ignore_ascii_case(b".mts")
                || bytes[n - 4..].eq_ignore_ascii_case(b".cts")))
    {
        SourceType::ts()
    } else {
        // Babel's react preset accepts JSX inside `.js`/`.jsx`/`.mjs`/`.cjs` files as well.
        SourceType::jsx()
    }
}

/// Find byte offset right after any leading `"use ...";\n` directive prologue lines
/// so injected helper declarations never break directive prologues (`"use strict"`, `"use client"`).
fn after_directive_prologue(code: &str) -> usize {
    let mut offset = 0;
    while offset < code.len() {
        let rest = &code[offset..];
        let Some(nl) = rest.find('\n') else {
            break;
        };
        let line = rest[..nl].trim();
        let is_directive = (line.starts_with('"') && line.ends_with("\";"))
            || (line.starts_with('\'') && line.ends_with("';"));
        if !is_directive {
            break;
        }
        offset += nl + 1;
    }
    offset
}

pub fn transform_source_inner(
    filename: &str,
    code: &str,
    req_opts: &TransformRequestOptions,
) -> TransformOutput {
    let allocator = Allocator::default();
    let source_type = source_type_for_path(filename);
    let parse_opts = ParseOptions {
        allow_return_outside_function: true,
        ..ParseOptions::default()
    };
    let ret = Parser::new(&allocator, code, source_type)
        .with_options(parse_opts)
        .parse();

    let mut errors: Vec<String> = ret.diagnostics.iter().map(|e| e.to_string()).collect();
    if !errors.is_empty() {
        return TransformOutput {
            code: String::new(),
            dependencies: vec![],
            errors,
        };
    }

    let mut program = ret.program;
    // Strip hashbang (`#!/usr/bin/env node`) so `new Function(..., code)` never throws SyntaxError.
    program.hashbang = None;

    let scoping = SemanticBuilder::new().build(&program).semantic.into_scoping();

    let mut env = EnvOptions::default();
    env.module = Module::CommonJS;
    // Always lower `using` / `await using` so older browsers (Safari < 26, Firefox < 141)
    // and tests expecting `_usingCtx` lowering always work.
    env.es2026.explicit_resource_management = true;

    let jsx_runtime = if req_opts.classic_jsx {
        JsxRuntime::Classic
    } else {
        JsxRuntime::Automatic
    };

    let options = TransformOptions {
        env,
        typescript: TypeScriptOptions {
            only_remove_type_imports: false,
            remove_class_fields_without_initializer: true,
            ..TypeScriptOptions::default()
        },
        jsx: JsxOptions {
            runtime: jsx_runtime,
            development: false,
            refresh: if req_opts.react_refresh {
                Some(ReactRefreshOptions::default())
            } else {
                None
            },
            ..JsxOptions::default()
        },
        helper_loader: HelperLoaderOptions {
            mode: HelperLoaderMode::External,
            ..HelperLoaderOptions::default()
        },
        ..TransformOptions::default()
    };

    let tr = Transformer::new(&allocator, Path::new(filename), &options)
        .build_with_scoping(scoping, &mut program);
    for d in tr.diagnostics {
        errors.push(d.to_string());
    }
    if !errors.is_empty() {
        return TransformOutput {
            code: String::new(),
            dependencies: vec![],
            errors,
        };
    }

    // Collect runtime helpers actually emitted by `oxc_transformer` so we can inline them.
    #[allow(deprecated)]
    let inline_helpers_code = if tr.helpers_used.is_empty() {
        String::new()
    } else {
        let used_helpers: BTreeSet<String> = tr
            .helpers_used
            .keys()
            .map(|h| h.name().to_string())
            .collect();
        match helpers::emit_inline_helpers(&used_helpers) {
            Ok(helper_src) => helper_src,
            Err(err) => {
                errors.push(err);
                return TransformOutput {
                    code: String::new(),
                    dependencies: vec![],
                    errors,
                };
            }
        }
    };

    // Reuse `tr.scoping` directly (single SemanticBuilder pass total!).
    let cjs_res = cjs::lower_esm_and_collect_deps(&allocator, &mut program, &tr.scoping);
    if !cjs_res.errors.is_empty() {
        errors.extend(cjs_res.errors);
        return TransformOutput {
            code: String::new(),
            dependencies: vec![],
            errors,
        };
    }

    let cg_opts = CodegenOptions {
        minify: req_opts.compact,
        ascii_only: false,
        source_map_path: if req_opts.inline_sourcemap {
            Some(Path::new(filename).to_path_buf())
        } else {
            None
        },
        ..CodegenOptions::default()
    };
    let cg = Codegen::new()
        .with_options(cg_opts)
        .with_source_text(code)
        .build(&program);
    let mut out_code = cg.code;
    let mut helper_insert_line: u32 = 0;
    let mut helper_extra_lines: u32 = 0;

    if !inline_helpers_code.is_empty() {
        let insert_at = after_directive_prologue(&out_code);
        helper_insert_line = out_code[..insert_at].bytes().filter(|&b| b == b'\n').count() as u32;
        helper_extra_lines = inline_helpers_code.bytes().filter(|&b| b == b'\n').count() as u32;
        let mut combined = String::with_capacity(out_code.len() + inline_helpers_code.len());
        combined.push_str(&out_code[..insert_at]);
        combined.push_str(&inline_helpers_code);
        combined.push_str(&out_code[insert_at..]);
        out_code = combined;
    }

    if cjs_res.needs_interop_default {
        if !out_code.is_empty() && !out_code.ends_with('\n') {
            out_code.push('\n');
        }
        out_code.push_str(
            "function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }\n",
        );
    }
    if cjs_res.needs_interop_wildcard {
        if !out_code.is_empty() && !out_code.ends_with('\n') {
            out_code.push('\n');
        }
        out_code.push_str(
            "function _interopRequireWildcard(e, t) { if (\"function\" == typeof WeakMap) var r = new WeakMap(), n = new WeakMap(); return (_interopRequireWildcard = function (e, t) { if (!t && e && e.__esModule) return e; var o, i, f = { __proto__: null, default: e }; if (null === e || \"object\" != typeof e && \"function\" != typeof e) return f; if (o = t ? n : r) { if (o.has(e)) return o.get(e); o.set(e, f); } for (var _t in e) \"default\" !== _t && {}.hasOwnProperty.call(e, _t) && ((i = (o = Object.defineProperty) && Object.getOwnPropertyDescriptor(e, _t)) && (i.get || i.set) ? o(f, _t, i) : f[_t] = e[_t]); return f; })(e, t); }\n",
        );
    }

    if out_code.trim().is_empty() {
        out_code = "module.exports = {};".to_string();
    } else if req_opts.inline_sourcemap {
        if let Some(map) = cg.map {
            let map = if helper_extra_lines > 0 {
                let mut parts = map.into_parts();
                for tok in &mut parts.tokens {
                    if tok.get_dst_line() >= helper_insert_line {
                        *tok = oxc_sourcemap::Token::new(
                            tok.get_dst_line() + helper_extra_lines,
                            tok.get_dst_col(),
                            tok.get_src_line(),
                            tok.get_src_col(),
                            tok.get_source_id(),
                            tok.get_name_id(),
                        );
                    }
                }
                parts.token_chunks = None;
                oxc_sourcemap::SourceMap::from_parts(parts)
            } else {
                map
            };
            let data_url = map.to_data_url();
            out_code.reserve(24 + data_url.len());
            out_code.push_str("\n//# sourceMappingURL=");
            out_code.push_str(&data_url);
        }
    }

    TransformOutput {
        code: out_code,
        dependencies: cjs_res.dependencies,
        errors,
    }
}

#[wasm_bindgen]
pub fn transform_source(filename: &str, code: &str, flags: u32) -> TransformOutput {
    let opts = TransformRequestOptions::from_flags(flags);
    transform_source_inner(filename, code, &opts)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plain(path: &str, code: &str) -> TransformOutput {
        transform_source_inner(path, code, &TransformRequestOptions::default())
    }

    #[test]
    fn cjs_basic_import_export() {
        let out = plain(
            "/app/src/x.ts",
            "import a from './a';\nexport const b = a;\nexport default b;",
        );
        assert!(out.errors.is_empty(), "{:?}", out.errors);
        assert!(out.code.contains("\"use strict\";"));
        assert!(out.code.contains("Object.defineProperty(exports, \"__esModule\""));
        assert!(out.code.contains("require(\"./a\")"));
        assert!(out.dependencies.contains(&"./a".to_string()));
        assert!(!out.code.contains("import "));
        assert!(!out.code.contains("export "));
    }

    #[test]
    fn ts_uninitialized_fields_dropped_js_kept() {
        let ts = plain(
            "/app/src/x.ts",
            "class Base { value = 1; }\nexport class Model extends Base { value: number; label?: string; ready!: boolean; static count: number; #hidden: number; kept = 2; declare declared: string; }",
        );
        assert!(ts.errors.is_empty(), "{:?}", ts.errors);
        assert!(!ts.code.contains("label;"));
        assert!(!ts.code.contains("ready;"));
        assert!(!ts.code.contains("static count;"));
        assert!(ts.code.contains("#hidden;"));
        assert!(ts.code.contains("kept = 2;"));

        let js = plain("/app/src/x.js", "export class A { x; static y; }");
        assert!(js.errors.is_empty(), "{:?}", js.errors);
        assert!(js.code.contains("x;"));
        assert!(js.code.contains("static y;"));
    }

    #[test]
    fn import_meta_rewritten_new_target_preserved() {
        let out = plain(
            "/app/src/x.ts",
            "export const u = import.meta.url;\nexport const m = import.meta;\nexport function f() { return new.target; }",
        );
        assert!(out.errors.is_empty(), "{:?}", out.errors);
        assert!(out.code.contains("$ir_import_meta.url"));
        assert!(out.code.contains("new.target"));
        assert!(!out.code.contains("import.meta"));
    }

    #[test]
    fn dep_collector_scoped_and_static_only() {
        let out = plain(
            "/app/src/x.ts",
            r#"
import fixed from './fixed';
const a = require('./a');
const b = require(`./b`);
const c = require('./' + 'c');
export const d = () => import('./d');
export const e = require(name);
export const f = (n: string) => import('./pages/' + n);
export const g = require();
export const h = require(42);
export function shadowed(require: (id: string) => unknown) { return require('./shadowed'); }
export { fixed, a, b, c };
"#,
        );
        assert!(out.errors.is_empty(), "{:?}", out.errors);
        assert_eq!(out.dependencies, vec!["./a", "./b", "./c", "./d", "./fixed"]);
    }

    #[test]
    fn using_and_await_using_lowered_with_inline_helper() {
        let sync_out = plain(
            "/app/src/r.js",
            "export function read(open) {\n  using handle = open();\n  return handle.read();\n}",
        );
        assert!(sync_out.errors.is_empty(), "{:?}", sync_out.errors);
        assert!(sync_out.code.contains("usingCtx"));
        assert!(sync_out.code.contains("babelHelpers"));
        assert!(!sync_out.code.contains("using handle"));

        let async_out = plain(
            "/app/src/ra.js",
            "export async function readAsync(open) {\n  await using handle = open();\n  return handle.read();\n}",
        );
        assert!(async_out.errors.is_empty(), "{:?}", async_out.errors);
        assert!(async_out.code.contains("usingCtx"));
        assert!(async_out.code.contains("babelHelpers"));
        assert!(!async_out.code.contains("await using handle"));
    }

    #[test]
    fn unicode_preserved_in_jsx() {
        let out = transform_source_inner(
            "/app/src/x.tsx",
            r#"export const a = <p title="žluťoučký">Příliš – „ok“ 😀</p>;"#,
            &TransformRequestOptions {
                inline_sourcemap: true,
                ..Default::default()
            },
        );
        assert!(out.errors.is_empty(), "{:?}", out.errors);
        assert!(out.code.contains("žluťoučký"));
        assert!(out.code.contains("Příliš – „ok“ 😀"));
        assert!(out
            .code
            .contains("sourceMappingURL=data:application/json;charset=utf-8;base64,"));
    }

    #[test]
    fn live_binding_updates_and_no_getter_on_local_export() {
        let out = plain(
            "/app/src/counter.ts",
            "export let count = 0;\nexport function inc() { count++; }\nexport function set(v: number) { count = v; }",
        );
        assert!(out.errors.is_empty(), "{:?}", out.errors);
        assert!(out.code.contains("exports.count = count;"));
        assert!(!out.code.contains("Object.defineProperty(exports, \"count\""));
        assert!(out.code.contains("exports.inc = inc;"));
        assert!(out.code.contains("_ir_u0"), "collision-resistant temp name: {}", out.code);
        assert!(out.code.contains("_ir_e1"), "collision-resistant temp name: {}", out.code);
    }

    #[test]
    fn react_refresh_and_classic_runtime() {
        let auto = transform_source_inner(
            "/app/src/App.tsx",
            "export function App() { return <div>hi</div>; }",
            &TransformRequestOptions {
                react_refresh: true,
                ..Default::default()
            },
        );
        assert!(auto.errors.is_empty(), "{:?}", auto.errors);
        assert!(auto.code.contains("react/jsx-runtime"));
        assert!(auto.code.contains("$RefreshReg$"));
        assert!(!auto.code.contains("jsx-dev-runtime"));

        let classic = transform_source_inner(
            "/app/src/App.jsx",
            "export const a = <p>x</p>;",
            &TransformRequestOptions {
                classic_jsx: true,
                ..Default::default()
            },
        );
        assert!(classic.errors.is_empty(), "{:?}", classic.errors);
        assert!(classic.code.contains("React.createElement"));
    }

    #[test]
    fn import_rewriting_calls_shorthand_and_shadowing() {
        let out = plain(
            "/app/src/a.ts",
            "import def, { fn as f } from './m';\nexport const res = [f(1), { def }, (function(f) { return f(2); })(x => x)];",
        );
        assert!(out.errors.is_empty(), "{:?}", out.errors);
        assert!(out.code.contains("(0, _ir_m0.fn)(1)"), "{}", out.code);
        assert!(out.code.contains("def: _ir_m0.default"), "{}", out.code);
        assert!(
            out.code.contains("return f(2)"),
            "shadowed param must not be rewritten: {}",
            out.code
        );
    }

    #[test]
    fn reexports_and_star_exports() {
        let out = plain(
            "/app/src/index.ts",
            "export { a, b as c, default as D } from './sub';\nexport * from './all';\nexport * as ns from './ns';",
        );
        assert!(out.errors.is_empty(), "{:?}", out.errors);
        assert_eq!(out.dependencies, vec!["./all", "./ns", "./sub"]);
        assert!(out.code.contains("Object.defineProperty(exports, \"c\""), "{}", out.code);
        assert!(out.code.contains("Object.defineProperty(exports, \"D\""), "{}", out.code);
        assert!(out.code.contains("Object.defineProperty(exports, \"ns\""), "{}", out.code);
        assert!(out.code.contains("if (_ir_m1 != null)"), "star export must guard null: {}", out.code);
    }

    // --- Regression tests for ALL confirmed production bugs ---

    #[test]
    fn bug1_anonymous_default_export_fn_and_class_preserves_imports_jsx_and_live_bindings() {
        let fn_out = transform_source_inner(
            "/app/src/Anon.tsx",
            "import { greet } from './greet';\nexport let count = 0;\nexport default function() {\n  count++;\n  const x = require('./dyn');\n  return <div>{greet(x)} {import.meta.url}</div>;\n}",
            &TransformRequestOptions {
                inline_sourcemap: true,
                ..Default::default()
            },
        );
        assert!(fn_out.errors.is_empty(), "{:?}", fn_out.errors);
        assert!(fn_out.code.contains("(0, _ir_m0.greet)"), "imported fn inside anon export default fn must be rewritten: {}", fn_out.code);
        assert!(fn_out.code.contains("(0, _ir_m1.jsxs)"), "_jsx inside anon export default fn must be rewritten: {}", fn_out.code);
        assert!(fn_out.code.contains("exports.count = count;"), "live binding inside anon export default fn: {}", fn_out.code);
        assert!(fn_out.code.contains("$ir_import_meta.url"), "import.meta inside anon export default fn: {}", fn_out.code);
        assert_eq!(fn_out.dependencies, vec!["./dyn", "./greet", "react/jsx-runtime"]);

        let cls_out = plain(
            "/app/src/AnonClass.tsx",
            "import { helper } from './helper';\nexport let hits = 0;\nexport default class {\n  render() { hits += 1; return <span>{helper()}</span>; }\n}",
        );
        assert!(cls_out.errors.is_empty(), "{:?}", cls_out.errors);
        assert!(cls_out.code.contains("(0, _ir_m0.helper)()"), "{}", cls_out.code);
        assert!(cls_out.code.contains("(0, _ir_m1.jsx)"), "{}", cls_out.code);
        assert!(cls_out.code.contains("exports.hits = hits;"), "{}", cls_out.code);
        assert_eq!(cls_out.dependencies, vec!["./helper", "react/jsx-runtime"]);
    }

    #[test]
    fn bug2_dynamic_import_literal_vs_outer_scope_expr() {
        let lit = plain("/app/src/d.js", "export const a = () => import('./lit');");
        assert!(lit.errors.is_empty(), "{:?}", lit.errors);
        assert_eq!(lit.dependencies, vec!["./lit"]);
        assert!(
            lit.code.contains("Promise.resolve().then(function()"),
            "static literal keeps Promise.resolve().then(function() ...): {}",
            lit.code
        );
        assert!(lit.code.contains("require(\"./lit\")"), "{}", lit.code);

        let expr = plain(
            "/app/src/dyn.js",
            r#"
export class Base { getPath() { return './a'; } }
export class Child extends Base {
  loadThis() { return import(this.path); }
  loadArgs() { return import(arguments[0]); }
  async loadAwait(getPath) { return import(await getPath()); }
  loadSuper() { return import(super.getPath()); }
}
export function loadOrder() {
  let p = './a';
  const r = import(p);
  p = './b';
  return r;
}
"#,
        );
        assert!(expr.errors.is_empty(), "{:?}", expr.errors);
        assert!(expr.dependencies.is_empty(), "{:?}", expr.dependencies);
        assert!(expr.code.contains("Promise.resolve(this.path).then(function(_s)"), "{}", expr.code);
        assert!(expr.code.contains("Promise.resolve(arguments[0]).then(function(_s)"), "{}", expr.code);
        assert!(expr.code.contains("Promise.resolve(await getPath()).then(function(_s)"), "{}", expr.code);
        assert!(expr.code.contains("Promise.resolve(super.getPath()).then(function(_s)"), "{}", expr.code);
        assert!(expr.code.contains("Promise.resolve(p).then(function(_s)"), "{}", expr.code);
        assert!(expr.code.contains("require(`${_s}`)"), "{}", expr.code);
    }

    #[test]
    fn bug3_use_strict_prepended_even_with_use_client_directive() {
        let out = plain(
            "/app/src/client.tsx",
            "\"use client\";\nexport const x = 1;",
        );
        assert!(out.errors.is_empty(), "{:?}", out.errors);
        assert!(out.code.starts_with("\"use strict\";\n\"use client\";"), "{}", out.code);

        // Already has "use strict" — must not duplicate it!
        let already = plain(
            "/app/src/strict.js",
            "\"use strict\";\n\"use client\";\nexport const x = 1;",
        );
        assert!(already.errors.is_empty(), "{:?}", already.errors);
        assert_eq!(already.code.matches("\"use strict\";").count(), 1, "{}", already.code);
    }

    #[test]
    fn bug4_export_named_before_import_reexports_live_getter() {
        let out = plain(
            "/app/src/re.js",
            "export { x, ns };\nimport { x } from './a';\nimport * as ns from './b';",
        );
        assert!(out.errors.is_empty(), "{:?}", out.errors);
        assert_eq!(out.dependencies, vec!["./a", "./b"]);
        assert!(
            out.code.contains("Object.defineProperty(exports, \"x\""),
            "export {{ x }} before import must emit getter: {}",
            out.code
        );
        assert!(
            out.code.contains("return _ir_m0.x;"),
            "getter must reference _ir_m0.x: {}",
            out.code
        );
        assert!(
            out.code.contains("Object.defineProperty(exports, \"ns\""),
            "export {{ ns }} before import * as ns must emit getter: {}",
            out.code
        );
        assert!(!out.code.contains("exports.x = x;"), "{}", out.code);
    }

    #[test]
    fn bug5_init_void_exports_no_prefix_collision() {
        let out = plain(
            "/app/src/prefix.js",
            "export function fooBar() { return 1; }\nexport let foo = 2;",
        );
        assert!(out.errors.is_empty(), "{:?}", out.errors);
        assert!(
            out.code.contains("exports.foo = void 0;"),
            "foo must not be suppressed by hoisted fooBar: {}",
            out.code
        );
        assert!(out.code.contains("exports.fooBar = fooBar;"), "{}", out.code);
        assert!(!out.code.contains("exports.fooBar = void 0;"), "{}", out.code);
    }

    #[test]
    fn bug6_live_bindings_for_of_for_in_for_await_and_var_redecl() {
        let out = plain(
            "/app/src/loops.js",
            r#"
export let a = 0;
export let b = "";
export let c = 0;
export var v = 1;
var v = 2;
export function run(items, obj) {
  for (a of items) console.log(a);
  for (b in obj) { console.log(b); }
  for ({ c } of items) console.log(c);
}
export async function runAsync(aitems) {
  for await (a of aitems) console.log(a);
}
if (true) {
  var v = 3;
}
"#,
        );
        assert!(out.errors.is_empty(), "{:?}", out.errors);
        assert!(out.code.contains("exports.a = a;"), "{}", out.code);
        assert!(out.code.contains("exports.b = b;"), "{}", out.code);
        assert!(out.code.contains("exports.c = c;"), "{}", out.code);
        // `export var v = 1;`, `var v = 2;`, and `if (true) { var v = 3; }` -> 3 assignments to exports.v
        assert!(
            out.code.matches("exports.v = v;").count() >= 3,
            "expected exports.v = v after initial export and both var redeclarations: {}",
            out.code
        );
    }

    #[test]
    fn bug7_parenthesized_calls_optional_calls_and_tagged_templates() {
        let out = plain(
            "/app/src/parens.js",
            "import { getThis, tag } from './m';\nexport const a = (getThis)();\nexport const b = ((getThis))?.();\nexport const c = (tag)`hi`;",
        );
        assert!(out.errors.is_empty(), "{:?}", out.errors);
        assert!(out.code.contains("(0, _ir_m0.getThis)()"), "{}", out.code);
        assert!(out.code.contains("(0, _ir_m0.getThis)?.()"), "{}", out.code);
        assert!(out.code.contains("(0, _ir_m0.tag)`hi`"), "{}", out.code);
    }

    #[test]
    fn bug8_hashbang_stripped() {
        let out = plain(
            "/app/src/cli.js",
            "#!/usr/bin/env node\nexport const ok = 42;",
        );
        assert!(out.errors.is_empty(), "{:?}", out.errors);
        assert!(!out.code.contains("#!"), "hashbang must be stripped: {}", out.code);
        assert!(out.code.contains("exports.ok = ok;"), "{}", out.code);
    }

    #[test]
    fn bug9_decorators_never_emit_raw_at_syntax() {
        let legacy_cls = plain("/app/src/dec.ts", "function dec(x: any) { return x; }\n@dec class A {}");
        assert!(!legacy_cls.errors.is_empty(), "expected clean error for @dec class");
        assert!(!legacy_cls.code.contains('@'));

        let stage3_acc = plain("/app/src/acc.ts", "class A { accessor x = 1; }");
        assert!(!stage3_acc.errors.is_empty(), "expected clean error for stage-3 accessor");
        assert!(!stage3_acc.code.contains("accessor "));

        let method_dec = plain("/app/src/mdec.js", "class B { @dec foo() {} }");
        assert!(!method_dec.errors.is_empty(), "expected clean error for method decorator");
        assert!(!method_dec.code.contains('@'));
    }

    #[test]
    fn bug10_star_export_guards_null() {
        let out = plain("/app/src/star.js", "export * from './null';");
        assert!(out.errors.is_empty(), "{:?}", out.errors);
        assert!(out.code.contains("if (_ir_m0 != null)"), "{}", out.code);
    }

    #[test]
    fn bug11_top_level_return_allowed_in_cjs() {
        let out = plain(
            "/app/src/cjs.js",
            "if (typeof window === 'undefined') return;\nmodule.exports = 42;",
        );
        assert!(out.errors.is_empty(), "{:?}", out.errors);
        assert!(out.code.contains("return;"), "{}", out.code);
    }

    #[test]
    fn bug12_export_default_named_function_also_hoists_named_reexport() {
        let out = plain(
            "/app/src/hoist.js",
            "export default function Foo() { return 1; }\nexport { Foo };",
        );
        assert!(out.errors.is_empty(), "{:?}", out.errors);
        assert!(out.code.contains("exports.default = Foo;"), "{}", out.code);
        assert!(out.code.contains("exports.Foo = Foo;"), "{}", out.code);
        assert!(!out.code.contains("exports.Foo = void 0;"), "Foo should be hoisted, not void 0: {}", out.code);
        // Both assignments must appear before `function Foo`
        let fn_pos = out.code.find("function Foo").unwrap();
        assert!(out.code.find("exports.default = Foo;").unwrap() < fn_pos, "{}", out.code);
        assert!(out.code.find("exports.Foo = Foo;").unwrap() < fn_pos, "{}", out.code);
    }

    #[test]
    fn bug12_unknown_helper_returns_clean_error() {
        let mut set = BTreeSet::new();
        set.insert("definitelyNotARealHelper".to_string());
        let res = helpers::emit_inline_helpers(&set);
        assert!(res.is_err(), "expected clean error for missing helper");
    }
}
