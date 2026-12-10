// Artefactos: what the agent left in ~/work/out across its turns. A search, a list/grid toggle and a
// row of category tiles (one per file type, with the server's counts over ALL its files) that filter
// the list; the server filters by type and name, counts and pages.
import { useEffect, useRef, useState } from 'react';
import {
	Check,
	Download,
	File,
	FileCode2,
	FilterX,
	FileSpreadsheet,
	FileText,
	FileType2,
	FolderOpen,
	Image,
	LayoutGrid,
	List,
	Presentation,
	Search,
	SlidersHorizontal,
	Table2,
	type LucideIcon,
} from 'lucide-react';
import { api, ago } from '@/api';
import type { AgentFile, AgentFilesResponse, FileType } from '../../../shared/files';
import { artifactFileUrl, artifactUrl } from '@/lib/artifacts';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { IconButton } from '@/components/actions';
import '@/sections.css';

// The tiles, in order: the server's types (shared/files.ts), each with its label, icon and hue.
const TYPES: { id: FileType; label: string; icon: LucideIcon; hue: string }[] = [
	{ id: 'pdf', label: 'PDF', icon: FileType2, hue: 'pdf' },
	{ id: 'docx', label: 'DOCX', icon: FileText, hue: 'docx' },
	{ id: 'xlsx', label: 'XLSX', icon: FileSpreadsheet, hue: 'xlsx' },
	{ id: 'pptx', label: 'PPTX', icon: Presentation, hue: 'pptx' },
	{ id: 'image', label: 'Imágenes', icon: Image, hue: 'image' },
	{ id: 'html', label: 'HTML', icon: FileCode2, hue: 'html' },
	{ id: 'md', label: 'MD', icon: FileText, hue: 'md' },
	{ id: 'csv', label: 'CSV', icon: Table2, hue: 'csv' },
	{ id: 'other', label: 'Otros', icon: File, hue: 'other' },
];
const typeOf = (type: FileType) => TYPES.find((t) => t.id === type) ?? TYPES[TYPES.length - 1];
const PAGE = 30;
const VIEW_KEY = 'agents.artifacts.view';
const savedView = (): 'list' | 'grid' => {
	try {
		return localStorage.getItem(VIEW_KEY) === 'grid' ? 'grid' : 'list';
	} catch {
		return 'list';
	}
};

