// Pluggable host interface for per-agent PocketBase instances (default: Docker + Traefik).
import type { SandboxStats } from '../sandbox/provider';

export type PocketBaseContainerSpec = {
	agentId: number;
	slug: string;
	publicHost: string;
	image: string;
	dataVolume: string;
	releaseVolume: string | null;
	releaseVersion: number | null;
	env: Record<string, string>;
	memoryBytes: number;
	cpus: number;
	devPort?: number | null;
};

export type PocketBaseContainerInfo = {
	id: string;
	name: string;
	agentId: number | null;
	releaseVersion: number | null;
	state: string;
	created: number;
	labels: Record<string, string>;
};

export type StageTestSpec = {
	agentId: number;
	version: number;
	image: string;
	releaseVolume: string;
	backupArchive: Uint8Array | null;
	backupFormat: 'zip' | 'tar' | null;
	env: Record<string, string>;
};

export type PocketBaseHealth = {
	ok: boolean;
	status?: number;
	detail?: string;
};

export interface PocketBaseHost {
	/** Ensure superuser credentials exist in pb_data (runs offline against dataVolume). */
	upsertSuperuser(spec: {
		agentId: number;
		image: string;
		dataVolume: string;
		email: string;
		password: string;
	}): Promise<void>;

	/** Start or recreate the agent's PocketBase container; returns container id and internal HTTP URL. */
	ensureRunning(
		spec: PocketBaseContainerSpec,
	): Promise<{ containerId: string; internalUrl: string; devPort: number | null }>;

	/** Gracefully stop (SIGTERM for SQLite WAL flush) and remove the container. Never deletes pb_data. */
	stop(agentId: number): Promise<void>;

	/** Tail container stdout/stderr logs. */
	logs(agentId: number, tail?: number): Promise<string>;

	/** Probe PocketBase /api/health endpoint. */
	health(internalUrl: string, timeoutMs?: number): Promise<PocketBaseHealth>;

	/** Internal URL reachable from agents-server for an agent's PB container. */
	internalUrl(agentId: number, devPort?: number | null): string;

	/** Sandbox-facing URL and proxy routing info for an agent's PB instance. */
	sandboxEndpoint(
		agentId: number,
		publicHost: string,
		devPort?: number | null,
	): {
		publicUrl: string;
		sandboxUrl: string;
		sandboxHost: string;
		sandboxPort: number;
		proxyTarget: string | null;
	};

	/** Unpack normalized release tar into an immutable release volume. */
	writeReleaseVolume(volumeName: string, image: string, tar: Uint8Array, labels: Record<string, string>): Promise<void>;

	/** Delete an obsolete release volume (never throws if absent). */
	removeVolume(volumeName: string): Promise<void>;

	/** Create a consistent backup of pb_data (online API zip when running, or tar when stopped). */
	createBackup(spec: {
		agentId: number;
		internalUrl: string;
		dataVolume: string;
		image: string;
		running: boolean;
		superuserEmail: string;
		superuserPassword: string;
	}): Promise<{ archive: Uint8Array; format: 'zip' | 'tar' }>;

	/** Restore a backup archive (zip or tar) into pb_data (caller must stop live container first). */
	restoreBackup(spec: {
		agentId: number;
		dataVolume: string;
		image: string;
		archive: Uint8Array;
		format: 'zip' | 'tar';
		labels: Record<string, string>;
	}): Promise<void>;

	/** Run isolated dry-run verification (migrate up + serve healthcheck) against a copy of pb_data. */
	stageTest(spec: StageTestSpec): Promise<{ ok: boolean; log: string; error?: string }>;

	/** List all live/stopped PocketBase containers owned by this Agents instance. */
	list(): Promise<PocketBaseContainerInfo[]>;

	/** Resource stats for one PocketBase container. */
	stats(containerId: string): Promise<SandboxStats | null>;

	/** Remove orphaned staging containers/volumes left behind by a crash. */
	cleanStagingOrphans(): Promise<number>;
}
