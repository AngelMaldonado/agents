// A secret the assistant asked for, typed in a card that saves it straight to the owner's accesses: values never go
// through the model.
import { useState, type ReactNode } from 'react';
import { Check, KeyRound, LoaderCircle, Lock } from 'lucide-react';
import type { SecretRequest } from '@/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

const splitDomains = (text: string) =>
	text
		.split(/[\s,]+/)
		.map((d) => d.trim().toLowerCase())
		.filter(Boolean);

/**
 * A credential the new-agent wizard asked for: saved as the owner's API key, never typed in a chat. `actions` goes
 * beside its save button (the wizard's «Ahora no»).
 */
export function SecretCard({
	request,
	blocked,
	onSave,
	note,
	actions,
}: {
	request: SecretRequest;
	blocked: boolean;
	onSave: (name: string, value: string, domains: string[]) => Promise<void>;
	note: ReactNode;
	actions?: ReactNode;
}) {
	const [value, setValue] = useState('');
	const [domains, setDomains] = useState(request.domains.join(', '));
	const [busy, setBusy] = useState(false),
		[error, setError] = useState('');
	if (request.saved)
		return (
			<p className="designer-tool-call text-success">
				<Check className="size-3.5 shrink-0" aria-hidden="true" />
				<code>{request.name}</code> guardada en tus accesos
			</p>
		);
	return (
		<form
			className="designer-secret-card"
			onSubmit={async (e) => {
				e.preventDefault();
				setBusy(true);
				setError('');
				try {
					await onSave(request.name, value, splitDomains(domains));
					setValue('');
				} catch (err) {
					setError((err as Error).message);
				} finally {
					setBusy(false);
				}
			}}
		>
			<p className="flex items-center gap-2 text-xs font-medium">
				<Lock className="size-4 text-primary" aria-hidden="true" />
				<code>{request.name}</code>
			</p>
			{request.description && <p className="text-xs text-muted-foreground">{request.description}</p>}
			<Input
				type="password"
				autoComplete="off"
				aria-label={`Valor de ${request.name}`}
				value={value}
				onChange={(e) => setValue(e.target.value)}
				placeholder="Pega el valor aquí; no lo escribas en el chat"
			/>
			<label className="grid gap-1 text-xs">
				<span className="font-medium">Dominios a los que se envía</span>
				<Input value={domains} onChange={(e) => setDomains(e.target.value)} placeholder="api.ejemplo.com" />
			</label>
			<p className="text-2xs text-muted-foreground">{note}</p>
			{error && (
				<p role="alert" className="error text-xs">
					{error}
				</p>
			)}
			<div className="flex items-center justify-end gap-2">
				{actions}
				<Button size="sm" disabled={busy || blocked || !value.trim() || !splitDomains(domains).length}>
					{busy ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <KeyRound aria-hidden="true" />}
					Guardar en tus accesos
				</Button>
			</div>
		</form>
	);
}
