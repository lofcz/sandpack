"use strict";var _csbRefreshUtils = require("/node_modules/__csb_bust/refresh-helper.js");var prevRefreshReg = window.$RefreshReg$;var prevRefreshSig = window.$RefreshSig$;_csbRefreshUtils.prelude(module);
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.default = MDXContent;
var _ir_m0 = require("@immediately-run/sdk/MDXProvider");
var _ir_m1 = require("react/jsx-runtime");
function _createMdxContent(props) {
	const _components = {
		a: "a",
		code: "code",
		h1: "h1",
		p: "p",
		strong: "strong",
		table: "table",
		tbody: "tbody",
		td: "td",
		th: "th",
		thead: "thead",
		tr: "tr",
		...(0, _ir_m0.useMDXComponents)(),
		...props.components
	}, { HeadingAnchor, WikiLink } = _components;
	if (!HeadingAnchor) _missingMdxReference("HeadingAnchor", true);
	if (!WikiLink) _missingMdxReference("WikiLink", true);
	return /* @__PURE__ */ (0, _ir_m1.jsxs)(_ir_m1.Fragment, { children: [
		/* @__PURE__ */ (0, _ir_m1.jsxs)(_components.h1, {
			id: "wikilinks",
			children: [/* @__PURE__ */ (0, _ir_m1.jsx)(HeadingAnchor, { id: "wikilinks" }), "WikiLinks"]
		}),
		"\n",
		/* @__PURE__ */ (0, _ir_m1.jsxs)(_components.p, { children: [
			"A bare relative link ",
			/* @__PURE__ */ (0, _ir_m1.jsx)(WikiLink, { target: "another.mdx" }),
			" and a nested one ",
			/* @__PURE__ */ (0, _ir_m1.jsx)(WikiLink, { target: "sub/dir/page.mdx" }),
			"."
		] }),
		"\n",
		/* @__PURE__ */ (0, _ir_m1.jsxs)(_components.p, { children: [
			"An explicit label: ",
			/* @__PURE__ */ (0, _ir_m1.jsx)(WikiLink, {
				target: "target.mdx",
				label: "My Favorite Link"
			}),
			"."
		] }),
		"\n",
		/* @__PURE__ */ (0, _ir_m1.jsxs)(_components.p, { children: [
			"An absolute target ",
			/* @__PURE__ */ (0, _ir_m1.jsx)(WikiLink, { target: "/app/docs/absolute/link.mdx" }),
			" taken verbatim."
		] }),
		"\n",
		/* @__PURE__ */ (0, _ir_m1.jsxs)(_components.p, { children: [
			"Two on one line: ",
			/* @__PURE__ */ (0, _ir_m1.jsx)(WikiLink, { target: "a.mdx" }),
			" and ",
			/* @__PURE__ */ (0, _ir_m1.jsx)(WikiLink, { target: "b.mdx" }),
			"."
		] }),
		"\n",
		/* @__PURE__ */ (0, _ir_m1.jsxs)(_components.p, { children: [
			"A wiki-link inside ",
			/* @__PURE__ */ (0, _ir_m1.jsx)(_components.strong, { children: /* @__PURE__ */ (0, _ir_m1.jsx)(WikiLink, { target: "bold.mdx" }) }),
			" phrasing."
		] }),
		"\n",
		/* @__PURE__ */ (0, _ir_m1.jsxs)(_components.table, { children: [/* @__PURE__ */ (0, _ir_m1.jsx)(_components.thead, { children: /* @__PURE__ */ (0, _ir_m1.jsxs)(_components.tr, { children: [/* @__PURE__ */ (0, _ir_m1.jsx)(_components.th, { children: "Column" }), /* @__PURE__ */ (0, _ir_m1.jsx)(_components.th, { children: "Link" })] }) }), /* @__PURE__ */ (0, _ir_m1.jsx)(_components.tbody, { children: /* @__PURE__ */ (0, _ir_m1.jsxs)(_components.tr, { children: [/* @__PURE__ */ (0, _ir_m1.jsx)(_components.td, { children: "row" }), /* @__PURE__ */ (0, _ir_m1.jsx)(_components.td, { children: /* @__PURE__ */ (0, _ir_m1.jsx)(WikiLink, {
			target: "celltarget.mdx",
			label: "label"
		}) })] }) })] }),
		"\n",
		/* @__PURE__ */ (0, _ir_m1.jsxs)(_components.p, { children: [
			"An ordinary ",
			/* @__PURE__ */ (0, _ir_m1.jsx)(_components.a, {
				href: "https://example.com",
				children: "markdown link"
			}),
			" is untouched, and ",
			/* @__PURE__ */ (0, _ir_m1.jsx)(_components.code, { children: "[[code]]" }),
			" in\nan inline code span stays literal."
		] })
	] });
}
function MDXContent(props = {}) {
	const { wrapper: MDXLayout } = {
		...(0, _ir_m0.useMDXComponents)(),
		...props.components
	};
	return MDXLayout ? /* @__PURE__ */ (0, _ir_m1.jsx)(MDXLayout, {
		...props,
		children: /* @__PURE__ */ (0, _ir_m1.jsx)(_createMdxContent, { ...props })
	}) : _createMdxContent(props);
}
_c = MDXContent;
function _missingMdxReference(id, component, place) {
	throw new Error("Expected " + (component ? "component" : "object") + " `" + id + "` to be defined: you likely forgot to import, pass, or provide it." + (place ? "\nIt’s referenced in your code at `" + place + "` in `/app/content/wikilink.mdx`" : ""));
}
var _c;
$RefreshReg$(_c, "MDXContent");


