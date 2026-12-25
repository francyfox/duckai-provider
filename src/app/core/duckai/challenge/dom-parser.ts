// A small HTML5 fragment parser and serializer: challenges compare innerHTML
// with what a real browser would normalize it to.

export interface TextNode {
	text: string;
	nodeType: 3;
}

export interface ElementNode {
	tag: string;
	attributes: Record<string, string>;
	parentNode: unknown;
	_kids: ChildNode[];
}

export type ChildNode = TextNode | ElementNode;

export const isText = (node: ChildNode): node is TextNode => (node as TextNode).text !== undefined;

const VOID_TAGS = new Set([
	"br",
	"img",
	"hr",
	"meta",
	"input",
	"link",
	"area",
	"base",
	"col",
	"embed",
	"source",
	"track",
	"wbr",
]);

/** Start tags that close an open <p>. */
const P_CLOSERS = new Set([
	"address",
	"article",
	"aside",
	"blockquote",
	"center",
	"details",
	"dialog",
	"dir",
	"div",
	"dl",
	"fieldset",
	"figcaption",
	"figure",
	"footer",
	"header",
	"hgroup",
	"main",
	"menu",
	"nav",
	"ol",
	"p",
	"section",
	"summary",
	"ul",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
	"pre",
	"listing",
	"form",
	"li",
	"dd",
	"dt",
	"plaintext",
	"table",
	"hr",
	"xmp",
]);

const SCOPE_STOPPERS = new Set([
	"html",
	"table",
	"td",
	"th",
	"caption",
	"applet",
	"marquee",
	"object",
	"template",
	"select",
	"optgroup",
	"option",
]);

const ATTRIBUTE = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function findTagEnd(html: string, from: number): number {
	let quote = "";
	for (let i = from; i < html.length; i++) {
		const char = html[i];
		if (quote) {
			if (char === quote) quote = "";
		} else if (char === '"' || char === "'") quote = char;
		else if (char === ">") return i;
	}
	return -1;
}

function parseAttributes(source: string): Record<string, string> {
	const attributes: Record<string, string> = {};
	for (const [, name, double, single, bare] of source.matchAll(ATTRIBUTE)) {
		attributes[name.toLowerCase()] = double ?? single ?? bare ?? "";
	}
	return attributes;
}

export function parseFragment(
	html: string,
	createElement: (tag: string) => ElementNode,
): ChildNode[] {
	const root = { tag: "#fragment", _kids: [] as ChildNode[] } as ElementNode;
	const open: ElementNode[] = [root];
	const current = () => open[open.length - 1];

	const closeParagraph = () => {
		for (let i = open.length - 1; i > 0; i--) {
			if (open[i].tag === "p") {
				open.length = i;
				return;
			}
			if (SCOPE_STOPPERS.has(open[i].tag)) return;
		}
	};

	const closeElement = (tag: string) => {
		const found = open.findLastIndex((element) => element.tag === tag);
		if (found > 0) open.length = found;
		// An orphan </p> produces an empty paragraph; other strays are ignored.
		else if (tag === "p") current()._kids.push(createElement("p"));
	};

	const openElement = (source: string) => {
		const selfClosing = /\/\s*$/.test(source);
		const inner = source.replace(/\/\s*$/, "").trim();
		const space = inner.search(/\s/);
		const tag = (space === -1 ? inner : inner.slice(0, space)).toLowerCase();
		if (!tag) return;

		if (P_CLOSERS.has(tag)) closeParagraph();
		const element = createElement(tag);
		element.tag = tag;
		if (space !== -1) Object.assign(element.attributes, parseAttributes(inner.slice(space + 1)));
		element.parentNode = current();
		current()._kids.push(element);
		if (!VOID_TAGS.has(tag) && !selfClosing) open.push(element);
	};

	let i = 0;
	while (i < html.length) {
		if (html[i] !== "<") {
			const next = html.indexOf("<", i);
			const end = next === -1 ? html.length : next;
			current()._kids.push({ text: html.slice(i, end), nodeType: 3 });
			i = end;
		} else if (html.startsWith("<!--", i)) {
			const end = html.indexOf("-->", i);
			i = end === -1 ? html.length : end + 3;
		} else if (html[i + 1] === "/") {
			const end = html.indexOf(">", i);
			if (end === -1) break; // EOF inside a tag: dropped
			closeElement(
				html
					.slice(i + 2, end)
					.trim()
					.toLowerCase()
					.split(/\s+/)[0],
			);
			i = end + 1;
		} else {
			const end = findTagEnd(html, i + 1);
			if (end === -1) break;
			openElement(html.slice(i + 1, end));
			i = end + 1;
		}
	}
	return root._kids;
}

export function serializeNodes(nodes: ChildNode[]): string {
	let html = "";
	for (const node of nodes) {
		if (isText(node)) {
			html += node.text;
			continue;
		}
		html += `<${node.tag}`;
		for (const [name, value] of Object.entries(node.attributes)) {
			html += ` ${name}="${String(value).replace(/"/g, "&quot;")}"`;
		}
		html += ">";
		if (!VOID_TAGS.has(node.tag)) html += `${serializeNodes(node._kids)}</${node.tag}>`;
	}
	return html;
}

export const collectText = (nodes: ChildNode[]): string =>
	nodes.map((node) => (isText(node) ? node.text : collectText(node._kids))).join("");
