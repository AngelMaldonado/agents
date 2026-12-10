// An agent's channels, visible only to its owner: WhatsApp (one switch, and the agent's own contact list).
// Webhooks come later. The Cuby WhatsApp integration and the owner's own number are global: Configuración.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Value as PhoneValue } from 'react-phone-number-input';
import { toast } from 'sonner';
import {
	Check,
	FlaskConical,
	History,
	LoaderCircle,
	Plus,
	RefreshCw,
	Send,
	Trash2,
	TriangleAlert,
	Webhook,
	type LucideIcon,
} from 'lucide-react';
import type { WhatsAppNumber } from './WhatsApp';
import type { AgentContact, AgentContactsResponse } from '../../shared/agent-contacts';
import { formatPhoneNumberIntl, isValidPhoneNumber } from 'react-phone-number-input';
import { api } from './api';
import type { Schedule } from '@/lib/schedules';
import { FormDialog } from '@/components/access-ui';
import { EditButton, FormActions, useSaving } from '@/components/actions';
import { ConfirmAction } from '@/components/agent-vault';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PhoneInput } from '@/components/ui/phone-input';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cn } from '@/lib/utils';
import '@/vault-channels.css';

type Delivery = {
	id: number;
	run_id: number | null;
	event: string;
	url: string;
	status: 'pending' | 'delivered' | 'failed';
	attempts: number;
	last_code: number | null;
	last_error: string | null;
	next_at: number | null;
	resend_of: number | null;
	created_at: number;
};
type View = {
	inUrl: string;
	inSecret: string;
	outUrl: string | null;
	outSecret: string;
	deliveries: Delivery[];
	schedules: Schedule[];
	timezone: string;
	whatsapp: { available: boolean; number: WhatsAppNumber | null; notify: boolean };
};

/** The channels' webhooks and schedules (Programado uses it); WhatsApp has its own endpoint below. */
export function useAgentChannels(agentId: number) {
	const [v, setV] = useState<View | null>(null);
	const [error, setError] = useState('');
	const active = useRef<number | null>(null);
	const call = async (path: string, method: string, body?: unknown) => {
		setError('');
		try {
			const result = await api<View>(`/agents/${agentId}${path}`, { method, body });
			if (active.current === agentId) setV(result);
			return null;
		} catch (err) {
			const message = (err as Error).message;
			if (active.current === agentId) setError(message);
			return message;
		}
	};
	useEffect(() => {
		active.current = agentId;
		setV(null);
		void call('/channels', 'GET');
		return () => {
			active.current = null;
		};
	}, [agentId]);
	return { v, error, call };
}

// ---------- WhatsApp: its switch and its own contacts (shared/agent-contacts.ts) ----------

export type ContactDraft = { name: string; phone: string; note: string };
function useAgentContacts(agentId: number) {
	const [v, setV] = useState<AgentContactsResponse | null>(null);
	const [error, setError] = useState('');
	const active = useRef<number | null>(null);
	/**
	 * Every call answers the whole view. Returns the error, or null. A change made from a dialog or a row
	 * (quiet) says its error there, not at the top.
	 */
	const call = async (path: string, method: string, body?: unknown, quiet = false) => {
		if (!quiet) setError('');
		try {
			const result = await api<AgentContactsResponse>(`/agents/${agentId}/contacts${path}`, { method, body });
			if (active.current === agentId) {
				setV(result);
				setError('');
			}
			return null;
		} catch (err) {
			const message = (err as Error).message;
			if (active.current === agentId && !quiet) setError(message);
			return message;
		}
	};
	useEffect(() => {
		active.current = agentId;
		setV(null);
		void call('', 'GET');
		return () => {
			active.current = null;
		};
	}, [agentId]);
	return {
		v,
		error,
		reload: () => call('', 'GET'),
		setEnabled: (enabled: boolean) => call('/channel', 'PUT', { enabled }),
		add: (c: ContactDraft) => call('', 'POST', c, true),
		update: (id: number, c: ContactDraft) => call(`/${id}`, 'PATCH', c, true),
		remove: (id: number) => call(`/${id}`, 'DELETE', undefined, true),
		/** Their group «Agentes …» asked for again; the new view says how it went. */
		retry: (id: number) => call(`/${id}/retry`, 'POST', undefined, true),
	};
}
type Contacts = ReturnType<typeof useAgentContacts>;

const SETTINGS_WA = '#/settings/whatsapp';
const BAD_PHONE = 'Ese teléfono no parece válido: revisa la lada del país y el número completo.';

// ---------- the section ----------

export function Channels({ agentId }: { agentId: number }) {
	const contacts = useAgentContacts(agentId);
	return (
		<div className="channels min-w-0">
			<WhatsApp c={contacts} />
			<Upcoming icon={Webhook} title="Webhook de entrada" />
			<Upcoming icon={Send} title="Webhook de salida" />
			<Upcoming icon={History} title="Entregas" />
		</div>
	);
}

