//! Spec-compliant ESM -> CommonJS AST lowering + scoped dependency collection.
//!
//! Runs after `oxc_transformer` and `ReplaceGlobalDefines` over a freshly-built
//! `Scoping`, so all `SymbolId` / `ReferenceId` links reflect the exact post-transform
//! AST (including `react/jsx-runtime` imports injected by the JSX transform).
//!
//! Key contracts preserved for `sandpack-bundler` + React Fast Refresh:
//! - Local exports (`export const/let/var/function/class`, `export default`, local
//!   `export { a }`) emit plain value properties on `exports` (NOT getters), because
//!   `react-refresh/wrap.ts`'s `isReactRefreshBoundary` treats getter descriptors as
//!   unsafe to invoke and rejects HMR boundaries.
//! - Hoisted `export function` / `export default function Foo()` assignments are placed
//!   at the top of the module for circular-import compatibility.
//! - Reassignments / updates (`=`, `+=`, `++`, `--`, destructuring) to exported local
//!   bindings mirror the new value onto `exports.<name>` for live bindings.
//! - Imported bindings (`import def`, `import { a as b }`) rewrite all scoped references
//!   to `_mod.prop` (with `(0, _mod.prop)(...)` on direct calls / tagged templates and
//!   `{ a: _mod.a }` on shorthand properties) for live bindings and circular imports.
//! - Re-exports from other modules (`export { a } from './m'`, `export * from './m'`,
//!   and `export { imported }`) emit enumerable live getters on `exports`.
//! - Dynamic `import(expr)` lowers to `Promise.resolve().then(() => _interopRequireWildcard(require(expr)))`.
//! - Dependency collection records every statically-evaluable string specifier from
//!   ESM imports/re-exports, dynamic `import()`, and unbound `require()` calls (skipping
//!   shadowed `require` and non-literal/computed specifiers).

use std::collections::{BTreeSet, HashMap};

use oxc_allocator::{Allocator, Vec as ArenaVec};
use oxc_ast::ast::*;
use oxc_ast_visit::{walk_mut, VisitMut};
use oxc_parser::Parser;
use oxc_semantic::Scoping;
use oxc_span::{SourceType, Span};
use oxc_syntax::symbol::SymbolId;

#[derive(Clone)]
struct ImportRef {
    var_name: String,
    prop_name: String,
}

