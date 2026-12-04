//! Inline runtime helpers for `HelperLoaderMode::External` (`babelHelpers.*`).
//!
//! Only helpers actually recorded in `TransformerReturn::helpers_used` are emitted
//! into a compiled file, keeping 99%+ of files completely free of helper boilerplate
//! while guaranteeing self-contained execution (no `@oxc-project/runtime` CDN dep).

use std::collections::BTreeSet;

pub fn emit_inline_helpers(used_helper_names: &BTreeSet<String>) -> Result<String, String> {
    if used_helper_names.is_empty() {
        return Ok(String::new());
    }

    let mut needed: BTreeSet<&str> = BTreeSet::new();
    for name in used_helper_names {
        add_with_deps(name.as_str(), &mut needed);
    }

    let mut out = String::from("var babelHelpers = {\n");
    for name in needed {
        let Some(body) = helper_body(name) else {
            return Err(format!("Unsupported runtime helper: babelHelpers.{name}"));
        };
        out.push_str("  ");
        out.push_str(name);
        out.push_str(": ");
        out.push_str(body);
        out.push_str(",\n");
    }
    out.push_str("};\n");
    Ok(out)
}

fn add_with_deps<'a>(name: &'a str, out: &mut BTreeSet<&'a str>) {
    if !out.insert(name) {
        return;
    }
    match name {
        "defineProperty" => add_with_deps("toPropertyKey", out),
        "objectSpread2" => add_with_deps("defineProperty", out),
        "objectWithoutProperties" => add_with_deps("objectWithoutPropertiesLoose", out),
        _ => {}
    }
}

