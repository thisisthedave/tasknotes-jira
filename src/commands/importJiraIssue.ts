/** Connects the palette dialog and Obsidian URI to the same Jira importer. */
import { Notice, normalizePath, type ObsidianProtocolData } from 'obsidian';
import type TaskNotesJiraPlugin from '../main';
import { JiraIssueAdapter } from '../dependencies/JiraIssueAdapter';
import { TaskNotesAdapter } from '../dependencies/TaskNotesAdapter';
import { InvalidTaskOverride } from '../dependencies/taskNotesOverrides';
import { JiraImportError, JiraImportService, type JiraImportErrorCode } from '../jira/JiraImportService';
import type { TaskCreationData, TaskInfo } from '../jira/types';
import { showTextInputModal } from '../ui/textInputModal';

const errorKeys: Record<JiraImportErrorCode, string> = {
	'invalid-issue-key': 'import.errors.invalidIssueKey',
	'invalid-overrides': 'import.errors.invalidOverrides',
	'jira-unavailable': 'import.errors.jiraUnavailable',
	'tasknotes-unavailable': 'import.errors.tasknotesUnavailable',
	'fetch-failed': 'import.errors.fetchFailed',
	'creation-failed': 'import.errors.creationFailed',
};

/** Supplies an optional active-note project when the Jira mapping leaves projects empty. */
function addActiveProject(plugin: TaskNotesJiraPlugin, data: TaskCreationData): TaskCreationData {
	if (!plugin.settings.useActiveNoteAsProject || data.projects?.length) return data;
	const file = plugin.app.workspace.getActiveFile();
	if (!file) return data;
	const target = normalizePath(file.path.replace(/\.md$/i, ''));
	return { ...data, projects: [`[[${target}|${file.basename}]]`] };
}

/** Builds one importer for the plugin lifetime so both entry points share the retry queue. */
export function createJiraImporter(plugin: TaskNotesJiraPlugin): JiraImportService {
	return new JiraImportService(
		JiraIssueAdapter.fromApp(plugin.app),
		TaskNotesAdapter.fromApp(plugin.app),
		() => plugin.settings.jiraMapping,
		(data) => addActiveProject(plugin, data),
	);
}

/** Announces the result of an import in the vault that received the request. */
async function reportImport(plugin: TaskNotesJiraPlugin, key: string, run: () => Promise<TaskInfo>): Promise<void> {
	try {
		const task = await run();
		new Notice(plugin.i18n.translate('import.success', { title: task.title ?? key.trim().toUpperCase() }));
	} catch (error) {
		const override = error instanceof JiraImportError ? error.cause : error;
		if (override instanceof InvalidTaskOverride && override.field) {
			new Notice(plugin.i18n.translate('import.errors.invalidOverrideField', { field: override.field }));
		} else {
			new Notice(plugin.i18n.translate(error instanceof JiraImportError ? errorKeys[error.code] : 'import.errors.unknown'));
		}
	}
}

/** Collects the issue key through the existing palette dialog. */
export async function executeJiraImport(plugin: TaskNotesJiraPlugin, importer: JiraImportService): Promise<void> {
	const key = await showTextInputModal(plugin.app, plugin.i18n);
	if (key) await reportImport(plugin, key, () => importer.importIssue(key));
}

/** Reads Obsidian's decoded URI parameters and starts an import without opening a dialog. */
export async function executeJiraUriImport(
	plugin: TaskNotesJiraPlugin,
	importer: JiraImportService,
	params: ObsidianProtocolData,
): Promise<void> {
	const key = params.issueKey ?? '';
	await reportImport(plugin, key, () => {
		let overrides: unknown;
		try { if (params.overrides !== undefined) overrides = JSON.parse(params.overrides); }
		catch (error) { throw new JiraImportError('invalid-overrides', 'Invalid overrides JSON.', error); }
		return importer.importIssue(key, overrides);
	});
}
