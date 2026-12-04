//! Single-threaded `wasm32-unknown-unknown` Oxc transpiler for `@lofcz/transpiler`.
//!
//! Runs in classic Web Workers (no COOP/COEP / `SharedArrayBuffer`) and in Node/CLI
//! with byte-identical output.

mod cjs;
mod helpers;

use std::collections::BTreeSet;
use std::path::Path;

use base64::Engine;
use oxc_allocator::Allocator;
use oxc_codegen::{Codegen, CodegenOptions};
use oxc_parser::Parser;
use oxc_semantic::SemanticBuilder;
use oxc_span::SourceType;
use oxc_transformer::{
    EnvOptions, HelperLoaderMode, HelperLoaderOptions, JsxOptions, JsxRuntime, Module,
    ReactRefreshOptions, TransformOptions, Transformer, TypeScriptOptions,
};
use oxc_transformer_plugins::{ReplaceGlobalDefines, ReplaceGlobalDefinesConfig};
use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;

/// Resolved target versions for `> 2.5%, not ie 11, not dead, not op_mini all`.
/// Using `EnvOptions::from_target` avoids embedding `oxc-browserslist`'s ~480 KB
/// caniuse database inside the WASM binary (~170 KB smaller brotli wire size).
const TARGETS_SPEC: &str = "chrome154,ios26.6";

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TransformRequestOptions {
    /// Enable React Fast Refresh (`$RefreshReg$` / `$RefreshSig$`).
    #[serde(default)]
    pub react_refresh: bool,
    /// JSX runtime: `"automatic"` (default) or `"classic"`.
    #[serde(default)]
    pub jsx_runtime: Option<String>,
    /// Append inline base64 source map (`//# sourceMappingURL=...`).
    #[serde(default)]
    pub inline_sourcemap: bool,
    /// Compact/minified whitespace (used for `/node_modules/`).
    #[serde(default)]
    pub compact: bool,
}

#[derive(Serialize, Debug)]
pub struct TransformOutput {
    pub code: String,
    pub dependencies: Vec<String>,
    pub errors: Vec<String>,
}

fn source_type_for_path(filename: &str) -> SourceType {
    let lower = filename.to_ascii_lowercase();
    if lower.ends_with(".tsx") {
        SourceType::tsx()
    } else if lower.ends_with(".ts") || lower.ends_with(".mts") || lower.ends_with(".cts") {
        SourceType::ts()
    } else if lower.ends_with(".jsx") {
        SourceType::jsx()
    } else {
        // Babel's react preset accepts JSX inside `.js`/`.mjs`/`.cjs` files as well.
        SourceType::jsx()
    }
}

pub fn transform_source_inner(
    filename: &str,
    code: &str,
    req_opts: &TransformRequestOptions,
) -> TransformOutput {
    let allocator = Allocator::default();
    let source_type = source_type_for_path(filename);
    let ret = Parser::new(&allocator, code, source_type).parse();

    let mut errors: Vec<String> = ret.diagnostics.iter().map(|e| e.to_string()).collect();
    if !errors.is_empty() {
        return TransformOutput {
            code: String::new(),
            dependencies: vec![],
            errors,
        };
    }

    let mut program = ret.program;
    let scoping = SemanticBuilder::new().build(&program).semantic.into_scoping();

    let mut env = EnvOptions::from_target(TARGETS_SPEC)
        .unwrap_or_else(|_| EnvOptions::default());
    env.module = Module::CommonJS;
    // Always lower `using` / `await using` so older browsers (Safari < 26, Firefox < 141)
    // and tests expecting `_usingCtx` lowering always work.
    env.es2026.explicit_resource_management = true;

    let jsx_runtime = match req_opts.jsx_runtime.as_deref() {
        Some("classic") => JsxRuntime::Classic,
        _ => JsxRuntime::Automatic,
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
    let used_helpers: BTreeSet<String> = tr
        .helpers_used
        .keys()
        .map(|h| h.name().to_string())
        .collect();
    let inline_helpers_code = helpers::emit_inline_helpers(&used_helpers);

    // Rewrite `import.meta` -> `$ir_import_meta` (`new.target` is untouched).
    if let Ok(cfg) = ReplaceGlobalDefinesConfig::new(&[("import.meta", "$ir_import_meta")]) {
        let scoping_def = SemanticBuilder::new().build(&program).semantic.into_scoping();
        let _ = ReplaceGlobalDefines::new(&allocator, cfg).build(scoping_def, &mut program);
    }

    // Build fresh scoping over the post-transform AST for exact ESM->CJS + dep collection.
    let scoping_cjs = SemanticBuilder::new().build(&program).semantic.into_scoping();
    let dependencies = cjs::lower_esm_and_collect_deps(
        &allocator,
        &mut program,
        &scoping_cjs,
        &inline_helpers_code,
    );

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
    if out_code.trim().is_empty() {
        out_code = "module.exports = {};".to_string();
    } else if req_opts.inline_sourcemap {
        if let Some(map) = cg.map {
            let map_json = map.to_json_string();
            let b64 = base64::engine::general_purpose::STANDARD.encode(map_json.as_bytes());
            out_code.push_str("\n//# sourceMappingURL=data:application/json;charset=utf-8;base64,");
            out_code.push_str(&b64);
        }
    }

    TransformOutput {
        code: out_code,
        dependencies,
        errors,
    }
}

#[wasm_bindgen]
pub fn transform_source(filename: &str, code: &str, options_json: &str) -> String {
    let opts: TransformRequestOptions = if options_json.is_empty() {
        TransformRequestOptions::default()
    } else {
        serde_json::from_str(options_json).unwrap_or_default()
    };
    let out = transform_source_inner(filename, code, &opts);
    serde_json::to_string(&out).unwrap()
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
    fn using_lowered_with_inline_helper() {
        let out = plain(
            "/app/src/r.js",
            "export function read(open) {\n  using handle = open();\n  return handle.read();\n}",
        );
        assert!(out.errors.is_empty(), "{:?}", out.errors);
        assert!(out.code.contains("usingCtx"));
        assert!(out.code.contains("babelHelpers"));
        assert!(!out.code.contains("using handle"));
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
        assert!(out.code.contains("sourceMappingURL=data:application/json;charset=utf-8;base64,"));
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
                jsx_runtime: Some("classic".to_string()),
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
        assert!(out.code.contains("return f(2)"), "shadowed param must not be rewritten: {}", out.code);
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
    }
}
