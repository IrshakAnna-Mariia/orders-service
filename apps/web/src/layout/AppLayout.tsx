import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { useSession } from '../session/SessionProvider';

const navLink = ({ isActive }: { isActive: boolean }) =>
  `rounded-md px-3 py-2 text-sm font-medium transition-colors ${
    isActive ? 'bg-indigo-50 text-indigo-700' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'
  }`;

/** Header (brand, nav, current customer, switch) + page. Wraps to two rows on narrow screens. */
export function AppLayout() {
  const { customer, switchCustomer } = useSession();
  const navigate = useNavigate();

  const onSwitch = () => {
    switchCustomer();
    navigate('/', { replace: true });
  };

  return (
    <div className="min-h-screen bg-gray-50 text-gray-900">
      <header className="border-b border-gray-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
          <NavLink to={customer ? '/shop' : '/'} className="text-lg font-bold text-indigo-600">
            orders-service Shop
          </NavLink>

          {customer && (
            <>
              <nav aria-label="Main" className="order-3 flex w-full gap-1 sm:order-none sm:w-auto">
                <NavLink to="/shop" className={navLink}>
                  Shop
                </NavLink>
                {/* T-802 adds the item-count badge to Cart */}
                <NavLink to="/cart" className={navLink}>
                  Cart
                </NavLink>
                <NavLink to="/orders" className={navLink}>
                  My orders
                </NavLink>
              </nav>

              <div className="ml-auto flex items-center gap-3">
                <div className="text-right leading-tight">
                  <p className="max-w-[10rem] truncate text-sm font-medium sm:max-w-none">{customer.name}</p>
                  <p className="text-xs text-gray-500">
                    {customer.deliveryCountry} · {customer.orderCurrency}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onSwitch}
                  className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                >
                  Switch customer
                </button>
              </div>
            </>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-6">
        <ErrorBoundary>
          <Outlet />
        </ErrorBoundary>
      </main>
    </div>
  );
}
