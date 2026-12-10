import { delegationParams, flowParams, type DelegationTemplate, type FlowRecipe } from '../../../sandbox/harness';

/** An encargo template as its owner approves it: what it says, what it may not do, what it brings back. */
export function TemplateDetail({ t }: { t: DelegationTemplate }) {
	const params = delegationParams(t);
	const List = ({ title, items }: { title: string; items: string[] }) =>
		items.length ? (
			<div>
				<h4 className="text-xs font-semibold text-muted-foreground">{title}</h4>
				<ul className="mt-1 list-disc space-y-1 pl-4">
					{items.map((x, i) => (
						<li key={i} className="break-words">
							{x}
						</li>
					))}
				</ul>
			</div>
		) : null;
	return (
		<div className="grid max-h-[60vh] gap-3 overflow-y-auto text-sm">
			<div>
				<h4 className="text-xs font-semibold text-muted-foreground">Objetivo</h4>
				<p className="mt-1 whitespace-pre-wrap break-words">{t.objective}</p>
			</div>
			<div>
				<h4 className="text-xs font-semibold text-muted-foreground">Presentación</h4>
				<p className="mt-1 break-words">«{t.intro}»</p>
			</div>
			<List title="Reglas" items={t.rules} />
			<List
				title={t.collect.list ? 'Datos que obtiene (por renglón)' : 'Datos que obtiene'}
				items={t.collect.fields.map(
					(f) =>
						`${f.name} (${f.type === 'number' ? 'número' : f.type === 'boolean' ? 'sí/no' : 'texto'}): ${f.description}`,
				)}
			/>
			<List title="Escala al agente si" items={t.escalate} />
			<p className="text-2xs text-muted-foreground">
				{params.length ? `El agente da al lanzarlo: ${params.join(', ')}. ` : ''}
				{t.files ? 'Puede mandarle al contacto los archivos que le dé el agente. ' : 'No manda archivos. '}
				{t.maxMessages === null ? 'Sin límite de mensajes; hasta' : `Hasta ${t.maxMessages} mensajes y`} {t.maxHours} h.
				Siempre: escribe como persona pero nunca dice serlo; si le preguntan, dice que es un asistente tuyo. Sin
				mensajes de sistema ni el nombre del agente.
			</p>
		</div>
	);
}

const KIND_LABEL: Record<FlowRecipe['steps'][number]['kind'], string> = {
	agent: 'el agente',
	subagent: 'subagente',
	delegation: 'encargo',
	question: 'pregunta al dueño',
	wait: 'espera',
};

/** A flow recipe as its owner approves it: its objective, what it produces, its steps and budget. */
export function RecipeDetail({ r }: { r: FlowRecipe }) {
	const params = flowParams(r);
	return (
		<div className="grid max-h-[60vh] gap-3 overflow-y-auto text-sm">
			<div>
				<h4 className="text-xs font-semibold text-muted-foreground">Objetivo</h4>
				<p className="mt-1 whitespace-pre-wrap break-words">{r.objective}</p>
			</div>
			<div>
				<h4 className="text-xs font-semibold text-muted-foreground">
					Produce{r.produces.list ? ' (por renglón)' : ''}
				</h4>
				<ul className="mt-1 list-disc space-y-1 pl-4">
					{r.produces.fields.map((f) => (
						<li key={f.name}>
							{f.name}: {f.description}
						</li>
					))}
				</ul>
			</div>
			<div>
				<h4 className="text-xs font-semibold text-muted-foreground">Pasos sugeridos</h4>
				<ol className="mt-1 list-decimal space-y-1.5 pl-4">
					{r.steps.map((s) => (
						<li key={s.key} className="break-words">
							<span className="font-medium">{s.title}</span>{' '}
							<span className="text-muted-foreground">
								· {KIND_LABEL[s.kind]}
								{s.delegation
									? ` «${s.delegation.template}»${s.delegation.contact ? ` con ${s.delegation.contact}` : ''}`
									: ''}
								{s.kind === 'wait' && s.hours ? ` de ${s.hours} h` : ''}
								{s.depends.length ? ` · después de ${s.depends.join(', ')}` : ''}
								{s.optional ? ' · opcional' : ''}
							</span>
							{s.instructions && <p className="text-xs text-muted-foreground">{s.instructions}</p>}
						</li>
					))}
				</ol>
			</div>
			<p className="text-2xs text-muted-foreground">
				{params.length ? `El agente da al arrancarlo: ${params.join(', ')}. ` : ''}Hasta {r.maxHours} h,{' '}
				{r.maxDelegations} encargos y {r.maxWakes} despertares del agente. El agente puede agregar, quitar o reordenar
				pasos con lo que este contrato permite, y cada cambio queda en la historia del flujo con su motivo.
			</p>
		</div>
	);
}
