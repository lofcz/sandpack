//! Zero-parser, AstBuilder-based ESM -> CommonJS lowering + `import.meta` rewrite + scoped dep collection.
//!
//! Runs after `oxc_transformer` reusing `tr.scoping` directly (single `SemanticBuilder`
//! pass total), so all `SymbolId` / `ReferenceId` links reflect the exact post-transform
//! AST (including `react/jsx-runtime` imports injected by the JSX transform).

use std::collections::BTreeSet;

use oxc_allocator::{Allocator, ArenaVec};
use oxc_ast::{ast::*, builder::AstBuilder};
use oxc_ast_visit::{walk_mut, VisitMut};
use oxc_semantic::Scoping;
use oxc_span::{Span, SPAN};
use oxc_str::{Ident, JSStr, Str};
use oxc_syntax::symbol::SymbolId;
use rustc_hash::{FxHashMap, FxHashSet};

#[derive(Clone)]
struct ImportRef<'a> {
    var_name: Ident<'a>,
    prop_name: JSStr<'a>,
    prop_is_ident: bool,
}

pub struct CjsResult {
    pub dependencies: Vec<String>,
    pub needs_interop_default: bool,
    pub needs_interop_wildcard: bool,
    pub errors: Vec<String>,
}

pub fn lower_esm_and_collect_deps<'a>(
    allocator: &'a Allocator,
    program: &mut Program<'a>,
    scoping: &Scoping,
) -> CjsResult {
    let ast = AstBuilder::new(allocator);
    let mut deps: BTreeSet<String> = BTreeSet::new();
    let mut has_esm = false;
    let mut needs_interop_default = false;
    let mut needs_interop_wildcard = false;

    let mut import_refs: FxHashMap<SymbolId, ImportRef<'a>> = FxHashMap::default();
    let mut namespace_imports: FxHashMap<SymbolId, Ident<'a>> = FxHashMap::default();
    let mut local_exports: FxHashMap<SymbolId, Vec<JSStr<'a>>> = FxHashMap::default();

    let mut require_stmts: Vec<Statement<'a>> = Vec::new();
    let mut hoisted_exports: Vec<(JSStr<'a>, Ident<'a>)> = Vec::new();
    let mut hoisted_export_names: FxHashSet<String> = FxHashSet::default();
    let mut init_void_exports: BTreeSet<String> = BTreeSet::new();
    let mut getter_stmts: Vec<Statement<'a>> = Vec::new();
    let mut star_stmts: Vec<Statement<'a>> = Vec::new();
    let mut trailing_exports: Vec<(JSStr<'a>, Ident<'a>)> = Vec::new();

    let mut mod_counter = 0usize;
    let mut next_mod_var = || -> Ident<'a> {
        let s = allocator.alloc_str(&format!("_ir_m{mod_counter}"));
        mod_counter += 1;
        Ident::from(s)
    };

    let mut old_body = std::mem::replace(&mut program.body, ArenaVec::new_in(&allocator));

    // Sub-pass 1A: Pre-scan ALL top-level local declarations (including named
    // `export default function Foo()` / `export default class Foo`) AND ALL
    // `ImportDeclaration`s (assigning `_ir_mN` in source order across imports and
    // re-exports) BEFORE processing any `ExportNamedDeclaration`, so `export { x };`
    // before `import { x } from './a';` resolves `x` as an import re-export!
    let mut top_level_symbols: FxHashMap<Ident<'a>, (SymbolId, bool)> = FxHashMap::default();
    let mut stmt_mod_vars: FxHashMap<usize, Ident<'a>> = FxHashMap::default();

    for (idx, stmt) in old_body.iter().enumerate() {
        match stmt {
            Statement::FunctionDeclaration(f) => {
                if let Some(id) = &f.id {
                    if let Some(sym) = id.symbol_id.get() {
                        top_level_symbols.insert(id.name, (sym, true));
                    }
                }
            }
            Statement::ClassDeclaration(c) => {
                if let Some(id) = &c.id {
                    if let Some(sym) = id.symbol_id.get() {
                        top_level_symbols.insert(id.name, (sym, false));
                    }
                }
            }
            Statement::VariableDeclaration(v) => {
                for d in &v.declarations {
                    collect_binding_symbols(&d.id, &mut |name, sym| {
                        top_level_symbols.insert(name, (sym, false));
                    });
                }
            }
            Statement::ExportDeclaration(ed) => match &ed.declaration {
                Declaration::FunctionDeclaration(f) => {
                    if let Some(id) = &f.id {
                        if let Some(sym) = id.symbol_id.get() {
                            top_level_symbols.insert(id.name, (sym, true));
                        }
                    }
                }
                Declaration::ClassDeclaration(c) => {
                    if let Some(id) = &c.id {
                        if let Some(sym) = id.symbol_id.get() {
                            top_level_symbols.insert(id.name, (sym, false));
                        }
                    }
                }
                Declaration::VariableDeclaration(v) => {
                    for d in &v.declarations {
                        collect_binding_symbols(&d.id, &mut |name, sym| {
                            top_level_symbols.insert(name, (sym, false));
                        });
                    }
                }
                _ => {}
            },
            Statement::ExportDefaultDeclaration(edd) => match &edd.declaration {
                ExportDefaultDeclarationKind::FunctionDeclaration(f) => {
                    if let Some(id) = &f.id {
                        if let Some(sym) = id.symbol_id.get() {
                            top_level_symbols.insert(id.name, (sym, true));
                        }
                    }
                }
                ExportDefaultDeclarationKind::ClassDeclaration(c) => {
                    if let Some(id) = &c.id {
                        if let Some(sym) = id.symbol_id.get() {
                            top_level_symbols.insert(id.name, (sym, false));
                        }
                    }
                }
                _ => {}
            },
            Statement::ImportDeclaration(decl) => {
                let Some(specifiers) = decl.specifiers.as_ref().filter(|s| !s.is_empty()) else {
                    continue;
                };
                let mut has_default = false;
                let mut has_named = false;
                let mut has_namespace = false;
                let mut ns_local: Option<(Ident<'a>, Option<SymbolId>)> = None;

                for s in specifiers {
                    match s {
                        ImportDeclarationSpecifier::ImportDefaultSpecifier(_) => has_default = true,
                        ImportDeclarationSpecifier::ImportSpecifier(_) => has_named = true,
                        ImportDeclarationSpecifier::ImportNamespaceSpecifier(n) => {
                            has_namespace = true;
                            ns_local = Some((n.local.name, n.local.symbol_id.get()));
                        }
                    }
                }

                if has_namespace && !has_default && !has_named {
                    if let Some((local, Some(sym))) = ns_local {
                        namespace_imports.insert(sym, local);
                    }
                    continue;
                }

                let var_name = next_mod_var();
                stmt_mod_vars.insert(idx, var_name);

                for s in specifiers {
                    match s {
                        ImportDeclarationSpecifier::ImportDefaultSpecifier(d) => {
                            if let Some(sym) = d.local.symbol_id.get() {
                                import_refs.insert(
                                    sym,
                                    ImportRef {
                                        var_name,
                                        prop_name: JSStr::from("default"),
                                        prop_is_ident: true,
                                    },
                                );
                            }
                        }
                        ImportDeclarationSpecifier::ImportSpecifier(n) => {
                            if let Some(sym) = n.local.symbol_id.get() {
                                let prop_name = module_export_name_js(&n.imported);
                                let prop_is_ident =
                                    prop_name.as_str().is_some_and(is_valid_js_ident);
                                import_refs.insert(
                                    sym,
                                    ImportRef {
                                        var_name,
                                        prop_name,
                                        prop_is_ident,
                                    },
                                );
                            }
                        }
                        ImportDeclarationSpecifier::ImportNamespaceSpecifier(n) => {
                            let local = n.local.name;
                            if let Some(sym) = n.local.symbol_id.get() {
                                namespace_imports.insert(sym, local);
                            }
                        }
                    }
                }
            }
            Statement::ExportFromDeclaration(_) | Statement::ExportAllDeclaration(_) => {
                let var_name = next_mod_var();
                stmt_mod_vars.insert(idx, var_name);
            }
            _ => {}
        }
    }

    // Sub-pass 1B: drain top-level statements in source order, emitting requires,
    // hoisted exports, getters, and body statements.
    // Each item is `(statement, post_exports, came_from_export_decl)`.
    let mut body_items: Vec<(Statement<'a>, Vec<(JSStr<'a>, Ident<'a>)>, bool)> =
        Vec::with_capacity(old_body.len());

    for (idx, stmt) in old_body.drain(..).enumerate() {
        match stmt {
            Statement::ImportDeclaration(decl) => {
                has_esm = true;
                let spec_js = decl.source.value;
                if let Some(s) = spec_js.as_str() {
                    deps.insert(s.to_string());
                }

                let specifiers = match &decl.specifiers {
                    Some(s) if !s.is_empty() => s,
                    _ => {
                        require_stmts.push(Statement::ExpressionStatement(
                            ExpressionStatement::boxed(SPAN, make_require_call(&ast, spec_js), &ast),
                        ));
                        continue;
                    }
                };

                let mut has_default = false;
                let mut has_named = false;
                let mut has_namespace = false;
                let mut ns_local_name: Option<Ident<'a>> = None;

                for s in specifiers {
                    match s {
                        ImportDeclarationSpecifier::ImportDefaultSpecifier(_) => has_default = true,
                        ImportDeclarationSpecifier::ImportSpecifier(_) => has_named = true,
                        ImportDeclarationSpecifier::ImportNamespaceSpecifier(n) => {
                            has_namespace = true;
                            ns_local_name = Some(n.local.name);
                        }
                    }
                }

                if has_namespace && !has_default && !has_named {
                    if let Some(local) = ns_local_name {
                        needs_interop_wildcard = true;
                        let init = make_helper_call(
                            &ast,
                            "_interopRequireWildcard",
                            make_require_call(&ast, spec_js),
                        );
                        require_stmts.push(make_var_decl(&ast, local, init));
                    }
                    continue;
                }

                let var_name = stmt_mod_vars.get(&idx).copied().unwrap_or_else(&mut next_mod_var);
                let req_expr = make_require_call(&ast, spec_js);
                let init = if has_namespace || (has_default && has_named) {
                    needs_interop_wildcard = true;
                    make_helper_call(&ast, "_interopRequireWildcard", req_expr)
                } else if has_default {
                    needs_interop_default = true;
                    make_helper_call(&ast, "_interopRequireDefault", req_expr)
                } else {
                    let imports_default_as_named = specifiers.iter().any(|s| {
                        matches!(s, ImportDeclarationSpecifier::ImportSpecifier(n) if module_export_name_js(&n.imported) == "default")
                    });
                    if imports_default_as_named {
                        needs_interop_wildcard = true;
                        make_helper_call(&ast, "_interopRequireWildcard", req_expr)
                    } else {
                        req_expr
                    }
                };
                require_stmts.push(make_var_decl(&ast, var_name, init));

                for s in specifiers {
                    if let ImportDeclarationSpecifier::ImportNamespaceSpecifier(n) = s {
                        require_stmts.push(make_var_decl(
                            &ast,
                            n.local.name,
                            make_ident_expr(&ast, var_name, SPAN),
                        ));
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
                            let name = id.name;
                            let name_js = JSStr::from(name.as_str());
                            if let Some(sym) = id.symbol_id.get() {
                                push_local_export(&mut local_exports, sym, name_js);
                            }
                            hoisted_export_names.insert(name.as_str().to_string());
                            hoisted_exports.push((name_js, name));
                        }
                    }
                    Declaration::ClassDeclaration(c) => {
                        if let Some(id) = &c.id {
                            let name = id.name;
                            let name_js = JSStr::from(name.as_str());
                            if let Some(sym) = id.symbol_id.get() {
                                push_local_export(&mut local_exports, sym, name_js);
                            }
                            init_void_exports.insert(name.as_str().to_string());
                            after.push((name_js, name));
                        }
                    }
                    Declaration::VariableDeclaration(v) => {
                        for d in &v.declarations {
                            collect_binding_symbols(&d.id, &mut |name, sym| {
                                let name_js = JSStr::from(name.as_str());
                                push_local_export(&mut local_exports, sym, name_js);
                                init_void_exports.insert(name.as_str().to_string());
                                after.push((name_js, name));
                            });
                        }
                    }
                    _ => {}
                }
                body_items.push((Statement::from(inner), after, true));
            }
            Statement::ExportNamedDeclaration(decl) => {
                has_esm = true;
                for s in &decl.specifiers {
                    let local_js = module_export_name_js(&s.local);
                    let exported_js = module_export_name_js(&s.exported);
                    let local_ident =
                        Ident::from(allocator.alloc_str(local_js.as_str().unwrap_or("")));
                    let sym_opt = match &s.local {
                        ModuleExportName::IdentifierReference(id) => id
                            .reference_id
                            .get()
                            .and_then(|rid| scoping.get_reference(rid).symbol_id()),
                        _ => None,
                    }
                    .or_else(|| top_level_symbols.get(&local_ident).map(|(sym, _)| *sym));

                    if let Some(sym) = sym_opt {
                        if let Some(imp) = import_refs.get(&sym) {
                            let val_expr = make_member_expr(&ast, imp, SPAN);
                            getter_stmts.push(make_define_getter(&ast, exported_js, val_expr));
                            continue;
                        }
                        if let Some(&ns) = namespace_imports.get(&sym) {
                            let val_expr = make_ident_expr(&ast, ns, SPAN);
                            getter_stmts.push(make_define_getter(&ast, exported_js, val_expr));
                            continue;
                        }
                        push_local_export(&mut local_exports, sym, exported_js);
                        if top_level_symbols
                            .get(&local_ident)
                            .is_some_and(|(_, is_fn)| *is_fn)
                        {
                            if let Some(es) = exported_js.as_str() {
                                hoisted_export_names.insert(es.to_string());
                            }
                            hoisted_exports.push((exported_js, local_ident));
                        } else {
                            if let Some(es) = exported_js.as_str() {
                                init_void_exports.insert(es.to_string());
                            }
                            trailing_exports.push((exported_js, local_ident));
                        }
                    } else {
                        if let Some(es) = exported_js.as_str() {
                            init_void_exports.insert(es.to_string());
                        }
                        trailing_exports.push((exported_js, local_ident));
                    }
                }
            }
            Statement::ExportFromDeclaration(decl) => {
                has_esm = true;
                let spec_js = decl.source.value;
                if let Some(s) = spec_js.as_str() {
                    deps.insert(s.to_string());
                }
                let var_name = stmt_mod_vars.get(&idx).copied().unwrap_or_else(&mut next_mod_var);
                let needs_wc = decl
                    .specifiers
                    .iter()
                    .any(|s| module_export_name_js(&s.local) == "default");
                let req = make_require_call(&ast, spec_js);
                let init = if needs_wc {
                    needs_interop_wildcard = true;
                    make_helper_call(&ast, "_interopRequireWildcard", req)
                } else {
                    req
                };
                require_stmts.push(make_var_decl(&ast, var_name, init));
                for s in &decl.specifiers {
                    let local_js = module_export_name_js(&s.local);
                    let exported_js = module_export_name_js(&s.exported);
                    let imp = ImportRef {
                        var_name,
                        prop_name: local_js,
                        prop_is_ident: local_js.as_str().is_some_and(is_valid_js_ident),
                    };
                    getter_stmts.push(make_define_getter(
                        &ast,
                        exported_js,
                        make_member_expr(&ast, &imp, SPAN),
                    ));
                }
            }
            Statement::ExportAllDeclaration(decl) => {
                has_esm = true;
                let spec_js = decl.source.value;
                if let Some(s) = spec_js.as_str() {
                    deps.insert(s.to_string());
                }
                let var_name = stmt_mod_vars.get(&idx).copied().unwrap_or_else(&mut next_mod_var);
                let req = make_require_call(&ast, spec_js);
                if let Some(exported) = &decl.exported {
                    let exported_js = module_export_name_js(exported);
                    needs_interop_wildcard = true;
                    require_stmts.push(make_var_decl(
                        &ast,
                        var_name,
                        make_helper_call(&ast, "_interopRequireWildcard", req),
                    ));
                    getter_stmts.push(make_define_getter(
                        &ast,
                        exported_js,
                        make_ident_expr(&ast, var_name, SPAN),
                    ));
                } else {
                    require_stmts.push(make_var_decl(&ast, var_name, req));
                    star_stmts.push(make_star_export_stmt(&ast, var_name));
                }
            }
            Statement::ExportDefaultDeclaration(decl) => {
                has_esm = true;
                match decl.unbox().declaration {
                    ExportDefaultDeclarationKind::FunctionDeclaration(mut f) => {
                        if let Some(id) = &f.id {
                            let name = id.name;
                            if let Some(sym) = id.symbol_id.get() {
                                push_local_export(&mut local_exports, sym, JSStr::from("default"));
                            }
                            hoisted_export_names.insert("default".to_string());
                            hoisted_exports.push((JSStr::from("default"), name));
                            body_items.push((Statement::FunctionDeclaration(f), vec![], true));
                        } else {
                            // In-place AST conversion: preserves all ReferenceIds, SymbolIds, and Spans!
                            f.r#type = FunctionType::FunctionExpression;
                            let stmt = make_export_assign_expr(
                                &ast,
                                JSStr::from("default"),
                                Expression::FunctionExpression(f),
                            );
                            init_void_exports.insert("default".to_string());
                            body_items.push((stmt, vec![], true));
                        }
                    }
                    ExportDefaultDeclarationKind::ClassDeclaration(mut c) => {
                        if let Some(id) = &c.id {
                            let name = id.name;
                            if let Some(sym) = id.symbol_id.get() {
                                push_local_export(&mut local_exports, sym, JSStr::from("default"));
                            }
                            init_void_exports.insert("default".to_string());
                            body_items.push((
                                Statement::ClassDeclaration(c),
                                vec![(JSStr::from("default"), name)],
                                true,
                            ));
                        } else {
                            // In-place AST conversion: preserves all ReferenceIds, SymbolIds, and Spans!
                            c.r#type = ClassType::ClassExpression;
                            let stmt = make_export_assign_expr(
                                &ast,
                                JSStr::from("default"),
                                Expression::ClassExpression(c),
                            );
                            init_void_exports.insert("default".to_string());
                            body_items.push((stmt, vec![], true));
                        }
                    }
                    other => {
                        if let Ok(expr) = other.try_into() {
                            let stmt =
                                make_export_assign_expr(&ast, JSStr::from("default"), expr);
                            init_void_exports.insert("default".to_string());
                            body_items.push((stmt, vec![], true));
                        }
                    }
                }
            }
            other => body_items.push((other, vec![], false)),
        }
    }

    // Mirror top-level `var` redeclarations with initializers of exported bindings
    // (e.g. `export var a = 1; var a = 2;` or `var a = 2; export var a = 1;`).
    if !local_exports.is_empty() {
        for (stmt, after, from_export_decl) in &mut body_items {
            if *from_export_decl {
                continue;
            }
            if let Statement::VariableDeclaration(v) = stmt {
                if v.kind == VariableDeclarationKind::Var {
                    collect_exported_var_inits(v, &local_exports, after);
                }
            }
        }
    }

    // Pass 2: single fused AST walk for:
    //  - detecting unsupported Decorator / AccessorProperty nodes
    //  - `import.meta` -> `$ir_import_meta`
    //  - unbound `require(<static>)` & dynamic `import(<static>)` dep collection
    //  - dynamic `import(expr)` lowering (preserving `this`/`arguments`/`await`/`super`/eval order)
    //  - imported identifier rewriting (`_ir_mN.prop` / `(0, _ir_mN.prop)(...)`, incl. parens & optional calls)
    //  - mutable local export write mirroring (`=`, `++`, `for-in`, `for-of`, `for-await-of`, nested `var`)
    let mut errors: Vec<String> = Vec::new();
    let mut rewriter = BodyRewriter {
        allocator,
        ast: AstBuilder::new(allocator),
        scoping,
        import_refs: &import_refs,
        local_exports: &local_exports,
        deps: &mut deps,
        needs_interop_wildcard: &mut needs_interop_wildcard,
        errors: &mut errors,
        tmp_counter: 0,
    };
    for (stmt, _, _) in &mut body_items {
        rewriter.visit_statement(stmt);
    }

    if !errors.is_empty() {
        return CjsResult {
            dependencies: vec![],
            needs_interop_default: false,
            needs_interop_wildcard: false,
            errors,
        };
    }

    // Pass 3: assemble final program body directly with AstBuilder.
    let mut final_body: ArenaVec<'a, Statement<'a>> = ArenaVec::with_capacity_in(
        1 + init_void_exports.len()
            + hoisted_exports.len()
            + getter_stmts.len()
            + require_stmts.len()
            + star_stmts.len()
            + body_items.len()
            + trailing_exports.len(),
        &allocator,
    );

    if has_esm {
        // Prepend `"use strict";` whenever not already present, even when another
        // directive like `"use client";` starts the file!
        if !program.directives.iter().any(|d| d.directive == "use strict") {
            program.directives.insert(0, Directive::new_use_strict(&ast));
        }
        final_body.push(make_esmodule_marker(&ast));
    }

    if has_esm {
        for name in &init_void_exports {
            if !hoisted_export_names.contains(name.as_str()) {
                let name_js = JSStr::from(allocator.alloc_str(name));
                final_body.push(make_export_assign_expr(
                    &ast,
                    name_js,
                    Expression::new_void_0(SPAN, &ast),
                ));
            }
        }
        for (exp, loc) in hoisted_exports {
            final_body.push(make_export_assign_ident(&ast, exp, loc));
        }
        final_body.extend(getter_stmts);
        final_body.extend(require_stmts);
        final_body.extend(star_stmts);
    }

    for (stmt, after, _) in body_items {
        final_body.push(stmt);
        for (exp, loc) in after {
            final_body.push(make_export_assign_ident(&ast, exp, loc));
        }
    }

    for (exp, loc) in trailing_exports {
        final_body.push(make_export_assign_ident(&ast, exp, loc));
    }

    program.body = final_body;
    CjsResult {
        dependencies: deps.into_iter().collect(),
        needs_interop_default,
        needs_interop_wildcard,
        errors,
    }
}

