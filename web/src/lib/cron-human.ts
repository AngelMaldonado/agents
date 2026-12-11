// A 5-field cron read as a person reads an alarm: the time, the weekdays it repeats, or a short
// phrase when it does not fit («Cada 15 min», «Día 1 de cada mes»). Never the raw cron.

export type CronHuman = {
	/** «09:00», or «09:00 · 13:30» for a few fixed times; null when it is an interval. */
	time: string | null;
	/** Weekdays it fires on (0 = domingo … 6 = sábado); null when it does not depend on the weekday. */
	days: number[] | null;
	/** A phrase for what the time and days do not say: «Cada 15 min», «Día 1 de cada mes», «Lun a vie». */
	label: string;
};

const MONTHS = [
	'enero',
	'febrero',
	'marzo',
	'abril',
	'mayo',
	'junio',
	'julio',
	'agosto',
	'septiembre',
	'octubre',
	'noviembre',
	'diciembre',
];
const DAY_NAMES: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const MONTH_NAMES: Record<string, number> = {
	jan: 1,
	feb: 2,
	mar: 3,
	apr: 4,
	may: 5,
	jun: 6,
	jul: 7,
	aug: 8,
	sep: 9,
	oct: 10,
	nov: 11,
	dec: 12,
};

/** A field's values, or null when it is not a plain list/range (a step, an L, a #…). */
function values(field: string, min: number, max: number, names: Record<string, number> = {}): number[] | null {
	if (field === '*' || field === '?') return null;
	const out = new Set<number>();
	const num = (s: string) => (s.toLowerCase() in names ? names[s.toLowerCase()] : /^\d+$/.test(s) ? Number(s) : NaN);
	for (const part of field.split(',')) {
		const [range, stepRaw] = part.split('/');
		const step = stepRaw === undefined ? 1 : Number(stepRaw);
		if (!Number.isInteger(step) || step < 1) return null;
		let from: number, to: number;
		if (range === '*') [from, to] = [min, max];
		else if (range.includes('-')) [from, to] = range.split('-').map(num) as [number, number];
		else {
			from = num(range);
			to = stepRaw === undefined ? from : max;
		}
		if (!Number.isInteger(from) || !Number.isInteger(to) || from < min || to > max || from > to) return null;
		for (let v = from; v <= to; v += step) out.add(v);
	}
	return [...out].sort((a, b) => a - b);
}

const pad = (n: number) => String(n).padStart(2, '0');
/** «*\/15» (or «0/15») as 15; null otherwise. */
const every = (field: string) => {
	const m = /^(?:\*|0)\/(\d+)$/.exec(field);
	return m ? Number(m[1]) : null;
};

function weekdayLabel(days: number[]) {
	const key = days.join(',');
	if (key === '1,2,3,4,5') return 'Lun a vie';
	if (key === '0,6') return 'Fines de semana';
	if (days.length === 7) return 'Todos los días';
	return days.length === 1
		? `Cada ${['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'][days[0]]}`
		: '';
}

