import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { errorMessage } from './api/errors';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Toaster } from './components/Toaster';
import { showToast } from './components/toast';
import { SessionProvider } from './session/SessionProvider';
import './styles.css';

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 5_000 } },
  // Failed background reads surface as a toast; mutations show their errors inline where the user acted, and so do
  // queries marked `meta.inlineErrors` (e.g. the checkout quote, whose coupon/stock errors belong next to the cart).
  queryCache: new QueryCache({
    onError: (error, query) => {
      if (!query.meta?.inlineErrors) showToast(errorMessage(error));
    },
  }),
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <SessionProvider>
            <App />
          </SessionProvider>
        </BrowserRouter>
        <Toaster />
      </QueryClientProvider>
    </ErrorBoundary>
  </React.StrictMode>,
);
