import { useEffect, useRef, useState } from 'react';
import { Check, CloudAlert, LoaderCircle, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { sidebarChanged } from '@/lib/sidebar-events';
import { type ContractState, DetallesStep, PedidoStep, RevisarStep, WhatsAppStep } from '@/components/assistant-steps';
import { AppsStep, suggestedAccesses, useAccessCatalog } from '@/components/assistant-apps';
import { PixelBuilder } from '@/components/pixel-builder';
import {
	ASSISTANT_STEPS,
	type AssistantAccess,
	type AssistantCreateResponse,
	type AssistantDraft,
	type AssistantDraftPatch,
	type AssistantStep,
} from '../../shared/assistant';
import './sections.css';

// «Nuevo agente» (M11/M12, agents#30): a wizard saved as a draft (it shows in «Borradores» and reopens at its
// step). ① Problema → ② Detalles (3–5 questions) → «afinar» (one model call: the problem in clear, the mini
// contract, the suggested apps and the secrets) → ③ Apps → ④ WhatsApp → ⑤ Revisar y crear. Every change is saved
// quietly; secrets are saved at once as the person's keys (never in the draft).

export const STEP_LABELS: Record<AssistantStep, string> = {
	pedido: 'Problema',
	detalles: 'Detalles',
	apps: 'Apps',
	whatsapp: 'WhatsApp',
	revisar: 'Revisar y crear',
};
const SAVE_DELAY = 700;

type Init = { method?: string; body?: unknown; signal?: AbortSignal };
async function call<T>(path: string, init: Init = {}): Promise<T> {
	const res = await fetch(`/api${path}`, {
		method: init.method ?? (init.body ? 'POST' : 'GET'),
		headers: init.body ? { 'content-type': 'application/json' } : undefined,
		body: init.body ? JSON.stringify(init.body) : undefined,
		credentials: 'same-origin',
		signal: init.signal,
	});
	const data = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error(data.error ?? `Error ${res.status}`);
	return data as T;
}

type Working = 'asking' | 'refining' | 'creating';
type Failure = { at: Working; message: string };
type SaveState = 'idle' | 'saving' | 'saved' | 'error';

export function AgentAssistant({
	draftId,
	onDraft,
	onCreated,
}: {
	/** #/new/asistente/:id; none: a fresh wizard (#/new). */
	draftId?: string;
	/** The fresh wizard got its draft: the route becomes #/new/asistente/:id (without a new history entry). */
	onDraft: (id: string) => void;
	onCreated: (r: AssistantCreateResponse) => void | Promise<void>;
}) {
	const [draft, setDraft] = useState<AssistantDraft | null>(null);
	const [prompt, setPrompt] = useState('');
	const [loading, setLoading] = useState(!!draftId);
	const [loadError, setLoadError] = useState('');
	const [working, setWorking] = useState<Working | null>(null);
	const [failure, setFailure] = useState<Failure | null>(null);
	const [save, setSave] = useState<SaveState>('idle');
	const [saveError, setSaveError] = useState('');
	/** «Ahora no» on a question or a secret: not part of the draft, so only for this visit. */
	const [skipped, setSkipped] = useState<Set<string>>(() => new Set());
	const catalog = useAccessCatalog();
	/** ⑤'s mini contract: being written by the model, or what failed writing or saving it. */
	const [contract, setContract] = useState<ContractState>({ writing: false, error: '' });
	const composing = useRef(false);
	/** What the effects below already refined on their own (draft, step, prompt and answers): never twice. */
	const autoRefined = useRef(new Set<string>());

	const draftRef = useRef(draft);
	draftRef.current = draft;
	const pending = useRef<AssistantDraftPatch>({});
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const chain = useRef<Promise<boolean>>(Promise.resolve(true));
	const request = useRef<AbortController | null>(null);
	const mounted = useRef(true);

	/** Sends what is waiting to be saved (after the saves before it); true when nothing failed. */
	const flush = () => {
		clearTimeout(timer.current);
		timer.current = undefined;
		const id = draftRef.current?.id;
		const patch = pending.current;
		if (!id || !Object.keys(patch).length) return chain.current;
		pending.current = {};
		if (mounted.current) setSave('saving');
		chain.current = chain.current.then(() =>
			call<AssistantDraft>(`/assistant/drafts/${id}`, { method: 'PATCH', body: patch }).then(
				(saved) => {
					if (!mounted.current) return true;
					// Edits made meanwhile are still pending: they stay on top of what the server answered.
					if (draftRef.current?.id === id) {
						const merged = { ...saved, ...pending.current };
						draftRef.current = merged;
						setDraft(merged);
					}
					setSave(Object.keys(pending.current).length ? 'saving' : 'saved');
					if ('contract' in patch) setContract((c) => ({ ...c, error: '' }));
					if ('name' in patch || 'prompt' in patch) sidebarChanged();
					return true;
				},
				(err: Error) => {
					// Kept to be sent again with the next change (or «Reintentar»).
					pending.current = { ...patch, ...pending.current };
					if (mounted.current) {
						setSave('error');
						setSaveError(err.message);
						// The server checks the contract (length, paragraphs): said next to it, not only up top.
						if ('contract' in patch) setContract((c) => ({ ...c, error: err.message }));
					}
					return false;
				},
			),
		);
		return chain.current;
	};
	/** A change: on screen now, saved a moment later (or right away). */
	const update = (patch: AssistantDraftPatch, now = false) => {
		if (!draftRef.current) return;
		setDraft((d) => (d ? { ...d, ...patch } : d));
		draftRef.current = { ...draftRef.current, ...patch };
		pending.current = { ...pending.current, ...patch };
		setSave('saving');
		clearTimeout(timer.current);
		if (now) void flush();
		else timer.current = setTimeout(() => void flush(), SAVE_DELAY);
	};

	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
			request.current?.abort();
			void flush();
		};
	}, []);

	// Opening a draft (or a fresh wizard): what was pending for the previous one is saved first.
	useEffect(() => {
		if (draftRef.current?.id === draftId) return;
		void flush();
		request.current?.abort();
		request.current = null;
		setFailure(null);
		setWorking(null);
		setSkipped(new Set());
		setSave('idle');
		setContract({ writing: false, error: '' });
		if (!draftId) {
			setDraft(null);
			setPrompt('');
			setLoading(false);
			setLoadError('');
			return;
		}
		let alive = true;
		setDraft(null);
		setLoading(true);
		setLoadError('');
		call<AssistantDraft>(`/assistant/drafts/${draftId}`)
			.then((d) => {
				if (!alive) return;
				// Already created: the draft left «Borradores», its agent is what is left.
				if (d.createdAgentId) {
					location.hash = `/agent/${d.createdAgentId}`;
					return;
				}
				setDraft(d);
				setPrompt(d.prompt);
			})
			.catch((err: Error) => alive && setLoadError(err.message))
			.finally(() => alive && setLoading(false));
		return () => {
			alive = false;
		};
	}, [draftId]);

	const step: AssistantStep = draft?.step ?? 'pedido';
	const asked = !!draft && draft.questions !== null;
	const go = (to: AssistantStep) => {
		setFailure(null);
		if (to === step) return;
		update({ step: to }, true);
		window.scrollTo({ top: 0 });
	};
	const next = () => go(ASSISTANT_STEPS[Math.min(ASSISTANT_STEPS.indexOf(step) + 1, ASSISTANT_STEPS.length - 1)]);
	const back = () => go(ASSISTANT_STEPS[Math.max(ASSISTANT_STEPS.indexOf(step) - 1, 0)]);

	// ① → ②: the draft (made the first time, its prompt saved after), then the questions (one model call).
	const ask = async () => {
		const text = prompt.trim();
		if (!text) return;
		request.current?.abort();
		const controller = new AbortController();
		request.current = controller;
		const signal = controller.signal;
		setFailure(null);
		setWorking('asking');
		try {
			let d = draftRef.current;
			if (!d) {
				d = await call<AssistantDraft>('/assistant/drafts', { method: 'POST', body: { prompt: text }, signal });
				draftRef.current = d;
				setDraft(d);
				onDraft(d.id);
				sidebarChanged();
			} else if (d.prompt !== text) {
				await flush();
				d = await call<AssistantDraft>(`/assistant/drafts/${d.id}`, {
					method: 'PATCH',
					body: { prompt: text },
					signal,
				});
				draftRef.current = d;
				setDraft(d);
				setSkipped(new Set());
				sidebarChanged();
			}
			if (d.questions === null)
				d = await call<AssistantDraft>(`/assistant/drafts/${d.id}/questions`, { method: 'POST', signal });
			if (request.current !== controller) return;
			draftRef.current = d;
			setDraft(d);
			go('detalles');
		} catch (err) {
			if (signal.aborted || request.current !== controller) return;
			setFailure({ at: 'asking', message: (err as Error).message || 'Algo falló. Intenta de nuevo.' });
		} finally {
			if (request.current === controller) {
				request.current = null;
				setWorking(null);
			}
		}
	};
	const cancelAsk = () => {
		request.current?.abort();
		request.current = null;
		setWorking(null);
	};

	const create = async () => {
		const d = draftRef.current;
		if (!d) return;
		setFailure(null);
		setWorking('creating');
		if (!(await flush())) {
			setWorking(null);
			return;
		}
		try {
			const r = await call<AssistantCreateResponse>(`/assistant/drafts/${d.id}/create`, { method: 'POST' });
			sidebarChanged();
			await onCreated(r);
		} catch (err) {
			if (!mounted.current) return;
			setFailure({ at: 'creating', message: (err as Error).message || 'Algo falló. Intenta de nuevo.' });
			setWorking(null);
		}
	};

	/**
	 * «Afinar» (POST /refine, one model call): the problem in clear, the mini contract, a name if there is none, the
	 * idea cards, the suggested apps and the secrets. `screen`: leaving ② (the working screen; the person's accesses
	 * to the suggested apps are chosen). `inline`: in ⑤. A contract the person edited is kept by the server unless
	 * `regenerate` («Regenerar», after its confirm).
	 */
	const refine = async (mode: 'screen' | 'inline', regenerate = false): Promise<boolean> => {
		const d = draftRef.current;
		if (!d || composing.current) return false;
		composing.current = true;
		const controller = new AbortController();
		if (mode === 'screen') {
			request.current?.abort();
			request.current = controller;
			setFailure(null);
			setWorking('refining');
		} else setContract({ writing: true, error: '' });
		const still = () => mounted.current && draftRef.current?.id === d.id && !controller.signal.aborted;
		if (regenerate) {
			const { contract: _edit, ...rest } = pending.current;
			pending.current = rest; // a regenerated contract replaces any edit not yet saved
		}
		try {
			if (!(await flush())) throw new Error('No se pudo guardar el borrador. Intenta de nuevo.');
			const post = () =>
				call<AssistantDraft>(`/assistant/drafts/${d.id}/refine`, {
					method: 'POST',
					body: regenerate ? { regenerate: true } : undefined,
					signal: controller.signal,
				});
			let saved: AssistantDraft;
			try {
				saved = await post();
			} catch (err) {
				// The prompt or the answers changed while it wrote (a save that landed meanwhile): once more.
				if (controller.signal.aborted || !/cambiaron/i.test((err as Error).message)) throw err;
				if (!(await flush())) throw err;
				saved = await post();
			}
			if (!still()) return false;
			const merged = { ...saved, ...pending.current };
			draftRef.current = merged;
			setDraft(merged);
			sidebarChanged();
			if (mode === 'screen') {
				const mine = await suggestedAccesses(saved.suggestions).catch(() => []);
				if (!still()) return false;
				const extra = mine.filter((a) => !merged.accesses.some((x) => x.kind === a.kind && x.id === a.id));
				if (extra.length) update({ accesses: [...merged.accesses, ...extra] }, true);
			} else setContract({ writing: false, error: '' });
			return true;
		} catch (err) {
			if (!still()) return false;
			const message = (err as Error).message || 'Algo falló. Intenta de nuevo.';
			if (mode === 'screen') setFailure({ at: 'refining', message });
			else setContract({ writing: false, error: message });
			return false;
		} finally {
			composing.current = false;
			if (mode === 'screen' && request.current === controller) {
				request.current = null;
				setWorking(null);
			}
		}
	};
	// ② «Siguiente»: refined unless it already is (changing the prompt or the answers clears it), then ③.
	const leaveDetalles = async () => {
		if (!(await flush())) return;
		if (draftRef.current?.problemStatement === null && !(await refine('screen'))) return;
		go('apps');
	};
	// Reached without it (a draft reopened, or the stepper used after changing an answer): refined on its own once;
	// in ⑤ only when the contract is missing (refining replaces one the person edited).
	useEffect(() => {
		if (!draft || draft.questions === null || working || failure || contract.writing || contract.error) return;
		const needs =
			(step === 'apps' && draft.problemStatement === null) || (step === 'revisar' && draft.contract === null);
		if (!needs) return;
		const key = `${draft.id}:${step}:${draft.prompt}:${JSON.stringify(draft.answers)}`;
		if (autoRefined.current.has(key)) return;
		autoRefined.current.add(key);
		void refine(step === 'apps' ? 'screen' : 'inline');
	}, [step, draft, working, failure, contract.writing, contract.error]);

	const saveSecret = async (name: string, value: string, domains: string[]) => {
		const d = draftRef.current;
		if (!d) return;
		const saved = await call<AssistantDraft>(`/assistant/drafts/${d.id}/secrets`, {
			method: 'POST',
			body: { name, value, domains },
		});
		setDraft({ ...saved, ...pending.current });
		catalog.reload();
	};
	const toggleAccess = (a: AssistantAccess, on: boolean) => {
		const list = draftRef.current?.accesses ?? [];
		const rest = list.filter((x) => x.kind !== a.kind || x.id !== a.id);
		update({ accesses: on ? [...rest, a] : rest });
	};
	const skip = (key: string, on: boolean) =>
		setSkipped((s) => {
			const n = new Set(s);
			if (on) n.add(key);
			else n.delete(key);
			return n;
		});

	if (loading)
		return (
			<div className="page assistant-page" role="status">
				<p className="muted">Cargando borrador…</p>
			</div>
		);
	if (loadError)
		return (
			<div className="page assistant-page">
				<div role="alert" className="assistant-error">
					<p>{loadError}</p>
					<Button size="sm" variant="outline" asChild>
						<a href="#/new">Empezar uno nuevo</a>
					</Button>
				</div>
			</div>
		);

	const WORKING_COPY: Record<Working, [string, string]> = {
		asking: ['Leyendo lo que pides…', 'Luego te haré unas preguntas rápidas.'],
		refining: ['Afinando tu problema…', 'Lo escribe en claro, con su mini contrato y las apps que le sirven.'],
		creating: ['Creando tu agente…', 'Le da su mini contrato, sus apps y sus primeras ideas.'],
	};
	if (working)
		return (
			<div className="page assistant-page">
				<div className="assistant-working" role="status" aria-live="polite">
					<PixelBuilder size={64} working />
					<h1 className="shimmer">{WORKING_COPY[working][0]}</h1>
					<p className="muted">
						{WORKING_COPY[working][1]} <Elapsed /> Puede tardar hasta un par de minutos.
					</p>
					<blockquote className="assistant-quote">{prompt.trim() || draft?.prompt}</blockquote>
					{working !== 'creating' && (
						<Button variant="outline" onClick={cancelAsk}>
							<X aria-hidden="true" />
							Cancelar
						</Button>
					)}
				</div>
			</div>
		);

	const errorBox = failure && (
		<div
			role="alert"
			className="assistant-error"
			ref={(el) => el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })}
		>
			<p>{failure.message}</p>
			<Button
				size="sm"
				variant="outline"
				onClick={() =>
					void (failure.at === 'asking'
						? ask()
						: failure.at === 'creating'
							? create()
							: step === 'detalles'
								? leaveDetalles()
								: refine('screen'))
				}
			>
				Reintentar
			</Button>
		</div>
	);

	return (
		<div className="page assistant-page">
			<div className="assistant-wizard-head">
				<Stepper current={step} reachable={(s) => s === 'pedido' || asked} onGo={go} />
				<div className="assistant-save-row">
					<SaveIndicator state={save} error={saveError} onRetry={() => void flush()} />
				</div>
			</div>
			{step === 'pedido' || !draft ? (
				<PedidoStep prompt={prompt} onPrompt={setPrompt} onNext={() => void ask()} error={errorBox} />
			) : step === 'detalles' ? (
				<DetallesStep
					questions={draft.questions ?? []}
					answers={draft.answers}
					skipped={skipped}
					onSkip={(id, on) => skip(`q:${id}`, on)}
					onAnswers={(answers) => update({ answers })}
					onBack={back}
					onNext={() => void leaveDetalles()}
					error={errorBox}
				/>
			) : step === 'apps' ? (
				<AppsStep
					draft={draft}
					catalog={catalog}
					skipped={skipped}
					onSkipSecret={(name, on) => skip(`s:${name}`, on)}
					onSaveSecret={saveSecret}
					onToggle={toggleAccess}
					onPocketBase={(pocketbase) => update({ pocketbase }, true)}
					onBack={back}
					onNext={next}
					error={errorBox}
				/>
			) : step === 'whatsapp' ? (
				<WhatsAppStep
					enabled={draft.whatsapp.enabled}
					contacts={draft.contacts}
					onEnabled={(enabled) => update({ whatsapp: { enabled } }, true)}
					onContacts={(contacts) => update({ contacts }, true)}
					onBack={back}
					onNext={next}
				/>
			) : (
				<RevisarStep
					draft={draft}
					catalog={catalog}
					skipped={skipped}
					contractState={contract}
					onName={(name) => update({ name })}
					onAvatar={(avatarSeed) => update({ avatarSeed }, true)}
					onContract={(text) => {
						update({ contract: text });
						// Edited by hand: «Regenerar» asks first (the server says so too once saved).
						setDraft((x) => x && { ...x, contractEdited: true });
					}}
					onRegenerate={() => void refine('inline', true)}
					onGo={go}
					onCreate={() => void create()}
					error={errorBox}
				/>
			)}
		</div>
	);
}

