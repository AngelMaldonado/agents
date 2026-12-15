-- Sin sliders de personalidad (angel 11-dic-2026): the three dials (autonomía, proactividad, rigor) are gone; how an
-- agent decides and reports is its soul and what it learns of its owner. Each dial an owner had moved off its middle
-- becomes a note of theirs (Confirmado), with the same line the dial added to its prompt, so nothing they set is lost.
insert into agent_lessons (agent_id, kind, text, stated)
select a.id, 'note', l.line, true
from agents a
cross join lateral jsonb_each_text(coalesce(a.personality, '{}'::jsonb)) d(key, value)
join (values
  ('autonomia', 1, 'Antes de cualquier efecto externo (enviar, comprar, confirmar), consulta con tu dueño aunque tu contrato lo permita.'),
  ('autonomia', 2, 'Si una decisión afecta a terceros y tienes dudas, consulta con tu dueño.'),
  ('autonomia', 4, 'Si tu contrato no lo dice, decide tú lo razonable y avisa después.'),
  ('autonomia', 5, 'Decide tú todo lo que no esté reservado a tu dueño, aunque te falte información; pregunta sólo lo irreversible.'),
  ('proactividad', 1, 'Avisa sólo cuando te lo pidan o haya un bloqueo.'),
  ('proactividad', 2, 'Avisa sólo los cambios importantes.'),
  ('proactividad', 4, 'Avisa los avances relevantes sin que te lo pidan.'),
  ('proactividad', 5, 'Mantén informados a todos: avisa cada avance y anticipa lo que viene.'),
  ('rigor', 1, 'Prioriza la velocidad: una aproximación razonable basta.'),
  ('rigor', 2, 'Verifica sólo lo crítico.'),
  ('rigor', 4, 'Verifica tus resultados antes de entregarlos.'),
  ('rigor', 5, 'Sé meticuloso: comprueba dos veces cada dato, suma y fuente.')
) l(key, value, line) on l.key = d.key and d.value ~ '^[0-9]+$' and l.value = d.value::int;

alter table agents drop column personality;
