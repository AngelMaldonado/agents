// Configuración → General: how the agent behaves (Comportamiento) and what is still experimental (Experimental),
// each option in one row with its explanation behind an «i».
import { useState, type ComponentProps, type ReactNode } from 'react';
import { FlaskConical } from 'lucide-react';
import { api, type Agent } from '@/api';
import { InfoTip } from '@/WhatsApp';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { useConfirm } from '@/components/confirm-dialog';
import { PAYMENTS_EXPLAIN, SimulatedCard } from '@/components/simulated-payments';

/** One option: its name and «i», what it is in a line, and its control on the right. */
function Row({ label, info, hint, children }: { label: string; info: string; hint?: ReactNode; children: ReactNode }) {
	return (
		<div className="setting-row">
			<div className="min-w-0">
				<p className="setting-row-label">
					{label}
					<InfoTip label={`Qué es ${label.toLowerCase()}`}>{info}</InfoTip>
				</p>
				{hint && <p className="setting-row-hint">{hint}</p>}
			</div>
			<div className="setting-row-control">{children}</div>
		</div>
	);
}

/** A switch saved on change; `ask` confirms the direction that has consequences. */
function useToggle(agent: Agent, path: string, onChanged: () => void) {
	const [busy, setBusy] = useState(false),
		[error, setError] = useState('');
	const set = async (on: boolean) => {
		setBusy(true);
		setError('');
		try {
			await api(`/agents/${agent.id}/${path}`, { method: 'PUT', body: { on } });
			onChanged();
		} catch (e) {
			setError((e as Error).message);
		} finally {
			setBusy(false);
		}
	};
	return { busy, error, set };
}

export function BehaviorSection({ agent, onChanged }: { agent: Agent; onChanged: () => void }) {
	const [hours, setHours] = useState(String(agent.inactivity_hours ?? 24));
	const [saving, setSaving] = useState(false),
		[error, setError] = useState('');
	const saveHours = async () => {
		setSaving(true);
		setError('');
		try {
			await api(`/agents/${agent.id}/inactivity`, { method: 'PUT', body: { hours: Number(hours) } });
			onChanged();
		} catch (e) {
			setError((e as Error).message);
		} finally {
			setSaving(false);
		}
	};
	return (
		<section className="panel" aria-label="Comportamiento">
			<h2>Comportamiento</h2>
			<div className="setting-rows">
				<Row
					label="Cerrar trabajos sin actividad"
					info="Un trabajo se cierra tras estas horas sin actividad. No cuenta el tiempo esperando a una lista de tareas. Lo siguiente que le pidas empieza un trabajo nuevo, y otro agente evalúa el que cerró."
					hint="Horas sin actividad."
				>
					<Input
						type="number"
						min={1}
						max={720}
						value={hours}
						onChange={(e) => setHours(e.target.value)}
						className="w-20"
						aria-label="Horas sin actividad para cerrar un trabajo"
					/>
					<Button
						size="sm"
						variant="outline"
						disabled={saving || Number(hours) === (agent.inactivity_hours ?? 24)}
						onClick={() => void saveHours()}
					>
						Guardar
					</Button>
				</Row>
			</div>
			{error && (
				<p role="alert" className="error">
					{error}
				</p>
			)}
		</section>
	);
}

/** Experimental's switches wear its warning theme too. */
function WarnSwitch(props: ComponentProps<typeof Switch>) {
	return <Switch {...props} className="data-[state=checked]:bg-warning" />;
}

export function ExperimentalSection({ agent, onChanged }: { agent: Agent; onChanged: () => void }) {
	const payments = useToggle(agent, 'simulated-payments', onChanged);
	const [ask, confirmDialog] = useConfirm();
	const off = (title: string, description: string) => ask({ title, description, action: 'Apagar', destructive: true });
	// Its conversations' simulation lives in Conversaciones now: a tab in each chat's header (angel 11-dic-2026).
	return (
		<section className="panel is-experimental" aria-label="Experimental">
			{confirmDialog}
			<h2 className="flex items-center gap-2">
				<FlaskConical className="size-4 text-warning-on-soft" aria-hidden="true" />
				Experimental
				<Badge variant="warning">Para probar</Badge>
			</h2>
			<div className="setting-rows">
				<Row
					label="Pagos simulados"
					info={PAYMENTS_EXPLAIN}
					hint="Ningún pago llega a la tienda; el agente lo ve como hecho."
				>
					<WarnSwitch
						checked={!!agent.simulated_payments}
						disabled={payments.busy}
						onCheckedChange={async (on) => {
							if (
								!on &&
								!(await off(
									'¿Apagar los pagos simulados?',
									'Desde el siguiente turno, los pagos de este agente serán reales.',
								))
							)
								return;
							void payments.set(on);
						}}
						aria-label="Pagos simulados"
					/>
				</Row>
				{agent.simulated_payments && (
					<div className="setting-sub">
						<SimulatedCard agentId={agent.id} />
					</div>
				)}
			</div>
			{payments.error && (
				<p role="alert" className="error">
					{payments.error}
				</p>
			)}
		</section>
	);
}