/** Seconds waiting for the model, so a slow answer does not look stuck. */
function Elapsed() {
	const [s, setS] = useState(0);
	useEffect(() => {
		const started = Date.now();
		const t = setInterval(() => setS(Math.floor((Date.now() - started) / 1000)), 1000);
		return () => clearInterval(t);
	}, []);
	return s >= 5 ? <span className="tabular-nums">{s} s ·</span> : null;
}

function Stepper({
	current,
	reachable,
	onGo,
}: {
	current: AssistantStep;
	reachable: (s: AssistantStep) => boolean;
	onGo: (s: AssistantStep) => void;
}) {
	const at = ASSISTANT_STEPS.indexOf(current);
	return (
		<nav aria-label="Pasos" className="min-w-0 flex-1">
			<ol className="assistant-stepper">
				{ASSISTANT_STEPS.map((s, i) => (
					<li key={s}>
						<button
							type="button"
							className="assistant-step"
							data-state={i === at ? 'current' : i < at ? 'done' : 'todo'}
							aria-current={i === at ? 'step' : undefined}
							disabled={!reachable(s)}
							onClick={() => onGo(s)}
						>
							<span className="assistant-step-mark" aria-hidden="true">
								{i < at ? <Check /> : i + 1}
							</span>
							<span className="assistant-step-label">
								{STEP_LABELS[s]}
								{i > 0 && i < ASSISTANT_STEPS.length - 1 && <span className="sr-only"> (opcional)</span>}
							</span>
						</button>
					</li>
				))}
			</ol>
		</nav>
	);
}

function SaveIndicator({ state, error, onRetry }: { state: SaveState; error: string; onRetry: () => void }) {
	if (state === 'idle') return null;
	if (state === 'error')
		return (
			<span className="assistant-save is-error" role="alert" title={error}>
				<CloudAlert aria-hidden="true" />
				No se guardó
				<Button variant="ghost" size="xs" onClick={onRetry}>
					Reintentar
				</Button>
			</span>
		);
	return (
		<span className="assistant-save" role="status">
			{state === 'saving' ? (
				<>
					<LoaderCircle className="animate-spin" aria-hidden="true" />
					Guardando…
				</>
			) : (
				<>
					<Check aria-hidden="true" />
					Guardado
				</>
			)}
		</span>
	);
}
