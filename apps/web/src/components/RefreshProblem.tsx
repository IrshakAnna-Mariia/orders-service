import { errorMessage } from '../api/errors';

/** A refresh failed but older data is on screen: say so, keep the page usable, offer a retry. */
export function RefreshProblem({
  error,
  retrying,
  onRetry,
}: {
  error: unknown;
  retrying: boolean;
  onRetry: () => void;
}) {
  return (
    <div
      role="status"
      className="mb-4 flex flex-col gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 sm:flex-row sm:items-center sm:justify-between"
    >
      <p>Couldn&apos;t refresh ({errorMessage(error)}). Showing the last known state.</p>
      <button
        type="button"
        onClick={onRetry}
        disabled={retrying}
        className="shrink-0 rounded-md border border-amber-300 bg-white px-3 py-1 font-medium hover:bg-amber-100 disabled:opacity-50"
      >
        {retrying ? 'Retrying…' : 'Retry now'}
      </button>
    </div>
  );
}
