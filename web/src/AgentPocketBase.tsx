// Owner/admin management view for an agent's dedicated PocketBase instance.
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
	Archive,
	Copy,
	Database,
	Download,
	ExternalLink,
	Eye,
	EyeOff,
	KeyRound,
	Loader2,
	Play,
	RefreshCw,
	RotateCcw,
	Square,
	Terminal,
	Trash2,
	Upload,
} from 'lucide-react';
import { api, ago } from './api';
import type { PocketBaseRelease, PocketBaseView } from '../../shared/pocketbase';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { toast } from 'sonner';

const STATUS_LABEL: Record<string, string> = {
	provisioning: 'Aprovisionando',
	running: 'En línea',
	stopped: 'Detenida',
	error: 'Error',
	validating: 'Validando',
	testing: 'Probando',
	deploying: 'Desplegando',
	active: 'Activa',
	superseded: 'Anterior',
	failed: 'Falló',
	rolled_back: 'Revertida',
};

const kb = (n: number) =>
	n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;

export function AgentPocketBase({ agentId }: { agentId: number }) {
	const [data, setData] = useState<PocketBaseView | null>(null);
	const [error, setError] = useState('');
	const [busy, setBusy] = useState<string | null>(null);

	// Provision form
	const [slug, setSlug] = useState('');

	// Credentials reveal
	const [creds, setCreds] = useState<{ email: string; password: string } | null>(null);
	const [showCreds, setShowCreds] = useState(false);

	// Logs dialog
	const [logsOpen, setLogsOpen] = useState(false);
	const [logsText, setLogsText] = useState('');
	const [logsLoading, setLogsLoading] = useState(false);

	// Release detail / staging logs dialog
	const [inspectRelease, setInspectRelease] = useState<PocketBaseRelease | null>(null);

	// Rollback with backup modal (when schema migrations differ)
	const [rollbackTarget, setRollbackTarget] = useState<PocketBaseRelease | null>(null);
	const [selectedBackupId, setSelectedBackupId] = useState<string>('');

	// Manual upload form
	const [bundleFile, setBundleFile] = useState<File | null>(null);
	const [summary, setSummary] = useState('');

	// Env var form
	const [envName, setEnvName] = useState('');
	const [envValue, setEnvValue] = useState('');

	// Callback path form
	const [callbackPath, setCallbackPath] = useState('');

	const load = useCallback(async () => {
		try {
			const v = await api<PocketBaseView>(`/agents/${agentId}/pocketbase`);
			setData(v);
			setSlug((cur) => cur || v.suggestedSlug);
			setCallbackPath(v.instance?.callback_path ?? '');
			setError('');
		} catch (e) {
			setError((e as Error).message);
		}
	}, [agentId]);

	useEffect(() => {
		setData(null);
		setCreds(null);
		setShowCreds(false);
		void load();
	}, [load]);

	const run = async (key: string, fn: () => Promise<void>, okMsg?: string) => {
		setBusy(key);
		setError('');
		try {
			await fn();
			if (okMsg) toast.success(okMsg);
		} catch (e) {
			const m = (e as Error).message;
			setError(m);
			toast.error(m);
		} finally {
			setBusy(null);
		}
	};

	const enable = async (e: FormEvent) => {
		e.preventDefault();
		await run(
			'enable',
			async () => {
				const v = await api<PocketBaseView>(`/agents/${agentId}/pocketbase`, {
					method: 'POST',
					body: { slug: slug.trim() || undefined },
				});
				setData(v);
			},
			'Instancia de PocketBase habilitada.',
		);
	};

	const doAction = (action: string, okMsg: string) =>
		run(
			action,
			async () => {
				const r = await api<any>(`/agents/${agentId}/pocketbase/action`, { method: 'POST', body: { action } });
				if (action === 'rotate-password') {
					setCreds(r);
					setShowCreds(true);
				} else if (action === 'backup') {
					setData(r.view);
				} else {
					setData(r);
				}
			},
			okMsg,
		);

	const revealCredentials = async () => {
		if (showCreds && creds) {
			setShowCreds(false);
			return;
		}
		await run('creds', async () => {
			const c = await api<{ email: string; password: string }>(`/agents/${agentId}/pocketbase/credentials`);
			setCreds(c);
			setShowCreds(true);
		});
	};

	const loadLogs = async () => {
		setLogsLoading(true);
		try {
			const r = await api<{ logs: string }>(`/agents/${agentId}/pocketbase/logs?tail=300`);
			setLogsText(r.logs || '(sin logs todavía)');
		} catch (e) {
			setLogsText(`Error al leer logs: ${(e as Error).message}`);
		} finally {
			setLogsLoading(false);
		}
	};

	const copy = async (text: string, label: string) => {
		await navigator.clipboard.writeText(text);
		toast.success(`${label} copiado.`);
	};

	const uploadBundle = async (e: FormEvent) => {
		e.preventDefault();
		if (!bundleFile) return;
		await run(
			'publish',
			async () => {
				const form = new FormData();
				form.append('bundle', bundleFile);
				if (summary.trim()) form.append('summary', summary.trim());
				const res = await fetch(`/api/agents/${agentId}/pocketbase/publish`, {
					method: 'POST',
					body: form,
					credentials: 'include',
				});
				const r = await res.json();
				if (!res.ok) throw new Error(r.error ?? `HTTP ${res.status}`);
				setData(r.view);
				setBundleFile(null);
				setSummary('');
				if (r.release?.status !== 'active') {
					throw new Error(r.release?.error ?? 'La publicación no quedó activa; revisa los logs de staging.');
				}
			},
			'Paquete publicado y verificado.',
		);
	};

	const triggerRollback = async (rel: PocketBaseRelease) => {
		const active = data?.releases.find((r) => r.id === data.instance?.active_release_id);
		const migA = [...(active?.migration_names ?? [])].sort().join(',');
		const migB = [...(rel.migration_names ?? [])].sort().join(',');
		if (migA !== migB) {
			setRollbackTarget(rel);
			setSelectedBackupId(String(rel.pre_backup_id ?? data?.backups[0]?.id ?? ''));
			return;
		}
		if (!confirm(`¿Volver el código de PocketBase a la versión v${rel.version}?`)) return;
		await run(
			`rollback-${rel.id}`,
			async () => {
				const v = await api<PocketBaseView>(`/agents/${agentId}/pocketbase/rollback`, {
					method: 'POST',
					body: { version: rel.version },
				});
				setData(v);
			},
			`PocketBase volvió a v${rel.version}.`,
		);
	};

	const confirmRollbackWithBackup = async () => {
		if (!rollbackTarget || !selectedBackupId) return;
		await run(
			'rollback-restore',
			async () => {
				const v = await api<PocketBaseView>(`/agents/${agentId}/pocketbase/rollback`, {
					method: 'POST',
					body: { version: rollbackTarget.version, restoreBackupId: Number(selectedBackupId) },
				});
				setData(v);
				setRollbackTarget(null);
			},
			`Revertido a v${rollbackTarget.version} con respaldo #${selectedBackupId}.`,
		);
	};

	const saveEnv = async (e: FormEvent) => {
		e.preventDefault();
		if (!envName.trim() || !envValue) return;
		await run(
			'env',
			async () => {
				const v = await api<PocketBaseView>(`/agents/${agentId}/pocketbase/env`, {
					method: 'PUT',
					body: { name: envName.trim(), value: envValue },
				});
				setData(v);
				setEnvName('');
				setEnvValue('');
			},
			'Variable guardada (instancia reiniciada si estaba activa).',
		);
	};

	const removeEnv = async (name: string) => {
		if (!confirm(`¿Borrar la variable ${name}?`)) return;
		await run(
			`del-env-${name}`,
			async () => {
				const v = await api<PocketBaseView>(`/agents/${agentId}/pocketbase/env/${encodeURIComponent(name)}`, {
					method: 'DELETE',
				});
				setData(v);
			},
			`Variable ${name} borrada.`,
		);
	};

	const saveCallback = async (e: FormEvent) => {
		e.preventDefault();
		await run(
			'callback',
			async () => {
				const v = await api<PocketBaseView>(`/agents/${agentId}/pocketbase/callback`, {
					method: 'PUT',
					body: { callbackPath: callbackPath.trim() || null },
				});
				setData(v);
			},
			'Ruta de callback guardada.',
		);
	};

	if (!data) {
		return (
			<div className="section-body">
				<p role={error ? 'alert' : 'status'} className={error ? 'error' : 'muted'}>
					{error || 'Cargando PocketBase…'}
				</p>
			</div>
		);
	}

	if (!data.enabled || !data.instance) {
		const previewHost = data.domainTemplate.replace(/\{\{slug\}\}/g, slug.trim() || data.suggestedSlug);
		return (
			<div className="section-body max-w-2xl">
				<div className="panel space-y-4">
					<div className="flex items-start gap-3">
						<Database className="mt-1 size-5 text-primary" aria-hidden="true" />
						<div>
							<h2 className="!mb-1">PocketBase propio del agente</h2>
							<p className="muted text-sm">
								Dale a este agente una instancia persistente de PocketBase con SQLite, almacenamiento de archivos, rutas
								Goja (<code>pb_hooks</code>), migraciones (<code>pb_migrations</code>) y eventos SSE siempre activos,
								incluso mientras el agente duerme.
							</p>
						</div>
					</div>
					<form className="space-y-4" onSubmit={enable}>
						<div className="grid gap-2">
							<Label htmlFor="pb-slug">Subdominio</Label>
							<Input
								id="pb-slug"
								value={slug}
								onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
								placeholder={data.suggestedSlug}
								maxLength={40}
							/>
							<p className="text-xs text-muted-foreground">
								Dirección: <code>https://{previewHost}</code> (accesible desde la LAN / tailnet).
							</p>
						</div>
						{error && (
							<p role="alert" className="error text-sm">
								{error}
							</p>
						)}
						<Button type="submit" disabled={busy !== null}>
							{busy === 'enable' ? <Loader2 className="animate-spin" /> : <Database />}
							Habilitar PocketBase
						</Button>
					</form>
				</div>
			</div>
		);
	}

	const inst = data.instance;

	return (
		<div className="section-body space-y-6">
			{/* Status & Controls */}
			<section className="panel space-y-4">
				<div className="flex flex-wrap items-start justify-between gap-3">
					<div className="space-y-1">
						<div className="flex items-center gap-2">
							<Database className="size-4 text-primary" aria-hidden="true" />
							<h2 className="!mb-0">Instancia PocketBase</h2>
							<Badge
								variant={inst.status === 'running' ? 'default' : inst.status === 'error' ? 'destructive' : 'secondary'}
							>
								{STATUS_LABEL[inst.status] ?? inst.status}
							</Badge>
							{inst.active_version && <Badge variant="outline">v{inst.active_version}</Badge>}
						</div>
						<div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
							<a
								className="inline-flex items-center gap-1 underline"
								href={inst.publicUrl}
								target="_blank"
								rel="noreferrer"
							>
								{inst.publicUrl}
								<ExternalLink className="size-3" />
							</a>
							<a
								className="inline-flex items-center gap-1 underline"
								href={inst.adminUrl}
								target="_blank"
								rel="noreferrer"
							>
								Panel /_/
								<ExternalLink className="size-3" />
							</a>
							{inst.last_health_at && <span>Salud verificada {ago(inst.last_health_at)}</span>}
						</div>
					</div>
					<div className="flex flex-wrap gap-2">
						{inst.status === 'running' ? (
							<>
								<Button
									size="sm"
									variant="outline"
									disabled={busy !== null}
									onClick={() => void doAction('restart', 'Instancia reiniciada.')}
								>
									<RefreshCw className={busy === 'restart' ? 'animate-spin' : ''} />
									Reiniciar
								</Button>
								<Button
									size="sm"
									variant="outline"
									disabled={busy !== null}
									onClick={() => void doAction('stop', 'Instancia detenida.')}
								>
									<Square />
									Detener
								</Button>
							</>
						) : (
							<Button size="sm" disabled={busy !== null} onClick={() => void doAction('start', 'Instancia iniciada.')}>
								<Play />
								Iniciar
							</Button>
						)}
						<Button
							size="sm"
							variant="outline"
							disabled={busy !== null}
							onClick={() => void doAction('backup', 'Respaldo creado.')}
						>
							<Archive />
							Respaldar
						</Button>
						<Button
							size="sm"
							variant="outline"
							onClick={() => {
								setLogsOpen(true);
								void loadLogs();
							}}
						>
							<Terminal />
							Logs
						</Button>
					</div>
				</div>

				{inst.last_error && (
					<p
						role="alert"
						className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive"
					>
						{inst.last_error}
					</p>
				)}

				{/* Superuser credentials */}
				<div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 p-3 text-xs">
					<KeyRound className="size-4 text-muted-foreground" aria-hidden="true" />
					<span className="font-medium">Superusuario:</span>
					<code>{inst.superuser_email}</code>
					{showCreds && creds ? (
						<>
							<code className="rounded bg-background px-1.5 py-0.5">{creds.password}</code>
							<Button size="xs" variant="ghost" onClick={() => void copy(creds.password, 'Contraseña')}>
								<Copy className="size-3" />
							</Button>
						</>
					) : (
						<span className="text-muted-foreground">••••••••••••</span>
					)}
					<div className="ml-auto flex gap-2">
						<Button size="xs" variant="outline" disabled={busy !== null} onClick={() => void revealCredentials()}>
							{showCreds ? <EyeOff className="size-3" /> : <Eye className="size-3" />}
							{showCreds ? 'Ocultar' : 'Mostrar'}
						</Button>
						<Button
							size="xs"
							variant="ghost"
							disabled={busy !== null}
							onClick={() => {
								if (confirm('¿Rotar la contraseña del superusuario?')) {
									void doAction('rotate-password', 'Contraseña rotada.');
								}
							}}
						>
							Rotar contraseña
						</Button>
					</div>
				</div>
			</section>

			{/* Releases & manual publish */}
			<section className="panel space-y-4">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div>
						<h3 className="!mb-0 text-base font-medium">Versiones publicadas</h3>
						<p className="muted text-xs">
							El agente publica automáticamente con su herramienta <code>pocketbase</code>; también puedes subir un
							paquete <code>.tar.gz</code> o <code>.zip</code> con <code>pb_hooks/</code>, <code>pb_migrations/</code> y{' '}
							<code>pb_public/</code>.
						</p>
					</div>
				</div>

				<form className="flex flex-wrap items-end gap-2 rounded-md border bg-muted/30 p-3" onSubmit={uploadBundle}>
					<div className="grid gap-1">
						<Label htmlFor="pb-bundle" className="text-xs">
							Paquete (.tar.gz / .zip)
						</Label>
						<Input
							id="pb-bundle"
							type="file"
							accept=".tar.gz,.tgz,.tar,.zip"
							onChange={(e) => setBundleFile(e.target.files?.[0] ?? null)}
						/>
					</div>
					<div className="grid min-w-[200px] flex-1 gap-1">
						<Label htmlFor="pb-summary" className="text-xs">
							Resumen
						</Label>
						<Input
							id="pb-summary"
							value={summary}
							onChange={(e) => setSummary(e.target.value)}
							placeholder="Descripción breve del cambio"
						/>
					</div>
					<Button type="submit" size="sm" disabled={!bundleFile || busy !== null}>
						{busy === 'publish' ? <Loader2 className="animate-spin" /> : <Upload />}
						Publicar
					</Button>
				</form>

				{data.releases.length === 0 ? (
					<p className="muted text-sm">Aún no hay paquetes publicados.</p>
				) : (
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>Versión</TableHead>
								<TableHead>Estado</TableHead>
								<TableHead>Origen</TableHead>
								<TableHead>Contenido</TableHead>
								<TableHead>Resumen</TableHead>
								<TableHead>Fecha</TableHead>
								<TableHead className="text-right">Acciones</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{data.releases.map((r) => (
								<TableRow key={r.id}>
									<TableCell className="font-mono text-xs">v{r.version}</TableCell>
									<TableCell>
										<Badge
											variant={
												r.status === 'active'
													? 'default'
													: r.status === 'failed' || r.status === 'rolled_back'
														? 'destructive'
														: 'secondary'
											}
										>
											{STATUS_LABEL[r.status] ?? r.status}
										</Badge>
									</TableCell>
									<TableCell className="text-xs">{r.actor === 'agent' ? 'Agente' : 'Dueño'}</TableCell>
									<TableCell className="text-xs text-muted-foreground">
										{r.files_manifest?.hooks?.length ?? 0} hooks · {r.files_manifest?.migrations?.length ?? 0} mig ·{' '}
										{r.files_manifest?.public?.length ?? 0} pub
									</TableCell>
									<TableCell className="max-w-[240px] truncate text-xs" title={r.error ?? r.summary}>
										{r.error ? <span className="text-destructive">{r.error}</span> : r.summary || '—'}
									</TableCell>
									<TableCell className="text-xs text-muted-foreground">{ago(r.created_at)}</TableCell>
									<TableCell className="text-right">
										<div className="inline-flex gap-1">
											{r.staging_log && (
												<Button size="xs" variant="ghost" onClick={() => setInspectRelease(r)}>
													Log
												</Button>
											)}
											{r.status === 'superseded' && (
												<Button
													size="xs"
													variant="outline"
													disabled={busy !== null}
													onClick={() => void triggerRollback(r)}
												>
													<RotateCcw className="size-3" />
													Volver
												</Button>
											)}
										</div>
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				)}
			</section>

			{/* Environment variables (secrets) */}
			<section className="panel space-y-3">
				<div>
					<h3 className="!mb-0 text-base font-medium">Variables de entorno (secretos para pb_hooks)</h3>
					<p className="muted text-xs">
						Cifradas en reposo e inyectadas en el contenedor de PocketBase (<code>$os.getenv("NOMBRE")</code>). El
						agente solo ve los nombres, nunca los valores.
					</p>
				</div>
				<form className="flex flex-wrap items-end gap-2" onSubmit={saveEnv}>
					<div className="grid gap-1">
						<Label htmlFor="pb-env-name" className="text-xs">
							Nombre
						</Label>
						<Input
							id="pb-env-name"
							value={envName}
							onChange={(e) => setEnvName(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ''))}
							placeholder="CUBY_WORK_KEY"
						/>
					</div>
					<div className="grid min-w-[220px] flex-1 gap-1">
						<Label htmlFor="pb-env-val" className="text-xs">
							Valor
						</Label>
						<Input
							id="pb-env-val"
							type="password"
							value={envValue}
							onChange={(e) => setEnvValue(e.target.value)}
							placeholder="Secreto"
						/>
					</div>
					<Button type="submit" size="sm" disabled={!envName.trim() || !envValue || busy !== null}>
						Guardar
					</Button>
				</form>
				{data.env.length > 0 && (
					<ul className="divide-y rounded-md border text-xs">
						{data.env.map((e) => (
							<li key={e.name} className="flex items-center justify-between px-3 py-2">
								<div>
									<code className="font-medium">{e.name}</code>
									<span className="ml-2 text-muted-foreground">actualizada {ago(e.updated_at)}</span>
								</div>
								<Button size="xs" variant="ghost" disabled={busy !== null} onClick={() => void removeEnv(e.name)}>
									<Trash2 className="size-3 text-destructive" />
								</Button>
							</li>
						))}
					</ul>
				)}
			</section>

			{/* Agents Callback & Device Token */}
			<section className="panel space-y-3">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div>
						<h3 className="!mb-0 text-base font-medium">Integración con Agents</h3>
						<p className="muted text-xs">
							PocketBase recibe automáticamente <code>AGENTS_API_URL</code>, <code>AGENTS_AGENT_ID</code>,{' '}
							<code>AGENTS_DEVICE_TOKEN</code> y <code>AGENTS_CALLBACK_SECRET</code>.
						</p>
					</div>
					<Button
						size="sm"
						variant="outline"
						disabled={busy !== null}
						onClick={() => {
							if (confirm('¿Rotar el token de dispositivo que usa PocketBase para hablar con Agents?')) {
								void doAction('rotate-device-token', 'Token de dispositivo rotado.');
							}
						}}
					>
						Rotar token de dispositivo
					</Button>
				</div>
				<form className="flex flex-wrap items-end gap-2" onSubmit={saveCallback}>
					<div className="grid min-w-[260px] flex-1 gap-1">
						<Label htmlFor="pb-cb" className="text-xs">
							Ruta de callback de corridas (opcional)
						</Label>
						<Input
							id="pb-cb"
							value={callbackPath}
							onChange={(e) => setCallbackPath(e.target.value)}
							placeholder="/api/agents/callback"
						/>
					</div>
					<Button type="submit" size="sm" disabled={busy !== null}>
						Guardar ruta
					</Button>
				</form>
				{data.deliveries.length > 0 && (
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>Corrida</TableHead>
								<TableHead>Evento</TableHead>
								<TableHead>Estado</TableHead>
								<TableHead>Intentos</TableHead>
								<TableHead>Código</TableHead>
								<TableHead>Fecha</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{data.deliveries.slice(0, 10).map((d) => (
								<TableRow key={d.id}>
									<TableCell className="font-mono text-xs">#{d.run_id}</TableCell>
									<TableCell className="text-xs">{d.event}</TableCell>
									<TableCell>
										<Badge
											variant={
												d.status === 'delivered' ? 'default' : d.status === 'failed' ? 'destructive' : 'secondary'
											}
										>
											{d.status}
										</Badge>
									</TableCell>
									<TableCell className="text-xs">{d.attempts}</TableCell>
									<TableCell className="text-xs" title={d.last_error ?? ''}>
										{d.last_code ?? '—'}
									</TableCell>
									<TableCell className="text-xs text-muted-foreground">{ago(d.created_at)}</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				)}
			</section>

			{/* Backups */}
			<section className="panel space-y-3">
				<h3 className="!mb-0 text-base font-medium">Respaldos de pb_data</h3>
				{data.backups.length === 0 ? (
					<p className="muted text-sm">Todavía no hay respaldos guardados.</p>
				) : (
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>ID</TableHead>
								<TableHead>Motivo</TableHead>
								<TableHead>Tamaño</TableHead>
								<TableHead>Fecha</TableHead>
								<TableHead className="text-right">Acciones</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{data.backups.map((b) => (
								<TableRow key={b.id}>
									<TableCell className="font-mono text-xs">#{b.id}</TableCell>
									<TableCell className="text-xs">{b.reason}</TableCell>
									<TableCell className="text-xs">{kb(b.size_bytes)}</TableCell>
									<TableCell className="text-xs text-muted-foreground">{ago(b.created_at)}</TableCell>
									<TableCell className="text-right">
										<div className="inline-flex gap-1">
											<Button size="xs" variant="ghost" asChild>
												<a href={`/api/agents/${agentId}/pocketbase/backups/${b.id}/download`}>
													<Download className="size-3" />
													Descargar
												</a>
											</Button>
											<Button
												size="xs"
												variant="outline"
												disabled={busy !== null}
												onClick={() => {
													if (
														confirm(
															`¿Restaurar el respaldo #${b.id}? Se tomará un respaldo de seguridad del estado actual antes de reemplazar pb_data.`,
														)
													) {
														void run(
															`restore-${b.id}`,
															async () => {
																const v = await api<PocketBaseView>(
																	`/agents/${agentId}/pocketbase/backups/${b.id}/restore`,
																	{ method: 'POST' },
																);
																setData(v);
															},
															`Respaldo #${b.id} restaurado.`,
														);
													}
												}}
											>
												Restaurar
											</Button>
										</div>
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				)}
			</section>

			{/* Logs Dialog */}
			<Dialog open={logsOpen} onOpenChange={setLogsOpen}>
				<DialogContent className="max-h-[85svh] sm:max-w-3xl">
					<DialogHeader>
						<DialogTitle>Logs de PocketBase ({inst.slug})</DialogTitle>
						<DialogDescription>Últimas líneas de stdout/stderr del contenedor (secretos redactados).</DialogDescription>
					</DialogHeader>
					<div className="flex justify-end">
						<Button size="sm" variant="outline" disabled={logsLoading} onClick={() => void loadLogs()}>
							<RefreshCw className={logsLoading ? 'animate-spin' : ''} />
							Actualizar
						</Button>
					</div>
					<pre className="max-h-[55svh] overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-2xs whitespace-pre-wrap">
						{logsText}
					</pre>
				</DialogContent>
			</Dialog>

			{/* Staging Log Dialog */}
			<Dialog open={!!inspectRelease} onOpenChange={(o) => !o && setInspectRelease(null)}>
				<DialogContent className="max-h-[85svh] sm:max-w-3xl">
					<DialogHeader>
						<DialogTitle>Log de staging · v{inspectRelease?.version}</DialogTitle>
						<DialogDescription>{inspectRelease?.error ?? inspectRelease?.summary}</DialogDescription>
					</DialogHeader>
					<pre className="max-h-[55svh] overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-2xs whitespace-pre-wrap">
						{inspectRelease?.staging_log ?? '(vacío)'}
					</pre>
				</DialogContent>
			</Dialog>

			{/* Schema-divergent Rollback Dialog */}
			<Dialog open={!!rollbackTarget} onOpenChange={(o) => !o && setRollbackTarget(null)}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Volver a v{rollbackTarget?.version} (cambio de migraciones)</DialogTitle>
						<DialogDescription>
							Esta versión tiene migraciones distintas a la activa. Elige el respaldo de <code>pb_data</code> que se
							restaurará junto con el código. Antes de restaurar se guardará un respaldo de seguridad del estado actual.
						</DialogDescription>
					</DialogHeader>
					<div className="grid gap-2">
						<Label htmlFor="pb-restore-select">Respaldo a restaurar</Label>
						<select
							id="pb-restore-select"
							className="h-9 rounded-md border bg-background px-3 text-sm"
							value={selectedBackupId}
							onChange={(e) => setSelectedBackupId(e.target.value)}
						>
							{data.backups.map((b) => (
								<option key={b.id} value={b.id}>
									#{b.id} · {b.reason} · {kb(b.size_bytes)} · {ago(b.created_at)}
								</option>
							))}
						</select>
					</div>
					<div className="flex justify-end gap-2">
						<Button variant="outline" onClick={() => setRollbackTarget(null)}>
							Cancelar
						</Button>
						<Button
							variant="destructive"
							disabled={!selectedBackupId || busy !== null}
							onClick={() => void confirmRollbackWithBackup()}
						>
							Restaurar y volver a v{rollbackTarget?.version}
						</Button>
					</div>
				</DialogContent>
			</Dialog>
		</div>
	);
}
