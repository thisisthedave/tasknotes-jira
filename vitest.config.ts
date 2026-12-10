/** Resolves Obsidian's host-only API to test doubles during unit tests. */
import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: { alias: { obsidian: `${import.meta.dirname}/tests/obsidian.mock.ts` } },
});
