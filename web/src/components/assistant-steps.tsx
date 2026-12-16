import { useEffect, useRef, useState, type ReactNode } from 'react';
import { formatPhoneNumberIntl } from 'react-phone-number-input';
import { ArrowLeft, ArrowRight, Check, Info, Pencil, Plus, RefreshCw, Shuffle, Sparkles, X } from 'lucide-react';
import { api } from '@/api';
import { ContactDialog, type ContactDraft } from '@/Channels';
import { EditButton, DeleteButton } from '@/components/actions';
import { ConfirmAction } from '@/components/agent-vault';
import { MarkdownMini } from '@/components/markdown-mini';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Character } from '@/Character';
import { useWhatsAppStatus } from '@/components/whatsapp-status';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { accessTiles, type AccessCatalog } from '@/components/assistant-apps';
import { PixelBuilder } from '@/components/pixel-builder';
import {
	ASSISTANT_OTHER_CHARS,
	ASSISTANT_OTHER_LABEL,
	ASSISTANT_PROMPT_CHARS,
	ASSISTANT_SKIP_LABEL,
	MINI_CONTRACT_MAX_CHARS,
	MINI_CONTRACT_MAX_PARAGRAPHS,
	type AssistantAnswer,
	type AssistantDraft,
	type AssistantQuestion,
	type AssistantStep,
} from '../../../shared/assistant';
import { OWNER_CONTACT_NAME, type AgentContact, type AgentContactInput } from '../../../shared/agent-contacts';
import '@/sections.css';

// The new-agent wizard's steps (AgentAssistant.tsx keeps the draft and saves it).

/** Back / next under a step; steps ②–④ are optional, so «Siguiente» never waits for anything. */
export function StepNav({
	onBack,
	onNext,
	nextLabel = 'Siguiente',
	nextIcon = <ArrowRight aria-hidden="true" />,
	hint,
	disabled,
}: {
	onBack?: () => void;
	onNext: () => void;
	nextLabel?: string;
	nextIcon?: ReactNode;
	hint?: ReactNode;
	disabled?: boolean;
}) {
	return (
		<div className="assistant-foot">
			{onBack ? (
				<Button variant="ghost" onClick={onBack}>
					<ArrowLeft aria-hidden="true" />
					Atrás
				</Button>
			) : (
				<span />
			)}
			<div className="flex flex-wrap items-center justify-end gap-3">
				{hint && <span className="muted small">{hint}</span>}
				<Button onClick={onNext} disabled={disabled}>
					{nextLabel}
					{nextIcon}
				</Button>
			</div>
		</div>
	);
}

function StepHead({ title, icon, children }: { title: string; icon?: ReactNode; children?: ReactNode }) {
	return (
		<div className="assistant-head">
			<h1 className="flex items-center gap-2.5">
				{icon}
				{title}
			</h1>
			{children && <p className="muted">{children}</p>}
		</div>
	);
}

// ---------- ① Pedido ----------

/** Short pills above the prompt; each fills it with a fuller request. */
const EXAMPLES = [
	{ label: 'Vuelos baratos', prompt: 'Cada lunes, busca vuelos baratos de Monterrey a Cancún y mándame los mejores' },
	{ label: 'Resumen de noticias', prompt: 'Revisa las noticias de mi industria y hazme un resumen corto cada mañana' },
	{ label: 'Comparar precios', prompt: 'Compara precios de laptops para trabajo de menos de 20 mil pesos' },
	{ label: 'Compras del súper', prompt: 'Ayúdame con mis compras del súper' },
];

