// Apps' «Otra herramienta» (agents#30 M6): what is not in the catalog is asked of the agent, in its Principal, and
// it proposes how to connect it (an MCP server, its API or a CLI) and asks for what it needs with the chat's cards.
import { useState } from 'react';
import { Loader2, Send, X } from 'lucide-react';
import { api, type Agent, type Conversation } from '@/api';
import { FormDialog } from '@/components/access-ui';
import { useSaving } from '@/components/actions';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

/** What the owner writes in the Principal: their words, so it reads as their own message there. */
export const connectRequest = (what: string) =>
	`Quiero conectarte con ${what.trim()}. Propón cómo hacerlo (un servidor MCP, su API o una CLI), cuál conviene y por qué, y pídeme lo que necesites para dejarlo conectado.`;

export function ConnectOtherDialog({
	agent,
	open,
	onOpenChange,
}: {
	agent: Pick<Agent, 'id' | 'name'>;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const [what, setWhat] = useState(''),
		[error, setError] = useState('');
	const { state, run } = useSaving();
	const ask = async () => {
		setError('');
		try {
			const principal = await run(async () => {
				const { conversations } = await api<{ conversations: Conversation[] }>(`/agents/${agent.id}/conversations`);
				const p = conversations.find((c) => c.is_default);
				if (!p) throw new Error(`${agent.name} no tiene Conversación principal.`);
				await api(`/agents/${agent.id}/conversations/${p.id}/messages`, {
					method: 'POST',
					body: { text: connectRequest(what), requestId: crypto.randomUUID() },
				});
				return p;
			});
			setWhat('');
			onOpenChange(false);
			location.hash = `#/agent/${agent.id}/chat/${principal.id}`;
		} catch (e) {
			setError((e as Error).message);
		}
	};
	return (
		<FormDialog
			open={open}
			onOpenChange={onOpenChange}
			title="Conectar otra herramienta"
			description={`Si no está en el catálogo, ${agent.name} te propone cómo conectarla (MCP, API o CLI) en su Conversación principal.`}
		>
			<form
				className="form"
				onSubmit={(e) => {
					e.preventDefault();
					void ask();
				}}
			>
				<div className="grid gap-2">
					<Label htmlFor="connect-other-what">¿Qué quieres conectar?</Label>
					<Textarea
						id="connect-other-what"
						value={what}
						onChange={(e) => setWhat(e.target.value)}
						placeholder="Notion, el ERP de la empresa en erp.ejemplo.com…"
						rows={3}
						autoFocus
					/>
				</div>
				{error && (
					<p role="alert" className="error">
						{error}
					</p>
				)}
				<div className="flex flex-wrap justify-end gap-2 border-t pt-4">
					<Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={state === 'saving'}>
						<X aria-hidden="true" />
						Cancelar
					</Button>
					<Button type="submit" disabled={!what.trim() || state === 'saving'}>
						{state === 'saving' ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Send aria-hidden="true" />}
						Pedírselo a {agent.name}
					</Button>
				</div>
			</form>
		</FormDialog>
	);
}
