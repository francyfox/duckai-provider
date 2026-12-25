import { expect, test } from "bun:test";
import { inflateSync } from "node:zlib";
import jpeg from "jpeg-js";
import { jpegToPngDataUrl } from "./jpeg-to-png";

test("re-encodes a JPEG and caps the long edge", () => {
	const data = Buffer.alloc(40 * 20 * 4);
	for (let i = 0; i < data.length; i += 4) data.set([200, 10, 10, 255], i);
	const source = jpeg.encode({ data, width: 40, height: 20 }, 95).data;

	const url = jpegToPngDataUrl(source, 10);
	const png = Buffer.from(url.slice("data:image/png;base64,".length), "base64");

	expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([10, 5]);
	// The IDAT chunk follows the signature (8) and IHDR (25).
	const pixels = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
	expect(pixels).toHaveLength(5 * (10 * 3 + 1));
	expect(pixels[1]).toBeGreaterThan(190);
});