export function PedidoStep({
	prompt,
	onPrompt,
	onNext,
	error,
}: {
	prompt: string;
	onPrompt: (p: string) => void;
	onNext: () => void;
	error?: ReactNode;
}) {
	const box = useRef<HTMLTextAreaElement>(null);
	const text = prompt.trim();
	return (
		<>
			<div className="assistant-head assistant-hero">
				<PixelBuilder size={96} />
				<h1 id="assistant-title">¿Qué quieres que haga tu agente?</h1>
				<p className="muted">Cuéntalo con tus palabras. Después afinamos detalles, apps y WhatsApp, si hace falta.</p>
			</div>
			<div className="assistant-examples" role="group" aria-label="Ejemplos">
				{EXAMPLES.map((example) => (
					<Button
						key={example.label}
						type="button"
						variant="outline"
						size="xs"
						className="assistant-example"
						title={example.prompt}
						onClick={() => {
							onPrompt(example.prompt);
							box.current?.focus();
						}}
					>
						{example.label}
					</Button>
				))}
			</div>
			<form
				className="assistant-prompt"
				onSubmit={(e) => {
					e.preventDefault();
					if (text) onNext();
				}}
			>
				<Textarea
					ref={box}
					aria-labelledby="assistant-title"
					placeholder="Por ejemplo: cada viernes revisa mis pendientes y mándame un resumen"
					value={prompt}
					maxLength={ASSISTANT_PROMPT_CHARS}
					rows={4}
					autoFocus
					onChange={(e) => onPrompt(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
							e.preventDefault();
							if (text) onNext();
						}
					}}
				/>
				<div className="assistant-prompt-foot">
					<span className="muted small">Enter para seguir · Shift+Enter, nueva línea</span>
					<Button type="submit" disabled={!text}>
						Siguiente
						<ArrowRight aria-hidden="true" />
					</Button>
				</div>
			</form>
			{error}
		</>
	);
}

// ---------- ② Detalles ----------

const has = (a: AssistantAnswer | undefined) => !!a && (a.selected.length > 0 || !!a.other?.trim());

