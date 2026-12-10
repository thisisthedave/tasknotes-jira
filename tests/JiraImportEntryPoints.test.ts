/** Tests the palette and URI entry points with Obsidian UI primitives mocked. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Notice } from 'obsidian';
import { executeJiraImport, executeJiraUriImport } from '../src/commands/importJiraIssue';
import { createI18nService } from '../src/i18n';
import type { JiraImportService } from '../src/jira/JiraImportService';
import type TaskNotesJiraPlugin from '../src/main';
import { showTextInputModal } from '../src/ui/textInputModal';

vi.mock('../src/ui/textInputModal', () => ({ showTextInputModal: vi.fn() }));

const plugin = { i18n: createI18nService() } as TaskNotesJiraPlugin;
const importIssue = vi.fn().mockResolvedValue({ title: 'The Jira task' });
const importer = { importIssue } as unknown as JiraImportService;

describe('Jira import entry points', () => {
	beforeEach(() => vi.clearAllMocks());

	it('passes the key from the palette dialog to the importer', async () => {
		vi.mocked(showTextInputModal).mockResolvedValue('PROJ-1');
		await executeJiraImport(plugin, importer);
		expect(showTextInputModal).toHaveBeenCalledOnce();
		expect(importIssue).toHaveBeenCalledExactlyOnceWith('PROJ-1');
	});

	it('accepts a URI with only an issue key and does not open the dialog', async () => {
		await executeJiraUriImport(plugin, importer, { action: 'tasknotes-jira-import', issueKey: 'PROJ-1' });
		expect(importIssue).toHaveBeenCalledExactlyOnceWith('PROJ-1', undefined);
		expect(showTextInputModal).not.toHaveBeenCalled();
	});

	it('parses the already decoded JSON without interpreting percent signs in values', async () => {
		const overrides = { details: '50% of A & B, then %2F' };
		await executeJiraUriImport(plugin, importer, {
			action: 'tasknotes-jira-import', issueKey: 'PROJ-1', overrides: JSON.stringify(overrides),
		});
		expect(importIssue).toHaveBeenCalledExactlyOnceWith('PROJ-1', overrides);
	});

	it('reports malformed JSON without starting an import', async () => {
		await executeJiraUriImport(plugin, importer, {
			action: 'tasknotes-jira-import', issueKey: 'PROJ-1', overrides: '{',
		});
		expect(importIssue).not.toHaveBeenCalled();
		expect(Notice).toHaveBeenCalledWith('Task overrides must be a valid JSON object.');
	});
});
