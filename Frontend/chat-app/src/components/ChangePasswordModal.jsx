import { useState, useEffect, useRef } from 'react';
import { X, Eye, EyeOff, Check } from 'lucide-react';
import { changePasswordWithKeys } from '../crypto/keyBackup';
import './ChangePasswordModal.css';

// Modal for updating the logged-in user's password and re-wrapping their key backup
function ChangePasswordModal({ isOpen, userEmail, onClose }) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState('');
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const closeTimerRef = useRef(null);

  // Clear close timer on unmount
  useEffect(() => {
    return () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    };
  }, []);

  // Close modal on Escape key
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && !loading) {
        onClose?.();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, loading, onClose]);

  if (!isOpen) return null;

  // Validate password fields before submitting
  const validate = () => {
    const nextErrors = {};
    if (!currentPassword) {
      nextErrors.currentPassword = 'Current password is required';
    }
    if (!newPassword || newPassword.length < 10) {
      nextErrors.newPassword = 'New password must be at least 10 characters';
    } else if (newPassword.length > 128) {
      nextErrors.newPassword = 'New password must be 128 characters or less';
    } else if (newPassword === currentPassword) {
      nextErrors.newPassword = 'New password must be different';
    }
    if (confirmPassword !== newPassword) {
      nextErrors.confirmPassword = 'Passwords do not match';
    }
    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  };

  // Submit password update request
  const handleSubmit = async (e) => {
    e.preventDefault();
    setServerError('');
    if (!validate() || loading || success) return;

    try {
      setLoading(true);
      await changePasswordWithKeys(currentPassword, newPassword, userEmail);
      setSuccess(true);
      closeTimerRef.current = setTimeout(() => {
        onClose?.();
      }, 1200);
    } catch (error) {
      setServerError(
        error.response?.data?.message || error.message || 'Failed to update password'
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="modal-backdrop modal-backdrop-elevated"
      onClick={() => {
        if (!loading) onClose?.();
      }}
    >
      <div
        className="modal-card change-password-card"
        role="dialog"
        aria-modal="true"
        aria-label="Change password"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h3 className="modal-title">Change password</h3>
          <button
            type="button"
            className="modal-close-btn"
            onClick={() => {
              if (!loading) onClose?.();
            }}
            aria-label="Close dialog"
          >
            <X size={18} strokeWidth={1.75} />
          </button>
        </div>

        <form className="modal-body change-password-form" onSubmit={handleSubmit} noValidate>
          <div className="change-password-field">
            <label htmlFor="cp-current" className="change-password-label">
              Current password
            </label>
            <div className="change-password-input-wrap">
              <input
                id="cp-current"
                type={showCurrent ? 'text' : 'password'}
                className={`modal-input change-password-input ${errors.currentPassword ? 'input-error' : ''}`}
                value={currentPassword}
                onChange={(e) => {
                  setCurrentPassword(e.target.value);
                  if (errors.currentPassword) setErrors({ ...errors, currentPassword: '' });
                }}
                autoFocus
              />
              <button
                type="button"
                className="change-password-eye-btn"
                onClick={() => setShowCurrent((prev) => !prev)}
                aria-label={showCurrent ? 'Hide password' : 'Show password'}
              >
                {showCurrent ? <EyeOff size={17} strokeWidth={1.75} /> : <Eye size={17} strokeWidth={1.75} />}
              </button>
            </div>
            {errors.currentPassword && (
              <span className="change-password-error">{errors.currentPassword}</span>
            )}
          </div>

          <div className="change-password-field">
            <label htmlFor="cp-new" className="change-password-label">
              New password
            </label>
            <div className="change-password-input-wrap">
              <input
                id="cp-new"
                type={showNew ? 'text' : 'password'}
                className={`modal-input change-password-input ${errors.newPassword ? 'input-error' : ''}`}
                value={newPassword}
                onChange={(e) => {
                  setNewPassword(e.target.value);
                  if (errors.newPassword) setErrors({ ...errors, newPassword: '' });
                }}
              />
              <button
                type="button"
                className="change-password-eye-btn"
                onClick={() => setShowNew((prev) => !prev)}
                aria-label={showNew ? 'Hide password' : 'Show password'}
              >
                {showNew ? <EyeOff size={17} strokeWidth={1.75} /> : <Eye size={17} strokeWidth={1.75} />}
              </button>
            </div>
            {errors.newPassword && (
              <span className="change-password-error">{errors.newPassword}</span>
            )}
          </div>

          <div className="change-password-field">
            <label htmlFor="cp-confirm" className="change-password-label">
              Confirm new password
            </label>
            <div className="change-password-input-wrap">
              <input
                id="cp-confirm"
                type={showConfirm ? 'text' : 'password'}
                className={`modal-input change-password-input ${errors.confirmPassword ? 'input-error' : ''}`}
                value={confirmPassword}
                onChange={(e) => {
                  setConfirmPassword(e.target.value);
                  if (errors.confirmPassword) setErrors({ ...errors, confirmPassword: '' });
                }}
              />
              <button
                type="button"
                className="change-password-eye-btn"
                onClick={() => setShowConfirm((prev) => !prev)}
                aria-label={showConfirm ? 'Hide password' : 'Show password'}
              >
                {showConfirm ? <EyeOff size={17} strokeWidth={1.75} /> : <Eye size={17} strokeWidth={1.75} />}
              </button>
            </div>
            {errors.confirmPassword && (
              <span className="change-password-error">{errors.confirmPassword}</span>
            )}
          </div>

          {serverError && <div className="change-password-banner">{serverError}</div>}

          {success && (
            <div className="change-password-success">
              <Check size={16} strokeWidth={2} />
              <span>Password updated</span>
            </div>
          )}

          <button
            type="submit"
            className="modal-btn-primary change-password-submit"
            disabled={loading || success}
          >
            {loading ? 'Updating...' : 'Update password'}
          </button>
        </form>
      </div>
    </div>
  );
}

export default ChangePasswordModal;
