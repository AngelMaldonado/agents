// A panel that slides in when it opens and out when it closes (the agent over the gallery, Ajustes over
// the agent). Only a change while on screen animates: a panel open on arrival (a reload, a deep link)
// starts 'static'. With reduced motion it opens and closes at once.
import { useState, type AnimationEvent } from 'react';

export type SlidePhase = 'static' | 'in' | 'out' | 'closed';

const reducedMotion = () => {
	try {
		return matchMedia('(prefers-reduced-motion: reduce)').matches;
	} catch {
		return false;
	}
};

export function useSlidePhase(open: boolean) {
	const [wasOpen, setWasOpen] = useState(open);
	const [phase, setPhase] = useState<SlidePhase>(open ? 'static' : 'closed');
	if (wasOpen !== open) {
		setWasOpen(open);
		setPhase(open ? (reducedMotion() ? 'static' : 'in') : reducedMotion() ? 'closed' : 'out');
	}
	const onAnimationEnd = (event: AnimationEvent<HTMLElement>) => {
		// Only the panel's own slide; its content's animations bubble up here too.
		if (event.target !== event.currentTarget) return;
		setPhase((p) => (p === 'out' ? 'closed' : p === 'in' ? 'static' : p));
	};
	return { phase, shown: phase !== 'closed', onAnimationEnd };
}
