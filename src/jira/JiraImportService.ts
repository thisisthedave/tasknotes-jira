import { JiraIssueAdapter, JiraIssueAdapterError, normalizeJiraIssueKey } from '../dependencies/JiraIssueAdapter';
import { TaskNotesAdapter, TaskNotesAdapterError } from '../dependencies/TaskNotesAdapter';
import { InvalidTaskOverride, isOverrideObject, JIRA_KEY_PROPERTY, JIRA_URL_PROPERTY } from '../dependencies/taskNotesOverrides';
import { getJiraIssueUrl, mapJiraIssueWithSettings, prependJiraIssueBacklink } from './JiraFieldMapping';
import type { JiraFieldMappingSettings, TaskCreationData, TaskInfo } from './types';

export type JiraImportErrorCode = 'invalid-issue-key' | 'invalid-overrides' | 'jira-unavailable' | 'tasknotes-unavailable' | 'fetch-failed' | 'creation-failed';
export class JiraImportError extends Error { constructor(public readonly code: JiraImportErrorCode, message: string, public readonly cause?: unknown) { super(message); this.name = 'JiraImportError'; } }

/** Coordinates retries, Jira mapping, and creation through the public TaskNotes API. */
export class JiraImportService {
	private pending: Promise<unknown> = Promise.resolve();

	constructor(
		private readonly jira: JiraIssueAdapter,
		private readonly taskNotes: TaskNotesAdapter,
		private readonly getSettings: () => JiraFieldMappingSettings,
		private readonly prepare?: (data: TaskCreationData) => TaskCreationData,
	) {}

	/** Returns the existing task on retry, or creates and returns a task using the supplied overrides. */
	async importIssue(issueKey: string, overrides?: unknown): Promise<TaskInfo> {
		let key: string;
		try { key = normalizeJiraIssueKey(issueKey); }
		catch (error) { throw new JiraImportError('invalid-issue-key', 'Invalid Jira issue key.', error); }

		// Serialize the duplicate lookup and creation, including requests for moved Jira keys.
		const result = this.pending.then(() => this.importOnce(key, overrides));
		this.pending = result.catch(() => undefined);
		return result;
	}

	/** Resolves the canonical Jira issue and creates its note if the vault has no matching task. */
	private async importOnce(key: string, overrides: unknown): Promise<TaskInfo> {
		try {
			const existing = await this.taskNotes.findImportedTask(key);
			if (existing) return existing;
			return await this.createIssueTask(key, overrides);
		} catch (error) {
			if (error instanceof JiraImportError) throw error;
			if (error instanceof InvalidTaskOverride) throw new JiraImportError('invalid-overrides', error.message, error);
			if (error instanceof TaskNotesAdapterError && error.code === 'dependency-unavailable') {
				throw new JiraImportError('tasknotes-unavailable', error.message, error);
			}
			throw new JiraImportError('creation-failed', `Failed to create a task for ${key}.`, error);
		}
	}

	/** Applies explicit fields over Jira data, then restores the Jira identity on the creation input. */
	private async createIssueTask(key: string, overrides: unknown): Promise<TaskInfo> {
		let issue;
		try { issue = await this.jira.getIssue(key); }
		catch (error) {
			const code = error instanceof JiraIssueAdapterError && error.code === 'dependency-unavailable' ? 'jira-unavailable' : 'fetch-failed';
			throw new JiraImportError(code, 'Failed to fetch the Jira issue.', error);
		}
		if (issue.key !== key) {
			const existing = await this.taskNotes.findImportedTask(issue.key);
			if (existing) return existing;
		}

		if (overrides !== undefined && !isOverrideObject(overrides)) throw new InvalidTaskOverride();
		const explicit = overrides && Object.keys(overrides).length ? this.taskNotes.validateOverrides(overrides) : {};
		const mapped = mapJiraIssueWithSettings(issue, this.getSettings(), this.taskNotes.getUserFields());
		const data = { ...(this.prepare?.(mapped) ?? mapped), ...explicit };
		if (!Object.prototype.hasOwnProperty.call(explicit, 'status')) data.status = this.taskNotes.getMappedStatus(data.status);
		if (data.status === undefined) delete data.status;

		// Keep the macro and an independent frontmatter identity even when title or details are overridden.
		data.details = prependJiraIssueBacklink(data.details, issue);
		const url = getJiraIssueUrl(issue);
		data.customFrontmatter = {
			...mapped.customFrontmatter,
			...(explicit.customFrontmatter as Record<string, unknown> | undefined),
			[JIRA_KEY_PROPERTY]: issue.key,
			...(url ? { [JIRA_URL_PROPERTY]: url } : {}),
		};
		return this.taskNotes.createTask(data);
	}
}
