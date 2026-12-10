import type { App } from 'obsidian';
import type { TaskCreationData, TaskInfo, UserMappedField } from '../jira/types';
import { hasJiraIssueBacklink } from '../jira/JiraFieldMapping';
import { JIRA_KEY_PROPERTY, normalizeTaskOverrides, type TaskNotesField, type TaskNotesValidation } from './taskNotesOverrides';

export const TASKNOTES_PLUGIN_ID = 'tasknotes';
export class TaskNotesAdapterError extends Error { constructor(public readonly code: 'dependency-unavailable' | 'creation-failed', message: string, public readonly cause?: unknown) { super(message); this.name = 'TaskNotesAdapterError'; } }
interface TaskNotesApi {
	apiVersion: number; capabilities: readonly string[]; hasCapability?(capability: string): boolean;
	createTask(data: TaskCreationData, context?: { source?: string }): Promise<TaskInfo>;
	listTasks(): Promise<TaskInfo[]>;
	getTask?(path: string): Promise<TaskInfo | null>;
	catalog?: {
		userFields?(): unknown;
		fields?(): readonly TaskNotesField[];
		statuses?(): readonly { value: string }[];
	};
	model?: { validateTask?(data: Record<string, unknown>): TaskNotesValidation };
}
function getApi(plugin: unknown): TaskNotesApi | null {
	if (!plugin || typeof plugin !== 'object') return null; const api: unknown = Reflect.get(plugin, 'api');
	if (!api || typeof api !== 'object' || Reflect.get(api, 'apiVersion') !== 1 || typeof Reflect.get(api, 'createTask') !== 'function' || typeof Reflect.get(api, 'listTasks') !== 'function') return null;
	const capabilities: unknown = Reflect.get(api, 'capabilities');
	if (!Array.isArray(capabilities) || !capabilities.includes('tasks.write')) return null;
	return api as TaskNotesApi;
}
function isUserField(value: unknown): value is UserMappedField {
	if (!value || typeof value !== 'object') return false;
	return ['id', 'displayName', 'key', 'type'].every((key) => typeof Reflect.get(value, key) === 'string') && ['text', 'number', 'date', 'boolean', 'list'].includes(String(Reflect.get(value, 'type')));
}
export class TaskNotesAdapter {
	constructor(private readonly getPlugin: () => unknown, private readonly app?: App) {}
	static fromApp(app: App): TaskNotesAdapter { return new TaskNotesAdapter(() => (app as App & { plugins: { getPlugin(id: string): unknown } }).plugins.getPlugin(TASKNOTES_PLUGIN_ID), app); }
	isAvailable(): boolean { return getApi(this.getPlugin()) !== null; }
	getUserFields(): UserMappedField[] { const api = getApi(this.getPlugin()); if (!api) return []; const value = api.catalog?.userFields?.(); return Array.isArray(value) ? value.filter(isUserField) : []; }

	/** Finds imports by their stored key, including older indexed tasks with a Jira backlink. */
	async findImportedTask(key: string): Promise<TaskInfo | undefined> {
		const api = this.requireApi();
		const app = this.app;
		const file = app?.vault.getMarkdownFiles().find((note) => {
			const storedKey: unknown = app.metadataCache.getFileCache(note)?.frontmatter?.[JIRA_KEY_PROPERTY];
			return typeof storedKey === 'string' && storedKey.trim().toUpperCase() === key;
		});
		// A persisted import is still the same note if it was moved out of TaskNotes' index.
		if (file) return await api.getTask?.(file.path) ?? { path: file.path, title: file.basename };

		const tasks = await api.listTasks();
		return tasks.find((task) => {
			const storedKey = task[JIRA_KEY_PROPERTY];
			if (typeof storedKey === 'string') return storedKey.trim().toUpperCase() === key;
			return typeof task.details === 'string' && hasJiraIssueBacklink(task.details, key);
		});
	}

	/** Resolves a mapped status against the installed configuration, leaving unknown values to TaskNotes defaults. */
	getMappedStatus(value: string | undefined): string | undefined {
		if (!value) return undefined;
		const statuses = this.requireApi().catalog?.statuses?.();
		return statuses ? statuses.find((status) => status.value.toLowerCase() === value.toLowerCase())?.value : value;
	}

	/** Resolves explicit overrides using the running TaskNotes catalog and validator. */
	validateOverrides(overrides: Record<string, unknown>): Record<string, unknown> {
		const api = this.requireApi();
		const model = api.model;
		if (!api.catalog?.fields || !model?.validateTask) {
			throw new TaskNotesAdapterError('dependency-unavailable', 'TaskNotes field metadata and validation are unavailable.');
		}
		const validate = model.validateTask.bind(model);
		return normalizeTaskOverrides(overrides, api.catalog.fields(), validate);
	}

	/** Returns the runtime API needed for both creation and duplicate detection. */
	private requireApi(): TaskNotesApi {
		const api = getApi(this.getPlugin());
		if (!api) throw new TaskNotesAdapterError('dependency-unavailable', 'TaskNotes v1 task read and creation APIs are unavailable.');
		return api;
	}

	async createTask(data: TaskCreationData): Promise<TaskInfo> {
		const api = this.requireApi();
		try { return await api.createTask(data, { source: 'tasknotes-jira' }); }
		catch (error) { throw new TaskNotesAdapterError('creation-failed', 'TaskNotes could not create the imported task.', error); }
	}
}
