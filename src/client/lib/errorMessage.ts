/** What to show for something thrown: an error's own message, or whatever it was as text. */
export const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));
