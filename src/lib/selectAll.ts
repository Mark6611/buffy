// Tapping a number to change it should not mean deleting the old one first.

/**
 * For `onfocus` on a field whose whole value gets replaced: selects what it holds, so the
 * first key typed takes its place. Safari puts the caret where the finger landed AFTER the
 * focus event, which undid the selection: 7 typed over "12.5" made "127.5". So it selects
 * again once the tap is through. A second tap in the field focuses nothing, and places the
 * caret as usual, for changing one digit.
 */
export function selectAll(e: { currentTarget: HTMLInputElement }): void {
	const field = e.currentTarget;
	field.select();
	setTimeout(() => {
		if (document.activeElement === field) field.select();
	}, 0);
}