pub fn lower_esm_and_collect_deps<'a>(
    allocator: &'a Allocator,
    program: &mut Program<'a>,
    scoping: &Scoping,
    extra_preamble_code: &str,
) -> Vec<String> {
    let mut deps: BTreeSet<String> = BTreeSet::new();
    let mut has_esm = false;
    let mut needs_interop_default = false;
    let mut needs_interop_wildcard = false;

    // SymbolId -> `_modN.prop` for imported bindings (default + named)
    let mut import_refs: HashMap<SymbolId, ImportRef> = HashMap::new();
    // SymbolId -> local name for namespace imports (`import * as ns`)
    let mut namespace_imports: HashMap<SymbolId, String> = HashMap::new();
    // SymbolId -> list of exported property names for local bindings
    let mut local_exports: HashMap<SymbolId, Vec<String>> = HashMap::new();

    let mut require_lines: Vec<String> = Vec::new();
    let mut hoisted_export_lines: Vec<String> = Vec::new();
    let mut init_void_exports: BTreeSet<String> = BTreeSet::new();
    let mut getter_export_lines: Vec<String> = Vec::new();
    let mut star_export_lines: Vec<String> = Vec::new();
    let mut trailing_export_lines: Vec<String> = Vec::new();

    let mut mod_counter = 0usize;
    let mut next_mod_var = |_spec: &str| -> String {
        let name = format!("_ir_m{mod_counter}");
        mod_counter += 1;
        name
    };

    // Pass 1: inspect top-level module declarations and separate statements.
    let mut old_body = std::mem::replace(&mut program.body, ArenaVec::new_in(&allocator));
    // Each kept item is (statement, post_export_lines_to_emit_right_after_statement)
    let mut body_items: Vec<(Statement<'a>, Vec<String>)> = Vec::with_capacity(old_body.len());

    // First pre-scan local top-level declarations so `export { x }` knows SymbolIds
    let mut top_level_symbols: HashMap<String, (SymbolId, bool)> = HashMap::new();
    for stmt in &old_body {
        match stmt {
            Statement::FunctionDeclaration(f) => {
                if let Some(id) = &f.id {
                    if let Some(sym) = id.symbol_id.get() {
                        top_level_symbols.insert(id.name.to_string(), (sym, true));
                    }
                }
            }
            Statement::ClassDeclaration(c) => {
                if let Some(id) = &c.id {
                    if let Some(sym) = id.symbol_id.get() {
                        top_level_symbols.insert(id.name.to_string(), (sym, false));
                    }
                }
            }
            Statement::VariableDeclaration(v) => {
                let mut names = Vec::new();
                for d in &v.declarations {
                    collect_binding_symbols(&d.id, &mut names);
                }
                for (name, sym) in names {
                    top_level_symbols.insert(name, (sym, false));
                }
            }
            Statement::ExportDeclaration(ed) => match &ed.declaration {
                Declaration::FunctionDeclaration(f) => {
                    if let Some(id) = &f.id {
                        if let Some(sym) = id.symbol_id.get() {
                            top_level_symbols.insert(id.name.to_string(), (sym, true));
                        }
                    }
                }
                Declaration::ClassDeclaration(c) => {
                    if let Some(id) = &c.id {
                        if let Some(sym) = id.symbol_id.get() {
                            top_level_symbols.insert(id.name.to_string(), (sym, false));
                        }
                    }
                }
                Declaration::VariableDeclaration(v) => {
                    let mut names = Vec::new();
                    for d in &v.declarations {
                        collect_binding_symbols(&d.id, &mut names);
                    }
                    for (name, sym) in names {
                        top_level_symbols.insert(name, (sym, false));
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }

    for stmt in old_body.drain(..) {
        match stmt {
            Statement::ImportDeclaration(decl) => {
                has_esm = true;
                let spec = js_str_to_string(decl.source.value);
                deps.insert(spec.clone());
                let spec_json = serde_json::to_string(&spec).unwrap();

                let specifiers = match &decl.specifiers {
                    Some(s) if !s.is_empty() => s,
                    _ => {
                        require_lines.push(format!("require({spec_json});"));
                        continue;
                    }
                };

                let mut has_default = false;
                let mut has_named = false;
                let mut has_namespace = false;
                let mut ns_local: Option<(String, SymbolId)> = None;

                for s in specifiers {
                    match s {
                        ImportDeclarationSpecifier::ImportDefaultSpecifier(_) => has_default = true,
                        ImportDeclarationSpecifier::ImportSpecifier(_) => has_named = true,
                        ImportDeclarationSpecifier::ImportNamespaceSpecifier(n) => {
                            has_namespace = true;
                            if let Some(sym) = n.local.symbol_id.get() {
                                ns_local = Some((n.local.name.to_string(), sym));
                            }
                        }
                    }
                }

                let var_name = if has_namespace && !has_default && !has_named {
                    let (local, sym) = ns_local.clone().unwrap();
                    namespace_imports.insert(sym, local.clone());
                    needs_interop_wildcard = true;
                    require_lines.push(format!("var {local} = _interopRequireWildcard(require({spec_json}));"));
                    continue;
                } else {
                    next_mod_var(&spec)
                };

                if has_namespace || (has_default && has_named) {
                    needs_interop_wildcard = true;
                    require_lines.push(format!("var {var_name} = _interopRequireWildcard(require({spec_json}));"));
                } else if has_default {
                    needs_interop_default = true;
                    require_lines.push(format!("var {var_name} = _interopRequireDefault(require({spec_json}));"));
                } else {
                    // Named-only imports: plain `require(...)` (or wildcard if `default` is among named)
                    let imports_default_as_named = specifiers.iter().any(|s| {
                        matches!(s, ImportDeclarationSpecifier::ImportSpecifier(n) if module_export_name_str(&n.imported) == "default")
                    });
                    if imports_default_as_named {
                        needs_interop_wildcard = true;
                        require_lines.push(format!("var {var_name} = _interopRequireWildcard(require({spec_json}));"));
                    } else {
                        require_lines.push(format!("var {var_name} = require({spec_json});"));
                    }
                }

                for s in specifiers {
                    match s {
                        ImportDeclarationSpecifier::ImportDefaultSpecifier(d) => {
                            if let Some(sym) = d.local.symbol_id.get() {
                                import_refs.insert(
                                    sym,
                                    ImportRef {
                                        var_name: var_name.clone(),
                                        prop_name: "default".to_string(),
                                    },
                                );
                            }
                        }
                        ImportDeclarationSpecifier::ImportSpecifier(n) => {
                            if let Some(sym) = n.local.symbol_id.get() {
                                import_refs.insert(
                                    sym,
                                    ImportRef {
                                        var_name: var_name.clone(),
                                        prop_name: module_export_name_str(&n.imported),
                                    },
                                );
                            }
                        }
                        ImportDeclarationSpecifier::ImportNamespaceSpecifier(n) => {
                            let local = n.local.name.to_string();
                            if let Some(sym) = n.local.symbol_id.get() {
                                namespace_imports.insert(sym, local.clone());
                            }
                            require_lines.push(format!("var {local} = {var_name};"));
                        }
                    }
                }
            }
            Statement::ExportDeclaration(decl) => {
                has_esm = true;
                let inner = decl.unbox().declaration;
                let mut after = Vec::new();
                match &inner {
                    Declaration::FunctionDeclaration(f) => {
                        if let Some(id) = &f.id {
                            let name = id.name.to_string();
                            if let Some(sym) = id.symbol_id.get() {
                                local_exports.entry(sym).or_default().push(name.clone());
                            }
                            hoisted_export_lines.push(export_assign(&name, &name));
                        }
                    }
                    Declaration::ClassDeclaration(c) => {
                        if let Some(id) = &c.id {
                            let name = id.name.to_string();
                            if let Some(sym) = id.symbol_id.get() {
                                local_exports.entry(sym).or_default().push(name.clone());
                            }
                            init_void_exports.insert(name.clone());
                            after.push(export_assign(&name, &name));
                        }
                    }
                    Declaration::VariableDeclaration(v) => {
                        let mut names = Vec::new();
                        for d in &v.declarations {
                            collect_binding_symbols(&d.id, &mut names);
                        }
                        for (name, sym) in names {
                            local_exports.entry(sym).or_default().push(name.clone());
                            init_void_exports.insert(name.clone());
                            after.push(export_assign(&name, &name));
                        }
                    }
                    _ => {}
                }
                body_items.push((Statement::from(inner), after));
            }
            Statement::ExportNamedDeclaration(decl) => {
                has_esm = true;
                for s in &decl.specifiers {
                    let local_name = module_export_name_str(&s.local);
                    let exported_name = module_export_name_str(&s.exported);
                    // Check if local is an imported binding (re-export of import)
                    let sym_opt = match &s.local {
                        ModuleExportName::IdentifierReference(id) => {
                            id.reference_id.get().and_then(|rid| scoping.get_reference(rid).symbol_id())
                        }
                        _ => None,
                    }
                    .or_else(|| top_level_symbols.get(&local_name).map(|(sym, _)| *sym));

                    if let Some(sym) = sym_opt {
                        if let Some(imp) = import_refs.get(&sym) {
                            getter_export_lines.push(define_getter_line(
                                &exported_name,
                                &member_access(&imp.var_name, &imp.prop_name),
                            ));
                            continue;
                        }
                        if let Some(ns) = namespace_imports.get(&sym) {
                            getter_export_lines.push(define_getter_line(&exported_name, ns));
                            continue;
                        }
                        local_exports.entry(sym).or_default().push(exported_name.clone());
                        if top_level_symbols.get(&local_name).is_some_and(|(_, is_fn)| *is_fn) {
                            hoisted_export_lines.push(export_assign(&exported_name, &local_name));
                        } else {
                            init_void_exports.insert(exported_name.clone());
                            trailing_export_lines.push(export_assign(&exported_name, &local_name));
                        }
                    } else {
                        init_void_exports.insert(exported_name.clone());
                        trailing_export_lines.push(export_assign(&exported_name, &local_name));
                    }
                }
            }
            Statement::ExportFromDeclaration(decl) => {
                has_esm = true;
                let spec = js_str_to_string(decl.source.value);
                deps.insert(spec.clone());
                let spec_json = serde_json::to_string(&spec).unwrap();
                let var_name = next_mod_var(&spec);
                let needs_wc = decl
                    .specifiers
                    .iter()
                    .any(|s| module_export_name_str(&s.local) == "default");
                if needs_wc {
                    needs_interop_wildcard = true;
                    require_lines.push(format!("var {var_name} = _interopRequireWildcard(require({spec_json}));"));
                } else {
                    require_lines.push(format!("var {var_name} = require({spec_json});"));
                }
                for s in &decl.specifiers {
                    let local_name = module_export_name_str(&s.local);
                    let exported_name = module_export_name_str(&s.exported);
                    getter_export_lines.push(define_getter_line(
                        &exported_name,
                        &member_access(&var_name, &local_name),
                    ));
                }
            }
            Statement::ExportAllDeclaration(decl) => {
                has_esm = true;
                let spec = js_str_to_string(decl.source.value);
                deps.insert(spec.clone());
                let spec_json = serde_json::to_string(&spec).unwrap();
                let var_name = next_mod_var(&spec);
                if let Some(exported) = &decl.exported {
                    // `export * as ns from './m'`
                    let exported_name = module_export_name_str(exported);
                    needs_interop_wildcard = true;
                    require_lines.push(format!("var {var_name} = _interopRequireWildcard(require({spec_json}));"));
                    getter_export_lines.push(define_getter_line(&exported_name, &var_name));
                } else {
                    require_lines.push(format!("var {var_name} = require({spec_json});"));
                    star_export_lines.push(format!(
                        "Object.keys({var_name}).forEach(function (key) {{ if (key === \"default\" || key === \"__esModule\") return; if (Object.prototype.hasOwnProperty.call(exports, key)) return; Object.defineProperty(exports, key, {{ enumerable: true, get: function () {{ return {var_name}[key]; }} }}); }});"
                    ));
                }
            }
            Statement::ExportDefaultDeclaration(decl) => {
                has_esm = true;
                match decl.unbox().declaration {
                    ExportDefaultDeclarationKind::FunctionDeclaration(f) => {
                        if let Some(id) = &f.id {
                            let name = id.name.to_string();
                            if let Some(sym) = id.symbol_id.get() {
                                local_exports.entry(sym).or_default().push("default".to_string());
                            }
                            hoisted_export_lines.push(export_assign("default", &name));
                            body_items.push((Statement::FunctionDeclaration(f), vec![]));
                        } else {
                            // Anonymous `export default function() {}`
                            let expr_stmt = parse_stmt(allocator, "exports.default = 0;");
                            let mut tmp_prog = Parser::new(allocator, "", SourceType::cjs()).parse().program;
                            tmp_prog.body.push(Statement::FunctionDeclaration(f));
                            let fn_src = oxc_codegen::Codegen::new().build(&tmp_prog).code;
                            let fn_stmt = parse_stmt(allocator, &format!("exports.default = ({fn_src});"));
                            let _ = expr_stmt;
                            init_void_exports.insert("default".to_string());
                            body_items.push((fn_stmt, vec![]));
                        }
                    }
                    ExportDefaultDeclarationKind::ClassDeclaration(c) => {
                        if let Some(id) = &c.id {
                            let name = id.name.to_string();
                            if let Some(sym) = id.symbol_id.get() {
                                local_exports.entry(sym).or_default().push("default".to_string());
                            }
                            init_void_exports.insert("default".to_string());
                            body_items.push((
                                Statement::ClassDeclaration(c),
                                vec![export_assign("default", &name)],
                            ));
                        } else {
                            let mut tmp_prog = Parser::new(allocator, "", SourceType::cjs()).parse().program;
                            tmp_prog.body.push(Statement::ClassDeclaration(c));
                            let cls_src = oxc_codegen::Codegen::new().build(&tmp_prog).code;
                            let cls_stmt = parse_stmt(allocator, &format!("exports.default = ({cls_src});"));
                            init_void_exports.insert("default".to_string());
                            body_items.push((cls_stmt, vec![]));
                        }
                    }
                    other => {
                        if let Ok(expr) = other.try_into() {
                            let mut stmt = parse_stmt(allocator, "exports.default = 0;");
                            if let Statement::ExpressionStatement(es) = &mut stmt {
                                if let Expression::AssignmentExpression(ae) = &mut es.expression {
                                    ae.right = expr;
                                }
                            }
                            init_void_exports.insert("default".to_string());
                            body_items.push((stmt, vec![]));
                        }
                    }
                }
            }
            other => body_items.push((other, vec![])),
        }
    }

    // Pass 2: walk every kept statement to:
    //  - collect unbound `require(<static>)` & dynamic `import(<static>)`
    //  - lower dynamic `import(expr)` to `Promise.resolve().then(() => _interopRequireWildcard(require(expr)))`
    //  - rewrite imported identifier references (`SymbolId`) to `_mod.prop`
    //  - mirror assignments/updates to exported local bindings onto `exports.<name>`
    let mut rewriter = BodyRewriter {
        allocator,
        scoping,
        import_refs: &import_refs,
        local_exports: &local_exports,
        deps: &mut deps,
        needs_interop_wildcard: &mut needs_interop_wildcard,
        tmp_counter: 0,
    };
    for (stmt, _) in &mut body_items {
        rewriter.visit_statement(stmt);
    }

    // Assemble final program body
    let mut prefix = String::new();
    if has_esm {
        prefix.push_str("\"use strict\";\n");
        prefix.push_str("Object.defineProperty(exports, \"__esModule\", { value: true });\n");
    }
    if !extra_preamble_code.is_empty() {
        prefix.push_str(extra_preamble_code);
    }
    if has_esm {
        for name in &init_void_exports {
            if !hoisted_export_lines.iter().any(|l| l.starts_with(&export_lhs(name))) {
                prefix.push_str(&format!("{} = void 0;\n", export_lhs(name)));
            }
        }
        for line in &hoisted_export_lines {
            prefix.push_str(line);
            prefix.push('\n');
        }
        for line in &getter_export_lines {
            prefix.push_str(line);
            prefix.push('\n');
        }
        for line in &require_lines {
            prefix.push_str(line);
            prefix.push('\n');
        }
        for line in &star_export_lines {
            prefix.push_str(line);
            prefix.push('\n');
        }
    }
    if needs_interop_default {
        prefix.push_str(
            "function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }\n",
        );
    }
    if needs_interop_wildcard {
        prefix.push_str(
            "function _interopRequireWildcard(e, t) { if (\"function\" == typeof WeakMap) var r = new WeakMap(), n = new WeakMap(); return (_interopRequireWildcard = function (e, t) { if (!t && e && e.__esModule) return e; var o, i, f = { __proto__: null, default: e }; if (null === e || \"object\" != typeof e && \"function\" != typeof e) return f; if (o = t ? n : r) { if (o.has(e)) return o.get(e); o.set(e, f); } for (var _t in e) \"default\" !== _t && {}.hasOwnProperty.call(e, _t) && ((i = (o = Object.defineProperty) && Object.getOwnPropertyDescriptor(e, _t)) && (i.get || i.set) ? o(f, _t, i) : f[_t] = e[_t]); return f; })(e, t); }\n",
        );
    }

    let mut final_body: ArenaVec<'a, Statement<'a>> = ArenaVec::new_in(&allocator);
    if !prefix.is_empty() {
        let prefix_src = allocator.alloc_str(&prefix);
        let mut parsed = Parser::new(allocator, prefix_src, SourceType::cjs()).parse();
        ZeroSpans.visit_program(&mut parsed.program);
        // Preserve `"use strict"` directive when present
        if has_esm && program.directives.is_empty() {
            program.directives = parsed.program.directives;
        }
        final_body.extend(parsed.program.body);
    }

    for (stmt, after_lines) in body_items {
        final_body.push(stmt);
        for line in after_lines {
            final_body.push(parse_stmt(allocator, &line));
        }
    }

    for line in trailing_export_lines {
        final_body.push(parse_stmt(allocator, &line));
    }

    program.body = final_body;
    deps.into_iter().collect()
}

struct BodyRewriter<'a, 'b> {
    allocator: &'a Allocator,
    scoping: &'b Scoping,
    import_refs: &'b HashMap<SymbolId, ImportRef>,
    local_exports: &'b HashMap<SymbolId, Vec<String>>,
    deps: &'b mut BTreeSet<String>,
    needs_interop_wildcard: &'b mut bool,
    tmp_counter: usize,
}

impl<'a, 'b> BodyRewriter<'a, 'b> {
    fn resolve_symbol(&self, id: &IdentifierReference<'a>) -> Option<SymbolId> {
        id.reference_id
            .get()
            .and_then(|rid| self.scoping.get_reference(rid).symbol_id())
    }

    fn make_member_expr(&self, imp: &ImportRef, span: Span) -> Expression<'a> {
        let mut expr = parse_expr(self.allocator, &member_access(&imp.var_name, &imp.prop_name));
        stamp_expr_span(&mut expr, span);
        expr
    }

    fn make_indirect_call_callee(&self, imp: &ImportRef, span: Span) -> Expression<'a> {
        let mut expr = parse_expr(
            self.allocator,
            &format!("(0, {})", member_access(&imp.var_name, &imp.prop_name)),
        );
        stamp_expr_span(&mut expr, span);
        expr
    }

    fn collect_exported_target_names(&self, target: &AssignmentTarget<'a>, out: &mut Vec<(String, String)>) {
        match target {
            AssignmentTarget::AssignmentTargetIdentifier(id) => {
                if let Some(sym) = self.resolve_symbol(id) {
                    if let Some(exp_names) = self.local_exports.get(&sym) {
                        for exp in exp_names {
                            out.push((exp.clone(), id.name.to_string()));
                        }
                    }
                }
            }
            AssignmentTarget::ArrayAssignmentTarget(arr) => {
                for elem in arr.elements.iter().flatten() {
                    self.collect_maybe_default_target_names(elem, out);
                }
                if let Some(rest) = &arr.rest {
                    self.collect_exported_target_names(&rest.target, out);
                }
            }
            AssignmentTarget::ObjectAssignmentTarget(obj) => {
                for prop in &obj.properties {
                    match prop {
                        AssignmentTargetProperty::AssignmentTargetPropertyIdentifier(p) => {
                            if let Some(sym) = self.resolve_symbol(&p.binding) {
                                if let Some(exp_names) = self.local_exports.get(&sym) {
                                    for exp in exp_names {
                                        out.push((exp.clone(), p.binding.name.to_string()));
                                    }
                                }
                            }
                        }
                        AssignmentTargetProperty::AssignmentTargetPropertyProperty(p) => {
                            self.collect_maybe_default_target_names(&p.binding, out);
                        }
                    }
                }
                if let Some(rest) = &obj.rest {
                    self.collect_exported_target_names(&rest.target, out);
                }
            }
            _ => {}
        }
    }

    fn collect_maybe_default_target_names(
        &self,
        t: &AssignmentTargetMaybeDefault<'a>,
        out: &mut Vec<(String, String)>,
    ) {
        match t {
            AssignmentTargetMaybeDefault::AssignmentTargetWithDefault(d) => {
                self.collect_exported_target_names(&d.binding, out);
            }
            other => {
                if let Some(at) = other.as_assignment_target() {
                    self.collect_exported_target_names(at, out);
                }
            }
        }
    }
}

impl<'a, 'b> VisitMut<'a> for BodyRewriter<'a, 'b> {
    fn visit_object_property(&mut self, it: &mut ObjectProperty<'a>) {
        // Expand `{ importedName }` shorthand -> `{ importedName: _mod.prop }`
        if it.shorthand {
            if let Expression::Identifier(id) = &it.value {
                if let Some(sym) = self.resolve_symbol(id) {
                    if let Some(imp) = self.import_refs.get(&sym) {
                        let span = id.span;
                        it.shorthand = false;
                        it.value = self.make_member_expr(imp, span);
                        return;
                    }
                }
            }
        }
        walk_mut::walk_object_property(self, it);
    }

    fn visit_call_expression(&mut self, it: &mut CallExpression<'a>) {
        // 1. Scoped `require(<static>)` dependency collection
        if let Expression::Identifier(id) = &it.callee {
            if id.name == "require" && self.resolve_symbol(id).is_none() {
                if let Some(arg) = it.arguments.first() {
                    if let Some(spec) = eval_static_string_arg(arg) {
                        self.deps.insert(spec);
                    }
                }
            } else if let Some(sym) = self.resolve_symbol(id) {
                // Direct call to an imported binding: `foo(...)` -> `(0, _mod.foo)(...)`
                // so `this` inside `foo` is `undefined` per ESM spec.
                if let Some(imp) = self.import_refs.get(&sym) {
                    let span = id.span;
                    it.callee = self.make_indirect_call_callee(imp, span);
                    for arg in &mut it.arguments {
                        self.visit_argument(arg);
                    }
                    return;
                }
            }
        }
        walk_mut::walk_call_expression(self, it);
    }

    fn visit_tagged_template_expression(&mut self, it: &mut TaggedTemplateExpression<'a>) {
        if let Expression::Identifier(id) = &it.tag {
            if let Some(sym) = self.resolve_symbol(id) {
                if let Some(imp) = self.import_refs.get(&sym) {
                    let span = id.span;
                    it.tag = self.make_indirect_call_callee(imp, span);
                    self.visit_template_literal(&mut it.quasi);
                    return;
                }
            }
        }
        walk_mut::walk_tagged_template_expression(self, it);
    }

    fn visit_expression(&mut self, it: &mut Expression<'a>) {
        // Handle dynamic `import(expr)`
        if matches!(it, Expression::ImportExpression(_)) {
            walk_mut::walk_expression(self, it);
            let dummy = parse_expr(self.allocator, "0");
            let prev = std::mem::replace(it, dummy);
            if let Expression::ImportExpression(imp_expr) = prev {
                if let Some(spec) = eval_static_string_expr(&imp_expr.source) {
                    self.deps.insert(spec);
                }
                *self.needs_interop_wildcard = true;
                let mut wrapper = parse_expr(
                    self.allocator,
                    "Promise.resolve().then(function () { return _interopRequireWildcard(require(0)); })",
                );
                // Splice the original source expression into `require(0)`
                if let Expression::CallExpression(then_call) = &mut wrapper {
                    if let Some(Argument::FunctionExpression(fn_expr)) = then_call.arguments.first_mut() {
                        if let Some(body) = &mut fn_expr.body {
                            if let Some(Statement::ReturnStatement(ret)) = body.statements.first_mut() {
                                if let Some(Expression::CallExpression(wc_call)) = &mut ret.argument {
                                    if let Some(Argument::CallExpression(req_call)) = wc_call.arguments.first_mut() {
                                        if let Some(arg) = req_call.arguments.first_mut() {
                                            *arg = Argument::from(imp_expr.unbox().source);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                *it = wrapper;
                return;
            }
        }

        // Handle plain identifier reference to an imported binding
        if let Expression::Identifier(id) = it {
            if let Some(sym) = self.resolve_symbol(id) {
                if let Some(imp) = self.import_refs.get(&sym) {
                    let span = id.span;
                    *it = self.make_member_expr(imp, span);
                    return;
                }
            }
            return;
        }

        // Handle assignments to exported mutable bindings (`x = rhs`, `x += rhs`, `({ x } = obj)`)
        if let Expression::AssignmentExpression(ae) = it {
            let mut mutated = Vec::new();
            self.collect_exported_target_names(&ae.left, &mut mutated);
            walk_mut::walk_expression(self, it);
            if !mutated.is_empty() {
                let dummy = parse_expr(self.allocator, "0");
                let orig = std::mem::replace(it, dummy);
                let tmp = format!("_exp{}", self.tmp_counter);
                self.tmp_counter += 1;
                let mut seq_src = format!("(function ({tmp}) {{ ");
                for (exp, loc) in &mutated {
                    seq_src.push_str(&format!("{} = {loc}; ", export_lhs(exp)));
                }
                seq_src.push_str(&format!("return {tmp}; }})(0)"));
                let mut wrapped = parse_expr(self.allocator, &seq_src);
                if let Expression::CallExpression(call) = &mut wrapped {
                    if let Some(arg) = call.arguments.first_mut() {
                        *arg = Argument::from(orig);
                    }
                }
                *it = wrapped;
                return;
            }
            return;
        }

        // Handle update expressions on exported mutable bindings (`x++`, `++x`, `x--`, `--x`)
        if let Expression::UpdateExpression(ue) = it {
            let mutated: Option<(Vec<String>, String)> = match &ue.argument {
                SimpleAssignmentTarget::AssignmentTargetIdentifier(id) => self
                    .resolve_symbol(id)
                    .and_then(|sym| self.local_exports.get(&sym).cloned())
                    .map(|exps| (exps, id.name.to_string())),
                _ => None,
            };
            walk_mut::walk_expression(self, it);
            if let Some((exps, loc)) = mutated {
                let dummy = parse_expr(self.allocator, "0");
                let orig = std::mem::replace(it, dummy);
                let tmp = format!("_upd{}", self.tmp_counter);
                self.tmp_counter += 1;
                let mut seq_src = format!("(function ({tmp}) {{ ");
                for exp in &exps {
                    seq_src.push_str(&format!("{} = {loc}; ", export_lhs(exp)));
                }
                seq_src.push_str(&format!("return {tmp}; }})(0)"));
                let mut wrapped = parse_expr(self.allocator, &seq_src);
                if let Expression::CallExpression(call) = &mut wrapped {
                    if let Some(arg) = call.arguments.first_mut() {
                        *arg = Argument::from(orig);
                    }
                }
                *it = wrapped;
                return;
            }
            return;
        }

        walk_mut::walk_expression(self, it);
    }
}

fn collect_binding_symbols(pat: &BindingPattern<'_>, out: &mut Vec<(String, SymbolId)>) {
    match pat {
        BindingPattern::BindingIdentifier(id) => {
            if let Some(sym) = id.symbol_id.get() {
                out.push((id.name.to_string(), sym));
            }
        }
        BindingPattern::ObjectPattern(obj) => {
            for p in &obj.properties {
                collect_binding_symbols(&p.value, out);
            }
            if let Some(r) = &obj.rest {
                collect_binding_symbols(&r.argument, out);
            }
        }
        BindingPattern::ArrayPattern(arr) => {
            for elem in arr.elements.iter().flatten() {
                collect_binding_symbols(elem, out);
            }
            if let Some(r) = &arr.rest {
                collect_binding_symbols(&r.argument, out);
            }
        }
        BindingPattern::AssignmentPattern(a) => collect_binding_symbols(&a.left, out),
    }
}

fn eval_static_string_arg(arg: &Argument<'_>) -> Option<String> {
    arg.as_expression().and_then(eval_static_string_expr)
}

fn eval_static_string_expr(expr: &Expression<'_>) -> Option<String> {
    match expr {
        Expression::StringLiteral(s) => s.value.as_str().map(str::to_string),
        Expression::TemplateLiteral(t) if t.expressions.is_empty() => t
            .quasis
            .first()
            .and_then(|q| q.value.cooked.and_then(|c| c.as_str().map(str::to_string))),
        Expression::BinaryExpression(b) if b.operator == BinaryOperator::Addition => {
            let l = eval_static_string_expr(&b.left)?;
            let r = eval_static_string_expr(&b.right)?;
            Some(format!("{l}{r}"))
        }
        Expression::ParenthesizedExpression(p) => eval_static_string_expr(&p.expression),
        _ => None,
    }
}

fn js_str_to_string(s: oxc_str::JSStr<'_>) -> String {
    s.as_str().map(str::to_string).unwrap_or_default()
}

fn module_export_name_str(name: &ModuleExportName<'_>) -> String {
    match name {
        ModuleExportName::IdentifierName(id) => id.name.to_string(),
        ModuleExportName::IdentifierReference(id) => id.name.to_string(),
        ModuleExportName::StringLiteral(s) => js_str_to_string(s.value),
    }
}

fn is_valid_js_ident(s: &str) -> bool {
    let mut chars = s.chars();
    match chars.next() {
        Some(c) if c.is_ascii_alphabetic() || c == '_' || c == '$' => {}
        _ => return false,
    }
    chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '$')
}

fn member_access(obj: &str, prop: &str) -> String {
    if is_valid_js_ident(prop) {
        format!("{obj}.{prop}")
    } else {
        format!("{obj}[{}]", serde_json::to_string(prop).unwrap())
    }
}

fn export_lhs(exported: &str) -> String {
    member_access("exports", exported)
}

fn export_assign(exported: &str, local: &str) -> String {
    format!("{} = {local};", export_lhs(exported))
}

fn define_getter_line(exported: &str, value_expr: &str) -> String {
    format!(
        "Object.defineProperty(exports, {}, {{ enumerable: true, get: function () {{ return {value_expr}; }} }});",
        serde_json::to_string(exported).unwrap()
    )
}

fn parse_expr<'a>(allocator: &'a Allocator, src: &str) -> Expression<'a> {
    let s = allocator.alloc_str(src);
    let mut expr = Parser::new(allocator, s, SourceType::cjs())
        .parse_expression()
        .expect("internal CJS expression must parse");
    ZeroSpans.visit_expression(&mut expr);
    expr
}

fn parse_stmt<'a>(allocator: &'a Allocator, src: &str) -> Statement<'a> {
    let s = allocator.alloc_str(src);
    let mut stmt = Parser::new(allocator, s, SourceType::cjs())
        .parse()
        .program
        .body
        .into_iter()
        .next()
        .expect("internal CJS statement must parse");
    ZeroSpans.visit_statement(&mut stmt);
    stmt
}

struct ZeroSpans;
impl<'a> VisitMut<'a> for ZeroSpans {
    fn visit_span(&mut self, span: &mut Span) {
        *span = Span::default();
    }
}

/// Stamp the original source `Span` onto a freshly parsed synthetic expression so
/// `oxc_codegen` maps rewritten imported references back to their exact source line.
fn stamp_expr_span(expr: &mut Expression<'_>, span: Span) {
    match expr {
        Expression::StaticMemberExpression(m) => {
            m.span = span;
            stamp_expr_span(&mut m.object, span);
            m.property.span = span;
        }
        Expression::ComputedMemberExpression(m) => {
            m.span = span;
            stamp_expr_span(&mut m.object, span);
            stamp_expr_span(&mut m.expression, span);
        }
        Expression::ParenthesizedExpression(p) => {
            p.span = span;
            stamp_expr_span(&mut p.expression, span);
        }
        Expression::SequenceExpression(s) => {
            s.span = span;
            for e in &mut s.expressions {
                stamp_expr_span(e, span);
            }
        }
        Expression::Identifier(id) => id.span = span,
        Expression::NumericLiteral(n) => n.span = span,
        Expression::StringLiteral(s) => s.span = span,
        _ => {}
    }
}