fn push_local_export<'a>(
    local_exports: &mut FxHashMap<SymbolId, Vec<JSStr<'a>>>,
    sym: SymbolId,
    name: JSStr<'a>,
) {
    let list = local_exports.entry(sym).or_default();
    if !list.contains(&name) {
        list.push(name);
    }
}

fn collect_exported_var_inits<'a>(
    v: &VariableDeclaration<'a>,
    local_exports: &FxHashMap<SymbolId, Vec<JSStr<'a>>>,
    out: &mut Vec<(JSStr<'a>, Ident<'a>)>,
) {
    for d in &v.declarations {
        if d.init.is_none() {
            continue;
        }
        collect_binding_symbols(&d.id, &mut |name, sym| {
            if let Some(exps) = local_exports.get(&sym) {
                for &exp in exps {
                    out.push((exp, name));
                }
            }
        });
    }
}

struct BodyRewriter<'a, 'b> {
    allocator: &'a Allocator,
    ast: AstBuilder<'a>,
    scoping: &'b Scoping,
    import_refs: &'b FxHashMap<SymbolId, ImportRef<'a>>,
    local_exports: &'b FxHashMap<SymbolId, Vec<JSStr<'a>>>,
    deps: &'b mut BTreeSet<String>,
    needs_interop_wildcard: &'b mut bool,
    errors: &'b mut Vec<String>,
    tmp_counter: usize,
}

