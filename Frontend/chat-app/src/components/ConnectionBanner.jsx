import { Check } from 'lucide-react';
import './ConnectionBanner.css';

// Fixed top-center pill showing socket connection or reconnect state
function ConnectionBanner({ status }) {
  if (!status || status === 'connected') return null;

  return (
    <div className={`connection-banner is-${status}`} role="status" aria-live="polite">
      {status === 'restored' ? (
        <>
          <Check size={14} strokeWidth={2.25} className="connection-banner-check" />
          <span className="connection-banner-restored">Connected</span>
        </>
      ) : (
        <>
          <span className="connection-banner-spinner" aria-hidden="true" />
          <span>{status === 'reconnecting' ? 'Reconnecting...' : 'Connecting...'}</span>
        </>
      )}
    </div>
  );
}

export default ConnectionBanner;
