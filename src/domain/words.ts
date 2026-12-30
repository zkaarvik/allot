/** Text shared by the app and the server's messages. */

/** "1 item" or "3 items". */
export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Whether two names would be taken for the same one: capitals make no difference, accents do. */
export const sameName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;