impl<'a, 'b> BodyRewriter<'a, 'b> {
    #[inline]
    fn resolve_symbol(&self, id: &IdentifierReference<'a>) -> Option<SymbolId> {
        id.reference_id
            .get()
            .and_then(|rid| self.scoping.get_reference(rid).symbol_id())
    }

    fn collect_exported_for_left(
        &self,
        left: &ForStatementLeft<'a>,
        out: &mut Vec<(JSStr<'a>, Ident<'a>)>,
    ) {
        match left {
            ForStatementLeft::VariableDeclaration(v) => {
                if v.kind == VariableDeclarationKind::Var {
                    for d in &v.declarations {
                        collect_binding_symbols(&d.id, &mut |name, sym| {
                            if let Some(exp_names) = self.local_exports.get(&sym) {
                                for &exp in exp_names {
                                    out.push((exp, name));
                                }
                            }
                        });
                    }
                }
            }
            other => {
                if let Some(at) = other.as_assignment_target() {
                    self.collect_exported_target_names(at, out);
                }
            }
        }
    }

    fn prepend_exports_to_loop_body(
        &self,
        body: &mut Statement<'a>,
        mutated: &[(JSStr<'a>, Ident<'a>)],
    ) {
        if let Statement::BlockStatement(block) = body {
            let mut new_stmts =
                ArenaVec::with_capacity_in(mutated.len() + block.body.len(), &self.ast);
            for &(exp, loc) in mutated {
                new_stmts.push(make_export_assign_ident(&self.ast, exp, loc));
            }
            new_stmts.extend(block.body.drain(..));
            block.body = new_stmts;
        } else {
            let dummy = Statement::EmptyStatement(EmptyStatement::boxed(SPAN, &self.ast));
            let orig = std::mem::replace(body, dummy);
            let mut new_stmts = ArenaVec::with_capacity_in(mutated.len() + 1, &self.ast);
            for &(exp, loc) in mutated {
                new_stmts.push(make_export_assign_ident(&self.ast, exp, loc));
            }
            new_stmts.push(orig);
            *body = Statement::BlockStatement(BlockStatement::boxed(SPAN, new_stmts, &self.ast));
        }
    }

