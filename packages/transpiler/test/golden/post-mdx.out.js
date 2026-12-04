"use strict";var _csbRefreshUtils = require("/node_modules/__csb_bust/refresh-helper.js");var prevRefreshReg = window.$RefreshReg$;var prevRefreshSig = window.$RefreshSig$;_csbRefreshUtils.prelude(module);
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.default = MDXContent;
var _ir_m0 = require("@immediately-run/sdk/MDXProvider");
var _ir_m1 = require("react/jsx-runtime");
function _createMdxContent(props) {
	const _components = {
		a: "a",
		del: "del",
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
	}, { Callout, HeadingAnchor } = _components;
	if (!Callout) _missingMdxReference("Callout", true, "6:1-6:50");
	if (!HeadingAnchor) _missingMdxReference("HeadingAnchor", true);
	return /* @__PURE__ */ (0, _ir_m1.jsxs)(_ir_m1.Fragment, { children: [
		/* @__PURE__ */ (0, _ir_m1.jsxs)(_components.h1, {
			id: "section",
			children: [/* @__PURE__ */ (0, _ir_m1.jsx)(HeadingAnchor, { id: "section" }), props.title ?? "Hello"]
		}),
		"\n",
		/* @__PURE__ */ (0, _ir_m1.jsxs)(_components.p, { children: [
			"This is ",
			/* @__PURE__ */ (0, _ir_m1.jsx)(_components.strong, { children: "MDX" }),
			" with a ",
			/* @__PURE__ */ (0, _ir_m1.jsx)(_components.a, {
				href: "https://example.com",
				children: "link"
			}),
			" and GFM ",
			/* @__PURE__ */ (0, _ir_m1.jsx)(_components.del, { children: "strikethrough" }),
			"."
		] }),
		"\n",
		/* @__PURE__ */ (0, _ir_m1.jsx)(Callout, { children: "Rendered through the provider." }),
		"\n",
		/* @__PURE__ */ (0, _ir_m1.jsxs)(_components.table, { children: [/* @__PURE__ */ (0, _ir_m1.jsx)(_components.thead, { children: /* @__PURE__ */ (0, _ir_m1.jsxs)(_components.tr, { children: [/* @__PURE__ */ (0, _ir_m1.jsx)(_components.th, { children: "a" }), /* @__PURE__ */ (0, _ir_m1.jsx)(_components.th, { children: "b" })] }) }), /* @__PURE__ */ (0, _ir_m1.jsx)(_components.tbody, { children: /* @__PURE__ */ (0, _ir_m1.jsxs)(_components.tr, { children: [/* @__PURE__ */ (0, _ir_m1.jsx)(_components.td, { children: "1" }), /* @__PURE__ */ (0, _ir_m1.jsx)(_components.td, { children: "2" })] }) })] })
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
	throw new Error("Expected " + (component ? "component" : "object") + " `" + id + "` to be defined: you likely forgot to import, pass, or provide it." + (place ? "\nIt’s referenced in your code at `" + place + "` in `/app/content/post.mdx`" : ""));
}
var _c;
$RefreshReg$(_c, "MDXContent");


_csbRefreshUtils.postlude(module);
window.$RefreshReg$ = prevRefreshReg;
window.$RefreshSig$ = prevRefreshSig;
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJuYW1lcyI6WyJfcHJvdmlkZUNvbXBvbmVudHMiXSwic291cmNlcyI6WyIvYXBwL2NvbnRlbnQvcG9zdC5tZHgiXSwic291cmNlc0NvbnRlbnQiOlsiLypAanN4UnVudGltZSBhdXRvbWF0aWMqL1xuLypAanN4SW1wb3J0U291cmNlIHJlYWN0Ki9cbmltcG9ydCB7dXNlTURYQ29tcG9uZW50cyBhcyBfcHJvdmlkZUNvbXBvbmVudHN9IGZyb20gXCJAaW1tZWRpYXRlbHktcnVuL3Nkay9NRFhQcm92aWRlclwiO1xuZnVuY3Rpb24gX2NyZWF0ZU1keENvbnRlbnQocHJvcHMpIHtcbiAgY29uc3QgX2NvbXBvbmVudHMgPSB7XG4gICAgYTogXCJhXCIsXG4gICAgZGVsOiBcImRlbFwiLFxuICAgIGgxOiBcImgxXCIsXG4gICAgcDogXCJwXCIsXG4gICAgc3Ryb25nOiBcInN0cm9uZ1wiLFxuICAgIHRhYmxlOiBcInRhYmxlXCIsXG4gICAgdGJvZHk6IFwidGJvZHlcIixcbiAgICB0ZDogXCJ0ZFwiLFxuICAgIHRoOiBcInRoXCIsXG4gICAgdGhlYWQ6IFwidGhlYWRcIixcbiAgICB0cjogXCJ0clwiLFxuICAgIC4uLl9wcm92aWRlQ29tcG9uZW50cygpLFxuICAgIC4uLnByb3BzLmNvbXBvbmVudHNcbiAgfSwge0NhbGxvdXQsIEhlYWRpbmdBbmNob3J9ID0gX2NvbXBvbmVudHM7XG4gIGlmICghQ2FsbG91dCkgX21pc3NpbmdNZHhSZWZlcmVuY2UoXCJDYWxsb3V0XCIsIHRydWUsIFwiNjoxLTY6NTBcIik7XG4gIGlmICghSGVhZGluZ0FuY2hvcikgX21pc3NpbmdNZHhSZWZlcmVuY2UoXCJIZWFkaW5nQW5jaG9yXCIsIHRydWUpO1xuICByZXR1cm4gPD48X2NvbXBvbmVudHMuaDEgaWQ9XCJzZWN0aW9uXCI+PEhlYWRpbmdBbmNob3IgaWQ9XCJzZWN0aW9uXCIgLz57cHJvcHMudGl0bGUgPz8gJ0hlbGxvJ308L19jb21wb25lbnRzLmgxPntcIlxcblwifTxfY29tcG9uZW50cy5wPntcIlRoaXMgaXMgXCJ9PF9jb21wb25lbnRzLnN0cm9uZz57XCJNRFhcIn08L19jb21wb25lbnRzLnN0cm9uZz57XCIgd2l0aCBhIFwifTxfY29tcG9uZW50cy5hIGhyZWY9XCJodHRwczovL2V4YW1wbGUuY29tXCI+e1wibGlua1wifTwvX2NvbXBvbmVudHMuYT57XCIgYW5kIEdGTSBcIn08X2NvbXBvbmVudHMuZGVsPntcInN0cmlrZXRocm91Z2hcIn08L19jb21wb25lbnRzLmRlbD57XCIuXCJ9PC9fY29tcG9uZW50cy5wPntcIlxcblwifTxDYWxsb3V0PntcIlJlbmRlcmVkIHRocm91Z2ggdGhlIHByb3ZpZGVyLlwifTwvQ2FsbG91dD57XCJcXG5cIn08X2NvbXBvbmVudHMudGFibGU+PF9jb21wb25lbnRzLnRoZWFkPjxfY29tcG9uZW50cy50cj48X2NvbXBvbmVudHMudGg+e1wiYVwifTwvX2NvbXBvbmVudHMudGg+PF9jb21wb25lbnRzLnRoPntcImJcIn08L19jb21wb25lbnRzLnRoPjwvX2NvbXBvbmVudHMudHI+PC9fY29tcG9uZW50cy50aGVhZD48X2NvbXBvbmVudHMudGJvZHk+PF9jb21wb25lbnRzLnRyPjxfY29tcG9uZW50cy50ZD57XCIxXCJ9PC9fY29tcG9uZW50cy50ZD48X2NvbXBvbmVudHMudGQ+e1wiMlwifTwvX2NvbXBvbmVudHMudGQ+PC9fY29tcG9uZW50cy50cj48L19jb21wb25lbnRzLnRib2R5PjwvX2NvbXBvbmVudHMudGFibGU+PC8+O1xufVxuZXhwb3J0IGRlZmF1bHQgZnVuY3Rpb24gTURYQ29udGVudChwcm9wcyA9IHt9KSB7XG4gIGNvbnN0IHt3cmFwcGVyOiBNRFhMYXlvdXR9ID0ge1xuICAgIC4uLl9wcm92aWRlQ29tcG9uZW50cygpLFxuICAgIC4uLnByb3BzLmNvbXBvbmVudHNcbiAgfTtcbiAgcmV0dXJuIE1EWExheW91dCA/IDxNRFhMYXlvdXQgey4uLnByb3BzfT48X2NyZWF0ZU1keENvbnRlbnQgey4uLnByb3BzfSAvPjwvTURYTGF5b3V0PiA6IF9jcmVhdGVNZHhDb250ZW50KHByb3BzKTtcbn1cbmZ1bmN0aW9uIF9taXNzaW5nTWR4UmVmZXJlbmNlKGlkLCBjb21wb25lbnQsIHBsYWNlKSB7XG4gIHRocm93IG5ldyBFcnJvcihcIkV4cGVjdGVkIFwiICsgKGNvbXBvbmVudCA/IFwiY29tcG9uZW50XCIgOiBcIm9iamVjdFwiKSArIFwiIGBcIiArIGlkICsgXCJgIHRvIGJlIGRlZmluZWQ6IHlvdSBsaWtlbHkgZm9yZ290IHRvIGltcG9ydCwgcGFzcywgb3IgcHJvdmlkZSBpdC5cIiArIChwbGFjZSA/IFwiXFxuSXTigJlzIHJlZmVyZW5jZWQgaW4geW91ciBjb2RlIGF0IGBcIiArIHBsYWNlICsgXCJgIGluIGAvYXBwL2NvbnRlbnQvcG9zdC5tZHhgXCIgOiBcIlwiKSk7XG59XG4iXSwibWFwcGluZ3MiOiI7Ozs7OztBQUdBLFNBQVMsa0JBQWtCLE9BQU87Q0FDaEMsTUFBTSxjQUFjO0VBQ2xCLEdBQUc7RUFDSCxLQUFLO0VBQ0wsSUFBSTtFQUNKLEdBQUc7RUFDSCxRQUFRO0VBQ1IsT0FBTztFQUNQLE9BQU87RUFDUCxJQUFJO0VBQ0osSUFBSTtFQUNKLE9BQU87RUFDUCxJQUFJO0VBQ0osSUFBR0EsMkJBQWtCLENBQUM7RUFDdEIsR0FBRyxNQUFNO0NBQ1gsR0FBRyxFQUFDLFNBQVMsa0JBQWlCO0NBQzlCLElBQUksQ0FBQyxTQUFTLHFCQUFxQixXQUFXLE1BQU0sVUFBVTtDQUM5RCxJQUFJLENBQUMsZUFBZSxxQkFBcUIsaUJBQWlCLElBQUk7Q0FDOUQsT0FBTztFQUFFLGlDQUFDLFlBQVksSUFBYjtHQUFnQixJQUFHO2FBQW5CLENBQTZCLGdDQUFDLGVBQUQsRUFBZSxJQUFHLFVBQVcsSUFBRSxNQUFNLFNBQVMsT0FBd0I7O0VBQUU7RUFBSyxpQ0FBQyxZQUFZLEdBQWI7R0FBZ0I7R0FBVyxnQ0FBQyxZQUFZLFFBQWIsWUFBcUIsTUFBMEI7R0FBRTtHQUFXLGdDQUFDLFlBQVksR0FBYjtJQUFlLE1BQUs7Y0FBdUI7R0FBc0I7R0FBRTtHQUFZLGdDQUFDLFlBQVksS0FBYixZQUFrQixnQkFBaUM7R0FBRTtFQUFtQjtFQUFFO0VBQUssZ0NBQUMsU0FBRCxZQUFVLGlDQUEwQztFQUFFO0VBQUssaUNBQUMsWUFBWSxPQUFiLGFBQW1CLGdDQUFDLFlBQVksT0FBYixZQUFtQixpQ0FBQyxZQUFZLElBQWIsYUFBZ0IsZ0NBQUMsWUFBWSxJQUFiLFlBQWlCLElBQW9CLElBQUMsZ0NBQUMsWUFBWSxJQUFiLFlBQWlCLElBQW9CLEVBQWlCLEtBQW9CLElBQUMsZ0NBQUMsWUFBWSxPQUFiLFlBQW1CLGlDQUFDLFlBQVksSUFBYixhQUFnQixnQ0FBQyxZQUFZLElBQWIsWUFBaUIsSUFBb0IsSUFBQyxnQ0FBQyxZQUFZLElBQWIsWUFBaUIsSUFBb0IsRUFBaUIsS0FBb0IsRUFBb0I7Q0FBRztBQUN0dkI7QUFDZSxTQUFTLFdBQVcsUUFBUSxDQUFDLEdBQUc7Q0FDN0MsTUFBTSxFQUFDLFNBQVMsY0FBYTtFQUMzQixJQUFHQSwyQkFBa0IsQ0FBQztFQUN0QixHQUFHLE1BQU07Q0FDWDtDQUNBLE9BQU8sWUFBWSxnQ0FBQyxXQUFEO0VBQVcsR0FBSTtZQUFPLGdDQUFDLG1CQUFELEVBQW1CLEdBQUksTUFBUTtDQUFZLEtBQUksa0JBQWtCLEtBQUs7QUFDakg7O0FBQ0EsU0FBUyxxQkFBcUIsSUFBSSxXQUFXLE9BQU87Q0FDbEQsTUFBTSxJQUFJLE1BQU0sZUFBZSxZQUFZLGNBQWMsWUFBWSxPQUFPLEtBQUssd0VBQXdFLFFBQVEsd0NBQXdDLFFBQVEsaUNBQWlDLEdBQUc7QUFDdlAifQ==