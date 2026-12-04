"use strict";var _csbRefreshUtils = require("/node_modules/__csb_bust/refresh-helper.js");var prevRefreshReg = window.$RefreshReg$;var prevRefreshSig = window.$RefreshSig$;_csbRefreshUtils.prelude(module);
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.default = MDXContent;
var _ir_m0 = require("@immediately-run/sdk/MDXProvider");
var _ir_m1 = require("react/jsx-runtime");
function _createMdxContent(props) {
	const _components = {
		a: "a",
		h1: "h1",
		p: "p",
		...(0, _ir_m0.useMDXComponents)(),
		...props.components
	}, { HeadingAnchor, WikiLink } = _components;
	if (!HeadingAnchor) _missingMdxReference("HeadingAnchor", true);
	if (!WikiLink) _missingMdxReference("WikiLink", true, "13:9-13:45");
	return /* @__PURE__ */ (0, _ir_m1.jsxs)(_ir_m1.Fragment, { children: [
		/* @__PURE__ */ (0, _ir_m1.jsxs)(_components.h1, {
			id: "esm-expressions-in-links",
			children: [/* @__PURE__ */ (0, _ir_m1.jsx)(HeadingAnchor, { id: "esm-expressions-in-links" }), "ESM expressions in links"]
		}),
		"\n",
		/* @__PURE__ */ (0, _ir_m1.jsxs)(_components.p, { children: ["A link whose label is an evaluated expression:\n", /* @__PURE__ */ (0, _ir_m1.jsx)(_components.a, {
			href: "http://mysite.com",
			children: dynamicLinkLabel()
		})] }),
		"\n",
		/* @__PURE__ */ (0, _ir_m1.jsxs)(_components.p, { children: ["A markdown link whose destination looks dynamic is NOT evaluated — the brace text is\nliteral URL text: ", /* @__PURE__ */ (0, _ir_m1.jsx)(_components.a, {
			href: "%7BdynamicUrl()%7D",
			children: "Click here"
		})] }),
		"\n",
		/* @__PURE__ */ (0, _ir_m1.jsxs)(_components.p, { children: ["The supported dynamic-URL form is JSX: ", /* @__PURE__ */ (0, _ir_m1.jsx)("a", {
			href: dynamicUrl(),
			children: "Click here"
		})] }),
		"\n",
		/* @__PURE__ */ (0, _ir_m1.jsxs)(_components.p, { children: [
			"A dynamic wiki target is not supported — [[",
			someFilename(),
			"]] is not a wiki-link;\nuse JSX ",
			/* @__PURE__ */ (0, _ir_m1.jsx)(WikiLink, { target: someFilename() }),
			" instead."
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
	throw new Error("Expected " + (component ? "component" : "object") + " `" + id + "` to be defined: you likely forgot to import, pass, or provide it." + (place ? "\nIt’s referenced in your code at `" + place + "` in `/app/content/esm-links.mdx`" : ""));
}
var _c;
$RefreshReg$(_c, "MDXContent");


_csbRefreshUtils.postlude(module);
window.$RefreshReg$ = prevRefreshReg;
window.$RefreshSig$ = prevRefreshSig;
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJuYW1lcyI6WyJfcHJvdmlkZUNvbXBvbmVudHMiXSwic291cmNlcyI6WyIvYXBwL2NvbnRlbnQvZXNtLWxpbmtzLm1keCJdLCJzb3VyY2VzQ29udGVudCI6WyIvKkBqc3hSdW50aW1lIGF1dG9tYXRpYyovXG4vKkBqc3hJbXBvcnRTb3VyY2UgcmVhY3QqL1xuaW1wb3J0IHt1c2VNRFhDb21wb25lbnRzIGFzIF9wcm92aWRlQ29tcG9uZW50c30gZnJvbSBcIkBpbW1lZGlhdGVseS1ydW4vc2RrL01EWFByb3ZpZGVyXCI7XG5mdW5jdGlvbiBfY3JlYXRlTWR4Q29udGVudChwcm9wcykge1xuICBjb25zdCBfY29tcG9uZW50cyA9IHtcbiAgICBhOiBcImFcIixcbiAgICBoMTogXCJoMVwiLFxuICAgIHA6IFwicFwiLFxuICAgIC4uLl9wcm92aWRlQ29tcG9uZW50cygpLFxuICAgIC4uLnByb3BzLmNvbXBvbmVudHNcbiAgfSwge0hlYWRpbmdBbmNob3IsIFdpa2lMaW5rfSA9IF9jb21wb25lbnRzO1xuICBpZiAoIUhlYWRpbmdBbmNob3IpIF9taXNzaW5nTWR4UmVmZXJlbmNlKFwiSGVhZGluZ0FuY2hvclwiLCB0cnVlKTtcbiAgaWYgKCFXaWtpTGluaykgX21pc3NpbmdNZHhSZWZlcmVuY2UoXCJXaWtpTGlua1wiLCB0cnVlLCBcIjEzOjktMTM6NDVcIik7XG4gIHJldHVybiA8PjxfY29tcG9uZW50cy5oMSBpZD1cImVzbS1leHByZXNzaW9ucy1pbi1saW5rc1wiPjxIZWFkaW5nQW5jaG9yIGlkPVwiZXNtLWV4cHJlc3Npb25zLWluLWxpbmtzXCIgLz57XCJFU00gZXhwcmVzc2lvbnMgaW4gbGlua3NcIn08L19jb21wb25lbnRzLmgxPntcIlxcblwifTxfY29tcG9uZW50cy5wPntcIkEgbGluayB3aG9zZSBsYWJlbCBpcyBhbiBldmFsdWF0ZWQgZXhwcmVzc2lvbjpcXG5cIn08X2NvbXBvbmVudHMuYSBocmVmPVwiaHR0cDovL215c2l0ZS5jb21cIj57ZHluYW1pY0xpbmtMYWJlbCgpfTwvX2NvbXBvbmVudHMuYT48L19jb21wb25lbnRzLnA+e1wiXFxuXCJ9PF9jb21wb25lbnRzLnA+e1wiQSBtYXJrZG93biBsaW5rIHdob3NlIGRlc3RpbmF0aW9uIGxvb2tzIGR5bmFtaWMgaXMgTk9UIGV2YWx1YXRlZCDigJQgdGhlIGJyYWNlIHRleHQgaXNcXG5saXRlcmFsIFVSTCB0ZXh0OiBcIn08X2NvbXBvbmVudHMuYSBocmVmPVwiJTdCZHluYW1pY1VybCgpJTdEXCI+e1wiQ2xpY2sgaGVyZVwifTwvX2NvbXBvbmVudHMuYT48L19jb21wb25lbnRzLnA+e1wiXFxuXCJ9PF9jb21wb25lbnRzLnA+e1wiVGhlIHN1cHBvcnRlZCBkeW5hbWljLVVSTCBmb3JtIGlzIEpTWDogXCJ9PGEgaHJlZj17ZHluYW1pY1VybCgpfT57XCJDbGljayBoZXJlXCJ9PC9hPjwvX2NvbXBvbmVudHMucD57XCJcXG5cIn08X2NvbXBvbmVudHMucD57XCJBIGR5bmFtaWMgd2lraSB0YXJnZXQgaXMgbm90IHN1cHBvcnRlZCDigJQgW1tcIn17c29tZUZpbGVuYW1lKCl9e1wiXV0gaXMgbm90IGEgd2lraS1saW5rO1xcbnVzZSBKU1ggXCJ9PFdpa2lMaW5rIHRhcmdldD17c29tZUZpbGVuYW1lKCl9IC8+e1wiIGluc3RlYWQuXCJ9PC9fY29tcG9uZW50cy5wPjwvPjtcbn1cbmV4cG9ydCBkZWZhdWx0IGZ1bmN0aW9uIE1EWENvbnRlbnQocHJvcHMgPSB7fSkge1xuICBjb25zdCB7d3JhcHBlcjogTURYTGF5b3V0fSA9IHtcbiAgICAuLi5fcHJvdmlkZUNvbXBvbmVudHMoKSxcbiAgICAuLi5wcm9wcy5jb21wb25lbnRzXG4gIH07XG4gIHJldHVybiBNRFhMYXlvdXQgPyA8TURYTGF5b3V0IHsuLi5wcm9wc30+PF9jcmVhdGVNZHhDb250ZW50IHsuLi5wcm9wc30gLz48L01EWExheW91dD4gOiBfY3JlYXRlTWR4Q29udGVudChwcm9wcyk7XG59XG5mdW5jdGlvbiBfbWlzc2luZ01keFJlZmVyZW5jZShpZCwgY29tcG9uZW50LCBwbGFjZSkge1xuICB0aHJvdyBuZXcgRXJyb3IoXCJFeHBlY3RlZCBcIiArIChjb21wb25lbnQgPyBcImNvbXBvbmVudFwiIDogXCJvYmplY3RcIikgKyBcIiBgXCIgKyBpZCArIFwiYCB0byBiZSBkZWZpbmVkOiB5b3UgbGlrZWx5IGZvcmdvdCB0byBpbXBvcnQsIHBhc3MsIG9yIHByb3ZpZGUgaXQuXCIgKyAocGxhY2UgPyBcIlxcbkl04oCZcyByZWZlcmVuY2VkIGluIHlvdXIgY29kZSBhdCBgXCIgKyBwbGFjZSArIFwiYCBpbiBgL2FwcC9jb250ZW50L2VzbS1saW5rcy5tZHhgXCIgOiBcIlwiKSk7XG59XG4iXSwibWFwcGluZ3MiOiI7Ozs7OztBQUdBLFNBQVMsa0JBQWtCLE9BQU87Q0FDaEMsTUFBTSxjQUFjO0VBQ2xCLEdBQUc7RUFDSCxJQUFJO0VBQ0osR0FBRztFQUNILElBQUdBLDJCQUFrQixDQUFDO0VBQ3RCLEdBQUcsTUFBTTtDQUNYLEdBQUcsRUFBQyxlQUFlLGFBQVk7Q0FDL0IsSUFBSSxDQUFDLGVBQWUscUJBQXFCLGlCQUFpQixJQUFJO0NBQzlELElBQUksQ0FBQyxVQUFVLHFCQUFxQixZQUFZLE1BQU0sWUFBWTtDQUNsRSxPQUFPO0VBQUUsaUNBQUMsWUFBWSxJQUFiO0dBQWdCLElBQUc7YUFBbkIsQ0FBOEMsZ0NBQUMsZUFBRCxFQUFlLElBQUcsMkJBQTRCLElBQUUsMEJBQTJDOztFQUFFO0VBQUssaUNBQUMsWUFBWSxHQUFiLGFBQWdCLG9EQUFtRCxnQ0FBQyxZQUFZLEdBQWI7R0FBZSxNQUFLO2FBQXFCLGlCQUFpQjtFQUFpQixFQUFnQjtFQUFFO0VBQUssaUNBQUMsWUFBWSxHQUFiLGFBQWdCLDRHQUEyRyxnQ0FBQyxZQUFZLEdBQWI7R0FBZSxNQUFLO2FBQXNCO0VBQTRCLEVBQWdCO0VBQUU7RUFBSyxpQ0FBQyxZQUFZLEdBQWIsYUFBZ0IsMkNBQTBDLGdDQUFDLEtBQUQ7R0FBRyxNQUFNLFdBQVc7YUFBSTtFQUFnQixFQUFnQjtFQUFFO0VBQUssaUNBQUMsWUFBWSxHQUFiO0dBQWdCO0dBQStDLGFBQWE7R0FBRztHQUFtQyxnQ0FBQyxVQUFELEVBQVUsUUFBUSxhQUFhLEVBQUk7R0FBRTtFQUEyQjtDQUFHO0FBQ3QwQjtBQUNlLFNBQVMsV0FBVyxRQUFRLENBQUMsR0FBRztDQUM3QyxNQUFNLEVBQUMsU0FBUyxjQUFhO0VBQzNCLElBQUdBLDJCQUFrQixDQUFDO0VBQ3RCLEdBQUcsTUFBTTtDQUNYO0NBQ0EsT0FBTyxZQUFZLGdDQUFDLFdBQUQ7RUFBVyxHQUFJO1lBQU8sZ0NBQUMsbUJBQUQsRUFBbUIsR0FBSSxNQUFRO0NBQVksS0FBSSxrQkFBa0IsS0FBSztBQUNqSDs7QUFDQSxTQUFTLHFCQUFxQixJQUFJLFdBQVcsT0FBTztDQUNsRCxNQUFNLElBQUksTUFBTSxlQUFlLFlBQVksY0FBYyxZQUFZLE9BQU8sS0FBSyx3RUFBd0UsUUFBUSx3Q0FBd0MsUUFBUSxzQ0FBc0MsR0FBRztBQUM1UCJ9