/** Mounted by the agent's page for «Artefactos». */
export function AgentArtifacts({ agentId, version }: { agentId: number; version: number }) {
	const [filter, setFilter] = useState<FileType | 'all'>('all'),
		[files, setFiles] = useState<AgentFile[] | null>(null),
		[counts, setCounts] = useState<AgentFilesResponse['counts'] | null>(null),
		[next, setNext] = useState<number | null>(null),
		[loading, setLoading] = useState(false),
		[error, setError] = useState(''),
		[query, setQuery] = useState(''),
		[tiles, setTiles] = useState(true),
		[view, setView] = useState(savedView);
	// The search goes to the server (all files; the counts follow it), ~250 ms after typing stops.
	const [term, setTerm] = useState('');
	useEffect(() => {
		const t = setTimeout(() => setTerm(query.trim()), 250);
		return () => clearTimeout(t);
	}, [query]);
	const page = (before: number | null) =>
		api<AgentFilesResponse>(
			`/agents/${agentId}/files?limit=${PAGE}${filter === 'all' ? '' : `&type=${filter}`}${term ? `&q=${encodeURIComponent(term)}` : ''}${before ? `&before=${before}` : ''}`,
		);
	// A new filter or search starts the list over; a page still on its way for the old one is dropped.
	const generation = useRef(0);
	const [moreError, setMoreError] = useState('');
	useEffect(() => {
		let alive = true;
		const gen = ++generation.current;
		setError('');
		setMoreError('');
		setFiles(null);
		setLoading(false);
		page(null).then(
			(r) => {
				if (!alive || gen !== generation.current) return;
				setFiles(r.files);
				setCounts(r.counts);
				setNext(r.next);
			},
			(e: Error) => alive && setError(e.message),
		);
		return () => {
			alive = false;
		};
	}, [agentId, version, filter, term]);
	const more = async () => {
		if (next === null || loading || moreError) return;
		const gen = generation.current;
		setLoading(true);
		try {
			const r = await page(next);
			if (gen !== generation.current) return;
			setFiles((old) => [...(old ?? []), ...r.files]);
			setCounts(r.counts);
			setNext(r.next);
		} catch (e) {
			if (gen === generation.current) setMoreError((e as Error).message);
		} finally {
			if (gen === generation.current) setLoading(false);
		}
	};
	// Infinite scroll: the next page loads as the end of the list comes into view.
	const moreRef = useRef(more);
	moreRef.current = more;
	const sentinel = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const el = sentinel.current;
		if (!el || next === null) return;
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((e) => e.isIntersecting)) void moreRef.current();
			},
			{ rootMargin: '0px 0px 400px 0px' },
		);
		observer.observe(el);
		return () => observer.disconnect();
	}, [next, files?.length, moreError]);
	const switchView = (v: 'list' | 'grid') => {
		setView(v);
		try {
			localStorage.setItem(VIEW_KEY, v);
		} catch {
			/* a convenience only */
		}
	};
	const filtered = filter !== 'all' || !!query.trim();
	const clear = () => {
		setFilter('all');
		setQuery('');
		setTerm('');
	};
	const shown = files ?? [];
	// No files at all (not: none match the search).
	const empty = counts !== null && counts.all === 0 && !term;
	return (
		<section className="artifacts-page" aria-labelledby="artifacts-title">
			<h1 id="artifacts-title" className="artifacts-title">
				Artefactos
			</h1>
			<div className="artifacts-bar">
				<label className="artifacts-search">
					<Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
					<Input
						type="search"
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						placeholder="Buscar por nombre"
						aria-label="Buscar artefactos por nombre"
						disabled={empty}
					/>
				</label>
				<IconButton
					icon={SlidersHorizontal}
					label={tiles ? 'Ocultar categorías' : 'Mostrar categorías'}
					aria-pressed={tiles}
					onClick={() => setTiles((v) => !v)}
				/>
				<div className="artifacts-toggle" role="group" aria-label="Vista">
					<IconButton
						icon={List}
						label="Lista"
						aria-pressed={view === 'list'}
						className={cn(view === 'list' && 'bg-muted text-foreground')}
						onClick={() => switchView('list')}
					/>
					<IconButton
						icon={LayoutGrid}
						label="Cuadrícula"
						aria-pressed={view === 'grid'}
						className={cn(view === 'grid' && 'bg-muted text-foreground')}
						onClick={() => switchView('grid')}
					/>
				</div>
			</div>
			{tiles && (
				<div
					className={cn('artifact-tiles', (!!counts?.all || !!term) && 'has-files')}
					role="group"
					aria-label="Filtrar por tipo"
				>
					{TYPES.map((t) => {
						const n = counts?.[t.id] ?? 0,
							on = filter === t.id;
						return (
							<button
								key={t.id}
								type="button"
								className="artifact-tile"
								data-hue={t.hue}
								aria-pressed={on}
								disabled={!n && !on}
								onClick={() => setFilter(on ? 'all' : t.id)}
								aria-label={`${t.label}: ${n}${on ? ', filtro activo' : ''}`}
							>
								<span className="artifact-tile-card">
									<t.icon className="artifact-tile-icon" aria-hidden="true" />
									<span className={cn('artifact-tile-check', on && 'is-on')} aria-hidden="true">
										{on && <Check />}
									</span>
									<span className="artifact-tile-count" aria-hidden="true">
										{n}
									</span>
								</span>
								<span className="artifact-tile-name" aria-hidden="true">
									{t.label}
								</span>
							</button>
						);
					})}
					{/* Last, only while something filters: clears every filter of the screen (type and search). */}
					{filtered && (
						<button type="button" className="artifact-tile is-clear" onClick={clear} aria-label="Quitar filtros">
							<span className="artifact-tile-card">
								<FilterX className="artifact-tile-icon" aria-hidden="true" />
							</span>
							<span className="artifact-tile-name" aria-hidden="true">
								Quitar filtros
							</span>
						</button>
					)}
				</div>
			)}
			{error && (
				<p role="alert" className="error">
					{error}
				</p>
			)}
			{empty ? (
				<div className="artifacts-empty">
					<FolderOpen className="artifacts-empty-icon" aria-hidden="true" />
					<p className="font-semibold">Aún no hay artefactos</p>
					<p className="text-muted-foreground">Lo que el agente deja en ~/work/out aparece aquí.</p>
				</div>
			) : !files ? (
				!error && (
					<p role="status" className="muted small">
						Cargando artefactos…
					</p>
				)
			) : (
				<>
					{!shown.length ? (
						<p className="muted small">Ninguno coincide.</p>
					) : (
						<ul className={view === 'grid' ? 'artifact-grid' : 'hub-files'}>
							{shown.map((f) =>
								view === 'grid' ? (
									<GridItem key={f.id} file={f} agentId={agentId} />
								) : (
									<ListItem key={f.id} file={f} agentId={agentId} />
								),
							)}
						</ul>
					)}
					{next !== null ? (
						<div ref={sentinel} className="list-more" role="status">
							{moreError ? (
								<>
									<span className="error">{moreError}</span>
									<Button variant="outline" size="sm" onClick={() => setMoreError('')}>
										Reintentar
									</Button>
								</>
							) : (
								<span className="muted small">Cargando más…</span>
							)}
						</div>
					) : (
						shown.length > PAGE && <p className="list-more muted small">Son todos.</p>
					)}
				</>
			)}
		</section>
	);
}

