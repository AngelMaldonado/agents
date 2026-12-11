import { useEffect, useState, type ReactNode } from 'react';
import { AgentHandover } from '@/components/agent-handover';
import { ExportAgent } from '@/components/agent-bundle';
import { ArrowLeft, BookMarked, History, Settings2, SlidersHorizontal, Trash2 } from 'lucide-react';
import { SaveButton, useSaving } from '@/components/actions';
import { BehaviorSection, ExperimentalSection } from '@/components/agent-behavior';
import { api, isLive, type Agent, type PublicSettings } from './api';
import { AgentLessons } from '@/components/agent-lessons';
import { AgentChangesHistory } from '@/components/agent-changes';
import { ShareAgent } from './ShareAgent';
import { AgentBrain } from '@/components/agent-brain';
import { AgentFace } from '@/components/agent-face';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { OptionSelect } from '@/components/option-select';
import { ScrollArea } from '@/components/ui/scroll-area';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar';

export type AgentSettingsTab = 'general' | 'aprendizajes' | 'historial' | 'avanzado';
export const AGENT_SETTINGS_TABS: AgentSettingsTab[] = ['general', 'aprendizajes', 'historial', 'avanzado'];

/** Ajustes (#/agent/:id/ajustes[/<section>]): its own screen, sliding in over the agent, with its
 * sections in a sidebar. «Volver» goes back to where it was opened from. */
export function AgentSettings({
	agent,
	settings,
	mine,
	profileReset,
	onProfileReset,
	onChanged,
	onDeleted,
	tab: wanted,
	item,
	backHref,
	shareAt,
}: {
	agent: Agent;
	settings: PublicSettings;
	mine: boolean;
	profileReset: boolean;
	onProfileReset: (pending: boolean) => void;
	onChanged: () => void;
	onDeleted: () => void;
	tab?: AgentSettingsTab;
	/** Aprendizajes: the lesson to open (#/agent/:id/ajustes/aprendizajes/:lesson). */
	item?: number;
	/** Where «Volver» goes: the view Ajustes was opened from. */
	backHref: string;
	/** «Compartir» (the header's or the sidebar's): a new value shows General at its Compartir section. */
	shareAt?: number | null;
}) {
	// Whoever it is shared with (an admin) only sees Avanzado.
	const tabs = mine ? AGENT_SETTINGS_TABS : (['avanzado'] as AgentSettingsTab[]);
	const tab = wanted && tabs.includes(wanted) ? wanted : tabs[0];
	const [visited, setVisited] = useState(new Set([tab]));
	useEffect(() => setVisited((v) => (v.has(tab) ? v : new Set([...v, tab]))), [tab]);
	// The configuration above Compartir loads later and pushes it down: keep it in view until it
	// stops moving (or two seconds pass).
	useEffect(() => {
		if (!shareAt) return;
		let tries = 0,
			still = 0,
			last = NaN;
		const timer = setInterval(() => {
			const section = document.querySelector<HTMLElement>('.agent-settings-page [aria-label="Compartir"]');
			if (section) {
				section.scrollIntoView({ block: 'start' });
				const top = Math.round(section.getBoundingClientRect().top);
				still = top === last ? still + 1 : 0;
				last = top;
			}
			if (still >= 4 || ++tries > 40) clearInterval(timer);
		}, 50);
		return () => clearInterval(timer);
	}, [shareAt]);
	const LABEL: Record<AgentSettingsTab, { label: string; icon: typeof Settings2 }> = {
		general: { label: 'General', icon: Settings2 },
		aprendizajes: { label: 'Aprendizajes', icon: BookMarked },
		historial: { label: 'Historial', icon: History },
		avanzado: { label: 'Avanzado', icon: SlidersHorizontal },
	};
	return (
		<div className="agent-settings-page app-settings">
			<nav aria-label="Ajustes del agente" className="agent-settings-side">
				<SidebarMenu className="mb-2 border-b pb-2">
					<SidebarMenuItem>
						<SidebarMenuButton asChild className="h-10">
							<a href={backHref} title="Volver">
								<ArrowLeft aria-hidden="true" className="text-muted-foreground" />
								<AgentFace agent={agent} size={24} still />
								<span className="font-medium">
									<span className="sr-only">Volver a </span>
									{agent.name}
								</span>
							</a>
						</SidebarMenuButton>
					</SidebarMenuItem>
				</SidebarMenu>
				<SidebarMenu className="gap-1">
					{tabs.map((t) => {
						const { label, icon: Icon } = LABEL[t];
						return (
							<SidebarMenuItem key={t}>
								<SidebarMenuButton asChild isActive={t === tab} className="h-9">
									<a href={`#/agent/${agent.id}/ajustes/${t}`} aria-current={t === tab ? 'page' : undefined}>
										<Icon aria-hidden="true" strokeWidth={t === tab ? 2.25 : 1.75} />
										<span>{label}</span>
									</a>
								</SidebarMenuButton>
							</SidebarMenuItem>
						);
					})}
				</SidebarMenu>
				{!mine && <p className="mt-auto px-2 text-xs text-muted-foreground">Sólo lectura</p>}
			</nav>
			{mine && (
				<SettingsPanel value="general" active={tab}>
					<section className="panel">
						<h2>Agente</h2>
						<EditAgent key={agent.config_revision} agent={agent} settings={settings} onSaved={onChanged} />
					</section>
					<BehaviorSection agent={agent} onChanged={onChanged} />
					<ShareAgent agent={agent} onChanged={onChanged} />
				</SettingsPanel>
			)}
			{mine && visited.has('aprendizajes') && (
				<SettingsPanel value="aprendizajes" active={tab}>
					<AgentLessons agentId={agent.id} mine={mine} focus={tab === 'aprendizajes' ? item : undefined} />
				</SettingsPanel>
			)}
			{mine && visited.has('historial') && (
				<SettingsPanel value="historial" active={tab}>
					<AgentChangesHistory agentId={agent.id} />
				</SettingsPanel>
			)}
			{visited.has('avanzado') && (
				<SettingsPanel value="avanzado" active={tab}>
					<AgentBrain agent={agent} settings={settings} mine={mine} onChanged={onChanged} />
					{mine && <ExperimentalSection agent={agent} onChanged={onChanged} />}
					{mine && <BrowserProfile agent={agent} pending={profileReset} onPending={onProfileReset} />}
					{mine && <ExportAgent agent={agent} />}
					{mine && <AgentHandover agent={agent} onTransferred={onDeleted} />}
					{mine && <RetireAgent agent={agent} onDeleted={onDeleted} />}
				</SettingsPanel>
			)}
		</div>
	);
}

