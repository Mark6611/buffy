// A deep copy of plain data — the records as they are stored: strings, numbers,
// booleans, null, arrays and objects. structuredClone needs iOS 15.4 and the app still
// launches on 15.0, where it threw: every Edit / Duplicate of a template and every
// save in the workout editor. Keys whose value is undefined are dropped, the same as
// when the record is written to IndexedDB or a backup.
export function clone<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}