/** A channel's heading: its logo or icon, its name, and an optional action on the right. */
function ChannelHead({
	icon: Icon,
	logo,
	title,
	children,
	action,
}: {
	icon?: LucideIcon;
	logo?: ReactNode;
	title: string;
	children?: ReactNode;
	action?: ReactNode;
}) {
	return (
		<header className="channel-head">
			<span className="channel-icon" aria-hidden="true">
				{logo ?? (Icon && <Icon />)}
			</span>
			<h2>{title}</h2>
			{children}
			{action && <span className="ml-auto flex shrink-0 items-center">{action}</span>}
		</header>
	);
}

function Upcoming({ icon, title }: { icon: LucideIcon; title: string }) {
	return (
		<section className="channel-section is-upcoming min-w-0" aria-label={`${title} (próximamente)`}>
			<ChannelHead icon={icon} title={title}>
				<Badge variant="outline" className="text-muted-foreground">
					Próximamente
				</Badge>
			</ChannelHead>
		</section>
	);
}

function WhatsApp({ c }: { c: Contacts }) {
	const [busy, setBusy] = useState(false);
	const [form, setForm] = useState<{ edit: AgentContact } | { edit: null } | null>(null);
	// Development only: see the contacts as a new owner would (no contacts, no number of yours).
	const [previewEmpty, setPreviewEmpty] = useState(false);
	const v = c.v;
	const toggle = async (on: boolean) => {
		setBusy(true);
		const err = await c.setEnabled(on);
		setBusy(false);
		if (!err) toast.success(on ? 'WhatsApp encendido para este agente.' : 'WhatsApp apagado para este agente.');
	};
	const contacts = previewEmpty ? [] : (v?.contacts ?? []);
	const me = contacts.find((x) => x.readOnly) ?? null;
	const others = contacts.filter((x) => !x.readOnly);
	const save = async (draft: ContactDraft) => {
		const id = form?.edit?.id;
		const err = id != null ? await c.update(id, draft) : await c.add(draft);
		// Nothing is saved on an error (e.g. 422 whatsapp_group: its WhatsApp group could not be made): the dialog
		// stays open with it, and a toast says it too.
		if (err) {
			toast.error(err);
			throw new Error(err);
		}
		toast.success(id != null ? 'Contacto guardado.' : 'Contacto agregado.');
	};
	return (
		<section className="channel-section min-w-0" aria-label="WhatsApp">
			<ChannelHead
				logo={<img src="/api/apps/logos/whatsapp" alt="" />}
				title="WhatsApp"
				action={
					v?.available && (
						<label className="flex !flex-row items-center gap-2 text-sm">
							<span className={v.enabled ? 'font-medium' : 'text-muted-foreground'}>
								{v.enabled ? 'Encendido' : 'Apagado'}
							</span>
							<Switch
								checked={v.enabled}
								disabled={busy}
								onCheckedChange={(on) => void toggle(on)}
								aria-label="WhatsApp de este agente"
							/>
						</label>
					)
				}
			/>
			{c.error && (
				<p role="alert" className="error">
					{c.error}{' '}
					{!v && (
						<Button variant="outline" size="sm" onClick={() => void c.reload()}>
							Reintentar
						</Button>
					)}
				</p>
			)}
			{!v ? (
				!c.error && (
					<p role="status" className="muted small">
						Cargando…
					</p>
				)
			) : !v.available ? (
				<p className="muted small">
					WhatsApp aún no está listo en este servidor: se configura en{' '}
					<a href={SETTINGS_WA} className="underline underline-offset-2">
						Configuración → WhatsApp
					</a>
					.
				</p>
			) : (
				<>
					<p className="muted small">
						{v.enabled
							? 'Avisa, contesta y está en tus grupos y con tus contactos.'
							: 'Apagado: no avisa (ni de tus trabajos programados), sale de los grupos y de los contactos directos, e ignora lo que le escriban.'}
					</p>
					<div className="channel-sub">
						<div className="mb-2 flex items-center gap-2">
							<h3 className="!m-0">Contactos</h3>
							{import.meta.env.DEV && (
								<Button
									variant="outline"
									size="xs"
									className={cn('dev-bubble', previewEmpty && 'is-on')}
									aria-pressed={previewEmpty}
									title="Sólo en desarrollo: no cambia datos"
									onClick={() => setPreviewEmpty((on) => !on)}
								>
									<FlaskConical aria-hidden="true" />
									{previewEmpty ? 'Ver datos reales' : 'Vista vacía'}
								</Button>
							)}
							{others.length > 0 && (
								<Button variant="outline" size="sm" className="ml-auto" onClick={() => setForm({ edit: null })}>
									<Plus aria-hidden="true" />
									Agregar
								</Button>
							)}
						</div>
						{!others.length ? (
							<ContactsEmpty
								me={me}
								onLinked={() => {
									setPreviewEmpty(false);
									void c.reload();
								}}
								onAdd={() => setForm({ edit: null })}
							/>
						) : (
							<>
								{!me && (
									<p className="muted small mb-2">
										Para aparecer como «Yo», liga tu número en{' '}
										<a href={SETTINGS_WA} className="underline underline-offset-2">
											Configuración → WhatsApp
										</a>
										.
									</p>
								)}
								<Table>
									<TableHeader>
										<TableRow>
											<TableHead>Nombre</TableHead>
											<TableHead>Teléfono</TableHead>
											<TableHead>Nota</TableHead>
											<TableHead className="w-24">
												<span className="sr-only">Acciones</span>
											</TableHead>
										</TableRow>
									</TableHeader>
									<TableBody>
										{contacts.map((x) => {
											return (
												<TableRow key={x.id ?? 'me'}>
													<TableCell className="whitespace-normal">
														<span className="font-medium">{x.name}</span>
														{x.id !== null && x.group && <GroupState contact={{ ...x, id: x.id }} c={c} />}
													</TableCell>
													<TableCell className="mono small">{formatPhoneNumberIntl(x.phone) || x.phone}</TableCell>
													<TableCell className="small whitespace-normal">
														{x.readOnly ? (
															<span className="muted">
																Tu número, en{' '}
																<a href={SETTINGS_WA} className="underline underline-offset-2">
																	Configuración
																</a>
															</span>
														) : (
															x.note
														)}
													</TableCell>
													<TableCell className="text-right whitespace-nowrap">
														{x.id !== null && !x.readOnly && (
															<ContactActions contact={{ ...x, id: x.id }} onEdit={() => setForm({ edit: x })} c={c} />
														)}
													</TableCell>
												</TableRow>
											);
										})}
									</TableBody>
								</Table>
							</>
						)}
					</div>
				</>
			)}
			<ContactDialog state={form} onClose={() => setForm(null)} onSave={save} />
		</section>
	);
}