    fn collect_exported_target_names(
        &self,
        target: &AssignmentTarget<'a>,
        out: &mut Vec<(JSStr<'a>, Ident<'a>)>,
    ) {
        match target {
            AssignmentTarget::AssignmentTargetIdentifier(id) => {
                if let Some(sym) = self.resolve_symbol(id) {
                    if let Some(exp_names) = self.local_exports.get(&sym) {
                        for &exp in exp_names {
                            out.push((exp, id.name));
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
                                    for &exp in exp_names {
                                        out.push((exp, p.binding.name));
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
        out: &mut Vec<(JSStr<'a>, Ident<'a>)>,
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

    fn wrap_export_mutation(
        &mut self,
        orig: Expression<'a>,
        mutated: &[(JSStr<'a>, Ident<'a>)],
        prefix: &str,
    ) -> Expression<'a> {
        let tmp_str = self
            .allocator
            .alloc_str(&format!("{prefix}{}", self.tmp_counter));
        self.tmp_counter += 1;
        let tmp_ident = Ident::from(tmp_str);

        let mut stmts = ArenaVec::with_capacity_in(mutated.len() + 1, &self.ast);
        for &(exp, loc) in mutated {
            stmts.push(make_export_assign_ident(&self.ast, exp, loc));
        }
        stmts.push(Statement::ReturnStatement(ReturnStatement::boxed(
            SPAN,
            Some(make_ident_expr(&self.ast, tmp_ident, SPAN)),
            &self.ast,
        )));

        let mut params = ArenaVec::with_capacity_in(1, &self.ast);
        params.push(FormalParameter::new(
            SPAN,
            ArenaVec::new_in(&self.ast),
            BindingPattern::BindingIdentifier(BindingIdentifier::boxed(
                SPAN, tmp_ident, &self.ast,
            )),
            None,
            None,
            false,
            None,
            false,
            false,
            &self.ast,
        ));

        let fn_expr = Expression::FunctionExpression(Function::boxed(
            SPAN,
            FunctionType::FunctionExpression,
            None,
            false,
            false,
            false,
            None,
            None,
            FormalParameters::boxed(
                SPAN,
                FormalParameterKind::FormalParameter,
                params,
                None,
                &self.ast,
            ),
            None,
            Some(FunctionBody::boxed(
                SPAN,
                ArenaVec::new_in(&self.ast),
                stmts,
                &self.ast,
            )),
            &self.ast,
        ));

        let mut args = ArenaVec::with_capacity_in(1, &self.ast);
        args.push(Argument::from(orig));
        Expression::CallExpression(CallExpression::boxed(
            SPAN,
            Expression::ParenthesizedExpression(ParenthesizedExpression::boxed(
                SPAN, fn_expr, &self.ast,
            )),
            None,
            args,
            false,
            &self.ast,
        ))
    }
}

impl<'a, 'b> VisitMut<'a> for BodyRewriter<'a, 'b> {
    fn visit_decorator(&mut self, _it: &mut Decorator<'a>) {
        if self.errors.is_empty() {
            self.errors
                .push("Decorators syntax is not supported".to_string());
        }
    }

    fn visit_accessor_property(&mut self, _it: &mut AccessorProperty<'a>) {
        if self.errors.is_empty() {
            self.errors
                .push("Decorators syntax is not supported".to_string());
        }
    }

    fn visit_for_in_statement(&mut self, it: &mut ForInStatement<'a>) {
        let mut mutated = Vec::new();
        if !self.local_exports.is_empty() {
            self.collect_exported_for_left(&it.left, &mut mutated);
        }
        walk_mut::walk_for_in_statement(self, it);
        if !mutated.is_empty() {
            self.prepend_exports_to_loop_body(&mut it.body, &mutated);
        }
    }

    fn visit_for_of_statement(&mut self, it: &mut ForOfStatement<'a>) {
        let mut mutated = Vec::new();
        if !self.local_exports.is_empty() {
            self.collect_exported_for_left(&it.left, &mut mutated);
        }
        walk_mut::walk_for_of_statement(self, it);
        if !mutated.is_empty() {
            self.prepend_exports_to_loop_body(&mut it.body, &mutated);
        }
    }

    fn visit_statements(&mut self, stmts: &mut ArenaVec<'a, Statement<'a>>) {
        walk_mut::walk_statements(self, stmts);
        if self.local_exports.is_empty() {
            return;
        }
        // Check whether any `var` redeclaration inside this block/switch assigns to an exported symbol.
        let has_var_export = stmts.iter().any(|s| {
            if let Statement::VariableDeclaration(v) = s {
                if v.kind == VariableDeclarationKind::Var {
                    let mut tmp = Vec::new();
                    collect_exported_var_inits(v, self.local_exports, &mut tmp);
                    return !tmp.is_empty();
                }
            }
            false
        });
        if !has_var_export {
            return;
        }
        let mut out = ArenaVec::with_capacity_in(stmts.len() + 2, &self.ast);
        for s in stmts.drain(..) {
            let mut after = Vec::new();
            if let Statement::VariableDeclaration(v) = &s {
                if v.kind == VariableDeclarationKind::Var {
                    collect_exported_var_inits(v, self.local_exports, &mut after);
                }
            }
            out.push(s);
            for (exp, loc) in after {
                out.push(make_export_assign_ident(&self.ast, exp, loc));
            }
        }
        *stmts = out;
    }

    fn visit_if_statement(&mut self, it: &mut IfStatement<'a>) {
        walk_mut::walk_if_statement(self, it);
        if self.local_exports.is_empty() {
            return;
        }
        for branch in [Some(&mut it.consequent), it.alternate.as_mut()].into_iter().flatten() {
            let mut after = Vec::new();
            if let Statement::VariableDeclaration(v) = &*branch {
                if v.kind == VariableDeclarationKind::Var {
                    collect_exported_var_inits(v, self.local_exports, &mut after);
                }
            }
            if !after.is_empty() {
                let dummy = Statement::EmptyStatement(EmptyStatement::boxed(SPAN, &self.ast));
                let orig = std::mem::replace(branch, dummy);
                let mut block_stmts = ArenaVec::with_capacity_in(1 + after.len(), &self.ast);
                block_stmts.push(orig);
                for (exp, loc) in after {
                    block_stmts.push(make_export_assign_ident(&self.ast, exp, loc));
                }
                *branch =
                    Statement::BlockStatement(BlockStatement::boxed(SPAN, block_stmts, &self.ast));
            }
        }
    }

    fn visit_object_property(&mut self, it: &mut ObjectProperty<'a>) {
        if it.shorthand {
            if let Expression::Identifier(id) = &it.value {
                if let Some(sym) = self.resolve_symbol(id) {
                    if let Some(imp) = self.import_refs.get(&sym) {
                        let span = id.span;
                        it.shorthand = false;
                        it.value = make_member_expr(&self.ast, imp, span);
                        return;
                    }
                }
            }
        }
        walk_mut::walk_object_property(self, it);
    }

    fn visit_call_expression(&mut self, it: &mut CallExpression<'a>) {
        // 1. Bare unbound `require(<static>)` dependency collection.
        if let Expression::Identifier(id) = &it.callee {
            if id.name == "require" && self.resolve_symbol(id).is_none() {
                if let Some(arg) = it.arguments.first() {
                    if let Some(spec) = eval_static_string_arg(arg) {
                        self.deps.insert(spec);
                    }
                }
            }
        }

        // 2. Direct or parenthesized call (including optional call `(fn)?.()`) to an imported binding:
        //    `fn(...)` / `(fn)(...)` / `(fn)?.(...)` -> `(0, _ir_m0.fn)(...)` / `(0, _ir_m0.fn)?.(...)`
        if !self.import_refs.is_empty() {
            if let Expression::Identifier(id) = peel_parens(&it.callee) {
                if let Some(sym) = self.resolve_symbol(id) {
                    if let Some(imp) = self.import_refs.get(&sym) {
                        let span = id.span;
                        it.callee = make_indirect_call_callee(&self.ast, imp, span);
                        for arg in &mut it.arguments {
                            self.visit_argument(arg);
                        }
                        return;
                    }
                }
            }
        }

        walk_mut::walk_call_expression(self, it);
    }

    fn visit_tagged_template_expression(&mut self, it: &mut TaggedTemplateExpression<'a>) {
        if !self.import_refs.is_empty() {
            if let Expression::Identifier(id) = peel_parens(&it.tag) {
                if let Some(sym) = self.resolve_symbol(id) {
                    if let Some(imp) = self.import_refs.get(&sym) {
                        let span = id.span;
                        it.tag = make_indirect_call_callee(&self.ast, imp, span);
                        self.visit_template_literal(&mut it.quasi);
                        return;
                    }
                }
            }
        }
        walk_mut::walk_tagged_template_expression(self, it);
    }

    fn visit_expression(&mut self, it: &mut Expression<'a>) {
        // Rewrite `import.meta` -> `$ir_import_meta` directly (zero ReplaceGlobalDefines / zero extra SemanticBuilder!)
        if let Expression::ImportMeta(im) = it {
            let span = im.span;
            *it = make_ident_expr(&self.ast, Ident::from("$ir_import_meta"), span);
            return;
        }

        // Dynamic `import(expr)`
        if matches!(it, Expression::ImportExpression(_)) {
            walk_mut::walk_expression(self, it);
            let dummy = Expression::new_number_0(SPAN, &self.ast);
            let prev = std::mem::replace(it, dummy);
            if let Expression::ImportExpression(imp_expr) = prev {
                *self.needs_interop_wildcard = true;
                let source = imp_expr.unbox().source;
                if let Some(spec) = eval_static_string_expr(&source) {
                    self.deps.insert(spec);
                    *it = make_static_dynamic_import_expr(&self.ast, source);
                } else {
                    *it = make_expr_dynamic_import_expr(&self.ast, source);
                }
                return;
            }
        }

        // Plain identifier reference to an imported binding
        if let Expression::Identifier(id) = it {
            if !self.import_refs.is_empty() {
                if let Some(sym) = self.resolve_symbol(id) {
                    if let Some(imp) = self.import_refs.get(&sym) {
                        let span = id.span;
                        *it = make_member_expr(&self.ast, imp, span);
                        return;
                    }
                }
            }
            return;
        }

        // Assignments to exported mutable bindings
        if let Expression::AssignmentExpression(ae) = it {
            if !self.local_exports.is_empty() {
                let mut mutated = Vec::new();
                self.collect_exported_target_names(&ae.left, &mut mutated);
                walk_mut::walk_expression(self, it);
                if !mutated.is_empty() {
                    let dummy = Expression::new_number_0(SPAN, &self.ast);
                    let orig = std::mem::replace(it, dummy);
                    *it = self.wrap_export_mutation(orig, &mutated, "_ir_e");
                }
                return;
            }
        }

        // Update expressions on exported mutable bindings
        if let Expression::UpdateExpression(ue) = it {
            if !self.local_exports.is_empty() {
                let mutated: Option<Vec<(JSStr<'a>, Ident<'a>)>> = match &ue.argument {
                    SimpleAssignmentTarget::AssignmentTargetIdentifier(id) => self
                        .resolve_symbol(id)
                        .and_then(|sym| self.local_exports.get(&sym))
                        .map(|exps| exps.iter().map(|&e| (e, id.name)).collect()),
                    _ => None,
                };
                walk_mut::walk_expression(self, it);
                if let Some(pairs) = mutated {
                    let dummy = Expression::new_number_0(SPAN, &self.ast);
                    let orig = std::mem::replace(it, dummy);
                    *it = self.wrap_export_mutation(orig, &pairs, "_ir_u");
                }
                return;
            }
        }

        walk_mut::walk_expression(self, it);
    }
}

#[inline]
fn peel_parens<'a, 'b>(mut expr: &'b Expression<'a>) -> &'b Expression<'a> {
    while let Expression::ParenthesizedExpression(p) = expr {
        expr = &p.expression;
    }
    expr
}

// --- AstBuilder helpers (zero Parser, zero ZeroSpans!) ---

#[inline]
fn make_ident_expr<'a>(ast: &AstBuilder<'a>, name: Ident<'a>, span: Span) -> Expression<'a> {
    Expression::Identifier(IdentifierReference::boxed(span, name, ast))
}

#[inline]
fn make_member_expr<'a>(ast: &AstBuilder<'a>, imp: &ImportRef<'a>, span: Span) -> Expression<'a> {
    let obj = make_ident_expr(ast, imp.var_name, span);
    if imp.prop_is_ident {
        let prop_ident = Ident::from(imp.prop_name.as_str().unwrap_or(""));
        Expression::StaticMemberExpression(StaticMemberExpression::boxed(
            span,
            obj,
            IdentifierName::new(span, prop_ident, ast),
            false,
            ast,
        ))
    } else {
        Expression::ComputedMemberExpression(ComputedMemberExpression::boxed(
            span,
            obj,
            Expression::StringLiteral(StringLiteral::boxed(span, imp.prop_name, None, ast)),
            false,
            ast,
        ))
    }
}

#[inline]
fn make_indirect_call_callee<'a>(
    ast: &AstBuilder<'a>,
    imp: &ImportRef<'a>,
    span: Span,
) -> Expression<'a> {
    let mut exprs = ArenaVec::with_capacity_in(2, ast);
    exprs.push(Expression::new_number_0(span, ast));
    exprs.push(make_member_expr(ast, imp, span));
    Expression::ParenthesizedExpression(ParenthesizedExpression::boxed(
        span,
        Expression::SequenceExpression(SequenceExpression::boxed(span, exprs, ast)),
        ast,
    ))
}

fn make_require_call<'a>(ast: &AstBuilder<'a>, spec: JSStr<'a>) -> Expression<'a> {
    let mut args = ArenaVec::with_capacity_in(1, ast);
    args.push(Argument::StringLiteral(StringLiteral::boxed(
        SPAN, spec, None, ast,
    )));
    Expression::CallExpression(CallExpression::boxed(
        SPAN,
        make_ident_expr(ast, Ident::from("require"), SPAN),
        None,
        args,
        false,
        ast,
    ))
}

fn make_helper_call<'a>(
    ast: &AstBuilder<'a>,
    helper: &'static str,
    arg: Expression<'a>,
) -> Expression<'a> {
    let mut args = ArenaVec::with_capacity_in(1, ast);
    args.push(Argument::from(arg));
    Expression::CallExpression(CallExpression::boxed(
        SPAN,
        make_ident_expr(ast, Ident::from(helper), SPAN),
        None,
        args,
        false,
        ast,
    ))
}

fn make_var_decl<'a>(ast: &AstBuilder<'a>, name: Ident<'a>, init: Expression<'a>) -> Statement<'a> {
    let mut decls = ArenaVec::with_capacity_in(1, ast);
    decls.push(VariableDeclarator::new(
        SPAN,
        BindingPattern::BindingIdentifier(BindingIdentifier::boxed(SPAN, name, ast)),
        None,
        Some(init),
        false,
        ast,
    ));
    Statement::VariableDeclaration(VariableDeclaration::boxed(
        SPAN,
        VariableDeclarationKind::Var,
        decls,
        false,
        ast,
    ))
}