function SettingsPanel({ value, active, children }: { value: string; active: string; children: ReactNode }) {
	return (
		<div hidden={active !== value} className="agent-settings-panel">
			<ScrollArea type="auto" className="agent-settings-scroll h-full min-w-0">
				<div className="agent-settings-content">{children}</div>
			</ScrollArea>
		</div>
	);
}

function EditAgent({ agent, settings, onSaved }: { agent: Agent; settings: PublicSettings; onSaved: () => void }) {
	const [name, setName] = useState(agent.name);
	const [model, setModel] = useState(agent.model);
	const [error, setError] = useState('');
	const [busy, setBusy] = useState(false);
	const saving = useSaving();
	const live = isLive(agent.task);
	const perform = async (operation: () => Promise<void>) => {
		if (busy || live) return;
		setBusy(true);
		setError('');
		try {
			await operation();
		} catch (err) {
			setError((err as Error).message);
		} finally {
			setBusy(false);
		}
	};
	return (
		<form
			className="form"
			onSubmit={(e) => {
				e.preventDefault();
				void perform(() =>
					saving.run(async () => {
						await api(`/agents/${agent.id}`, {
							method: 'PATCH',
							body: { name, role: agent.role, model, revision: agent.config_revision },
						});
						onSaved();
					}),
				);
			}}
		>
			{live && (
				<p role="status" className="callout text-xs">
					La edición manual espera a que termine la corrida activa.
				</p>
			)}
			<fieldset disabled={busy || live} className="field-list min-w-0">
				<label className="field">
					<span>Nombre</span>
					<Input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} required />
				</label>
				<label className="field">
					<span>Modelo</span>
					<OptionSelect
						label="Modelo del agente"
						value={model}
						onValueChange={setModel}
						options={
							settings.models.some((m) => m.id === agent.model)
								? settings.models
								: [
										...settings.models,
										{ id: agent.model, label: `${agent.model.replace(/^openai\//, '')} (ya no se ofrece)` },
									]
						}
						disabled={busy || live}
					/>
					{!settings.models.some((m) => m.id === model) && (
						<span className="text-xs text-muted-foreground">
							Tu CLIProxyAPI ya no ofrece este modelo: sus turnos usan {settings.models[0]?.label ?? 'otro'}.
						</span>
					)}
				</label>
				<div className="field-actions row wrap">
					<SaveButton state={saving.state} disabled={busy || live || (name === agent.name && model === agent.model)} />
				</div>
			</fieldset>
			{error && (
				<p role="alert" className="error">
					{error}
				</p>
			)}
		</form>
	);
}

