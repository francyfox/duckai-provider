/** A value with a TTL. Concurrent cold calls share one load. */
export function createCache<T, A extends unknown[]>(
	ttlMs: number,
	load: (...args: A) => Promise<T>,
) {
	let entry: { value: T; at: number } | undefined;
	let pending: Promise<T> | undefined;

	return {
		get(...args: A): Promise<T> {
			if (entry && Date.now() - entry.at < ttlMs) return Promise.resolve(entry.value);
			pending ??= load(...args)
				.then((value) => {
					entry = { value, at: Date.now() };
					return value;
				})
				.finally(() => {
					pending = undefined;
				});
			return pending;
		},
		/** The last loaded value, however old. */
		stale: () => entry?.value,
		reset() {
			entry = undefined;
		},
	};
}
