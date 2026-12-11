// Apps → «Servicio interno» (076): a dev person's service of the internal network (Postgres, a NAS, S3, MQTT, SSH,
// a web panel), created from an agent's Apps and granted to it; its gear edits or deletes it. The egress proxy
// lets each agent through only to what it was granted, and only while its owner keeps the «dev» flag.
// «Probar conexión» reaches it by that same route and says what answered (its logo in Apps); an ssh one shows
// this agent's own public key, to add on the host (077).
import { useEffect, useState } from 'react';
import { Check, CircleCheck, CircleX, Copy, Loader2, PlugZap, Save, Trash2, X } from 'lucide-react';
import { api, type Agent } from '@/api';
import { FormDialog } from '@/components/access-ui';
import { useSaving } from '@/components/actions';
import { OptionSelect } from '@/components/option-select';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export type InternalKind = 'web' | 'tcp' | 'ssh';
export type InternalService = {
	id: number;
	name: string;
	description: string;
	kind: InternalKind;
	host: string;
	port: number;
	target: string | null;
	user: string | null;
	tech: string | null;
	check: { ok: boolean; detail: string; at: string } | null;
	agents: number[];
	keys: { agent: number; publicKey: string }[];
};
type ProbeResult = { ok: boolean; tech: string | null; detail: string; warning?: string };

const KINDS = [
	{ id: 'web', label: 'Web (HTTPS): un panel, S3, la API de un NAS' },
	{ id: 'tcp', label: 'TCP: Postgres, MQTT, Redis…' },
	{ id: 'ssh', label: 'SSH' },
] as const;
const DEFAULT_PORT: Record<InternalKind, string> = { web: '443', tcp: '', ssh: '22' };

