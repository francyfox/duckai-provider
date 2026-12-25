// The fake browser the challenge script runs in. It is fingerprinted, so the
// odd-looking details are deliberate: constructor names, enumerable prototype
// methods (hence functions, not classes) and the order of the globals.
import { createHash } from "node:crypto";
import { ORIGIN } from "../duckai.constants";
import {
	type ChildNode,
	collectText,
	type ElementNode,
	isText,
	parseFragment,
	serializeNodes,
} from "./dom-parser";

interface MockElement extends ElementNode {
	[property: string]: any;
}

type ElementConstructor = new (tag: string) => MockElement;

const btoa = (value: string) => Buffer.from(value, "utf8").toString("base64");
const atob = (value: string) => Buffer.from(value, "base64").toString("utf8");
const noop = () => {};
const runNow = (callback: unknown) => {
	if (typeof callback === "function") callback();
	return 0;
};

/** A box inside an off-screen but laid out iframe: only "> 0" is tested. */
const WIDTH = 24;
const HEIGHT = 22;

function createStorage() {
	const items: Record<string, string> = {};
	return {
		getItem: (key: string) => (key in items ? items[key] : null),
		setItem(key: string, value: unknown) {
			items[key] = String(value);
		},
		removeItem(key: string) {
			delete items[key];
		},
		clear() {
			for (const key in items) delete items[key];
		},
		key: (index: number) => Object.keys(items)[index] || null,
		get length() {
			return Object.keys(items).length;
		},
	};
}

/** Language built-ins the script expects to find on `window`. */
const builtins = () => ({
	Array,
	Promise,
	Proxy,
	Symbol,
	Object,
	JSON,
	Math,
	Date,
	String,
	Number,
	Boolean,
	RegExp,
	Map,
	Set,
	WeakMap,
	WeakSet,
	Error,
	TypeError,
	RangeError,
	ReferenceError,
	SyntaxError,
	EvalError,
	URIError,
	AggregateError,
	Int8Array,
	Uint8Array,
	Uint8ClampedArray,
	Uint16Array,
	Uint32Array,
	Int16Array,
	Int32Array,
	Float32Array,
	Float64Array,
	BigInt64Array,
	BigUint64Array,
	ArrayBuffer,
	SharedArrayBuffer,
	DataView,
	BigInt,
	parseInt,
	parseFloat,
	isNaN,
	isFinite,
	encodeURIComponent,
	decodeURIComponent,
	encodeURI,
	decodeURI,
});