export function DetallesStep({
	questions,
	answers,
	skipped,
	onSkip,
	onAnswers,
	onBack,
	onNext,
	error,
}: {
	questions: AssistantQuestion[];
	answers: AssistantAnswer[];
	skipped: Set<string>;
	onSkip: (questionId: string, on: boolean) => void;
	onAnswers: (answers: AssistantAnswer[]) => void;
	onBack: () => void;
	/** «Siguiente»: the problem is refined (one model call) before ③ Apps. */
	onNext: () => void;
	/** That call failed. */
	error?: ReactNode;
}) {
	// «Algo más» open with nothing typed yet is not an answer: it stays open here only.
	const [otherOpen, setOtherOpen] = useState<Set<string>>(
		() => new Set(answers.filter((a) => a.other?.trim()).map((a) => a.questionId)),
	);
	const get = (id: string) => answers.find((a) => a.questionId === id) ?? { questionId: id, selected: [], other: '' };
	const put = (a: AssistantAnswer) => {
		const byId = new Map(answers.map((x) => [x.questionId, x]));
		// An empty «Algo más» is not sent.
		if (!a.other) delete a.other;
		if (has(a) || a.other) byId.set(a.questionId, a);
		else byId.delete(a.questionId);
		onAnswers(questions.map((q) => byId.get(q.id)).filter((x): x is AssistantAnswer => !!x));
	};
	const openOther = (id: string, on: boolean) =>
		setOtherOpen((s) => {
			const n = new Set(s);
			if (on) n.add(id);
			else n.delete(id);
			return n;
		});
	const toggle = (q: AssistantQuestion, option: string) => {
		const a = get(q.id);
		const on = a.selected.includes(option);
		onSkip(q.id, false);
		if (q.selectionMode === 'multi')
			return put({ ...a, selected: on ? a.selected.filter((o) => o !== option) : [...a.selected, option] });
		// A single choice replaces «Algo más» too: one answer, whichever was given last.
		if (!on) openOther(q.id, false);
		put({ questionId: q.id, selected: on ? [] : [option], ...(on ? { other: a.other } : {}) });
	};
	const count = questions.filter((q) => !skipped.has(`q:${q.id}`) && has(get(q.id))).length;
	if (!questions.length)
		return (
			<>
				<StepHead title="Detalles">Tu problema quedó claro: no hay nada que preguntar.</StepHead>
				{error}
				<StepNav onBack={onBack} onNext={onNext} />
			</>
		);
	return (
		<>
			<StepHead title="Unas preguntas rápidas">
				Contesta las que quieras; con «{ASSISTANT_SKIP_LABEL}» la saltas y tu agente lo resuelve contigo después.
			</StepHead>
			<ol className="assistant-questions">
				{questions.map((q, i) => {
					const a = get(q.id);
					const isSkipped = skipped.has(`q:${q.id}`);
					const open = otherOpen.has(q.id) || !!a.other;
					return (
						<li key={q.id} className="assistant-question" data-skipped={isSkipped || undefined}>
							<div className="assistant-question-head">
								<span className="assistant-question-step">
									{i + 1} de {questions.length}
								</span>
								<h2 id={`q-${q.id}`}>{q.title}</h2>
								{isSkipped ? (
									<Button variant="ghost" size="sm" onClick={() => onSkip(q.id, false)}>
										Responder
									</Button>
								) : (
									<Button
										variant="ghost"
										size="sm"
										className="text-muted-foreground"
										onClick={() => {
											onSkip(q.id, true);
											openOther(q.id, false);
											put({ questionId: q.id, selected: [] });
										}}
									>
										{ASSISTANT_SKIP_LABEL}
									</Button>
								)}
							</div>
							{!isSkipped && (
								<div
									className="assistant-chips"
									role="group"
									aria-labelledby={`q-${q.id}`}
									aria-describedby={q.selectionMode === 'multi' ? `q-${q.id}-hint` : undefined}
								>
									{q.options.map((o) => {
										const on = a.selected.includes(o.id);
										return (
											<Button
												key={o.id}
												type="button"
												variant="outline"
												className="assistant-chip"
												aria-pressed={on}
												onClick={() => toggle(q, o.id)}
											>
												{on && <Check aria-hidden="true" />}
												{o.label}
											</Button>
										);
									})}
									{q.other &&
										(open ? (
											<span className="assistant-other">
												<Pencil aria-hidden="true" />
												<Input
													aria-label={ASSISTANT_OTHER_LABEL}
													placeholder={`${ASSISTANT_OTHER_LABEL}…`}
													value={a.other ?? ''}
													maxLength={ASSISTANT_OTHER_CHARS}
													autoFocus={!a.other}
													onChange={(e) =>
														put({
															...a,
															other: e.target.value,
															...(q.selectionMode === 'single' && e.target.value.trim() ? { selected: [] } : {}),
														})
													}
												/>
												<Button
													type="button"
													variant="ghost"
													size="icon-sm"
													aria-label={`Quitar ${ASSISTANT_OTHER_LABEL.toLowerCase()}`}
													onClick={() => {
														openOther(q.id, false);
														put({ ...a, other: '' });
													}}
												>
													<X aria-hidden="true" />
												</Button>
											</span>
										) : (
											<Button
												type="button"
												variant="outline"
												className="assistant-chip"
												onClick={() => {
													onSkip(q.id, false);
													openOther(q.id, true);
												}}
											>
												<Pencil aria-hidden="true" />
												{ASSISTANT_OTHER_LABEL}
											</Button>
										))}
								</div>
							)}
							{!isSkipped && q.selectionMode === 'multi' && (
								<p id={`q-${q.id}-hint`} className="muted small">
									Puedes elegir varias.
								</p>
							)}
						</li>
					);
				})}
			</ol>
			<StepNav
				onBack={onBack}
				onNext={onNext}
				hint={`${count} de ${questions.length} contestadas · todas son opcionales`}
			/>
		</>
	);
}

