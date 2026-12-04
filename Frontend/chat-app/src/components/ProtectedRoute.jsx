import { Navigate, useLocation } from 'react-router-dom';
import { hasValidToken } from '../utils/authHelpers';
import { isValidChatId, PENDING_CHAT_STORAGE_KEY } from '../utils/pushNotifications';

// Redirect unauthenticated or expired-token users to /login (preserving valid ?chat= deep link)
function ProtectedRoute({ children }) {
  const location = useLocation();

  if (!hasValidToken()) {
    const chatId = new URLSearchParams(location.search).get('chat');
    if (isValidChatId(chatId)) {
      try {
        sessionStorage.setItem(PENDING_CHAT_STORAGE_KEY, chatId.trim());
      } catch {
        // Ignore storage errors
      }
    }
    return <Navigate to="/login" replace />;
  }
  return children;
}

export default ProtectedRoute;