_csbRefreshUtils.postlude(module);
window.$RefreshReg$ = prevRefreshReg;
window.$RefreshSig$ = prevRefreshSig;
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJuYW1lcyI6WyJfcHJvdmlkZUNvbXBvbmVudHMiXSwic291cmNlcyI6WyIvYXBwL2NvbnRlbnQvd2lraWxpbmsubWR4Il0sInNvdXJjZXNDb250ZW50IjpbIi8qQGpzeFJ1bnRpbWUgYXV0b21hdGljKi9cbi8qQGpzeEltcG9ydFNvdXJjZSByZWFjdCovXG5pbXBvcnQge3VzZU1EWENvbXBvbmVudHMgYXMgX3Byb3ZpZGVDb21wb25lbnRzfSBmcm9tIFwiQGltbWVkaWF0ZWx5LXJ1bi9zZGsvTURYUHJvdmlkZXJcIjtcbmZ1bmN0aW9uIF9jcmVhdGVNZHhDb250ZW50KHByb3BzKSB7XG4gIGNvbnN0IF9jb21wb25lbnRzID0ge1xuICAgIGE6IFwiYVwiLFxuICAgIGNvZGU6IFwiY29kZVwiLFxuICAgIGgxOiBcImgxXCIsXG4gICAgcDogXCJwXCIsXG4gICAgc3Ryb25nOiBcInN0cm9uZ1wiLFxuICAgIHRhYmxlOiBcInRhYmxlXCIsXG4gICAgdGJvZHk6IFwidGJvZHlcIixcbiAgICB0ZDogXCJ0ZFwiLFxuICAgIHRoOiBcInRoXCIsXG4gICAgdGhlYWQ6IFwidGhlYWRcIixcbiAgICB0cjogXCJ0clwiLFxuICAgIC4uLl9wcm92aWRlQ29tcG9uZW50cygpLFxuICAgIC4uLnByb3BzLmNvbXBvbmVudHNcbiAgfSwge0hlYWRpbmdBbmNob3IsIFdpa2lMaW5rfSA9IF9jb21wb25lbnRzO1xuICBpZiAoIUhlYWRpbmdBbmNob3IpIF9taXNzaW5nTWR4UmVmZXJlbmNlKFwiSGVhZGluZ0FuY2hvclwiLCB0cnVlKTtcbiAgaWYgKCFXaWtpTGluaykgX21pc3NpbmdNZHhSZWZlcmVuY2UoXCJXaWtpTGlua1wiLCB0cnVlKTtcbiAgcmV0dXJuIDw+PF9jb21wb25lbnRzLmgxIGlkPVwid2lraWxpbmtzXCI+PEhlYWRpbmdBbmNob3IgaWQ9XCJ3aWtpbGlua3NcIiAvPntcIldpa2lMaW5rc1wifTwvX2NvbXBvbmVudHMuaDE+e1wiXFxuXCJ9PF9jb21wb25lbnRzLnA+e1wiQSBiYXJlIHJlbGF0aXZlIGxpbmsgXCJ9PFdpa2lMaW5rIHRhcmdldD1cImFub3RoZXIubWR4XCIgLz57XCIgYW5kIGEgbmVzdGVkIG9uZSBcIn08V2lraUxpbmsgdGFyZ2V0PVwic3ViL2Rpci9wYWdlLm1keFwiIC8+e1wiLlwifTwvX2NvbXBvbmVudHMucD57XCJcXG5cIn08X2NvbXBvbmVudHMucD57XCJBbiBleHBsaWNpdCBsYWJlbDogXCJ9PFdpa2lMaW5rIHRhcmdldD1cInRhcmdldC5tZHhcIiBsYWJlbD1cIk15IEZhdm9yaXRlIExpbmtcIiAvPntcIi5cIn08L19jb21wb25lbnRzLnA+e1wiXFxuXCJ9PF9jb21wb25lbnRzLnA+e1wiQW4gYWJzb2x1dGUgdGFyZ2V0IFwifTxXaWtpTGluayB0YXJnZXQ9XCIvYXBwL2RvY3MvYWJzb2x1dGUvbGluay5tZHhcIiAvPntcIiB0YWtlbiB2ZXJiYXRpbS5cIn08L19jb21wb25lbnRzLnA+e1wiXFxuXCJ9PF9jb21wb25lbnRzLnA+e1wiVHdvIG9uIG9uZSBsaW5lOiBcIn08V2lraUxpbmsgdGFyZ2V0PVwiYS5tZHhcIiAvPntcIiBhbmQgXCJ9PFdpa2lMaW5rIHRhcmdldD1cImIubWR4XCIgLz57XCIuXCJ9PC9fY29tcG9uZW50cy5wPntcIlxcblwifTxfY29tcG9uZW50cy5wPntcIkEgd2lraS1saW5rIGluc2lkZSBcIn08X2NvbXBvbmVudHMuc3Ryb25nPjxXaWtpTGluayB0YXJnZXQ9XCJib2xkLm1keFwiIC8+PC9fY29tcG9uZW50cy5zdHJvbmc+e1wiIHBocmFzaW5nLlwifTwvX2NvbXBvbmVudHMucD57XCJcXG5cIn08X2NvbXBvbmVudHMudGFibGU+PF9jb21wb25lbnRzLnRoZWFkPjxfY29tcG9uZW50cy50cj48X2NvbXBvbmVudHMudGg+e1wiQ29sdW1uXCJ9PC9fY29tcG9uZW50cy50aD48X2NvbXBvbmVudHMudGg+e1wiTGlua1wifTwvX2NvbXBvbmVudHMudGg+PC9fY29tcG9uZW50cy50cj48L19jb21wb25lbnRzLnRoZWFkPjxfY29tcG9uZW50cy50Ym9keT48X2NvbXBvbmVudHMudHI+PF9jb21wb25lbnRzLnRkPntcInJvd1wifTwvX2NvbXBvbmVudHMudGQ+PF9jb21wb25lbnRzLnRkPjxXaWtpTGluayB0YXJnZXQ9XCJjZWxsdGFyZ2V0Lm1keFwiIGxhYmVsPVwibGFiZWxcIiAvPjwvX2NvbXBvbmVudHMudGQ+PC9fY29tcG9uZW50cy50cj48L19jb21wb25lbnRzLnRib2R5PjwvX2NvbXBvbmVudHMudGFibGU+e1wiXFxuXCJ9PF9jb21wb25lbnRzLnA+e1wiQW4gb3JkaW5hcnkgXCJ9PF9jb21wb25lbnRzLmEgaHJlZj1cImh0dHBzOi8vZXhhbXBsZS5jb21cIj57XCJtYXJrZG93biBsaW5rXCJ9PC9fY29tcG9uZW50cy5hPntcIiBpcyB1bnRvdWNoZWQsIGFuZCBcIn08X2NvbXBvbmVudHMuY29kZT57XCJbW2NvZGVdXVwifTwvX2NvbXBvbmVudHMuY29kZT57XCIgaW5cXG5hbiBpbmxpbmUgY29kZSBzcGFuIHN0YXlzIGxpdGVyYWwuXCJ9PC9fY29tcG9uZW50cy5wPjwvPjtcbn1cbmV4cG9ydCBkZWZhdWx0IGZ1bmN0aW9uIE1EWENvbnRlbnQocHJvcHMgPSB7fSkge1xuICBjb25zdCB7d3JhcHBlcjogTURYTGF5b3V0fSA9IHtcbiAgICAuLi5fcHJvdmlkZUNvbXBvbmVudHMoKSxcbiAgICAuLi5wcm9wcy5jb21wb25lbnRzXG4gIH07XG4gIHJldHVybiBNRFhMYXlvdXQgPyA8TURYTGF5b3V0IHsuLi5wcm9wc30+PF9jcmVhdGVNZHhDb250ZW50IHsuLi5wcm9wc30gLz48L01EWExheW91dD4gOiBfY3JlYXRlTWR4Q29udGVudChwcm9wcyk7XG59XG5mdW5jdGlvbiBfbWlzc2luZ01keFJlZmVyZW5jZShpZCwgY29tcG9uZW50LCBwbGFjZSkge1xuICB0aHJvdyBuZXcgRXJyb3IoXCJFeHBlY3RlZCBcIiArIChjb21wb25lbnQgPyBcImNvbXBvbmVudFwiIDogXCJvYmplY3RcIikgKyBcIiBgXCIgKyBpZCArIFwiYCB0byBiZSBkZWZpbmVkOiB5b3UgbGlrZWx5IGZvcmdvdCB0byBpbXBvcnQsIHBhc3MsIG9yIHByb3ZpZGUgaXQuXCIgKyAocGxhY2UgPyBcIlxcbkl04oCZcyByZWZlcmVuY2VkIGluIHlvdXIgY29kZSBhdCBgXCIgKyBwbGFjZSArIFwiYCBpbiBgL2FwcC9jb250ZW50L3dpa2lsaW5rLm1keGBcIiA6IFwiXCIpKTtcbn1cbiJdLCJtYXBwaW5ncyI6Ijs7Ozs7O0FBR0EsU0FBUyxrQkFBa0IsT0FBTztDQUNoQyxNQUFNLGNBQWM7RUFDbEIsR0FBRztFQUNILE1BQU07RUFDTixJQUFJO0VBQ0osR0FBRztFQUNILFFBQVE7RUFDUixPQUFPO0VBQ1AsT0FBTztFQUNQLElBQUk7RUFDSixJQUFJO0VBQ0osT0FBTztFQUNQLElBQUk7RUFDSixJQUFHQSwyQkFBa0IsQ0FBQztFQUN0QixHQUFHLE1BQU07Q0FDWCxHQUFHLEVBQUMsZUFBZSxhQUFZO0NBQy9CLElBQUksQ0FBQyxlQUFlLHFCQUFxQixpQkFBaUIsSUFBSTtDQUM5RCxJQUFJLENBQUMsVUFBVSxxQkFBcUIsWUFBWSxJQUFJO0NBQ3BELE9BQU87RUFBRSxpQ0FBQyxZQUFZLElBQWI7R0FBZ0IsSUFBRzthQUFuQixDQUErQixnQ0FBQyxlQUFELEVBQWUsSUFBRyxZQUFhLElBQUUsV0FBNEI7O0VBQUU7RUFBSyxpQ0FBQyxZQUFZLEdBQWI7R0FBZ0I7R0FBd0IsZ0NBQUMsVUFBRCxFQUFVLFFBQU8sY0FBZTtHQUFFO0dBQXFCLGdDQUFDLFVBQUQsRUFBVSxRQUFPLG1CQUFvQjtHQUFFO0VBQW1CO0VBQUU7RUFBSyxpQ0FBQyxZQUFZLEdBQWI7R0FBZ0I7R0FBc0IsZ0NBQUMsVUFBRDtJQUFVLFFBQU87SUFBYSxPQUFNO0dBQW9CO0dBQUU7RUFBbUI7RUFBRTtFQUFLLGlDQUFDLFlBQVksR0FBYjtHQUFnQjtHQUFzQixnQ0FBQyxVQUFELEVBQVUsUUFBTyw4QkFBK0I7R0FBRTtFQUFrQztFQUFFO0VBQUssaUNBQUMsWUFBWSxHQUFiO0dBQWdCO0dBQW9CLGdDQUFDLFVBQUQsRUFBVSxRQUFPLFFBQVM7R0FBRTtHQUFRLGdDQUFDLFVBQUQsRUFBVSxRQUFPLFFBQVM7R0FBRTtFQUFtQjtFQUFFO0VBQUssaUNBQUMsWUFBWSxHQUFiO0dBQWdCO0dBQXNCLGdDQUFDLFlBQVksUUFBYixZQUFvQixnQ0FBQyxVQUFELEVBQVUsUUFBTyxXQUFZLEdBQXFCO0dBQUU7RUFBNEI7RUFBRTtFQUFLLGlDQUFDLFlBQVksT0FBYixhQUFtQixnQ0FBQyxZQUFZLE9BQWIsWUFBbUIsaUNBQUMsWUFBWSxJQUFiLGFBQWdCLGdDQUFDLFlBQVksSUFBYixZQUFpQixTQUF5QixJQUFDLGdDQUFDLFlBQVksSUFBYixZQUFpQixPQUF1QixFQUFpQixLQUFvQixJQUFDLGdDQUFDLFlBQVksT0FBYixZQUFtQixpQ0FBQyxZQUFZLElBQWIsYUFBZ0IsZ0NBQUMsWUFBWSxJQUFiLFlBQWlCLE1BQXNCLElBQUMsZ0NBQUMsWUFBWSxJQUFiLFlBQWdCLGdDQUFDLFVBQUQ7R0FBVSxRQUFPO0dBQWlCLE9BQU07RUFBUyxHQUFpQixFQUFpQixLQUFvQixFQUFvQjtFQUFFO0VBQUssaUNBQUMsWUFBWSxHQUFiO0dBQWdCO0dBQWUsZ0NBQUMsWUFBWSxHQUFiO0lBQWUsTUFBSztjQUF1QjtHQUErQjtHQUFFO0dBQXNCLGdDQUFDLFlBQVksTUFBYixZQUFtQixXQUE2QjtHQUFFO0VBQXlEO0NBQUc7QUFDbjVDO0FBQ2UsU0FBUyxXQUFXLFFBQVEsQ0FBQyxHQUFHO0NBQzdDLE1BQU0sRUFBQyxTQUFTLGNBQWE7RUFDM0IsSUFBR0EsMkJBQWtCLENBQUM7RUFDdEIsR0FBRyxNQUFNO0NBQ1g7Q0FDQSxPQUFPLFlBQVksZ0NBQUMsV0FBRDtFQUFXLEdBQUk7WUFBTyxnQ0FBQyxtQkFBRCxFQUFtQixHQUFJLE1BQVE7Q0FBWSxLQUFJLGtCQUFrQixLQUFLO0FBQ2pIOztBQUNBLFNBQVMscUJBQXFCLElBQUksV0FBVyxPQUFPO0NBQ2xELE1BQU0sSUFBSSxNQUFNLGVBQWUsWUFBWSxjQUFjLFlBQVksT0FBTyxLQUFLLHdFQUF3RSxRQUFRLHdDQUF3QyxRQUFRLHFDQUFxQyxHQUFHO0FBQzNQIn0=