/** null when the cron does not even have five fields (the caller falls back to its next runs). */
export function describeCron(cron: string): CronHuman | null {
	const fields = cron.trim().split(/\s+/);
	if (fields.length !== 5) return null;
	const [min, hour, dom, mon, dow] = fields;
	const dowField = dow.replace(/\b7\b/g, '0');
	const weekdays = dowField === '*' || dowField === '?' ? null : values(dowField, 0, 6, DAY_NAMES);
	if (weekdays === null && dowField !== '*' && dowField !== '?') return null; // L, #… : fallback
	const days = weekdays && weekdays.length < 7 ? weekdays : null;
	const months = mon === '*' ? null : values(mon, 1, 12, MONTH_NAMES);
	if (mon !== '*' && !months) return null;
	const monthDays = dom === '*' || dom === '?' ? null : values(dom, 1, 31);
	if (dom !== '*' && dom !== '?' && !monthDays) return null;

	// When: a few fixed times, or an interval.
	const minutes = values(min, 0, 59),
		hours = hour === '*' ? null : values(hour, 0, 23);
	let time: string | null = null,
		interval = '';
	if (minutes && hours && minutes.length * hours.length <= 4)
		time = hours.flatMap((h) => minutes.map((m) => `${pad(h)}:${pad(m)}`)).join(' · ');
	else if (min === '*' && hour === '*') interval = 'Cada minuto';
	else if (every(min) && hour === '*') interval = `Cada ${every(min)} min`;
	else if (minutes?.length === 1 && every(hour)) interval = `Cada ${every(hour)} h`;
	else if (minutes?.length === 1 && hour === '*') interval = `Cada hora, al minuto ${minutes[0]}`;
	else if (minutes && hour === '*') interval = `${minutes.length} veces por hora`;
	else if (every(min) && hours && hours.length >= 2 && hours.at(-1)! - hours[0] + 1 === hours.length)
		interval = `Cada ${every(min)} min, de ${pad(hours[0])}:00 a ${pad(hours.at(-1)!)}:59`;
	else if (minutes && hours) interval = `${minutes.length * hours.length} veces al día`;
	else return null;

	const parts: string[] = [];
	if (interval) parts.push(interval);
	const list = (xs: (string | number)[]) =>
		xs.length > 1 ? `${xs.slice(0, -1).join(', ')} y ${xs.at(-1)}` : `${xs[0]}`;
	if (monthDays && months?.length === 1)
		parts.push(`${monthDays.length === 1 ? 'Día' : 'Días'} ${list(monthDays)} de ${MONTHS[months[0] - 1]}`);
	else {
		if (monthDays) parts.push(`${monthDays.length === 1 ? 'Día' : 'Días'} ${list(monthDays)} de cada mes`);
		if (months) parts.push(`en ${list(months.map((m) => MONTHS[m - 1]))}`);
	}
	if (days && monthDays) parts.push('o en los días marcados');
	else if (days) {
		const w = weekdayLabel(days);
		if (w && !interval) parts.push(w);
	} else if (!monthDays && !months && !interval) parts.push('Todos los días');
	const label = parts.join(' · ');
	return {
		time,
		days: monthDays && !days ? null : (days ?? (monthDays || months ? null : [0, 1, 2, 3, 4, 5, 6])),
		label,
	};
}

/** The schedule form's fields for a cron its presets cover; anything else is «custom»: shown, not edited. */
export function draftFromCron(cron: string): {
	frequency: 'daily' | 'weekdays' | 'weekends' | 'weekly' | 'monthly' | 'custom';
	hour: number;
	minute: number;
	days: number[];
	dayOfMonth: number;
	cron: string;
} {
	const custom = { frequency: 'custom' as const, hour: 9, minute: 0, days: [], dayOfMonth: 1, cron: cron.trim() };
	const f = cron.trim().split(/\s+/);
	if (f.length !== 5 || !/^\d+$/.test(f[0]) || !/^\d+$/.test(f[1]) || f[3] !== '*') return custom;
	const [minute, hour] = [Number(f[0]), Number(f[1])];
	if (minute > 59 || hour > 23) return custom;
	const base = { hour, minute, days: [] as number[], dayOfMonth: 1, cron: '' };
	if (f[2] === '*' && f[4] === '*') return { ...base, frequency: 'daily' };
	if (f[2] === '*' && f[4] === '1-5') return { ...base, frequency: 'weekdays' };
	if (/^\d+$/.test(f[2]) && f[4] === '*' && Number(f[2]) >= 1 && Number(f[2]) <= 31)
		return { ...base, frequency: 'monthly', dayOfMonth: Number(f[2]) };
	const days = f[2] === '*' ? values(f[4].replace(/\b7\b/g, '0'), 0, 6, DAY_NAMES) : null;
	if (days?.join(',') === '0,6') return { ...base, frequency: 'weekends' };
	return days?.length ? { ...base, frequency: 'weekly', days } : custom;
}

/**
 * The same cron on other weekdays (0 = domingo … 6 = sábado), when its days are only weekdays (its
 * day-of-month and month are «*»); null otherwise or without days. All seven write «*», lun–vie «1-5».
 */
export function withWeekdays(cron: string, days: number[]) {
	const f = cron.trim().split(/\s+/);
	if (f.length !== 5 || !['*', '?'].includes(f[2]) || f[3] !== '*' || !days.length) return null;
	const list = [...new Set(days)].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort((a, b) => a - b);
	if (!list.length) return null;
	const dow = list.length === 7 ? '*' : list.join(',') === '1,2,3,4,5' ? '1-5' : list.join(',');
	return [f[0], f[1], f[2], f[3], dow].join(' ');
}

/** One line for a cron: «09:00 · Lun a vie»; «» when it cannot be read. */
export function cronPhrase(cron: string) {
	const d = describeCron(cron);
	if (!d) return '';
	const days =
		d.days && !d.label && d.days.length < 7
			? ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']
					.filter((_, i) => d.days!.includes(i))
					.join(', ')
			: '';
	return [d.time, d.label || days].filter(Boolean).join(' · ');
}
