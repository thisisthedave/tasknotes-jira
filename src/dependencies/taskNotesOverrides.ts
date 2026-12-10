/** Adapts URI values to the fields and validation rules exposed by TaskNotes. */

export const JIRA_KEY_PROPERTY = 'jiraIssueKey';
export const JIRA_URL_PROPERTY = 'jiraIssueUrl';

export interface TaskNotesField {
	id: string;
	source: string;
	valueType: string;
	writable: boolean;
	frontmatterKey?: string;
}

export interface TaskNotesValidation {
	issues: readonly { severity: string; code: string; field?: string; path?: readonly string[] }[];
}

/** Identifies an invalid override without exposing its value in a notice. */
export class InvalidTaskOverride extends Error {
	constructor(readonly field?: string) {
		super('Invalid TaskNotes creation override.');
	}
}

// The v1 catalog describes task records. These public creation inputs and persisted
// fields are absent from that catalog in TaskNotes 5.2.
const V1_CREATION_METADATA: readonly TaskNotesField[] = [
	{ id: 'creationContext', valueType: 'string', source: 'model', writable: true },
	{ id: 'parentNote', valueType: 'string', source: 'model', writable: true },
	{ id: 'occurrenceFilenameTemplate', valueType: 'string', source: 'model', writable: true },
	{ id: 'recurrence_original_date', valueType: 'date', source: 'model', writable: true },
	{ id: 'icsEventId', valueType: 'string[]', source: 'model', writable: true },
	{ id: 'customProperties', valueType: 'object', source: 'model', writable: true },
];

/** Checks whether a value is an object suitable for creation parameters. */
export function isOverrideObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
		&& [Object.prototype, null].includes(Object.getPrototypeOf(value) as object | null);
}

/** Checks catalog value types, leaving domain-specific constraints to the model validator. */
function matchesType(value: unknown, type: string): boolean {
	switch (type) {
		case 'string': return typeof value === 'string';
		case 'number': return typeof value === 'number' && Number.isFinite(value);
		case 'boolean': return typeof value === 'boolean';
		case 'date':
		case 'datetime': return typeof value === 'string' && Number.isFinite(Date.parse(value));
		case 'string[]': return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
		case 'dependency[]':
		case 'reminder[]':
		case 'timeEntry[]': return Array.isArray(value) && value.every(isOverrideObject);
		case 'object': return isOverrideObject(value);
		default: return true;
	}
}

/** Validates explicit inputs and merges user field aliases into native custom frontmatter. */
export function normalizeTaskOverrides(
	overrides: Record<string, unknown>,
	catalog: readonly TaskNotesField[],
	validate: (data: Record<string, unknown>) => TaskNotesValidation,
): Record<string, unknown> {
	const fields = new Map([...V1_CREATION_METADATA, ...catalog].map((field) => [field.id, field]));
	const userFields = new Map(catalog.filter((field) => field.source === 'user' && field.frontmatterKey)
		.map((field) => [field.frontmatterKey!, field]));
	const protectedKeys = new Set(['__proto__', 'constructor', 'prototype', 'tags', JIRA_KEY_PROPERTY, JIRA_URL_PROPERTY]);
	for (const field of catalog) {
		if (field.source !== 'user') protectedKeys.add(field.frontmatterKey ?? field.id);
	}

	const data: Record<string, unknown> = {};
	const custom: Record<string, unknown> = {};
	// TaskNotes also accepts customProperties, but mapped customFrontmatter would
	// otherwise win when TaskNotes writes the final YAML.
	if (isOverrideObject(overrides.customProperties)) {
		for (const [key, value] of Object.entries(overrides.customProperties)) {
			const field = userFields.get(key);
			if (!field) continue;
			if (protectedKeys.has(key) || !field.writable || !matchesType(value, field.valueType)) throw new InvalidTaskOverride(key);
			custom[key] = value;
		}
	}
	const customInput = Object.prototype.hasOwnProperty.call(overrides, 'customFrontmatter') ? overrides.customFrontmatter : {};
	if (!isOverrideObject(customInput)) throw new InvalidTaskOverride('customFrontmatter');
	for (const [key, value] of Object.entries(customInput)) {
		const field = userFields.get(key);
		if (!key || protectedKeys.has(key) || (field && (!field.writable || !matchesType(value, field.valueType)))) {
			throw new InvalidTaskOverride(key);
		}
		custom[key] = value;
	}

	for (const [key, value] of Object.entries(overrides)) {
		if (key === 'customFrontmatter') continue;
		const field = fields.get(key) ?? userFields.get(key);
		if (!field?.writable || !matchesType(value, field.valueType)) throw new InvalidTaskOverride(key);
		if (field.source === 'user') {
			if (!field.frontmatterKey || protectedKeys.has(field.frontmatterKey)) throw new InvalidTaskOverride(key);
			custom[field.frontmatterKey] = value;
		} else {
			data[field.id] = value;
		}
	}

	// Required fields omitted by the input are supplied later by TaskNotes creation.
	const invalid = validate(data).issues.find((issue) =>
		issue.severity === 'error' && (issue.code !== 'missing_required' || Object.prototype.hasOwnProperty.call(data, issue.field ?? '')));
	if (invalid) throw new InvalidTaskOverride(invalid.field ?? invalid.path?.[0]);
	if (Object.keys(custom).length) data.customFrontmatter = custom;
	return data;
}
