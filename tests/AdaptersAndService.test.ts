import { describe, expect, it, vi } from 'vitest';
import type { App } from 'obsidian';
import { JiraIssueAdapter, normalizeJiraIssueKey } from '../src/dependencies/JiraIssueAdapter';
import { TaskNotesAdapter } from '../src/dependencies/TaskNotesAdapter';
import { JiraImportService } from '../src/jira/JiraImportService';
import { createDefaultJiraMappingSettings } from '../src/jira/JiraFieldMapping';
import type { TaskNotesField, TaskNotesValidation } from '../src/dependencies/taskNotesOverrides';
import type { TaskCreationData, TaskInfo } from '../src/jira/types';

/** Supplies a writable field in the mock installed TaskNotes catalog. */
function field(id: string, valueType: string): TaskNotesField {
	return { id, valueType, source: 'model', writable: true };
}

/** Emulates the TaskNotes boundary, including its configured default and indexed notes. */
function setup() {
	const config = createDefaultJiraMappingSettings();
	config.userFields.risk = [{ mode: 'fixed', value: '3' }];
	config.userFields.flag = [{ mode: 'fixed', value: 'yes' }];
	const tasks: TaskInfo[] = [];
	const getIssue = vi.fn().mockResolvedValue({
		key: 'PROJ-1', self: 'https://jira.example.com/company/rest/api/2/issue/123',
		fields: { summary: 'Ship it', status: { name: 'Unmapped Jira status' }, labels: ['jira'] },
	});
	const createTask = vi.fn(async (data: TaskCreationData): Promise<TaskInfo> => {
		await Promise.resolve();
		const task = { ...data, ...data.customFrontmatter, status: data.status ?? 'custom-inbox', path: 'tasks/one.md' };
		tasks.push(task);
		return task;
	});
	const validateTask = vi.fn((data: Record<string, unknown>): TaskNotesValidation => ({
		issues: [
			...[ 'title', 'status', 'dateCreated', 'dateModified' ].filter((key) => data[key] === undefined)
				.map((key) => ({ severity: 'error', code: 'missing_required', field: key })),
			...(data.status === 'unknown' ? [{ severity: 'error', code: 'invalid_status', field: 'status' }] : []),
		],
	}));
	const api = {
		apiVersion: 1,
		capabilities: ['tasks.write', 'tasks.read'],
		createTask,
		listTasks: vi.fn(async () => tasks),
		catalog: {
			fields: () => [
				field('title', 'string'), field('status', 'string'), field('details', 'string'), field('tags', 'string[]'),
				field('projects', 'string[]'), field('due', 'date'), field('reminders', 'reminder[]'),
				field('attachments', 'string[]'), field('futureField', 'number'),
				{ ...field('user:risk', 'number'), source: 'user', frontmatterKey: 'risk-score' },
				{ ...field('user:flag', 'boolean'), source: 'user', frontmatterKey: 'flag' },
				{ ...field('id', 'string'), writable: false },
			],
			statuses: () => [{ value: 'custom-inbox' }, { value: 'custom-mapped' }, { value: 'custom-explicit' }],
			userFields: () => [
				{ id: 'risk', displayName: 'Risk', key: 'risk-score', type: 'number' },
				{ id: 'flag', displayName: 'Flag', key: 'flag', type: 'boolean' },
			],
		},
		model: { validateTask },
	};
	const newService = () => new JiraImportService(
		new JiraIssueAdapter(() => ({ api: { base: { getIssue } } })),
		new TaskNotesAdapter(() => ({ api })),
		() => config,
	);
	return { api, config, tasks, getIssue, createTask, validateTask, service: newService(), newService };
}