export function InternalServiceDialog({
	agent,
	open,
	onOpenChange,
	editing,
	onSaved,
}: {
	agent: Pick<Agent, 'id' | 'name'>;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** Null: a new one, granted to this agent once saved. */
	editing: InternalService | null;
	onSaved: (message: string) => void;
}) {
	const [name, setName] = useState(''),
		[kind, setKind] = useState<InternalKind>('tcp'),
		[host, setHost] = useState(''),
		[port, setPort] = useState(''),
		[target, setTarget] = useState(''),
		[description, setDescription] = useState(''),
		[user, setUser] = useState(''),
		[error, setError] = useState(''),
		[probe, setProbe] = useState<ProbeResult | 'testing' | null>(null),
		// A new ssh one stays open showing its key: without it on the host the agent cannot get in.
		[newKey, setNewKey] = useState<string | null>(null),
		[copied, setCopied] = useState(false);
	const { state, run } = useSaving();
	useEffect(() => {
		if (!open) return;
		setError('');
		setName(editing?.name ?? '');
		setKind(editing?.kind ?? 'tcp');
		setHost(editing?.host ?? '');
		setPort(editing ? String(editing.port) : DEFAULT_PORT.tcp);
		setTarget(editing?.target ?? '');
		setDescription(editing?.description ?? '');
		setUser(editing?.user ?? '');
		setProbe(editing?.check ? { ok: editing.check.ok, tech: editing.tech, detail: editing.check.detail } : null);
		setNewKey(null);
		setCopied(false);
	}, [open, editing]);
	const publicKey = newKey ?? editing?.keys.find((k) => k.agent === agent.id)?.publicKey ?? null;
	const unchanged =
		!!editing &&
		editing.kind === kind &&
		editing.host === host.trim().toLowerCase() &&
		editing.port === Number(port) &&
		(editing.target ?? '') === target.trim().toLowerCase();
	const test = async () => {
		setProbe('testing');
		try {
			setProbe(
				await api<ProbeResult>('/internal-services/test', {
					body: { kind, host, port: Number(port), target, ...(unchanged ? { id: editing!.id } : {}) },
				}),
			);
		} catch (e) {
			setProbe({ ok: false, tech: null, detail: (e as Error).message });
		}
	};
	// Another place: the last result no longer says anything.
	const edit = (set: (v: string) => void) => (v: string) => {
		set(v);
		setProbe((p) => (p === 'testing' ? p : null));
	};
	const busy = state === 'saving';
	const save = async () => {
		setError('');
		try {
			await run(async () => {
				const body = { name, kind, host, port: Number(port), target, description, user };
				if (editing) {
					await api(`/internal-services/${editing.id}`, { method: 'PUT', body });
					return;
				}
				const { services } = await api<{ services: InternalService[] }>('/internal-services', { body });
				const made = services.find((s) => s.name === name.trim());
				if (!made) return;
				const granted = await api<{ services: InternalService[] }>(`/internal-services/${made.id}/grants`, {
					method: 'PUT',
					body: { agents: [...made.agents, agent.id] },
				});
				const key = granted.services.find((s) => s.id === made.id)?.keys.find((k) => k.agent === agent.id);
				if (kind === 'ssh' && key) setNewKey(key.publicKey);
			});
			if (!editing && kind === 'ssh') return; // it shows the key; «Listo» closes it
			onOpenChange(false);
			onSaved(editing ? `«${name.trim()}» guardado.` : `«${name.trim()}» conectado a ${agent.name}.`);
		} catch (e) {
			setError((e as Error).message);
		}
	};
	const remove = async () => {
		if (!editing || !confirm(`¿Borrar «${editing.name}»? Ningún agente tuyo podrá volver a entrar.`)) return;
		try {
			await run(() => api(`/internal-services/${editing.id}`, { method: 'DELETE' }));
			onOpenChange(false);
			onSaved(`«${editing.name}» borrado.`);
		} catch (e) {
			setError((e as Error).message);
		}
	};
	return (
		<FormDialog
			open={open}
			onOpenChange={onOpenChange}
			title={editing ? `Servicio interno «${editing.name}»` : 'Conectar un servicio interno'}
			description="Sólo los agentes a los que se lo concedes llegan a él, por el proxy de salida, y sólo mientras tengas acceso de desarrollador. Sus contraseñas y tokens van en la Bóveda; uno SSH trae su propia llave por agente."
		>
			<form
				className="form"
				onSubmit={(e) => {
					e.preventDefault();
					void save();
				}}
			>
				<div className="grid gap-4 sm:grid-cols-2">
					<div className="grid gap-2">
						<Label htmlFor="internal-name">Nombre</Label>
						<Input
							id="internal-name"
							value={name}
							onChange={(e) => setName(e.target.value)}
							placeholder="pg-erp"
							autoFocus={!editing}
						/>
					</div>
					<div className="grid gap-2">
						<Label htmlFor="internal-kind">Tipo</Label>
						<OptionSelect
							id="internal-kind"
							label="Tipo"
							value={kind}
							options={KINDS}
							onValueChange={(v) => {
								const k = v as InternalKind;
								// The usual port of its kind, unless one was typed.
								if (!port || port === DEFAULT_PORT[kind]) setPort(DEFAULT_PORT[k]);
								edit((x) => setKind(x as InternalKind))(k);
							}}
						/>
					</div>
					<div className="grid gap-2">
						<Label htmlFor="internal-host">Host</Label>
						<Input
							id="internal-host"
							value={host}
							onChange={(e) => edit(setHost)(e.target.value)}
							placeholder={kind === 'web' ? 'nas.cubytest.space' : 'pg.cubytest.space'}
						/>
					</div>
					<div className="grid gap-2">
						<Label htmlFor="internal-port">Puerto</Label>
						<Input
							id="internal-port"
							inputMode="numeric"
							value={port}
							onChange={(e) => edit(setPort)(e.target.value.replace(/\D/g, ''))}
							placeholder="5432"
						/>
					</div>
					{kind === 'ssh' && (
						<div className="grid gap-2 sm:col-span-2">
							<Label htmlFor="internal-user">Usuario</Label>
							<Input
								id="internal-user"
								value={user}
								onChange={(e) => setUser(e.target.value)}
								placeholder="deploy"
								autoComplete="off"
							/>
						</div>
					)}
					<div className="grid gap-2 sm:col-span-2">
						<Label htmlFor="internal-target">
							Destino <span className="font-normal text-muted-foreground">(opcional)</span>
						</Label>
						<Input
							id="internal-target"
							value={target}
							onChange={(e) => edit(setTarget)(e.target.value)}
							placeholder="192.168.20.30:5432"
						/>
						<p className="text-xs text-muted-foreground">
							A dónde se conecta el proxy si el host no resuelve ahí. Vacío: el host mismo (uno web en 443 pasa por
							Traefik).
						</p>
					</div>
					<div className="grid gap-2 sm:col-span-2">
						<Label htmlFor="internal-description">Descripción</Label>
						<Input
							id="internal-description"
							value={description}
							onChange={(e) => setDescription(e.target.value)}
							placeholder="Base del ERP, sólo lectura"
						/>
					</div>
				</div>
				{kind === 'ssh' && (editing || newKey) && (
					<div className="grid gap-2 rounded-md border bg-muted/40 p-3">
						<p className="text-sm font-medium">Llave pública de {agent.name}</p>
						{publicKey ? (
							<>
								<code className="block max-h-24 overflow-auto rounded bg-background p-2 text-xs break-all">
									{publicKey}
								</code>
								<p className="text-xs text-muted-foreground">
									Agrégala en <code>~/.ssh/authorized_keys</code>
									{user.trim() ? ` del usuario ${user.trim()}` : ''} en el host. Es sólo de este agente para este
									servicio: si se lo quitas, su llave se borra.
								</p>
								<div>
									<Button
										type="button"
										variant="outline"
										size="sm"
										onClick={() =>
											void navigator.clipboard.writeText(publicKey).then(() => {
												setCopied(true);
												setTimeout(() => setCopied(false), 1500);
											})
										}
									>
										{copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
										{copied ? 'Copiada' : 'Copiar'}
									</Button>
								</div>
							</>
						) : (
							<p className="text-xs text-muted-foreground">
								{agent.name} aún no lo tiene concedido: su llave se crea al concedérselo.
							</p>
						)}
					</div>
				)}
				{probe && (
					<div role="status" className="flex items-start gap-2 text-sm">
						{probe === 'testing' ? (
							<Loader2 className="mt-0.5 size-4 shrink-0 animate-spin" aria-hidden="true" />
						) : probe.ok ? (
							<CircleCheck className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden="true" />
						) : (
							<CircleX className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
						)}
						<div className="min-w-0">
							<p className="break-words">
								{probe === 'testing' ? 'Probando por la ruta de los agentes…' : probe.detail}
							</p>
							{probe !== 'testing' && probe.warning && (
								<p className="text-xs text-amber-700 dark:text-amber-400">{probe.warning}</p>
							)}
						</div>
						{probe !== 'testing' && probe.tech && (
							<img src={`/api/apps/logos/${probe.tech}`} alt="" className="ml-auto size-5 shrink-0" />
						)}
					</div>
				)}
				{error && (
					<p role="alert" className="error">
						{error}
					</p>
				)}
				<div className="flex flex-wrap items-center justify-end gap-2 border-t pt-4">
					{editing && (
						<Button type="button" variant="ghost" className="mr-auto text-destructive" onClick={remove} disabled={busy}>
							<Trash2 aria-hidden="true" />
							Borrar
						</Button>
					)}
					<Button
						type="button"
						variant="outline"
						onClick={test}
						disabled={!host.trim() || !port || busy || probe === 'testing'}
					>
						{probe === 'testing' ? (
							<Loader2 className="animate-spin" aria-hidden="true" />
						) : (
							<PlugZap aria-hidden="true" />
						)}
						Probar conexión
					</Button>
					{newKey ? (
						<Button
							type="button"
							onClick={() => {
								onOpenChange(false);
								onSaved(`«${name.trim()}» conectado a ${agent.name}.`);
							}}
						>
							<Check aria-hidden="true" />
							Listo
						</Button>
					) : (
						<>
							<Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
								<X aria-hidden="true" />
								Cancelar
							</Button>
							<Button type="submit" disabled={!name.trim() || !host.trim() || !port || busy}>
								{busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Save aria-hidden="true" />}
								{editing ? 'Guardar' : 'Conectar'}
							</Button>
						</>
					)}
				</div>
			</form>
		</FormDialog>
	);
}