fn make_export_target<'a>(ast: &AstBuilder<'a>, exported: JSStr<'a>) -> AssignmentTarget<'a> {
    let obj = make_ident_expr(ast, Ident::from("exports"), SPAN);
    if let Some(s) = exported.as_str() {
        if is_valid_js_ident(s) {
            return AssignmentTarget::StaticMemberExpression(StaticMemberExpression::boxed(
                SPAN,
                obj,
                IdentifierName::new(SPAN, Ident::from(s), ast),
                false,
                ast,
            ));
        }
    }
    AssignmentTarget::ComputedMemberExpression(ComputedMemberExpression::boxed(
        SPAN,
        obj,
        Expression::StringLiteral(StringLiteral::boxed(SPAN, exported, None, ast)),
        false,
        ast,
    ))
}

fn make_export_assign_expr<'a>(
    ast: &AstBuilder<'a>,
    exported: JSStr<'a>,
    rhs: Expression<'a>,
) -> Statement<'a> {
    let lhs = make_export_target(ast, exported);
    Statement::ExpressionStatement(ExpressionStatement::boxed(
        SPAN,
        Expression::AssignmentExpression(AssignmentExpression::boxed(
            SPAN,
            AssignmentOperator::Assign,
            lhs,
            rhs,
            ast,
        )),
        ast,
    ))
}

