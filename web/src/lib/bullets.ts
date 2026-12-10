// Models often write lists with «•» (or «·», «▪»), one per line: markdown does not take them as a list and joins them
// into one paragraph. Turned into «- » first, they render as the list they are. Code blocks are left alone.
export function bulletsToMarkdown(text: string) {
	let fenced = false;
	return text
		.split('\n')
		.map((line) => {
			if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
			return fenced ? line : line.replace(/^(\s*)[•·▪]\s+/, '$1- ');
		})
		.join('\n');
}
