import { Route, Routes } from 'react-router-dom';
import { AppLayout } from './layout/AppLayout';
import { CartPage } from './pages/CartPage';
import { IdentifyPage } from './pages/IdentifyPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { OrderDetailsPage } from './pages/OrderDetailsPage';
import { OrdersPage } from './pages/OrdersPage';
import { ShopPage } from './pages/ShopPage';
import { RequireCustomer } from './session/RequireCustomer';

export function App() {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route path="/" element={<IdentifyPage />} />
        <Route element={<RequireCustomer />}>
          <Route path="/shop" element={<ShopPage />} />
          <Route path="/cart" element={<CartPage />} />
          <Route path="/orders" element={<OrdersPage />} />
          <Route path="/orders/:id" element={<OrderDetailsPage />} />
        </Route>
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