fn make_export_assign_ident<'a>(
    ast: &AstBuilder<'a>,
    exported: JSStr<'a>,
    local: Ident<'a>,
) -> Statement<'a> {
    make_export_assign_expr(ast, exported, make_ident_expr(ast, local, SPAN))
}

fn make_esmodule_marker<'a>(ast: &AstBuilder<'a>) -> Statement<'a> {
    let mut props = ArenaVec::with_capacity_in(1, ast);
    props.push(ObjectPropertyKind::ObjectProperty(ObjectProperty::boxed(
        SPAN,
        PropertyKey::StaticIdentifier(IdentifierName::boxed(SPAN, Ident::from("value"), ast)),
        Expression::BooleanLiteral(BooleanLiteral::boxed(SPAN, true, ast)),
        false,
        ast,
    )));
    make_define_property_stmt(
        ast,
        Expression::StringLiteral(StringLiteral::boxed(
            SPAN,
            JSStr::from("__esModule"),
            None,
            ast,
        )),
        Expression::ObjectExpression(ObjectExpression::boxed(SPAN, props, ast)),
    )
}

fn make_define_getter<'a>(
    ast: &AstBuilder<'a>,
    exported: JSStr<'a>,
    value_expr: Expression<'a>,
) -> Statement<'a> {
    let mut ret_stmts = ArenaVec::with_capacity_in(1, ast);
    ret_stmts.push(Statement::ReturnStatement(ReturnStatement::boxed(
        SPAN,
        Some(value_expr),
        ast,
    )));
    let getter_fn = Expression::FunctionExpression(Function::boxed(
        SPAN,
        FunctionType::FunctionExpression,
        None,
        false,
        false,
        false,
        None,
        None,
        FormalParameters::boxed(
            SPAN,
            FormalParameterKind::FormalParameter,
            ArenaVec::new_in(ast),
            None,
            ast,
        ),
        None,
        Some(FunctionBody::boxed(SPAN, ArenaVec::new_in(ast), ret_stmts, ast)),
        ast,
    ));

    let mut props = ArenaVec::with_capacity_in(2, ast);
    props.push(ObjectPropertyKind::ObjectProperty(ObjectProperty::boxed(
        SPAN,
        PropertyKey::StaticIdentifier(IdentifierName::boxed(
            SPAN,
            Ident::from("enumerable"),
            ast,
        )),
        Expression::BooleanLiteral(BooleanLiteral::boxed(SPAN, true, ast)),
        false,
        ast,
    )));
    props.push(ObjectPropertyKind::ObjectProperty(ObjectProperty::boxed(
        SPAN,
        PropertyKey::StaticIdentifier(IdentifierName::boxed(SPAN, Ident::from("get"), ast)),
        getter_fn,
        false,
        ast,
    )));

    make_define_property_stmt(
        ast,
        Expression::StringLiteral(StringLiteral::boxed(SPAN, exported, None, ast)),
        Expression::ObjectExpression(ObjectExpression::boxed(SPAN, props, ast)),
    )
}

