// A message picked in Chat's search, for its chat to scroll to once it shows it: a web conversation's message
// (input:<id>, run:<id>:event:<seq>, as WorkMessage's data-mid) or a WhatsApp line (line:<id>).
let pending: { chat: string; anchor: string; at: number } | null = null;

export function jumpTo(chat: string, anchor: string) {
	pending = { chat, anchor, at: Date.now() };
}

/** The anchor waiting for this chat, if picked in the last minute; it stays until taken. */
export function jumpFor(chat: string) {
	if (!pending || pending.chat !== chat || Date.now() - pending.at > 60_000) return null;
	return pending.anchor;
}

/** Scrolls to the element and flashes it; false if it is not on the page (yet). */
export function takeJump(chat: string, root: ParentNode = document) {
	const anchor = jumpFor(chat);
	if (!anchor) return false;
	const el = root.querySelector(`[data-mid="${CSS.escape(anchor)}"]`);
	if (!el) return false;
	pending = null;
	el.scrollIntoView({ block: 'center' });
	el.classList.add('is-jump');
	setTimeout(() => el.classList.remove('is-jump'), 2400);
	return true;
}