/**
 * No contacts yet: first the owner's own phone (global, on the company number: POST /api/whatsapp/cuby/link, as
 * Configuración → WhatsApp does), then the first contact.
 */
function ContactsEmpty({ me, onLinked, onAdd }: { me: AgentContact | null; onLinked: () => void; onAdd: () => void }) {
	const [phone, setPhone] = useState('');
	const [error, setError] = useState('');
	const [busy, setBusy] = useState(false);
	const link = async () => {
		setError('');
		if (!isValidPhoneNumber(phone)) return setError(BAD_PHONE);
		setBusy(true);
		try {
			await api('/whatsapp/cuby/link', { method: 'POST', body: { phone } });
			toast.success('Tu número quedó ligado.');
			setPhone('');
			onLinked();
		} catch (e) {
			setError((e as Error).message);
		} finally {
			setBusy(false);
		}
	};
	return (
		<ol className="channel-steps">
			<li className={cn('channel-step', me && 'is-done')}>
				<span className="channel-step-mark" aria-hidden="true">
					{me ? <Check /> : '1'}
				</span>
				<div className="min-w-0 flex-1">
					<p className="channel-step-title">
						Tu número
						{me && <span className="sr-only"> (listo)</span>}
					</p>
					{me ? (
						<p className="muted small">{formatPhoneNumberIntl(me.phone) || me.phone} · aparece como «Yo».</p>
					) : (
						<>
							<p className="muted small">Para que el agente te escriba y te avise a ti.</p>
							<form
								className="mt-2 flex flex-wrap items-center gap-2"
								onSubmit={(e) => {
									e.preventDefault();
									void link();
								}}
							>
								<PhoneInput
									className="w-64 max-w-full"
									value={phone as PhoneValue}
									onChange={(p) => setPhone(p ?? '')}
									placeholder="Tu número"
									aria-label="Tu número de teléfono"
								/>
								<Button type="submit" size="sm" disabled={busy || !phone}>
									Guardar
								</Button>
							</form>
							{error && (
								<p role="alert" className="error small mt-2">
									{error}
								</p>
							)}
						</>
					)}
				</div>
			</li>
			<li className="channel-step">
				<span className="channel-step-mark" aria-hidden="true">
					2
				</span>
				<div className="min-w-0 flex-1">
					<p className="channel-step-title">Su primer contacto</p>
					<p className="muted small">Quien agregues puede escribirle por WhatsApp, en su propio grupo con el agente.</p>
					<Button size="sm" className="mt-2" onClick={onAdd}>
						<Plus aria-hidden="true" />
						Agregar contacto
					</Button>
				</div>
			</li>
		</ol>
	);
}

