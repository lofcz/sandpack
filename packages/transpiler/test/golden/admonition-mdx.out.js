"use strict";var _csbRefreshUtils = require("/node_modules/__csb_bust/refresh-helper.js");var prevRefreshReg = window.$RefreshReg$;var prevRefreshSig = window.$RefreshSig$;_csbRefreshUtils.prelude(module);
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.default = MDXContent;
var _ir_m0 = require("@immediately-run/sdk/MDXProvider");
var _ir_m1 = require("react/jsx-runtime");
function _createMdxContent(props) {
	const _components = {
		a: "a",
		blockquote: "blockquote",
		h1: "h1",
		p: "p",
		strong: "strong",
		...(0, _ir_m0.useMDXComponents)(),
		...props.components
	}, { Admonition, HeadingAnchor } = _components;
	if (!Admonition) _missingMdxReference("Admonition", true);
	if (!HeadingAnchor) _missingMdxReference("HeadingAnchor", true);
	return /* @__PURE__ */ (0, _ir_m1.jsxs)(_ir_m1.Fragment, { children: [
		/* @__PURE__ */ (0, _ir_m1.jsxs)(_components.h1, {
			id: "admonitions",
			children: [/* @__PURE__ */ (0, _ir_m1.jsx)(HeadingAnchor, { id: "admonitions" }), "Admonitions"]
		}),
		"\n",
		/* @__PURE__ */ (0, _ir_m1.jsx)(Admonition, {
			type: "note",
			children: /* @__PURE__ */ (0, _ir_m1.jsx)(_components.p, { children: "Useful information the reader should know." })
		}),
		"\n",
		/* @__PURE__ */ (0, _ir_m1.jsx)(Admonition, {
			type: "tip",
			children: /* @__PURE__ */ (0, _ir_m1.jsxs)(_components.p, { children: [
				"A helpful tip with a ",
				/* @__PURE__ */ (0, _ir_m1.jsx)(_components.a, {
					href: "https://example.com",
					children: "link"
				}),
				" and ",
				/* @__PURE__ */ (0, _ir_m1.jsx)(_components.strong, { children: "bold" }),
				"."
			] })
		}),
		"\n",
		/* @__PURE__ */ (0, _ir_m1.jsx)(Admonition, {
			type: "important",
			children: /* @__PURE__ */ (0, _ir_m1.jsx)(_components.p, { children: "Key information." })
		}),
		"\n",
		/* @__PURE__ */ (0, _ir_m1.jsx)(Admonition, {
			type: "warning",
			children: /* @__PURE__ */ (0, _ir_m1.jsx)(_components.p, { children: "Something that could cause a problem." })
		}),
		"\n",
		/* @__PURE__ */ (0, _ir_m1.jsx)(Admonition, {
			type: "caution",
			children: /* @__PURE__ */ (0, _ir_m1.jsx)(_components.p, { children: "Negative consequences of an action." })
		}),
		"\n",
		/* @__PURE__ */ (0, _ir_m1.jsx)(Admonition, { type: "note" }),
		"\n",
		/* @__PURE__ */ (0, _ir_m1.jsxs)(_components.blockquote, { children: [
			"\n",
			/* @__PURE__ */ (0, _ir_m1.jsx)(_components.p, { children: "An ordinary blockquote is left untouched.\nSecond line of the quote." }),
			"\n"
		] }),
		"\n",
		/* @__PURE__ */ (0, _ir_m1.jsxs)(_components.blockquote, { children: [
			"\n",
			/* @__PURE__ */ (0, _ir_m1.jsx)(_components.p, { children: "[!NOTE] this marker is not alone on its line, so it stays a quote." }),
			"\n"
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
	throw new Error("Expected " + (component ? "component" : "object") + " `" + id + "` to be defined: you likely forgot to import, pass, or provide it." + (place ? "\nIt’s referenced in your code at `" + place + "` in `/app/content/admonition.mdx`" : ""));
}
var _c;
$RefreshReg$(_c, "MDXContent");


_csbRefreshUtils.postlude(module);
window.$RefreshReg$ = prevRefreshReg;
window.$RefreshSig$ = prevRefreshSig;
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJuYW1lcyI6WyJfcHJvdmlkZUNvbXBvbmVudHMiXSwic291cmNlcyI6WyIvYXBwL2NvbnRlbnQvYWRtb25pdGlvbi5tZHgiXSwic291cmNlc0NvbnRlbnQiOlsiLypAanN4UnVudGltZSBhdXRvbWF0aWMqL1xuLypAanN4SW1wb3J0U291cmNlIHJlYWN0Ki9cbmltcG9ydCB7dXNlTURYQ29tcG9uZW50cyBhcyBfcHJvdmlkZUNvbXBvbmVudHN9IGZyb20gXCJAaW1tZWRpYXRlbHktcnVuL3Nkay9NRFhQcm92aWRlclwiO1xuZnVuY3Rpb24gX2NyZWF0ZU1keENvbnRlbnQocHJvcHMpIHtcbiAgY29uc3QgX2NvbXBvbmVudHMgPSB7XG4gICAgYTogXCJhXCIsXG4gICAgYmxvY2txdW90ZTogXCJibG9ja3F1b3RlXCIsXG4gICAgaDE6IFwiaDFcIixcbiAgICBwOiBcInBcIixcbiAgICBzdHJvbmc6IFwic3Ryb25nXCIsXG4gICAgLi4uX3Byb3ZpZGVDb21wb25lbnRzKCksXG4gICAgLi4ucHJvcHMuY29tcG9uZW50c1xuICB9LCB7QWRtb25pdGlvbiwgSGVhZGluZ0FuY2hvcn0gPSBfY29tcG9uZW50cztcbiAgaWYgKCFBZG1vbml0aW9uKSBfbWlzc2luZ01keFJlZmVyZW5jZShcIkFkbW9uaXRpb25cIiwgdHJ1ZSk7XG4gIGlmICghSGVhZGluZ0FuY2hvcikgX21pc3NpbmdNZHhSZWZlcmVuY2UoXCJIZWFkaW5nQW5jaG9yXCIsIHRydWUpO1xuICByZXR1cm4gPD48X2NvbXBvbmVudHMuaDEgaWQ9XCJhZG1vbml0aW9uc1wiPjxIZWFkaW5nQW5jaG9yIGlkPVwiYWRtb25pdGlvbnNcIiAvPntcIkFkbW9uaXRpb25zXCJ9PC9fY29tcG9uZW50cy5oMT57XCJcXG5cIn08QWRtb25pdGlvbiB0eXBlPVwibm90ZVwiPjxfY29tcG9uZW50cy5wPntcIlVzZWZ1bCBpbmZvcm1hdGlvbiB0aGUgcmVhZGVyIHNob3VsZCBrbm93LlwifTwvX2NvbXBvbmVudHMucD48L0FkbW9uaXRpb24+e1wiXFxuXCJ9PEFkbW9uaXRpb24gdHlwZT1cInRpcFwiPjxfY29tcG9uZW50cy5wPntcIkEgaGVscGZ1bCB0aXAgd2l0aCBhIFwifTxfY29tcG9uZW50cy5hIGhyZWY9XCJodHRwczovL2V4YW1wbGUuY29tXCI+e1wibGlua1wifTwvX2NvbXBvbmVudHMuYT57XCIgYW5kIFwifTxfY29tcG9uZW50cy5zdHJvbmc+e1wiYm9sZFwifTwvX2NvbXBvbmVudHMuc3Ryb25nPntcIi5cIn08L19jb21wb25lbnRzLnA+PC9BZG1vbml0aW9uPntcIlxcblwifTxBZG1vbml0aW9uIHR5cGU9XCJpbXBvcnRhbnRcIj48X2NvbXBvbmVudHMucD57XCJLZXkgaW5mb3JtYXRpb24uXCJ9PC9fY29tcG9uZW50cy5wPjwvQWRtb25pdGlvbj57XCJcXG5cIn08QWRtb25pdGlvbiB0eXBlPVwid2FybmluZ1wiPjxfY29tcG9uZW50cy5wPntcIlNvbWV0aGluZyB0aGF0IGNvdWxkIGNhdXNlIGEgcHJvYmxlbS5cIn08L19jb21wb25lbnRzLnA+PC9BZG1vbml0aW9uPntcIlxcblwifTxBZG1vbml0aW9uIHR5cGU9XCJjYXV0aW9uXCI+PF9jb21wb25lbnRzLnA+e1wiTmVnYXRpdmUgY29uc2VxdWVuY2VzIG9mIGFuIGFjdGlvbi5cIn08L19jb21wb25lbnRzLnA+PC9BZG1vbml0aW9uPntcIlxcblwifTxBZG1vbml0aW9uIHR5cGU9XCJub3RlXCIgLz57XCJcXG5cIn08X2NvbXBvbmVudHMuYmxvY2txdW90ZT57XCJcXG5cIn08X2NvbXBvbmVudHMucD57XCJBbiBvcmRpbmFyeSBibG9ja3F1b3RlIGlzIGxlZnQgdW50b3VjaGVkLlxcblNlY29uZCBsaW5lIG9mIHRoZSBxdW90ZS5cIn08L19jb21wb25lbnRzLnA+e1wiXFxuXCJ9PC9fY29tcG9uZW50cy5ibG9ja3F1b3RlPntcIlxcblwifTxfY29tcG9uZW50cy5ibG9ja3F1b3RlPntcIlxcblwifTxfY29tcG9uZW50cy5wPntcIlshTk9URV0gdGhpcyBtYXJrZXIgaXMgbm90IGFsb25lIG9uIGl0cyBsaW5lLCBzbyBpdCBzdGF5cyBhIHF1b3RlLlwifTwvX2NvbXBvbmVudHMucD57XCJcXG5cIn08L19jb21wb25lbnRzLmJsb2NrcXVvdGU+PC8+O1xufVxuZXhwb3J0IGRlZmF1bHQgZnVuY3Rpb24gTURYQ29udGVudChwcm9wcyA9IHt9KSB7XG4gIGNvbnN0IHt3cmFwcGVyOiBNRFhMYXlvdXR9ID0ge1xuICAgIC4uLl9wcm92aWRlQ29tcG9uZW50cygpLFxuICAgIC4uLnByb3BzLmNvbXBvbmVudHNcbiAgfTtcbiAgcmV0dXJuIE1EWExheW91dCA/IDxNRFhMYXlvdXQgey4uLnByb3BzfT48X2NyZWF0ZU1keENvbnRlbnQgey4uLnByb3BzfSAvPjwvTURYTGF5b3V0PiA6IF9jcmVhdGVNZHhDb250ZW50KHByb3BzKTtcbn1cbmZ1bmN0aW9uIF9taXNzaW5nTWR4UmVmZXJlbmNlKGlkLCBjb21wb25lbnQsIHBsYWNlKSB7XG4gIHRocm93IG5ldyBFcnJvcihcIkV4cGVjdGVkIFwiICsgKGNvbXBvbmVudCA/IFwiY29tcG9uZW50XCIgOiBcIm9iamVjdFwiKSArIFwiIGBcIiArIGlkICsgXCJgIHRvIGJlIGRlZmluZWQ6IHlvdSBsaWtlbHkgZm9yZ290IHRvIGltcG9ydCwgcGFzcywgb3IgcHJvdmlkZSBpdC5cIiArIChwbGFjZSA/IFwiXFxuSXTigJlzIHJlZmVyZW5jZWQgaW4geW91ciBjb2RlIGF0IGBcIiArIHBsYWNlICsgXCJgIGluIGAvYXBwL2NvbnRlbnQvYWRtb25pdGlvbi5tZHhgXCIgOiBcIlwiKSk7XG59XG4iXSwibWFwcGluZ3MiOiI7Ozs7OztBQUdBLFNBQVMsa0JBQWtCLE9BQU87Q0FDaEMsTUFBTSxjQUFjO0VBQ2xCLEdBQUc7RUFDSCxZQUFZO0VBQ1osSUFBSTtFQUNKLEdBQUc7RUFDSCxRQUFRO0VBQ1IsSUFBR0EsMkJBQWtCLENBQUM7RUFDdEIsR0FBRyxNQUFNO0NBQ1gsR0FBRyxFQUFDLFlBQVksa0JBQWlCO0NBQ2pDLElBQUksQ0FBQyxZQUFZLHFCQUFxQixjQUFjLElBQUk7Q0FDeEQsSUFBSSxDQUFDLGVBQWUscUJBQXFCLGlCQUFpQixJQUFJO0NBQzlELE9BQU87RUFBRSxpQ0FBQyxZQUFZLElBQWI7R0FBZ0IsSUFBRzthQUFuQixDQUFpQyxnQ0FBQyxlQUFELEVBQWUsSUFBRyxjQUFlLElBQUUsYUFBOEI7O0VBQUU7RUFBSyxnQ0FBQyxZQUFEO0dBQVksTUFBSzthQUFPLGdDQUFDLFlBQVksR0FBYixZQUFnQiw2Q0FBNEQ7RUFBYTtFQUFFO0VBQUssZ0NBQUMsWUFBRDtHQUFZLE1BQUs7YUFBTSxpQ0FBQyxZQUFZLEdBQWI7SUFBZ0I7SUFBd0IsZ0NBQUMsWUFBWSxHQUFiO0tBQWUsTUFBSztlQUF1QjtJQUFzQjtJQUFFO0lBQVEsZ0NBQUMsWUFBWSxRQUFiLFlBQXFCLE9BQTJCO0lBQUU7R0FBbUI7RUFBYTtFQUFFO0VBQUssZ0NBQUMsWUFBRDtHQUFZLE1BQUs7YUFBWSxnQ0FBQyxZQUFZLEdBQWIsWUFBZ0IsbUJBQWtDO0VBQWE7RUFBRTtFQUFLLGdDQUFDLFlBQUQ7R0FBWSxNQUFLO2FBQVUsZ0NBQUMsWUFBWSxHQUFiLFlBQWdCLHdDQUF1RDtFQUFhO0VBQUU7RUFBSyxnQ0FBQyxZQUFEO0dBQVksTUFBSzthQUFVLGdDQUFDLFlBQVksR0FBYixZQUFnQixzQ0FBcUQ7RUFBYTtFQUFFO0VBQUssZ0NBQUMsWUFBRCxFQUFZLE1BQUssT0FBUTtFQUFFO0VBQUssaUNBQUMsWUFBWSxZQUFiO0dBQXlCO0dBQUssZ0NBQUMsWUFBWSxHQUFiLFlBQWdCLHVFQUFzRjtHQUFFO0VBQTZCO0VBQUU7RUFBSyxpQ0FBQyxZQUFZLFlBQWI7R0FBeUI7R0FBSyxnQ0FBQyxZQUFZLEdBQWIsWUFBZ0IscUVBQW9GO0dBQUU7RUFBNkI7Q0FBRztBQUMxb0M7QUFDZSxTQUFTLFdBQVcsUUFBUSxDQUFDLEdBQUc7Q0FDN0MsTUFBTSxFQUFDLFNBQVMsY0FBYTtFQUMzQixJQUFHQSwyQkFBa0IsQ0FBQztFQUN0QixHQUFHLE1BQU07Q0FDWDtDQUNBLE9BQU8sWUFBWSxnQ0FBQyxXQUFEO0VBQVcsR0FBSTtZQUFPLGdDQUFDLG1CQUFELEVBQW1CLEdBQUksTUFBUTtDQUFZLEtBQUksa0JBQWtCLEtBQUs7QUFDakg7O0FBQ0EsU0FBUyxxQkFBcUIsSUFBSSxXQUFXLE9BQU87Q0FDbEQsTUFBTSxJQUFJLE1BQU0sZUFBZSxZQUFZLGNBQWMsWUFBWSxPQUFPLEtBQUssd0VBQXdFLFFBQVEsd0NBQXdDLFFBQVEsdUNBQXVDLEdBQUc7QUFDN1AifQ==