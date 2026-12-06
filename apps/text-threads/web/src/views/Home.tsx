import { Navigate } from 'react-router-dom';
import type { ViewRoute } from '../App';

/** `/` has no screen of its own: it opens the thread list. */
export const route: ViewRoute = { path: '/', title: 'Home' };

export default function Home() {
  return <Navigate to="/threads" replace />;
}
