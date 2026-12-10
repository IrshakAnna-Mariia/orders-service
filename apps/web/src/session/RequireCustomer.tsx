import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useSession } from './SessionProvider';

/** Route guard (T-801 Q3): unidentified visitors go to "/" and come back here after identifying. */
export function RequireCustomer() {
  const { customer } = useSession();
  const location = useLocation();
  if (!customer)
    return <Navigate to="/" replace state={{ from: `${location.pathname}${location.search}` }} />;
  return <Outlet />;
}