/** One question's answer in words (the chips' labels and «Algo más»), or empty. */
export function answerText(q: AssistantQuestion, a: AssistantAnswer | undefined) {
	if (!a) return '';
	const labels = a.selected.map((id) => q.options.find((o) => o.id === id)?.label ?? id);
	return [...labels, ...(a.other?.trim() ? [a.other.trim()] : [])].join(', ');
}

// ---------- ④ WhatsApp ----------

type LinkView = { available: boolean; linked: string | null };
const phoneText = (p: string) => formatPhoneNumberIntl(p.startsWith('+') ? p : `+${p}`) || p;

export function WhatsAppStep({
	enabled,
	contacts,
	onEnabled,
	onContacts,
	onBack,
	onNext,
}: {
	enabled: boolean;
	contacts: AgentContactInput[];
	onEnabled: (on: boolean) => void;
	onContacts: (contacts: AgentContactInput[]) => void;
	onBack: () => void;
	onNext: () => void;
}) {
	const [link, setLink] = useState<LinkView | null>(null);
	// Not configured or not working here (the header's check is not green): new drafts start with it off.
	const status = useWhatsAppStatus();
	const notReady = (!!link && !link.available) || (!!status && status.overall !== 'ok');
	const [form, setForm] = useState<{ edit: AgentContact | null; index: number | null } | null>(null);
	useEffect(() => {
		api<LinkView>('/whatsapp/cuby/link').then(setLink, () => setLink({ available: true, linked: null }));
	}, []);
	const save = async (c: ContactDraft) => {
		const index = form?.index ?? null;
		const phone = c.phone.replace(/[^\d+]/g, '');
		if (contacts.some((x, i) => i !== index && x.phone.replace(/[^\d+]/g, '') === phone))
			throw new Error('Ese teléfono ya está en la lista.');
		if (link?.linked && link.linked.replace(/\D/g, '') === phone.replace(/\D/g, ''))
			throw new Error(`Ese es tu número: ya aparece como «${OWNER_CONTACT_NAME}».`);
		const entry: AgentContactInput = { name: c.name, phone: c.phone, ...(c.note ? { note: c.note } : {}) };
		onContacts(index === null ? [...contacts, entry] : contacts.map((x, i) => (i === index ? entry : x)));
	};
	return (
		<>
			<StepHead title="WhatsApp" icon={<img src="/api/apps/logos/whatsapp" alt="" className="size-8 shrink-0" />}>
				Opcional. Tu agente puede avisarte, contestar y atender a quien tú digas por WhatsApp.
			</StepHead>
			<div className="assistant-panel">
				<div className="flex items-center justify-between gap-4">
					<span>
						<span id="assistant-wa" className="block text-sm font-medium">
							Que atienda por WhatsApp
						</span>
						<span className="muted small block">
							{enabled
								? 'Te avisa a ti y contesta a tus contactos de esta lista.'
								: 'Apagado: sólo trabaja desde su chat. Puedes encenderlo después en Canales.'}
						</span>
					</span>
					<Switch checked={enabled} onCheckedChange={onEnabled} aria-labelledby="assistant-wa" />
				</div>
				{notReady && (
					<p className="assistant-note mt-3">
						<Info aria-hidden="true" />
						<span>WhatsApp no está configurado todavía; se encenderá cuando lo esté.</span>
					</p>
				)}
			</div>
			{enabled && (
				<section className="assistant-section" aria-labelledby="assistant-contacts">
					<div className="flex items-center gap-2">
						<h2 id="assistant-contacts" className="assistant-review-title">
							Contactos
						</h2>
						<Button
							variant="outline"
							size="sm"
							className="ml-auto"
							onClick={() => setForm({ edit: null, index: null })}
						>
							<Plus aria-hidden="true" />
							Agregar contacto
						</Button>
					</div>
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>Nombre</TableHead>
								<TableHead>Teléfono</TableHead>
								<TableHead>Nota</TableHead>
								<TableHead className="w-20">
									<span className="sr-only">Acciones</span>
								</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							<TableRow>
								<TableCell className="font-medium">{OWNER_CONTACT_NAME}</TableCell>
								<TableCell className="mono small">{link?.linked ? phoneText(link.linked) : '—'}</TableCell>
								<TableCell className="small muted whitespace-normal">
									{link?.linked ? 'Tu número, ' : 'Liga tu número '}
									en{' '}
									<a href="#/settings/whatsapp" className="underline underline-offset-2">
										Configuración
									</a>
								</TableCell>
								<TableCell />
							</TableRow>
							{contacts.map((c, i) => (
								<TableRow key={`${c.phone}:${i}`}>
									<TableCell className="font-medium whitespace-normal">{c.name}</TableCell>
									<TableCell className="mono small">{phoneText(c.phone)}</TableCell>
									<TableCell className="small whitespace-normal">{c.note}</TableCell>
									<TableCell className="text-right whitespace-nowrap">
										<EditButton
											label={`Editar a ${c.name}`}
											onClick={() =>
												setForm({
													edit: {
														id: null,
														name: c.name,
														phone: c.phone,
														note: c.note ?? '',
														readOnly: false,
														group: null,
													},
													index: i,
												})
											}
										/>
										<DeleteButton
											label={`Quitar a ${c.name}`}
											onClick={() => onContacts(contacts.filter((_, j) => j !== i))}
										/>
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
					{!contacts.length && (
						<p className="muted small mt-2">
							Sólo tú, por ahora. Agrega a quien podrá escribirle (un cliente, un proveedor); tu agente también podrá
							escribirles.
						</p>
					)}
				</section>
			)}
			<ContactDialog state={form} onClose={() => setForm(null)} onSave={save} />
			<StepNav onBack={onBack} onNext={onNext} />
		</>
	);
}

// ---------- ⑤ Revisar y crear ----------

/** The mini contract being written (a model call) or what failed writing or saving it. */
export type ContractState = { writing: boolean; error: string };

export function RevisarStep({
	draft,
	catalog,
	skipped,
	contractState,
	onName,
	onAvatar,
	onContract,
	onRegenerate,
	onGo,
	onCreate,
	error,
}: {
	draft: AssistantDraft;
	catalog: AccessCatalog;
	skipped: Set<string>;
	contractState: ContractState;
	onName: (name: string) => void;
	onAvatar: (seed: string) => void;
	onContract: (text: string) => void;
	onRegenerate: () => void;
	onGo: (step: AssistantStep) => void;
	onCreate: () => void;
	error?: ReactNode;
}) {
	const questions = draft.questions ?? [];
	const tiles = accessTiles(catalog);
	const chosen = draft.accesses.map(
		(a) => tiles.find((t) => t.kind === a.kind && t.id === a.id)?.name ?? (a.kind === 'key' ? 'API key' : 'App'),
	);
	const missing = draft.secrets.filter((s) => !draft.savedSecrets.includes(s.name) && !skipped.has(`s:${s.name}`));
	return (
		<>
			<StepHead title="Revisar y crear">Revisa lo que llevas; cualquier parte se puede cambiar después.</StepHead>
			<div className="assistant-identity">
				<span className="assistant-avatar">
					<Character seed={draft.avatarSeed} state="idle" size={144} />
				</span>
				<AvatarPicker current={draft.avatarSeed} onPick={onAvatar} />
				<label htmlFor="assistant-name" className="sr-only">
					Nombre
				</label>
				<Input
					id="assistant-name"
					className="assistant-name"
					value={draft.name}
					maxLength={40}
					placeholder={contractState.writing ? 'Pensando un nombre…' : 'Ponle un nombre'}
					onChange={(e) => onName(e.target.value)}
				/>
			</div>
			<div className="assistant-review">
				<ReviewSection title="Problema" onEdit={() => onGo('pedido')}>
					<p className="assistant-review-text">{draft.problemStatement ?? draft.prompt}</p>
					{draft.problemStatement !== null && (
						<p className="assistant-review-origin">Lo que escribiste: {draft.prompt}</p>
					)}
				</ReviewSection>
				<MiniContract
					contract={draft.contract}
					edited={draft.contractEdited}
					state={contractState}
					onChange={onContract}
					onRegenerate={onRegenerate}
				/>
				<ReviewSection title="Detalles" onEdit={() => onGo('detalles')}>
					<dl className="assistant-review-list">
						{questions.map((q) => {
							const text = answerText(
								q,
								draft.answers.find((a) => a.questionId === q.id),
							);
							return (
								<div key={q.id}>
									<dt>{q.title}</dt>
									<dd className={text ? undefined : 'muted'}>{text || ASSISTANT_SKIP_LABEL}</dd>
								</div>
							);
						})}
					</dl>
				</ReviewSection>
				<ReviewSection title="Apps" onEdit={() => onGo('apps')}>
					{chosen.length ? (
						<div className="assistant-examples !justify-start">
							{chosen.map((name, i) => (
								<span key={`${name}:${i}`} className="assistant-pill">
									{name}
								</span>
							))}
						</div>
					) : (
						<p className="muted small">Ninguna por ahora.</p>
					)}
					{missing.length > 0 && (
						<p className="muted small mt-2">
							Sin guardar: {missing.map((s) => s.name).join(', ')}. Puede pedírtelas después, cuando las necesite.
						</p>
					)}
				</ReviewSection>
				<ReviewSection title="PocketBase" onEdit={() => onGo('apps')}>
					{draft.pocketbase?.enabled ? (
						<p className="small">
							Se habilitará al crearlo{draft.pocketbase.slug ? ` · subdominio ${draft.pocketbase.slug}` : ''}
							{draft.pocketbase.reason ? ` — ${draft.pocketbase.reason}` : ''}
						</p>
					) : (
						<p className="muted small">Desactivado (puedes habilitarlo después o aprobarlo si el agente lo pide).</p>
					)}
				</ReviewSection>
				<ReviewSection title="WhatsApp" onEdit={() => onGo('whatsapp')}>
					{draft.whatsapp.enabled ? (
						<p className="small">
							Encendido · atiende a {OWNER_CONTACT_NAME}
							{draft.contacts.length ? `, ${draft.contacts.map((c) => c.name).join(', ')}` : ''}.
						</p>
					) : (
						<p className="muted small">Apagado.</p>
					)}
				</ReviewSection>
			</div>
			{error}
			<StepNav
				onBack={() => onGo('whatsapp')}
				onNext={onCreate}
				nextLabel="Crear agente"
				nextIcon={<Sparkles aria-hidden="true" />}
				disabled={contractState.writing}
			/>
		</>
	);
}

const newSeeds = (n: number) => Array.from({ length: n }, () => crypto.randomUUID().slice(0, 12));

/** «Cambiar avatar»: a grid of candidates (the current one first); «Otros» deals new ones. */
function AvatarPicker({ current, onPick }: { current: string; onPick: (seed: string) => void }) {
	const [open, setOpen] = useState(false);
	const [seeds, setSeeds] = useState<string[]>([]);
	return (
		<Popover
			open={open}
			onOpenChange={(o) => {
				if (o) setSeeds([current, ...newSeeds(11)]);
				setOpen(o);
			}}
		>
			<PopoverTrigger asChild>
				<Button variant="ghost" size="xs">
					<Pencil aria-hidden="true" />
					Cambiar avatar
				</Button>
			</PopoverTrigger>
			<PopoverContent className="w-auto p-3" align="center">
				<p className="mb-2 text-xs font-medium">Elige su avatar</p>
				<div className="assistant-avatar-grid" role="radiogroup" aria-label="Avatares">
					{seeds.map((seed, i) => (
						<button
							key={seed}
							type="button"
							role="radio"
							aria-checked={seed === current}
							aria-label={`Avatar ${i + 1}`}
							className="assistant-avatar-option"
							onClick={() => {
								onPick(seed);
								setOpen(false);
							}}
						>
							<Character seed={seed} state="idle" size={64} still />
						</button>
					))}
				</div>
				<Button
					variant="outline"
					size="sm"
					className="mt-2 w-full"
					onClick={() => setSeeds([current, ...newSeeds(11)])}
				>
					<Shuffle aria-hidden="true" />
					Otros
				</Button>
			</PopoverContent>
		</Popover>
	);
}

const paragraphs = (text: string) => text.split(/\n\s*\n/).filter((p) => p.trim()).length;

/** The agent's mini contract: written by the model on entering ⑤, editable (saved quietly), «Regenerar». */
function MiniContract({
	contract,
	edited,
	state,
	onChange,
	onRegenerate,
}: {
	contract: string | null;
	edited: boolean;
	state: ContractState;
	onChange: (text: string) => void;
	onRegenerate: () => void;
}) {
	const regenerate = (
		<Button variant="ghost" size="xs" disabled={state.writing} onClick={edited ? undefined : onRegenerate}>
			<RefreshCw aria-hidden="true" />
			Regenerar
		</Button>
	);
	const many = contract !== null && paragraphs(contract) > MINI_CONTRACT_MAX_PARAGRAPHS;
	return (
		<section className="assistant-contract" aria-labelledby="assistant-contract">
			<div className="flex items-center justify-between gap-2">
				<h2 id="assistant-contract" className="assistant-review-title">
					Mini contrato
				</h2>
				{contract !== null &&
					(edited ? (
						<ConfirmAction
							trigger={regenerate}
							title="¿Regenerar el mini contrato?"
							description="Se reemplaza lo que escribiste por uno nuevo."
							action="Regenerar"
							onConfirm={onRegenerate}
						/>
					) : (
						regenerate
					))}
			</div>
			<p className="muted small">Lo que tu agente debe saber para empezar, en uno o dos párrafos.</p>
			<blockquote className="assistant-note">
				<Info aria-hidden="true" />
				<p>
					El mini contrato es sólo una guía para empezar. Lo que de verdad definirá cómo se comporta tu agente es la
					experiencia: lo que le pidas, le corrijas y le apruebes con el uso.
				</p>
			</blockquote>
			{state.writing ? (
				<div className="assistant-contract-working" role="status">
					<PixelBuilder size={64} working />
					<span className="shimmer">Escribiendo su mini contrato…</span>
				</div>
			) : contract === null ? (
				state.error && (
					<div role="alert" className="assistant-error">
						<p>{state.error}</p>
						<Button size="sm" variant="outline" onClick={onRegenerate}>
							Reintentar
						</Button>
					</div>
				)
			) : (
				<>
					<MarkdownMini
						label="Mini contrato"
						value={contract}
						onChange={onChange}
						maxLength={MINI_CONTRACT_MAX_CHARS}
						placeholder="Qué hace tu agente, para quién y cómo."
						commands={false}
					/>
					{many && (
						<p role="alert" className="error small">
							Que sean {MINI_CONTRACT_MAX_PARAGRAPHS} párrafos como máximo.
						</p>
					)}
					{state.error && !many && (
						<p role="alert" className="error small">
							{state.error}
						</p>
					)}
				</>
			)}
		</section>
	);
}

function ReviewSection({ title, onEdit, children }: { title: string; onEdit?: () => void; children: ReactNode }) {
	return (
		<section>
			<div className="flex items-center justify-between gap-2">
				<h2 className="assistant-review-title">{title}</h2>
				{onEdit && (
					<Button variant="ghost" size="xs" onClick={onEdit}>
						<Pencil aria-hidden="true" />
						Cambiar
					</Button>
				)}
			</div>
			{children}
		</section>
	);
}
