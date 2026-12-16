// Shared contracts for per-agent managed PocketBase instances.

export const PB_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
export const PB_CALLBACK_PATH_RE = /^\/[A-Za-z0-9._~/-]{1,200}$/;

export type PocketBaseStatus = 'provisioning' | 'running' | 'stopped' | 'error';

export type PocketBaseReleaseStatus =
	'validating' | 'testing' | 'deploying' | 'active' | 'superseded' | 'failed' | 'rolled_back';

export type PocketBaseFilesManifest = {
	hooks: string[];
	migrations: string[];
	public: string[];
	totalBytes: number;
};

export type PocketBaseRelease = {
	id: number;
	version: number;
	status: PocketBaseReleaseStatus;
	sha256: string;
	summary: string;
	files_manifest: PocketBaseFilesManifest;
	has_migrations: boolean;
	migration_names: string[];
	callback_path: string | null;
	actor: 'agent' | 'owner';
	run_id: number | null;
	pre_backup_id: number | null;
	staging_log: string | null;
	error: string | null;
	created_at: number;
	activated_at: number | null;
};

export type PocketBaseBackup = {
	id: number;
	release_id: number | null;
	reason: 'pre_deploy' | 'manual' | 'pre_restore';
	size_bytes: number;
	sha256: string;
	created_at: number;
};

export type PocketBaseEnvKey = {
	name: string;
	updated_at: number;
};

export type PocketBaseDelivery = {
	id: number;
	run_id: number;
	event: string;
	url: string;
	status: string;
	attempts: number;
	last_code: number | null;
	last_error: string | null;
	next_at: number | null;
	created_at: number;
	delivered_at: number | null;
};

export type PocketBaseView = {
	enabled: boolean;
	domainTemplate: string;
	suggestedSlug: string;
	instance: {
		agent_id: number;
		slug: string;
		status: PocketBaseStatus;
		publicUrl: string;
		adminUrl: string;
		pb_image: string;
		active_release_id: number | null;
		active_version: number | null;
		superuser_email: string;
		device_id: number | null;
		callback_path: string | null;
		last_error: string | null;
		last_health_at: number | null;
		created_at: number;
		updated_at: number;
	} | null;
	releases: PocketBaseRelease[];
	backups: PocketBaseBackup[];
	env: PocketBaseEnvKey[];
	deliveries: PocketBaseDelivery[];
};

export type PocketBaseRequestStatus = 'pending' | 'approved' | 'rejected';

export type PocketBaseRequestView = {
	id: string;
	agent_id: number;
	status: PocketBaseRequestStatus;
	reason: string;
	suggested_slug: string;
	domainTemplate: string;
	publicUrl: string | null;
	adminUrl: string | null;
	error: string | null;
	created_at: number;
	decided_at: number | null;
};

export function slugifyAgentName(name: string, agentId: number): string {
	const base = name
		.normalize('NFKD')
		.replace(/\p{Diacritic}/gu, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 32)
		.replace(/-+$/, '');
	const candidate = base.length >= 3 ? base : `agent-${agentId}`;
	return PB_SLUG_RE.test(candidate) ? candidate : `agent-${agentId}`;
}