describe('dependency adapters and import', () => {
	it('normalizes keys and rejects invalid keys before plugin lookup', async () => { expect(normalizeJiraIssueKey(' proj-12 ')).toBe('PROJ-12'); const lookup = vi.fn(); await expect(new JiraIssueAdapter(lookup).getIssue('bad')).rejects.toMatchObject({ code: 'invalid-issue-key' }); expect(lookup).not.toHaveBeenCalled(); });
	it('validates dependency APIs and malformed Jira responses', async () => { await expect(new JiraIssueAdapter(() => null).getIssue('PROJ-1')).rejects.toMatchObject({ code: 'dependency-unavailable' }); const bad = new JiraIssueAdapter(() => ({ api: { base: { getIssue: vi.fn().mockResolvedValue({ key: 'PROJ-1', fields: {} }) } } })); await expect(bad.getIssue('PROJ-1')).rejects.toMatchObject({ code: 'invalid-response' }); expect(new TaskNotesAdapter(() => ({ api: { apiVersion: 2, capabilities: ['tasks.write'], createTask: vi.fn() } })).isAvailable()).toBe(false); });
	it('imports using only the issue key and retains Jira identity', async () => {
		const { service, getIssue, createTask } = setup();
		await expect(service.importIssue(' proj-1 ')).resolves.toMatchObject({ path: 'tasks/one.md' });
		expect(getIssue).toHaveBeenCalledExactlyOnceWith('PROJ-1');
		expect(createTask).toHaveBeenCalledOnce();
		expect(createTask.mock.calls[0]?.[0]).toMatchObject({
			title: 'PROJ-1 Ship it',
			details: 'JIRA:PROJ-1',
			tags: ['jira'],
			customFrontmatter: { jiraIssueKey: 'PROJ-1', jiraIssueUrl: 'https://jira.example.com/company/browse/PROJ-1' },
		});
	});

	it('leaves an omitted or unmapped status to the TaskNotes custom default', async () => {
		const { service, createTask } = setup();
		await expect(service.importIssue('PROJ-1')).resolves.toMatchObject({ status: 'custom-inbox' });
		expect(createTask.mock.calls[0]?.[0]).not.toHaveProperty('status');
	});

	it('uses a configured status mapping when there is no explicit override', async () => {
		const { config, service } = setup();
		config.enumRemaps.status = [{ jiraValues: ['Unmapped Jira status'], taskValue: 'custom-mapped' }];
		await expect(service.importIssue('PROJ-1')).resolves.toMatchObject({ status: 'custom-mapped' });
	});

	it('applies explicit core and custom values over Jira mappings, including empty lists and false', async () => {
		const { config, service, createTask, validateTask } = setup();
		config.enumRemaps.status = [{ jiraValues: ['Unmapped Jira status'], taskValue: 'custom-mapped' }];
		const overrides = {
			title: 'Agent title', details: 'Override body', status: 'custom-explicit', tags: [],
			due: '2027-01-02', projects: ['[[Project]]'], attachments: ['[[Related]]'], futureField: 0,
			'user:risk': 0, customFrontmatter: { flag: false, 'project-code': 'A-1' },
		};
		await service.importIssue('PROJ-1', overrides);
		expect(validateTask).toHaveBeenCalledWith(expect.objectContaining({ status: 'custom-explicit', futureField: 0 }));
		expect(createTask.mock.calls[0]?.[0]).toMatchObject({
			title: overrides.title, details: 'JIRA:PROJ-1\n\nOverride body', status: 'custom-explicit', tags: [],
			due: overrides.due, projects: overrides.projects, attachments: overrides.attachments, futureField: 0,
			customFrontmatter: { flag: false, 'risk-score': 0, 'project-code': 'A-1', jiraIssueKey: 'PROJ-1' },
		});
	});

	it('rejects invalid metadata, model values, and Jira identity overrides', async () => {
		const { service, createTask } = setup();
		for (const overrides of [[], { due: false }, { status: 'unknown' }, { id: 'other' }, { 'user:risk': 'bad' }, { customFrontmatter: { jiraIssueKey: 'OTHER-1' } }]) {
			await expect(service.importIssue('PROJ-1', overrides)).rejects.toMatchObject({ code: 'invalid-overrides' });
		}
		expect(createTask).not.toHaveBeenCalled();
	});

	it('returns the first note for concurrent and later retries without changing it', async () => {
		const { service, newService, getIssue, createTask, tasks } = setup();
		const [first, again] = await Promise.all([
			service.importIssue('proj-1', { title: 'Original' }),
			service.importIssue(' PROJ-1 ', { title: 'Overwrite' }),
		]);
		expect(again).toBe(first);
		tasks[0]!.title = 'Renamed';
		await expect(newService().importIssue('PROJ-1', { title: 'Overwrite' })).resolves.toMatchObject({
			title: 'Renamed', path: 'tasks/one.md',
		});
		expect(createTask).toHaveBeenCalledOnce();
		expect(getIssue).toHaveBeenCalledOnce();
	});

	it('returns a note with the persisted key after it moves outside the TaskNotes index', async () => {
		const { api } = setup();
		const file = { basename: 'Renamed', path: 'archive/renamed.md' };
		const app = {
			plugins: { getPlugin: () => ({ api }) },
			vault: { getMarkdownFiles: vi.fn(() => [file]) },
			metadataCache: { getFileCache: vi.fn(() => ({ frontmatter: { jiraIssueKey: 'PROJ-1' } })) },
		} as unknown as App;
		await expect(TaskNotesAdapter.fromApp(app).findImportedTask('PROJ-1')).resolves.toEqual({ title: 'Renamed', path: file.path });
		expect(api.listTasks).not.toHaveBeenCalled();
	});
});