fn helper_body(name: &str) -> Option<&'static str> {
    match name {
        "usingCtx" => Some(
            r#"function _usingCtx() {
  var r = "function" == typeof SuppressedError ? SuppressedError : function (r, e) {
    var n = Error();
    return n.name = "SuppressedError", n.error = r, n.suppressed = e, n;
  };
  var e = {}, n = [];
  function using(r, e) {
    if (null != e) {
      if (Object(e) !== e) throw new TypeError("using declarations can only be used with objects, functions, null, or undefined.");
      if (r) var o = e[Symbol.asyncDispose || Symbol.for("Symbol.asyncDispose")];
      if (void 0 === o && (o = e[Symbol.dispose || Symbol.for("Symbol.dispose")], r)) var t = o;
      if ("function" != typeof o) throw new TypeError("Object is not disposable.");
      t && (o = function () { try { t.call(e); } catch (r) { return Promise.reject(r); } });
      n.push({ v: e, d: o, a: r });
    } else r && n.push({ d: e, a: r });
    return e;
  }
  return {
    e: e,
    u: using.bind(null, !1),
    a: using.bind(null, !0),
    d: function () {
      var o, t = this.e, s = 0;
      function next() {
        for (; o = n.pop();) try {
          if (!o.a && 1 === s) return s = 0, n.push(o), Promise.resolve().then(next);
          if (o.d) {
            var r = o.d.call(o.v);
            if (o.a) return s |= 2, Promise.resolve(r).then(next, err);
          } else s |= 1;
        } catch (r) { return err(r); }
        if (1 === s) return t !== e ? Promise.reject(t) : Promise.resolve();
        if (t !== e) throw t;
      }
      function err(n) { return t = t !== e ? new r(n, t) : n, next(); }
      return next();
    }
  };
}"#,
        ),
        "toPropertyKey" => Some(
            r#"function (t) {
  var i = (function (t, r) {
    if ("object" != typeof t || !t) return t;
    var e = t[Symbol.toPrimitive];
    if (void 0 !== e) {
      var i = e.call(t, r || "default");
      if ("object" != typeof i) return i;
      throw new TypeError("@@toPrimitive must return a primitive value.");
    }
    return ("string" === r ? String : Number)(t);
  })(t, "string");
  return "symbol" == typeof i ? i : i + "";
}"#,
        ),
        "defineProperty" => Some(
            r#"function (e, r, t) {
  return (r = babelHelpers.toPropertyKey(r)) in e ? Object.defineProperty(e, r, { value: t, enumerable: !0, configurable: !0, writable: !0 }) : e[r] = t, e;
}"#,
        ),
        "extends" => Some(
            r#"function () {
  return Object.assign.apply(Object, arguments);
}"#,
        ),
        "objectSpread2" => Some(
            r#"function (e) {
  for (var r = 1; r < arguments.length; r++) {
    var t = null != arguments[r] ? arguments[r] : {};
    var o = Object.keys(Object(t));
    if ("function" == typeof Object.getOwnPropertySymbols) {
      o.push.apply(o, Object.getOwnPropertySymbols(t).filter(function (e) { return Object.getOwnPropertyDescriptor(t, e).enumerable; }));
    }
    o.forEach(function (r) { babelHelpers.defineProperty(e, r, t[r]); });
  }
  return e;
}"#,
        ),
        "objectWithoutPropertiesLoose" => Some(
            r#"function (r, e) {
  if (null == r) return {};
  var t = {};
  for (var n in r) if ({}.hasOwnProperty.call(r, n)) {
    if (-1 !== e.indexOf(n)) continue;
    t[n] = r[n];
  }
  return t;
}"#,
        ),
        "objectWithoutProperties" => Some(
            r#"function (e, t) {
  if (null == e) return {};
  var o, r, i = babelHelpers.objectWithoutPropertiesLoose(e, t);
  if (Object.getOwnPropertySymbols) {
    var n = Object.getOwnPropertySymbols(e);
    for (r = 0; r < n.length; r++) o = n[r], -1 === t.indexOf(o) && {}.propertyIsEnumerable.call(e, o) && (i[o] = e[o]);
  }
  return i;
}"#,
        ),
        "objectDestructuringEmpty" => Some(
            r#"function (t) { if (null == t) throw new TypeError("Cannot destructure " + t); }"#,
        ),
        "asyncToGenerator" => Some(
            r#"function (n) {
  return function () {
    var t = this, e = arguments;
    return new Promise(function (r, o) {
      var a = n.apply(t, e);
      function step(n, e) {
        try { var i = a[n](e), c = i.value; } catch (n) { return void o(n); }
        i.done ? r(c) : Promise.resolve(c).then(function (n) { step("next", n); }, function (n) { step("throw", n); });
      }
      step("next");
    });
  };
}"#,
        ),
        "setFunctionName" => Some(
            r#"function (e, t, n) {
  "symbol" == typeof t && (t = (t = t.description) ? "[" + t + "]" : "");
  return Object.defineProperty(e, "name", { configurable: !0, value: n ? "".concat(n, " ", t) : t });
}"#,
        ),
        "taggedTemplateLiteral" => Some(
            r#"function (e, t) {
  return t || (t = e.slice(0)), Object.freeze(Object.defineProperties(e, { raw: { value: Object.freeze(t) } }));
}"#,
        ),
        "readOnlyError" => Some(
            r#"function (r) { throw new TypeError('"' + r + '" is read-only'); }"#,
        ),
        "writeOnlyError" => Some(
            r#"function (r) { throw new TypeError('"' + r + '" is write-only'); }"#,
        ),
        "checkInRHS" => Some(
            r#"function (e) { if (Object(e) !== e) throw TypeError("right-hand side of 'in' should be an object, got " + (null !== e ? typeof e : "null")); return e; }"#,
        ),
        "assertClassBrand" => Some(
            r#"function (e, t, n) { if ("function" == typeof e ? e === t : e.has(t)) return arguments.length < 3 ? t : n; throw new TypeError("Private element is not present on this object"); }"#,
        ),
        "classPrivateFieldInitSpec" => Some(
            r#"function (e, t, a) { if (t.has(e)) throw new TypeError("Cannot initialize the same private elements twice on an object"); t.set(e, a); }"#,
        ),
        "classPrivateMethodInitSpec" => Some(
            r#"function (e, a) { if (a.has(e)) throw new TypeError("Cannot initialize the same private elements twice on an object"); a.add(e); }"#,
        ),
        "classPrivateFieldGet2" => Some(
            r#"function (s, a) { if (!s.has(a)) throw new TypeError("attempted to get private field on non-instance"); return s.get(a); }"#,
        ),
        "classPrivateFieldSet2" => Some(
            r#"function (s, a, r) { if (!s.has(a)) throw new TypeError("attempted to set private field on non-instance"); return s.set(a, r), r; }"#,
        ),
        "decorate" => Some(
            r#"function (decorators, target, key, desc) {
  var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
  for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
  return c > 3 && r && Object.defineProperty(target, key, r), r;
}"#,
        ),
        "decorateParam" => Some(
            r#"function (paramIndex, decorator) { return function (target, key) { decorator(target, key, paramIndex); }; }"#,
        ),
        "decorateMetadata" => Some(
            r#"function (k, v) { if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v); }"#,
        ),
        _ => None,
    }
}
