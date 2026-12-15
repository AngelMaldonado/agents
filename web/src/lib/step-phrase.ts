// A work step in words («Avisó a Yo: “…”», «Abrió example.com»), for the chat's Normal step log
// (lib/step-log). Deterministic, from the step's tool name and the summary the server keeps (a shell
// command up to 500 characters; another tool's arguments as JSON up to 300, or its file path).
import {
	Bot,
	Braces,
	CalendarClock,
	CalendarMinus,
	CalendarPlus,
	CircleCheck,
	Download,
	FileDown,
	FilePen,
	FileText,
	FolderOpen,
	Globe,
	Hand,
	Hash,
	Lightbulb,
	ListChecks,
	LogIn,
	Pencil,
	Plug,
	ScrollText,
	Search,
	Send,
	Settings2,
	Target,
	Terminal,
	Users,
	Wrench,
	type LucideIcon,
} from 'lucide-react';

export type StepView = { icon: LucideIcon; text: string };

const clip = (s: string, n = 60) => {
	const t = s.replace(/\s+/g, ' ').trim();
	return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
const quoted = (s: string) => `“${clip(s)}”`;
const host = (url: string) => {
	try {
		return new URL(url).hostname.replace(/^www\./, '');
	} catch {
		return clip(url, 40);
	}
};
const file = (path: string) => path.split('/').filter(Boolean).pop() ?? path;
const inOut = (path: string) => /(^|\/)out\//.test(path);

/** A JSON string field, even from a summary cut short. */
function field(json: string, key: string): string | undefined {
	const m = json.match(new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`));
	if (!m) return undefined;
	try {
		return JSON.parse(`"${m[1]}"`);
	} catch {
		return m[1];
	}
}
/** A JSON list of strings, even from a summary cut short. */
function list(json: string, key: string): string[] {
	const m = json.match(new RegExp(`"${key}"\\s*:\\s*\\[([^\\]]*)`));
	return m ? [...m[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => x[1]) : [];
}

/** A command line in words, split at its operators (&&, ||, ;, |, &), quotes undone: to read, never to run. */
function segments(cmd: string): string[][] {
	const out: string[][] = [[]];
	let word: string | null = null;
	const end = () => {
		if (word !== null) out[out.length - 1].push(word);
		word = null;
	};
	for (let i = 0; i < cmd.length; i++) {
		const c = cmd[i];
		if (c === "'") {
			const j = cmd.indexOf("'", i + 1);
			word = (word ?? '') + cmd.slice(i + 1, j < 0 ? undefined : j);
			i = j < 0 ? cmd.length : j;
		} else if (c === '"') {
			let s = '';
			for (i++; i < cmd.length && cmd[i] !== '"'; i++) {
				if (cmd[i] === '\\' && i + 1 < cmd.length) i++;
				s += cmd[i];
			}
			word = (word ?? '') + s;
		} else if (c === '\\' && i + 1 < cmd.length) word = (word ?? '') + cmd[++i];
		else if (c === ';' || c === '|' || c === '&' || c === '\n') {
			end();
			while (i + 1 < cmd.length && (cmd[i + 1] === '|' || cmd[i + 1] === '&')) i++;
			out.push([]);
		} else if (/\s/.test(c)) end();
		else word = (word ?? '') + c;
	}
	end();
	return out.filter((s) => s.length);
}

function notify(json: string): StepView {
	const to = list(json, 'para'),
		text = field(json, 'texto');
	return {
		icon: Send,
		text: `Avisó a ${to.length ? to.join(', ') : 'sus contactos'}${text ? `: ${quoted(text)}` : ''}`,
	};
}

/** One command of the line, if it is one the agent's computer knows. */
function command(prog: string, args: string[]): StepView | null {
	switch (prog) {
		case 'agents-notify':
			return notify(args[0] ?? '');
		case 'agents-self': {
			const [what, op, ...rest] = args;
			if (what === 'role') return { icon: ScrollText, text: 'Actualizó su contrato' };
			if (what === 'schedule') {
				const when = op === 'add' ? rest[1] : op === 'edit' ? rest[2] : undefined;
				const said = when ? `: ${clip(when)}` : '';
				if (op === 'add') return { icon: CalendarPlus, text: `Creó un horario${said}` };
				if (op === 'edit') return { icon: CalendarClock, text: `Cambió un horario${said}` };
				if (op === 'delete') return { icon: CalendarMinus, text: 'Quitó un horario' };
			}
			return { icon: ScrollText, text: 'Revisó su contrato y sus horarios' };
		}
		case 'agent-browser': {
			const at = args.findIndex((a) => !a.startsWith('-') && ['open', 'goto', 'navigate', 'auth'].includes(a));
			if (at >= 0 && args[at] === 'auth' && args[at + 1] === 'login' && args[at + 2])
				return { icon: LogIn, text: `Inició sesión en ${clip(args[at + 2], 40)}` };
			const url = at >= 0 && args[at] !== 'auth' ? args.slice(at + 1).find((a) => !a.startsWith('-')) : undefined;
			return url ? { icon: Globe, text: `Abrió ${host(url)}` } : { icon: Globe, text: 'Usó el navegador' };
		}
		case 'agents-open':
			return { icon: Globe, text: args[0] ? `Abrió ${host(args[0])}` : 'Usó el navegador' };
		case 'agents-login':
			return { icon: LogIn, text: args[0] ? `Inició sesión en ${clip(args[0], 40)}` : 'Inició sesión' };
		case 'agents-blocked':
			return { icon: Hand, text: args.length ? `Pidió ayuda: ${quoted(args.join(' '))}` : 'Pidió ayuda' };
		case 'curl':
		case 'wget': {
			const url = args.find((a) => /^https?:\/\//.test(a));
			return { icon: Download, text: url ? `Consultó ${host(url)}` : 'Consultó una dirección' };
		}
		case 'agents-memory':
			return { icon: Lightbulb, text: 'Anotó un aprendizaje' };
		case 'agents-flow':
			return {
				icon: ListChecks,
				text:
					args[0] === 'list'
						? 'Revisó su lista de tareas'
						: args[0] === 'ask'
							? 'Preguntó sobre una tarea'
							: 'Actualizó su lista de tareas',
			};
		case 'agents-job':
			return args[0] === 'goal'
				? { icon: Target, text: 'Ajustó el objetivo del trabajo' }
				: { icon: CircleCheck, text: 'Dio por terminado el trabajo' };
		case 'agents-delegation':
			return { icon: Users, text: DELEGATION[args[0]] ?? 'Revisó un encargo' };
		case 'agents-mcp':
			return { icon: Plug, text: args[1] ? `Pidió conectar el MCP ${clip(args[1], 40)}` : 'Pidió conectar un MCP' };
		case 'agents-config':
			return { icon: Settings2, text: args[0] === 'check' ? 'Probó sus accesos' : 'Revisó su configuración' };
	}
	return null;
}
// Encargos are gone (11-dic-2026): their phrases stay for the runs that used them.
const DELEGATION: Record<string, string> = {
	start: 'Lanzó un encargo',
	status: 'Revisó un encargo',
	message: 'Escribió en un encargo',
	cancel: 'Cerró un encargo',
};
// What only sets the scene for the command that matters (cd ~/work && agent-browser …).
const SETUP = new Set(['cd', 'export', 'set', 'source', '.', 'sleep', 'true', 'sudo', 'env', 'timeout']);

function shell(cmd: string): StepView {
	for (const words of segments(cmd)) {
		// Without its leading VAR=value assignments.
		const lead = words.findIndex((w) => !/^\w+=/.test(w));
		const rest = lead < 0 ? [] : words.slice(lead);
		const prog = file(rest[0] ?? '');
		if (SETUP.has(prog)) continue;
		const known = command(prog, rest.slice(1));
		if (known) return known;
	}
	// A file left in ~/work/out (a redirect, tee, cp or mv into it).
	const saved =
		cmd.match(/(?:>>?|\btee(?:\s+-a)?)\s*["']?([^\s"';|&>]*\bout\/[^\s"';|&>]+)/)?.[1] ??
		cmd.match(/\b(?:cp|mv)\b[^;&|]*\s["']?([^\s"';|&]*\bout\/[^\s"';|&]+)["']?\s*(?:$|[;&|])/)?.[1];
	if (saved) return { icon: FileDown, text: `Guardó ${file(saved)}` };
	return { icon: Terminal, text: 'Corrió un comando' };
}

const TOOLS: Record<string, StepView> = {
	self_maintenance: { icon: Settings2, text: 'Revisó su configuración' },
	subagents: { icon: Bot, text: 'Repartió el trabajo entre subagentes' },
	delegation_status: { icon: Users, text: 'Revisó un encargo' },
	delegation_message: { icon: Users, text: 'Escribió en un encargo' },
	delegation_cancel: { icon: Users, text: 'Cerró un encargo' },
	text_stats: { icon: Hash, text: 'Contó palabras y caracteres' },
	json_validate: { icon: Braces, text: 'Validó un JSON' },
	job_done: { icon: CircleCheck, text: 'Dio por terminado el trabajo' },
	job_goal: { icon: Target, text: 'Ajustó el objetivo del trabajo' },
	task_plan: { icon: ListChecks, text: 'Actualizó su lista de tareas' },
	task_update: { icon: ListChecks, text: 'Actualizó una tarea' },
	task_ask: { icon: ListChecks, text: 'Preguntó sobre una tarea' },
	task_list: { icon: ListChecks, text: 'Revisó su lista de tareas' },
	learn: { icon: Lightbulb, text: 'Anotó un aprendizaje' },
	grep: { icon: Search, text: 'Buscó en sus archivos' },
	find: { icon: Search, text: 'Buscó en sus archivos' },
	ls: { icon: FolderOpen, text: 'Revisó sus archivos' },
};

/** A step (a tool event's name and summary) in words, with its icon. */
export function describeStep(name: string, summary: string): StepView {
	const s = String(summary ?? '');
	if (name === 'bash') return shell(s);
	if (name === 'read') return { icon: FileText, text: s ? `Leyó ${file(s)}` : 'Leyó un archivo' };
	if (name === 'write')
		return inOut(s)
			? { icon: FileDown, text: `Guardó ${file(s)}` }
			: { icon: FilePen, text: s ? `Escribió ${file(s)}` : 'Escribió un archivo' };
	if (name === 'edit') return { icon: Pencil, text: s ? `Editó ${file(s)}` : 'Editó un archivo' };
	if (name === 'whatsapp_notify') return notify(s);
	if (name === 'browser') {
		const url = field(s, 'url');
		return field(s, 'action') === 'open' && url
			? { icon: Globe, text: `Abrió ${host(url)}` }
			: { icon: Globe, text: 'Usó el navegador' };
	}
	if (name === 'login') {
		const who = field(s, 'name');
		return { icon: LogIn, text: who ? `Inició sesión en ${clip(who, 40)}` : 'Inició sesión' };
	}
	if (name === 'request_help') {
		const why = field(s, 'reason');
		return { icon: Hand, text: why ? `Pidió ayuda: ${quoted(why)}` : 'Pidió ayuda' };
	}
	if (name === 'delegation_start') {
		const who = field(s, 'contacto');
		return { icon: Users, text: who ? `Lanzó un encargo con ${clip(who, 40)}` : 'Lanzó un encargo' };
	}
	// An MCP server's tool: mcp__<server>__<tool>.
	const mcp = name.match(/^mcp__(.+?)__(.+)$/);
	if (mcp) return { icon: Plug, text: `Usó ${mcp[1]}: ${mcp[2].replace(/_/g, ' ')}` };
	return TOOLS[name] ?? { icon: Wrench, text: `Usó ${name.replace(/_/g, ' ')}` };
}