export function createBrowserMock(userAgent: string) {
	// Challenges check constructor.name === "NodeList".
	function NodeList(this: any, items: unknown[]) {
		items.forEach((item, i) => {
			this[i] = item;
		});
		this.length = items.length;
	}
	NodeList.prototype.item = function (this: any, index: number) {
		return this[index] || null;
	};
	NodeList.prototype.forEach = function (this: any, callback: Function) {
		for (let i = 0; i < this.length; i++) callback(this[i], i, this);
	};
	const nodeList = (items: unknown[]) => new (NodeList as any)(items);

	function Element(this: MockElement, tagName: string) {
		const name = String(tagName || "").toLowerCase();
		this.tag = name;
		this.tagName = name.toUpperCase();
		this.nodeType = 1;
		this.nodeName = this.tagName;
		this.parentNode = null;
		this.ownerDocument = null;
		this.attributes = {};
		this.srcdoc = "";
		this.src = "";
		this.style = {
			cssText: "",
			display: "inline-block",
			getPropertyValue(this: { display?: string }, property: string) {
				return String(property).toLowerCase() === "display" ? this.display || "inline-block" : "";
			},
		};
		this.offsetWidth = WIDTH;
		this.offsetHeight = HEIGHT;
		this.scrollHeight = HEIGHT;
		this.clientWidth = WIDTH;
		this.clientHeight = HEIGHT;
		this._kids = [];

		Object.defineProperty(this, "textContent", {
			get: () => collectText(this._kids),
			set: (value) => {
				const text = value == null ? "" : String(value);
				this._kids = text ? [{ text, nodeType: 3 }] : [];
			},
			configurable: true,
		});
		Object.defineProperty(this, "innerHTML", {
			get: () => serializeNodes(this._kids),
			set: (value) => {
				this._kids = parseFragment(String(value), (tag) => createElement(tag, this.ownerDocument));
				for (const child of this._kids) if (!isText(child)) child.parentNode = this;
			},
			configurable: true,
		});
		// The challenge reads .length after appendChild.
		Object.defineProperty(this, "children", {
			get: () => {
				const elements = this._kids.filter((child) => !isText(child));
				return {
					get length() {
						return elements.length;
					},
					item: (index: number) => elements[index] || null,
				};
			},
			set: noop,
			configurable: true,
		});
	}

	function matches(element: MockElement, selector: string): boolean {
		const query = String(selector).trim();
		if (query === "*") return true;
		// The challenge sends a mangled attribute selector which the real frontend
		// resolves to meta[http-equiv=...].
		if (/ttp-equiv/i.test(query) && /content-security-policy/i.test(query)) {
			const value = String(element.attributes?.["http-equiv"] || "");
			return (
				(!element.tag || element.tag === "meta") &&
				value.toLowerCase().includes("content-security-policy")
			);
		}
		const sameTag = (tag: string) => !tag || element.tagName?.toLowerCase() === tag.toLowerCase();
		const hash = query.indexOf("#");
		if (hash >= 0) {
			return sameTag(query.slice(0, hash)) && element.attributes?.id === query.slice(hash + 1);
		}
		const dot = query.indexOf(".");
		if (dot >= 0) {
			const classes = String(element.attributes?.class || "").split(/\s+/);
			return sameTag(query.slice(0, dot)) && classes.includes(query.slice(dot + 1));
		}
		return element.tagName?.toLowerCase() === query.toLowerCase();
	}

	function findAll(root: MockElement, selector: string, found: MockElement[] = []) {
		for (const child of root._kids || []) {
			if (isText(child)) continue;
			if (matches(child as MockElement, selector)) found.push(child as MockElement);
			findAll(child as MockElement, selector, found);
		}
		return found;
	}

	Element.prototype.appendChild = function (this: MockElement, child: MockElement) {
		child.parentNode = this;
		child.ownerDocument = this.ownerDocument;
		this._kids.push(child);
		return child;
	};
	Element.prototype.removeChild = function (this: MockElement, child: MockElement) {
		const index = this._kids ? this._kids.indexOf(child) : -1;
		if (index >= 0) this._kids.splice(index, 1);
		child.parentNode = null;
		return child;
	};
	Element.prototype.querySelectorAll = function (this: MockElement, selector: string) {
		return nodeList(findAll(this, selector));
	};
	Element.prototype.querySelector = function (this: MockElement, selector: string) {
		return findAll(this, selector)[0] || null;
	};
	Element.prototype.getAttribute = function (this: MockElement, name: string) {
		const key = String(name).toLowerCase();
		return Object.hasOwn(this.attributes, key) ? this.attributes[key] : null;
	};
	Element.prototype.setAttribute = function (this: MockElement, name: string, value: unknown) {
		this.attributes[String(name).toLowerCase()] = String(value);
	};
	Element.prototype.getBoundingClientRect = () => ({
		width: WIDTH,
		height: HEIGHT,
		top: 0,
		right: WIDTH,
		bottom: HEIGHT,
		left: 0,
		x: 0,
		y: 0,
	});
	Element.prototype.addEventListener = noop;
	Element.prototype.removeEventListener = noop;
	Element.prototype.focus = noop;
	Element.prototype.blur = noop;
	Element.prototype.cloneNode = function (this: MockElement, deep = false) {
		const copy = createElement(this.tagName, this.ownerDocument);
		copy.attributes = { ...this.attributes };
		copy.srcdoc = this.srcdoc;
		copy.src = this.src;
		if (deep) {
			for (const child of this._kids) {
				if (isText(child)) copy._kids.push({ text: child.text, nodeType: 3 });
				else copy.appendChild((child as MockElement).cloneNode(true));
			}
		}
		return copy;
	};

	function inherit(child: any, parent: any) {
		child.prototype = Object.create(parent.prototype);
		child.prototype.constructor = child;
	}
	function HTMLElement(this: MockElement, tag: string) {
		(Element as Function).call(this, tag);
	}
	function HTMLDivElement(this: MockElement, tag: string) {
		(HTMLElement as Function).call(this, tag);
	}
	function HTMLIFrameElement(this: MockElement, tag: string) {
		(HTMLElement as Function).call(this, tag);
	}
	function HTMLScriptElement(this: MockElement, tag: string) {
		(HTMLElement as Function).call(this, tag);
	}
	inherit(HTMLElement, Element);
	inherit(HTMLDivElement, HTMLElement);
	inherit(HTMLIFrameElement, HTMLElement);
	inherit(HTMLScriptElement, HTMLElement);

	const byTag: Record<string, unknown> = {
		div: HTMLDivElement,
		iframe: HTMLIFrameElement,
		script: HTMLScriptElement,
	};

	function createElement(tag: string, ownerDocument: unknown = null): MockElement {
		const name = String(tag || "").toLowerCase();
		const Constructor = (Object.hasOwn(byTag, name) ? byTag[name] : Element) as ElementConstructor;
		const element = new Constructor(name);
		element.ownerDocument = ownerDocument;
		return element;
	}

	const cryptoMock = {
		subtle: {
			digest(algorithm: string | { name?: string }, data: any) {
				const name = (typeof algorithm === "string" ? algorithm : algorithm?.name) ?? "";
				if (name.toUpperCase() !== "SHA-256") return Promise.resolve(new ArrayBuffer(32));
				const bytes =
					data instanceof Uint8Array ? data : new Uint8Array(data?.buffer ?? data ?? []);
				const hash = createHash("sha256").update(bytes).digest();
				return Promise.resolve(new Uint8Array(hash).buffer);
			},
		},
		getRandomValues(array: any) {
			for (let i = 0; i < array.length; i++) array[i] = Math.floor(Math.random() * 256);
			return array;
		},
	};

	function TextEncoderMock() {}
	TextEncoderMock.prototype.encode = (value: unknown) =>
		new Uint8Array(Buffer.from(value == null ? "" : String(value), "utf8"));
	function TextDecoderMock() {}
	TextDecoderMock.prototype.decode = (input: any) => {
		if (!input) return "";
		const bytes = input instanceof Uint8Array ? input : new Uint8Array(input.buffer ?? input);
		return Buffer.from(bytes).toString("utf8");
	};

	const emptyList = () => ({ length: 0, item: () => null, namedItem: () => null });
	const navigator = {
		userAgent,
		platform: "Win32",
		language: "en-US",
		languages: ["en-US", "en"],
		cookieEnabled: true,
		onLine: true,
		hardwareConcurrency: 4,
		maxTouchPoints: 0,
		vendor: "Google Inc.",
		vendorSub: "",
		productSub: "20030107",
		appCodeName: "Mozilla",
		appName: "Netscape",
		appVersion: userAgent,
		product: "Gecko",
		doNotTrack: null,
		mimeTypes: emptyList(),
		plugins: emptyList(),
		webdriver: false,
		deviceMemory: 8,
		javaEnabled: () => false,
		getBattery: () => Promise.resolve({ level: 1, charging: true }),
	};

	const location = {
		href: `${ORIGIN}/`,
		origin: ORIGIN,
		protocol: "https:",
		host: "duck.ai",
		hostname: "duck.ai",
		port: "",
		pathname: "/",
		search: "",
		hash: "",
	};

	// Browsers compute declared styles without layout; unknown ones are "".
	const getComputedStyle = (element?: MockElement) => {
		const css: string = typeof element?.style?.cssText === "string" ? element.style.cssText : "";
		const declared: Record<string, string> = {};
		for (const declaration of css.split(";")) {
			const colon = declaration.indexOf(":");
			if (colon > 0) {
				const property = declaration.slice(0, colon).trim().toLowerCase();
				declared[property] = declaration.slice(colon + 1).trim();
			}
		}
		return {
			cssText: css,
			getPropertyValue(property: string) {
				const key = String(property).trim().toLowerCase();
				if (key in declared) return declared[key];
				if (key !== "display") return "";
				return element?.style?.display || (element?.tag === "div" ? "block" : "inline");
			},
		};
	};

	function createDocument() {
		const document: any = {
			body: null,
			documentElement: null,
			head: null,
			cookie: "",
			title: "",
			referrer: "",
			URL: `${ORIGIN}/`,
			domain: "duck.ai",
			readyState: "complete",
			visibilityState: "visible",
			hidden: false,
			defaultView: null,
			location,
			createElement(tag: string) {
				return createElement(tag, this);
			},
			createTextNode: (text: unknown) => ({ text: String(text), nodeType: 3 }),
			createComment: () => ({}),
			createEvent: () => ({ initEvent: noop }),
			dispatchEvent: () => true,
			addEventListener: noop,
			removeEventListener: noop,
		};
		const [html, head, body] = ["html", "head", "body"].map((tag) => {
			const element = new (Element as unknown as ElementConstructor)(tag);
			element.ownerDocument = document;
			return element;
		});
		html._kids.push(head, body);
		head.parentNode = html;
		body.parentNode = html;
		Object.assign(document, { documentElement: html, head, body });

		document.querySelector = (selector: string) =>
			findAll(document.documentElement, selector)[0] || null;
		document.querySelectorAll = (selector: string) =>
			nodeList(findAll(document.documentElement, selector));
		document.getElementById = (id: string) =>
			findAll(document.documentElement, "*").find((item) => item.attributes?.id === id) ?? null;
		return document;
	}

	/** Same-origin srcdoc iframes expose a real document. */
	function documentFromSource(source: string) {
		const document = createDocument();
		const nodes: ChildNode[] = parseFragment(String(source || ""), (tag) =>
			createElement(tag, document),
		);
		const html = nodes.find((node) => !isText(node) && node.tag === "html") as
			| MockElement
			| undefined;
		if (!html) {
			for (const node of nodes) document.body.appendChild(node);
			return document;
		}
		document.documentElement = html;
		for (const child of html._kids as MockElement[]) {
			child.ownerDocument = document;
			if (child.tag === "head") document.head = child;
			if (child.tag === "body") document.body = child;
		}
		return document;
	}

	const document = createDocument();

	// The frontend keeps an off-screen iframe (#jsa) with a CSP meta, which
	// challenges reach through window.top.document.
	const sandboxDocument = createDocument();
	const csp = createElement("meta", sandboxDocument);
	csp.setAttribute("http-equiv", "Content-Security-Policy");
	csp.setAttribute("content", "default-src 'none'; script-src 'unsafe-inline';");
	sandboxDocument.head.appendChild(csp);

	const sandboxFrame = createElement("iframe", document);
	sandboxFrame.setAttribute("id", "jsa");
	sandboxFrame.setAttribute("sandbox", "allow-scripts allow-same-origin");
	sandboxFrame.style.cssText = "position:absolute;left:-9999px;top:-9999px;";
	document.body.appendChild(sandboxFrame);

	Object.defineProperty(HTMLIFrameElement.prototype, "contentDocument", {
		configurable: true,
		get(this: MockElement) {
			if (this === sandboxFrame) return sandboxDocument;
			const source = this.srcdoc || this.attributes?.srcdoc;
			return source ? documentFromSource(source) : null;
		},
	});
	Object.defineProperty(HTMLIFrameElement.prototype, "contentWindow", {
		configurable: true,
		get(this: MockElement) {
			const frameDocument = this.contentDocument;
			if (!frameDocument) return null;
			const frame: Record<string, unknown> = {};
			Object.assign(frame, {
				self: frame,
				window: frame,
				document: frameDocument,
				getComputedStyle,
				crypto: cryptoMock,
				btoa,
				atob,
			});
			return frame;
		},
	});

	function XMLHttpRequest(this: any) {
		Object.assign(this, {
			open: noop,
			send: noop,
			setRequestHeader: noop,
			abort: noop,
			readyState: 4,
			status: 200,
			responseText: "",
		});
	}
	function Image(this: any) {
		Object.assign(this, {
			width: 0,
			height: 0,
			naturalWidth: 0,
			naturalHeight: 0,
			complete: false,
		});
	}
	function Window() {}

	const window: any = {
		...builtins(),
		TextEncoder: TextEncoderMock,
		TextDecoder: TextDecoderMock,
		crypto: cryptoMock,
		Element,
		HTMLElement,
		HTMLDivElement,
		HTMLIFrameElement,
		HTMLScriptElement,
		NodeList,
		document,
		location,
		navigator,
		btoa,
		atob,
		getComputedStyle,
		setTimeout: runNow,
		clearTimeout: noop,
		setInterval: () => 0,
		clearInterval: noop,
		requestAnimationFrame: (callback: unknown) => {
			if (typeof callback === "function") callback(0);
			return 0;
		},
		cancelAnimationFrame: noop,
		matchMedia: () => ({
			matches: false,
			addListener: noop,
			removeListener: noop,
			addEventListener: noop,
			removeEventListener: noop,
		}),
		performance: {
			now: () => (Date.now() % 1000) + Math.random(),
			timing: { navigationStart: Date.now() - 1000 },
			timeOrigin: Date.now() - 1000,
		},
		screen: {
			width: 1920,
			height: 1080,
			availWidth: 1920,
			availHeight: 1040,
			colorDepth: 24,
			pixelDepth: 24,
		},
		history: { length: 1, state: null, scrollRestoration: "auto" },
		localStorage: createStorage(),
		sessionStorage: createStorage(),
		console: { log: noop, warn: noop, error: noop, info: noop, debug: noop },
		XMLHttpRequest,
		Image,
		__DDG_BE_VERSION__: "dev",
		__DDG_FE_CHAT_HASH__: "hash",
	};
	Object.assign(window, { self: window, top: window, parent: window, window });
	window[Symbol.toStringTag] = "Window";
	window.Window = Window;
	Window.prototype = window;
	document.defaultView = window;

	/** Names the challenge script can use as free variables. */
	const globals = [
		"window",
		"document",
		"navigator",
		"location",
		"getComputedStyle",
		"btoa",
		"atob",
		"performance",
		"screen",
		"localStorage",
		"sessionStorage",
		"history",
		"requestAnimationFrame",
		"cancelAnimationFrame",
		"matchMedia",
		"Image",
		"XMLHttpRequest",
		"Element",
		"HTMLElement",
		"HTMLDivElement",
		"HTMLIFrameElement",
		"HTMLScriptElement",
		"NodeList",
		"TextEncoder",
		"TextDecoder",
		"crypto",
		"setTimeout",
		"clearTimeout",
		"setInterval",
		"clearInterval",
		"self",
		"top",
		"parent",
		"__DDG_BE_VERSION__",
		"__DDG_FE_CHAT_HASH__",
	];
	return { window, params: Object.fromEntries(globals.map((name) => [name, window[name]])) };
}