/**
 * A contact's group «Agentes …» when something is off (shared/agent-contacts.ts ContactGroup): being made, or the
 * problem in a line with «Reintentar». Nothing when it is open.
 */
function GroupState({ contact, c }: { contact: AgentContact & { id: number }; c: Contacts }) {
	const [busy, setBusy] = useState(false);
	const g = contact.group;
	if (!g || g.state === 'open') return null;
	if (g.state === 'creating')
		return (
			<p className="muted small mt-1 inline-flex items-center gap-1.5">
				<LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
				Creando su grupo de WhatsApp…
			</p>
		);
	return (
		<div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
			<p className="small inline-flex items-start gap-1.5 text-warning-on-soft">
				<TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
				<span>
					<span className="sr-only">Problema con su grupo de WhatsApp: </span>
					{g.problem}
				</span>
			</p>
			{g.retry && (
				<Button
					size="xs"
					variant="outline"
					disabled={busy}
					onClick={async () => {
						setBusy(true);
						const err = await c.retry(contact.id);
						setBusy(false);
						if (err) toast.error(err);
					}}
				>
					<RefreshCw className={cn(busy && 'animate-spin')} aria-hidden="true" />
					{busy ? 'Reintentando…' : 'Reintentar'}
				</Button>
			)}
		</div>
	);
}

function ContactActions({
	contact,
	onEdit,
	c,
}: {
	contact: AgentContact & { id: number };
	onEdit: () => void;
	c: Contacts;
}) {
	return (
		<>
			<EditButton label={`Editar a ${contact.name}`} onClick={onEdit} />
			<ConfirmAction
				trigger={
					<Button size="icon-sm" variant="danger-ghost" aria-label={`Quitar a ${contact.name}`}>
						<Trash2 aria-hidden="true" />
					</Button>
				}
				title={`¿Quitar a ${contact.name}?`}
				description="Deja de poder escribirle a este agente por WhatsApp."
				action="Quitar"
				onConfirm={() =>
					void c
						.remove(contact.id)
						.then((err) => (err ? toast.error(err) : toast.success(`Se quitó a ${contact.name}.`)))
				}
			/>
		</>
	);
}

/** Add or edit one contact (name, phone, note); the new-agent wizard uses it too, for its draft's contacts. */
export function ContactDialog({
	state,
	onClose,
	onSave,
}: {
	state: { edit: AgentContact | null } | null;
	onClose: () => void;
	onSave: (c: ContactDraft) => Promise<void>;
}) {
	const empty: ContactDraft = { name: '', phone: '', note: '' };
	const [draft, setDraft] = useState(empty);
	const [error, setError] = useState('');
	const saving = useSaving();
	const edit = state?.edit ?? null;
	useEffect(() => {
		if (state) {
			setError('');
			setDraft(
				edit
					? {
							name: edit.name,
							phone: edit.phone.startsWith('+') ? edit.phone : `+${edit.phone}`,
							note: edit.note ?? '',
						}
					: empty,
			);
		}
	}, [state]);
	return (
		<FormDialog
			open={!!state}
			onOpenChange={(o) => !o && onClose()}
			title={edit ? `Editar ${edit.name}` : 'Agregar un contacto'}
		>
			<form
				className="form"
				onSubmit={async (e) => {
					e.preventDefault();
					setError('');
					if (!isValidPhoneNumber(draft.phone)) {
						setError('Ese teléfono no parece válido: revisa la lada del país y el número completo.');
						return;
					}
					try {
						await saving.run(() => onSave({ ...draft, name: draft.name.trim(), note: draft.note.trim() }), {
							hold: true,
						});
						onClose();
					} catch (err) {
						setError((err as Error).message);
					}
				}}
			>
				<div className="field-list">
					<label className="field">
						<span>Nombre</span>
						<Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
					</label>
					<label className="field">
						<span>Teléfono</span>
						<PhoneInput
							value={draft.phone as PhoneValue}
							onChange={(p) => setDraft({ ...draft, phone: p ?? '' })}
							placeholder="Número"
							aria-label="Teléfono del contacto"
						/>
					</label>
					<label className="field">
						<span>
							Nota <span className="muted small font-normal">(opcional)</span>
						</span>
						<Input
							value={draft.note}
							onChange={(e) => setDraft({ ...draft, note: e.target.value })}
							placeholder="p. ej. proveedor de cajas"
						/>
					</label>
				</div>
				{error && (
					<p role="alert" className="error">
						{error}
					</p>
				)}
				<FormActions
					submitLabel="Guardar"
					disabled={!draft.name.trim() || !draft.phone}
					state={saving.state}
					onCancel={onClose}
				/>
			</form>
		</FormDialog>
	);
}