/** Hours without activity that close one of its trabajos (the next thing asked opens a new one). */
function BrowserProfile({
	agent,
	pending,
	onPending,
}: {
	agent: Agent;
	pending: boolean;
	onPending: (value: boolean) => void;
}) {
	const [error, setError] = useState('');
	const [busy, setBusy] = useState(false);
	return (
		<section className="panel">
			<h2>Perfil del navegador</h2>
			<p className="mb-3 mt-2 text-xs text-muted-foreground">
				Borra cookies, sesiones y almacenamiento del navegador en la siguiente tarea. No reinicia la conversación ni
				elimina el workspace.
			</p>
			<Button
				variant="danger-outline"
				size="sm"
				className="h-auto min-h-control-sm whitespace-normal"
				disabled={busy || pending}
				onClick={async () => {
					if (
						!confirm(
							'¿Borrar el perfil del navegador? Se pierden las sesiones iniciadas; se aplica al empezar su siguiente tarea.',
						)
					)
						return;
					setBusy(true);
					setError('');
					try {
						const r = await api(`/agents/${agent.id}/profile/reset`, { method: 'POST' });
						onPending(r.profileResetPending);
					} catch (err) {
						setError((err as Error).message);
					} finally {
						setBusy(false);
					}
				}}
			>
				{pending ? 'Perfil: borrado pendiente' : 'Borrar perfil del navegador'}
			</Button>
			{error && (
				<p role="alert" className="error mt-3">
					{error}
				</p>
			)}
		</section>
	);
}

function RetireAgent({ agent, onDeleted }: { agent: Agent; onDeleted: () => void }) {
	const [open, setOpen] = useState(false);
	const [confirmation, setConfirmation] = useState('');
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const live = isLive(agent.task);
	return (
		<section
			className="mt-8 rounded-lg border border-destructive/30 bg-danger-soft/30 p-4"
			aria-label="Zona de peligro"
		>
			<h2 className="text-danger-on-soft">Retirar agente</h2>
			<p className="mb-4 mt-2 text-xs text-muted-foreground">
				La acción más crítica: retira el agente de la galería y elimina sus horarios. Los datos no se purgan
				físicamente.
			</p>
			<Dialog
				open={open}
				onOpenChange={(value) => {
					if (busy) return;
					setOpen(value);
					setConfirmation('');
					setError('');
				}}
			>
				<DialogTrigger asChild>
					<Button variant="destructive" disabled={live}>
						<Trash2 aria-hidden="true" />
						Retirar agente
					</Button>
				</DialogTrigger>
				<DialogContent
					className="sm:max-w-lg"
					onEscapeKeyDown={(event) => {
						if (busy) event.preventDefault();
					}}
					onPointerDownOutside={(event) => {
						if (busy) event.preventDefault();
					}}
				>
					<DialogHeader>
						<DialogTitle>¿Retirar a {agent.name}?</DialogTitle>
						<DialogDescription>
							Se retirará de la galería y se eliminarán sus horarios. Para confirmar, escribe su nombre exacto.
						</DialogDescription>
					</DialogHeader>
					<form
						className="form"
						onSubmit={async (event) => {
							event.preventDefault();
							if (busy || live || confirmation !== agent.name) return;
							setBusy(true);
							setError('');
							try {
								await api(`/agents/${agent.id}`, { method: 'DELETE', body: { confirmName: confirmation } });
								onDeleted();
							} catch (err) {
								setError((err as Error).message);
							} finally {
								setBusy(false);
							}
						}}
					>
						<label>
							Escribe {agent.name}
							<Input
								aria-label="Nombre del agente para confirmar"
								autoComplete="off"
								spellCheck={false}
								value={confirmation}
								onChange={(event) => setConfirmation(event.target.value)}
								disabled={busy}
							/>
						</label>
						{error && (
							<p role="alert" className="error">
								{error}
							</p>
						)}
						<div className="flex flex-wrap justify-end gap-2">
							<Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={busy}>
								Cancelar
							</Button>
							<Button variant="destructive" disabled={busy || live || confirmation !== agent.name}>
								{busy ? 'Retirando…' : 'Confirmar retiro'}
							</Button>
						</div>
					</form>
				</DialogContent>
			</Dialog>
			{live && (
				<p className="mt-3 text-xs text-muted-foreground">Termina o cancela la corrida activa antes de retirarlo.</p>
			)}
		</section>
	);
}
