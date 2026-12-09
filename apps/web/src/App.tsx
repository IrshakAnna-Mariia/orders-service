import { NavLink, Route, Routes } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from './api/client';

function HomePage() {
  const health = useQuery({ queryKey: ['health'], queryFn: api.health, refetchInterval: 5000, retry: false });
  return (
    <section className="card">
      <h1>orders-service Shop — Orders</h1>
      <p className="muted">
        Base setup: React + Vite + React Router + TanStack Query, talking to the API via the Vite proxy.
      </p>
      <p>
        API status:{' '}
        {health.isPending ? (
          <span className="badge">checking…</span>
        ) : health.isError ? (
          <span className="badge bad">{health.error.message}</span>
        ) : (
          <span className="badge ok">
            API {health.data.status} · DB {health.data.db}
          </span>
        )}
      </p>
    </section>
  );
}

export function App() {
  return (
    <>
      <header className="header">
        <div className="container row">
          <NavLink to="/" className="logo">
            orders-service Shop
          </NavLink>
          {/* nav links for Shop / Cart / My orders are added with their features */}
        </div>
      </header>
      <main className="container">
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="*" element={<p>Not found</p>} />
        </Routes>
      </main>
    </>
  );
}
