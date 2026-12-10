// Modo objetivo (Angel 10-nov-2026): its owner's switch for the agent to work each trabajo until its objective is
// met. On, the platform keeps its trabajos going after each turn while nothing is waited for, stalls them (and
// tells its owner) when they do not advance, caps each with a budget, and an independent auditor checks its
// job_done. Turned on in the agent's settings or with /goal in a chat.

export const GOAL_MODE_EXPLAIN =
	'Trabaja cada trabajo hasta cumplir su objetivo: después de cada turno la plataforma lo hace seguir mientras no espere nada (una respuesta, un encargo, una hora), lo detiene y te avisa si no avanza, le pone un presupuesto por trabajo (costo y turnos sin ti) y un auditor independiente revisa que de verdad terminó. Las decisiones reversibles las toma solo; lo que su contrato te reserva te lo pregunta. También se enciende con /goal en un chat.';