function DownloadButton({ file: f }: { file: AgentFile }) {
	return (
		<Button asChild variant="ghost" size="icon-sm">
			<a href={`${artifactFileUrl(f.run_id, f.name)}?download=1`} download={f.name} aria-label={`Descargar ${f.name}`}>
				<Download aria-hidden="true" />
			</a>
		</Button>
	);
}

function ListItem({ file: f, agentId }: { file: AgentFile; agentId: number }) {
	const t = typeOf(f.type);
	return (
		<li className="hub-file">
			<span className="artifact-type-icon" data-hue={t.hue} aria-hidden="true">
				<t.icon />
			</span>
			<a
				href={artifactUrl(agentId, f.run_id, f.name)}
				className="grid min-w-0 flex-1 gap-0.5 text-xs"
				aria-label={`Ver ${f.name}`}
			>
				<span className="truncate font-medium">{f.name}</span>
				<span className="text-2xs text-muted-foreground">
					{t.label} · {ago(f.created_at)} · {(f.size / 1024).toFixed(1)} KB
				</span>
			</a>
			<DownloadButton file={f} />
		</li>
	);
}

function GridItem({ file: f, agentId }: { file: AgentFile; agentId: number }) {
	const t = typeOf(f.type);
	const [broken, setBroken] = useState(false);
	const thumb = f.type === 'image' && /^image\/(png|jpe?g|gif|webp|avif)$/.test(f.mime) && !broken;
	return (
		<li className="artifact-card">
			<a href={artifactUrl(agentId, f.run_id, f.name)} className="artifact-card-link" aria-label={`Ver ${f.name}`}>
				<span className="artifact-card-thumb" data-hue={t.hue} aria-hidden="true">
					{thumb ? (
						<img src={artifactFileUrl(f.run_id, f.name)} alt="" loading="lazy" onError={() => setBroken(true)} />
					) : (
						<t.icon />
					)}
				</span>
				<span className="truncate text-xs font-medium">{f.name}</span>
				<span className="text-2xs text-muted-foreground">
					{t.label} · {ago(f.created_at)}
				</span>
			</a>
			<div className="artifact-card-actions">
				<DownloadButton file={f} />
			</div>
		</li>
	);
}
