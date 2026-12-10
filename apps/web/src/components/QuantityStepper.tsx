import { useEffect, useState } from 'react';

interface Props {
  value: number;
  max: number;
  onChange: (value: number) => void;
  /** Accessible name of the product, e.g. "Oslo Sofa" → "Quantity of Oslo Sofa". */
  label: string;
  disabled?: boolean;
}

const stepButton =
  'flex h-10 w-10 items-center justify-center text-lg text-gray-700 hover:bg-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 disabled:cursor-not-allowed disabled:text-gray-300 disabled:hover:bg-transparent';

/** − [n] + with keyboard input; the value always stays within 1..max. 40px targets for touch. */
export function QuantityStepper({ value, max, onChange, label, disabled }: Props) {
  // Local text so the field can be empty while typing; committed on blur/Enter.
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);

  const commit = (raw: string) => {
    const n = Number.parseInt(raw, 10);
    const next = Number.isNaN(n) ? value : Math.max(1, Math.min(n, max));
    setText(String(next));
    if (next !== value) onChange(next);
  };

  return (
    <div
      role="group"
      aria-label={`Quantity of ${label}`}
      className={`inline-flex items-center overflow-hidden rounded-lg border ${disabled ? 'border-gray-200 bg-gray-50' : 'border-gray-300 bg-white'}`}
    >
      <button
        type="button"
        className={stepButton}
        onClick={() => onChange(value - 1)}
        disabled={disabled || value <= 1}
        aria-label={`Decrease quantity of ${label}`}
      >
        −
      </button>
      <input
        type="number"
        inputMode="numeric"
        min={1}
        max={max}
        value={text}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit(e.currentTarget.value);
        }}
        aria-label={`Quantity of ${label}`}
        className="h-10 w-12 border-x border-gray-200 text-center text-base [appearance:textfield] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 disabled:bg-transparent disabled:text-gray-400 sm:text-sm [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <button
        type="button"
        className={stepButton}
        onClick={() => onChange(value + 1)}
        disabled={disabled || value >= max}
        aria-label={`Increase quantity of ${label}`}
      >
        +
      </button>
    </div>
  );
}
