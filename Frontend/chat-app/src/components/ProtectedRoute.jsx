import { Navigate } from 'react-router-dom';
import { hasValidToken } from '../utils/authHelpers';

// Redirect unauthenticated or expired-token users to /login
function ProtectedRoute({ children }) {
  if (!hasValidToken()) {
    return <Navigate to="/login" replace />;
  }
  return children;
}

export default ProtectedRoute;
