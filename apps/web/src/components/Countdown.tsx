import { useEffect, useState } from 'react';

/**
 * Time left until `expiresAt`, by the server clock: `serverTime` was read by the DB when the data was fetched
 * (`receivedAt`, client clock), so a wrong browser clock doesn't move the deadline. Display only: the server
 * decides whether a payment is in time.
 */
export function useRemainingMs(expiresAt: string, serverTime: string, receivedAt: number): number {
  const offset = Date.parse(serverTime) - receivedAt; // server clock − client clock
  const compute = () => Date.parse(expiresAt) - (Date.now() + offset);
  const [remaining, setRemaining] = useState(compute);
  useEffect(() => {
    setRemaining(compute());
    const id = setInterval(() => setRemaining(compute()), 1_000);
    return () => clearInterval(id);
    // compute() depends only on expiresAt and offset
  }, [expiresAt, offset]);
  return remaining;
}

const pad = (n: number) => String(n).padStart(2, '0');

export function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function Countdown({ remainingMs }: { remainingMs: number }) {
  const urgent = remainingMs < 60_000;
  return (
    <p
      className={`rounded-lg px-3 py-2 text-sm ${urgent ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-900'}`}
      role="timer"
      aria-live="off"
    >
      Time left to pay:{' '}
      <span className="font-mono font-semibold tabular-nums">{formatRemaining(remainingMs)}</span>
    </p>
  );
}