fn make_define_property_stmt<'a>(
    ast: &AstBuilder<'a>,
    key_expr: Expression<'a>,
    desc_expr: Expression<'a>,
) -> Statement<'a> {
    let callee = Expression::StaticMemberExpression(StaticMemberExpression::boxed(
        SPAN,
        make_ident_expr(ast, Ident::from("Object"), SPAN),
        IdentifierName::new(SPAN, Ident::from("defineProperty"), ast),
        false,
        ast,
    ));
    let mut args = ArenaVec::with_capacity_in(3, ast);
    args.push(Argument::from(make_ident_expr(
        ast,
        Ident::from("exports"),
        SPAN,
    )));
    args.push(Argument::from(key_expr));
    args.push(Argument::from(desc_expr));
    Statement::ExpressionStatement(ExpressionStatement::boxed(
        SPAN,
        Expression::CallExpression(CallExpression::boxed(SPAN, callee, None, args, false, ast)),
        ast,
    ))
}

/// Static string literal dynamic import:
/// `Promise.resolve().then(function () { return _interopRequireWildcard(require("./lit")); })`
fn make_static_dynamic_import_expr<'a>(
    ast: &AstBuilder<'a>,
    source_expr: Expression<'a>,
) -> Expression<'a> {
    let mut req_args = ArenaVec::with_capacity_in(1, ast);
    req_args.push(Argument::from(source_expr));
    let req_call = Expression::CallExpression(CallExpression::boxed(
        SPAN,
        make_ident_expr(ast, Ident::from("require"), SPAN),
        None,
        req_args,
        false,
        ast,
    ));
    let wc_call = make_helper_call(ast, "_interopRequireWildcard", req_call);

    let mut ret_stmts = ArenaVec::with_capacity_in(1, ast);
    ret_stmts.push(Statement::ReturnStatement(ReturnStatement::boxed(
        SPAN,
        Some(wc_call),
        ast,
    )));
    let cb = Expression::FunctionExpression(Function::boxed(
        SPAN,
        FunctionType::FunctionExpression,
        None,
        false,
        false,
        false,
        None,
        None,
        FormalParameters::boxed(
            SPAN,
            FormalParameterKind::FormalParameter,
            ArenaVec::new_in(ast),
            None,
            ast,
        ),
        None,
        Some(FunctionBody::boxed(SPAN, ArenaVec::new_in(ast), ret_stmts, ast)),
        ast,
    ));

    let resolve_call = Expression::CallExpression(CallExpression::boxed(
        SPAN,
        Expression::StaticMemberExpression(StaticMemberExpression::boxed(
            SPAN,
            make_ident_expr(ast, Ident::from("Promise"), SPAN),
            IdentifierName::new(SPAN, Ident::from("resolve"), ast),
            false,
            ast,
        )),
        None,
        ArenaVec::new_in(ast),
        false,
        ast,
    ));
    let then_callee = Expression::StaticMemberExpression(StaticMemberExpression::boxed(
        SPAN,
        resolve_call,
        IdentifierName::new(SPAN, Ident::from("then"), ast),
        false,
        ast,
    ));
    let mut then_args = ArenaVec::with_capacity_in(1, ast);
    then_args.push(Argument::from(cb));
    Expression::CallExpression(CallExpression::boxed(
        SPAN,
        then_callee,
        None,
        then_args,
        false,
        ast,
    ))
}

/// Non-literal dynamic import: evaluates `source_expr` synchronously in the outer scope
/// (preserving `this`, `arguments`, `await`, `super`, and evaluation order):
/// `Promise.resolve(expr).then(function (_s) { return _interopRequireWildcard(require(`${_s}`)); })`
fn make_expr_dynamic_import_expr<'a>(
    ast: &AstBuilder<'a>,
    source_expr: Expression<'a>,
) -> Expression<'a> {
    let param_ident = Ident::from("_s");

    let mut quasis = ArenaVec::with_capacity_in(2, ast);
    quasis.push(TemplateElement::new(
        SPAN,
        TemplateElementValue {
            raw: Str::from(""),
            cooked: Some(JSStr::from("")),
        },
        false,
        ast,
    ));
    quasis.push(TemplateElement::new(
        SPAN,
        TemplateElementValue {
            raw: Str::from(""),
            cooked: Some(JSStr::from("")),
        },
        true,
        ast,
    ));
    let mut exprs = ArenaVec::with_capacity_in(1, ast);
    exprs.push(make_ident_expr(ast, param_ident, SPAN));
    let tpl = Expression::TemplateLiteral(TemplateLiteral::boxed(SPAN, quasis, exprs, ast));

    let mut req_args = ArenaVec::with_capacity_in(1, ast);
    req_args.push(Argument::from(tpl));
    let req_call = Expression::CallExpression(CallExpression::boxed(
        SPAN,
        make_ident_expr(ast, Ident::from("require"), SPAN),
        None,
        req_args,
        false,
        ast,
    ));
    let wc_call = make_helper_call(ast, "_interopRequireWildcard", req_call);

    let mut ret_stmts = ArenaVec::with_capacity_in(1, ast);
    ret_stmts.push(Statement::ReturnStatement(ReturnStatement::boxed(
        SPAN,
        Some(wc_call),
        ast,
    )));

    let mut params = ArenaVec::with_capacity_in(1, ast);
    params.push(FormalParameter::new(
        SPAN,
        ArenaVec::new_in(ast),
        BindingPattern::BindingIdentifier(BindingIdentifier::boxed(SPAN, param_ident, ast)),
        None,
        None,
        false,
        None,
        false,
        false,
        ast,
    ));

    let cb = Expression::FunctionExpression(Function::boxed(
        SPAN,
        FunctionType::FunctionExpression,
        None,
        false,
        false,
        false,
        None,
        None,
        FormalParameters::boxed(SPAN, FormalParameterKind::FormalParameter, params, None, ast),
        None,
        Some(FunctionBody::boxed(SPAN, ArenaVec::new_in(ast), ret_stmts, ast)),
        ast,
    ));

    let mut resolve_args = ArenaVec::with_capacity_in(1, ast);
    resolve_args.push(Argument::from(source_expr));
    let resolve_call = Expression::CallExpression(CallExpression::boxed(
        SPAN,
        Expression::StaticMemberExpression(StaticMemberExpression::boxed(
            SPAN,
            make_ident_expr(ast, Ident::from("Promise"), SPAN),
            IdentifierName::new(SPAN, Ident::from("resolve"), ast),
            false,
            ast,
        )),
        None,
        resolve_args,
        false,
        ast,
    ));
    let then_callee = Expression::StaticMemberExpression(StaticMemberExpression::boxed(
        SPAN,
        resolve_call,
        IdentifierName::new(SPAN, Ident::from("then"), ast),
        false,
        ast,
    ));
    let mut then_args = ArenaVec::with_capacity_in(1, ast);
    then_args.push(Argument::from(cb));
    Expression::CallExpression(CallExpression::boxed(
        SPAN,
        then_callee,
        None,
        then_args,
        false,
        ast,
    ))
}

