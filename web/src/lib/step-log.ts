// How the chat's work steps read («Trabajó · N pasos»): Normal, each step in words; Desarrollo, the raw
// command. A viewing preference of whoever looks, per browser (there is no per-person preference store on
// the server): localStorage, every access guarded, shared live by Configuración and the «Desarrollo» bubble.
import { useSyncExternalStore } from 'react';

export type StepLog = 'normal' | 'dev';
export const STEP_LOG_OPTIONS = [
	{ id: 'normal', label: 'Normal' },
	{ id: 'dev', label: 'Desarrollo' },
] as const;
const KEY = 'agents-step-log';
const EVENT = 'agents-step-log-change';

function read(): StepLog {
	try {
		return localStorage.getItem(KEY) === 'dev' ? 'dev' : 'normal';
	} catch {
		return memory;
	}
}
// Without storage (a private window, blocked site data) it still holds for this page.
let memory: StepLog = 'normal';

export function setStepLog(mode: StepLog) {
	memory = mode;
	try {
		localStorage.setItem(KEY, mode);
	} catch {
		/* The in-memory preference still works. */
	}
	window.dispatchEvent(new Event(EVENT));
}

function subscribe(changed: () => void) {
	const storage = (event: StorageEvent) => {
		if (event.key === KEY || event.key === null) changed();
	};
	window.addEventListener(EVENT, changed);
	window.addEventListener('storage', storage);
	return () => {
		window.removeEventListener(EVENT, changed);
		window.removeEventListener('storage', storage);
	};
}

export function useStepLog() {
	return useSyncExternalStore(subscribe, read, () => 'normal' as StepLog);
}
