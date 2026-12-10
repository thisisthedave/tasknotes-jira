/** Stands in for the Obsidian host module when testing import entry points. */
import { vi } from 'vitest';

export const Notice = vi.fn();
export const normalizePath = vi.fn();