fn make_star_export_stmt<'a>(ast: &AstBuilder<'a>, var_name: Ident<'a>) -> Statement<'a> {
    // if (var_name != null) {
    //   Object.keys(var_name).forEach(function (key) {
    //     if (key === "default" || key === "__esModule") return;
    //     if (Object.prototype.hasOwnProperty.call(exports, key)) return;
    //     Object.defineProperty(exports, key, { enumerable: true, get: function () { return var_name[key]; } });
    //   });
    // }
    let key_ident = Ident::from("key");

    let eq_default = Expression::BinaryExpression(BinaryExpression::boxed(
        SPAN,
        make_ident_expr(ast, key_ident, SPAN),
        BinaryOperator::StrictEquality,
        Expression::StringLiteral(StringLiteral::boxed(
            SPAN,
            JSStr::from("default"),
            None,
            ast,
        )),
        ast,
    ));
    let eq_esmod = Expression::BinaryExpression(BinaryExpression::boxed(
        SPAN,
        make_ident_expr(ast, key_ident, SPAN),
        BinaryOperator::StrictEquality,
        Expression::StringLiteral(StringLiteral::boxed(
            SPAN,
            JSStr::from("__esModule"),
            None,
            ast,
        )),
        ast,
    ));
    let if1 = Statement::IfStatement(IfStatement::boxed(
        SPAN,
        Expression::LogicalExpression(LogicalExpression::boxed(
            SPAN,
            eq_default,
            LogicalOperator::Or,
            eq_esmod,
            ast,
        )),
        Statement::ReturnStatement(ReturnStatement::boxed(SPAN, None, ast)),
        None,
        ast,
    ));

    let hop_callee = Expression::StaticMemberExpression(StaticMemberExpression::boxed(
        SPAN,
        Expression::StaticMemberExpression(StaticMemberExpression::boxed(
            SPAN,
            Expression::StaticMemberExpression(StaticMemberExpression::boxed(
                SPAN,
                make_ident_expr(ast, Ident::from("Object"), SPAN),
                IdentifierName::new(SPAN, Ident::from("prototype"), ast),
                false,
                ast,
            )),
            IdentifierName::new(SPAN, Ident::from("hasOwnProperty"), ast),
            false,
            ast,
        )),
        IdentifierName::new(SPAN, Ident::from("call"), ast),
        false,
        ast,
    ));
    let mut hop_args = ArenaVec::with_capacity_in(2, ast);
    hop_args.push(Argument::from(make_ident_expr(
        ast,
        Ident::from("exports"),
        SPAN,
    )));
    hop_args.push(Argument::from(make_ident_expr(ast, key_ident, SPAN)));
    let if2 = Statement::IfStatement(IfStatement::boxed(
        SPAN,
        Expression::CallExpression(CallExpression::boxed(
            SPAN, hop_callee, None, hop_args, false, ast,
        )),
        Statement::ReturnStatement(ReturnStatement::boxed(SPAN, None, ast)),
        None,
        ast,
    ));

    let val_expr = Expression::ComputedMemberExpression(ComputedMemberExpression::boxed(
        SPAN,
        make_ident_expr(ast, var_name, SPAN),
        make_ident_expr(ast, key_ident, SPAN),
        false,
        ast,
    ));
    let mut ret_stmts = ArenaVec::with_capacity_in(1, ast);
    ret_stmts.push(Statement::ReturnStatement(ReturnStatement::boxed(
        SPAN,
        Some(val_expr),
        ast,
    )));
    let getter_fn = Expression::FunctionExpression(Function::boxed(
        SPAN,
        FunctionType::FunctionExpression,
        None,
        false,
        false,
        false,
        None,
        None,
        FormalParameters::boxed(
            SPAN,
            FormalParameterKind::FormalParameter,
            ArenaVec::new_in(ast),
            None,
            ast,
        ),
        None,
        Some(FunctionBody::boxed(SPAN, ArenaVec::new_in(ast), ret_stmts, ast)),
        ast,
    ));
    let mut desc_props = ArenaVec::with_capacity_in(2, ast);
    desc_props.push(ObjectPropertyKind::ObjectProperty(ObjectProperty::boxed(
        SPAN,
        PropertyKey::StaticIdentifier(IdentifierName::boxed(
            SPAN,
            Ident::from("enumerable"),
            ast,
        )),
        Expression::BooleanLiteral(BooleanLiteral::boxed(SPAN, true, ast)),
        false,
        ast,
    )));
    desc_props.push(ObjectPropertyKind::ObjectProperty(ObjectProperty::boxed(
        SPAN,
        PropertyKey::StaticIdentifier(IdentifierName::boxed(SPAN, Ident::from("get"), ast)),
        getter_fn,
        false,
        ast,
    )));
    let def_stmt = make_define_property_stmt(
        ast,
        make_ident_expr(ast, key_ident, SPAN),
        Expression::ObjectExpression(ObjectExpression::boxed(SPAN, desc_props, ast)),
    );

    let mut body_stmts = ArenaVec::with_capacity_in(3, ast);
    body_stmts.push(if1);
    body_stmts.push(if2);
    body_stmts.push(def_stmt);

    let mut params = ArenaVec::with_capacity_in(1, ast);
    params.push(FormalParameter::new(
        SPAN,
        ArenaVec::new_in(ast),
        BindingPattern::BindingIdentifier(BindingIdentifier::boxed(SPAN, key_ident, ast)),
        None,
        None,
        false,
        None,
        false,
        false,
        ast,
    ));
    let cb = Expression::FunctionExpression(Function::boxed(
        SPAN,
        FunctionType::FunctionExpression,
        None,
        false,
        false,
        false,
        None,
        None,
        FormalParameters::boxed(SPAN, FormalParameterKind::FormalParameter, params, None, ast),
        None,
        Some(FunctionBody::boxed(SPAN, ArenaVec::new_in(ast), body_stmts, ast)),
        ast,
    ));

    let mut keys_args = ArenaVec::with_capacity_in(1, ast);
    keys_args.push(Argument::from(make_ident_expr(ast, var_name, SPAN)));
    let keys_call = Expression::CallExpression(CallExpression::boxed(
        SPAN,
        Expression::StaticMemberExpression(StaticMemberExpression::boxed(
            SPAN,
            make_ident_expr(ast, Ident::from("Object"), SPAN),
            IdentifierName::new(SPAN, Ident::from("keys"), ast),
            false,
            ast,
        )),
        None,
        keys_args,
        false,
        ast,
    ));
    let mut fe_args = ArenaVec::with_capacity_in(1, ast);
    fe_args.push(Argument::from(cb));
    let foreach_stmt = Statement::ExpressionStatement(ExpressionStatement::boxed(
        SPAN,
        Expression::CallExpression(CallExpression::boxed(
            SPAN,
            Expression::StaticMemberExpression(StaticMemberExpression::boxed(
                SPAN,
                keys_call,
                IdentifierName::new(SPAN, Ident::from("forEach"), ast),
                false,
                ast,
            )),
            None,
            fe_args,
            false,
            ast,
        )),
        ast,
    ));

    let guard_test = Expression::BinaryExpression(BinaryExpression::boxed(
        SPAN,
        make_ident_expr(ast, var_name, SPAN),
        BinaryOperator::Inequality,
        Expression::NullLiteral(NullLiteral::boxed(SPAN, ast)),
        ast,
    ));
    Statement::IfStatement(IfStatement::boxed(SPAN, guard_test, foreach_stmt, None, ast))
}

fn collect_binding_symbols<'a>(pat: &BindingPattern<'a>, out: &mut impl FnMut(Ident<'a>, SymbolId)) {
    match pat {
        BindingPattern::BindingIdentifier(id) => {
            if let Some(sym) = id.symbol_id.get() {
                out(id.name, sym);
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

fn module_export_name_js<'a>(name: &ModuleExportName<'a>) -> JSStr<'a> {
    match name {
        ModuleExportName::IdentifierName(id) => JSStr::from(id.name.as_str()),
        ModuleExportName::IdentifierReference(id) => JSStr::from(id.name.as_str()),
        ModuleExportName::StringLiteral(s) => s.value,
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
