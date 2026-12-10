import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { customerLookupSchema, type CustomerDto } from '@orders-service/shared';
import { useDemoCustomers, useLookupCustomer } from '../api/customers';
import { errorMessage } from '../api/errors';
import { useSession } from '../session/SessionProvider';

const button =
  'inline-flex items-center justify-center rounded-lg px-4 py-2.5 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60';

/** "Who are you?": email → POST /customers/lookup → session (T-801). */
export function IdentifyPage() {
  const { customer, identify, switchCustomer } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const returnTo = (location.state as { from?: string } | null)?.from ?? '/shop';

  const [email, setEmail] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const lookup = useLookupCustomer();
  const demo = useDemoCustomers();

  const identifyWith = (raw: string) => {
    const parsed = customerLookupSchema.safeParse({ email: raw });
    if (!parsed.success) {
      setFieldError('Enter a valid email address');
      return;
    }
    setFieldError(null);
    lookup.mutate(parsed.data, {
      onSuccess: (found: CustomerDto) => {
        identify(found);
        navigate(returnTo, { replace: true });
      },
    });
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    identifyWith(email);
  };

  if (customer) {
    return (
      <section className="mx-auto max-w-md rounded-xl border border-gray-200 bg-white p-6 shadow-sm">
        <h1 className="text-xl font-semibold">Welcome back, {customer.name}</h1>
        <p className="mt-1 text-sm text-gray-600">
          You are shopping as <span className="font-medium">{customer.email}</span> (
          {customer.deliveryCountry}, {customer.orderCurrency}).
        </p>
        <div className="mt-5 flex flex-col gap-2 sm:flex-row">
          <Link to={returnTo} className={`${button} bg-indigo-600 text-white hover:bg-indigo-700`}>
            Continue as {customer.name}
          </Link>
          <button
            type="button"
            onClick={switchCustomer}
            className={`${button} border border-gray-300 text-gray-700 hover:bg-gray-100`}
          >
            Switch customer
          </button>
        </div>
      </section>
    );
  }

  const error = fieldError ?? (lookup.isError ? errorMessage(lookup.error) : null);

  return (
    <div className="mx-auto flex max-w-md flex-col gap-6">
      <section className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm">
        <h1 className="text-xl font-semibold">Who are you?</h1>
        <p className="mt-1 text-sm text-gray-600">
          Enter the email of your customer account to start shopping.
        </p>

        <form onSubmit={onSubmit} noValidate className="mt-5 flex flex-col gap-3">
          <label htmlFor="email" className="text-sm font-medium text-gray-700">
            Email
          </label>
          <input
            id="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoFocus
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'email-error' : undefined}
            placeholder="you@example.com"
            className={`w-full rounded-lg border px-3 py-2.5 text-base shadow-sm focus:outline-none focus:ring-2 sm:text-sm ${
              error ? 'border-red-400 focus:ring-red-300' : 'border-gray-300 focus:ring-indigo-300'
            }`}
          />
          <p id="email-error" role="alert" aria-live="polite" className="min-h-5 text-sm text-red-600">
            {error}
          </p>
          <button
            type="submit"
            disabled={lookup.isPending}
            className={`${button} bg-indigo-600 text-white hover:bg-indigo-700`}
          >
            {lookup.isPending ? 'Looking you up…' : 'Continue'}
          </button>
        </form>
      </section>

      {import.meta.env.DEV && (
        <section
          aria-labelledby="demo-heading"
          className="rounded-xl border border-dashed border-gray-300 bg-white/60 p-5"
        >
          <h2 id="demo-heading" className="text-sm font-semibold text-gray-700">
            Demo customers
          </h2>
          <p className="mt-0.5 text-xs text-gray-500">
            Development only: pick one instead of typing an email.
          </p>
          {demo.isPending ? (
            <p className="mt-3 text-sm text-gray-500">Loading…</p>
          ) : demo.isError ? (
            <p className="mt-3 text-sm text-red-600">{errorMessage(demo.error)}</p>
          ) : demo.data.length === 0 ? (
            <p className="mt-3 text-sm text-gray-500">No customers yet. Run npm run db:seed.</p>
          ) : (
            <ul className="mt-3 grid gap-2 sm:grid-cols-2">
              {demo.data.map((c) => (
                <li key={c.email}>
                  <button
                    type="button"
                    disabled={lookup.isPending}
                    onClick={() => {
                      setEmail(c.email);
                      identifyWith(c.email);
                    }}
                    className="w-full rounded-lg border border-gray-200 px-3 py-2 text-left hover:border-indigo-300 hover:bg-indigo-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-60"
                  >
                    <span className="block text-sm font-medium text-gray-900">{c.name}</span>
                    <span className="block truncate text-xs text-gray-500">
                      {c.email} · {c.deliveryCountry} · {c.orderCurrency}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
