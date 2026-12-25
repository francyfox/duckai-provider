import { crc32, deflateSync } from "node:zlib";
import jpeg from "jpeg-js";

/** Box filter over RGB pixels. */
function downscale(source: Uint8Array, sw: number, sh: number, dw: number, dh: number) {
	const target = new Uint8Array(dw * dh * 3);
	for (let y = 0; y < dh; y++) {
		const y0 = Math.floor((y * sh) / dh);
		const y1 = Math.min(sh, Math.max(y0 + 1, Math.floor(((y + 1) * sh) / dh)));
		for (let x = 0; x < dw; x++) {
			const x0 = Math.floor((x * sw) / dw);
			const x1 = Math.min(sw, Math.max(x0 + 1, Math.floor(((x + 1) * sw) / dw)));
			const sum = [0, 0, 0];
			for (let sy = y0; sy < y1; sy++) {
				for (let sx = x0; sx < x1; sx++) {
					const i = (sy * sw + sx) * 3;
					for (let c = 0; c < 3; c++) sum[c] += source[i + c];
				}
			}
			const count = (y1 - y0) * (x1 - x0);
			for (let c = 0; c < 3; c++) target[(y * dw + x) * 3 + c] = sum[c] / count;
		}
	}
	return target;
}

function chunk(type: string, data: Uint8Array): Buffer {
	const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
	const out = Buffer.alloc(body.length + 8);
	out.writeUInt32BE(data.length, 0);
	body.copy(out, 4);
	out.writeUInt32BE(crc32(body), body.length + 4);
	return out;
}

function encodePng(rgb: Uint8Array, width: number, height: number): Buffer {
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header[8] = 8; // bit depth
	header[9] = 2; // truecolor

	// Every scanline starts with filter byte 0.
	const stride = width * 3;
	const raw = Buffer.alloc(height * (stride + 1));
	for (let y = 0; y < height; y++) {
		raw.set(rgb.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
	}

	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk("IHDR", header),
		chunk("IDAT", deflateSync(raw)),
		chunk("IEND", new Uint8Array(0)),
	]);
}

/** duck.ai rejects JPEG, so it is re-encoded and capped on the long edge. */
export function jpegToPngDataUrl(bytes: Uint8Array, maxSide = 1024): string {
	const image = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: false });
	let { width, height, data } = image;

	const scale = maxSide / Math.max(width, height);
	if (scale < 1) {
		const dw = Math.max(1, Math.round(width * scale));
		const dh = Math.max(1, Math.round(height * scale));
		data = downscale(data, width, height, dw, dh);
		width = dw;
		height = dh;
	}
	return `data:image/png;base64,${encodePng(data, width, height).toString("base64")}`;
}
