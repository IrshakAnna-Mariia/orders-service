import { Route, Routes } from 'react-router-dom';
import { AppLayout } from './layout/AppLayout';
import { ComingSoonPage } from './pages/ComingSoonPage';
import { IdentifyPage } from './pages/IdentifyPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { RequireCustomer } from './session/RequireCustomer';

export function App() {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route path="/" element={<IdentifyPage />} />
        <Route element={<RequireCustomer />}>
          <Route path="/shop" element={<ComingSoonPage title="Shop" ticket="T-802" />} />
          <Route path="/cart" element={<ComingSoonPage title="Cart" ticket="T-802" />} />
          <Route path="/orders" element={<ComingSoonPage title="My orders" ticket="T-804" />} />
          <Route path="/orders/:id" element={<ComingSoonPage title="Order details" ticket="T-804" />} />
        </Route>
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
