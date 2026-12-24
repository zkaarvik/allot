/** Text shared by the app and the server's messages. */

/** "1 item" or "3 items". */
export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
