/** What went wrong, read out as it appears. */
export function Problem({ message }: { message: string | null }) {
  return message ? (
    <p role="alert" className="text-negative">
      {message}
    </p>
  ) : null;
}
