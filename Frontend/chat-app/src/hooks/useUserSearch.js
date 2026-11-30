import { useState, useEffect, useRef } from 'react';
import api from '../api/api';

// Shared 300ms debounced /api/users search hook for user picker modals
export const useUserSearch = (isOpen, searchTerm, { filterUsers, onError } = {}) => {
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(false);
  const filterRef = useRef(filterUsers);
  const onErrorRef = useRef(onError);

  useEffect(() => {
    filterRef.current = filterUsers;
    onErrorRef.current = onError;
  }, [filterUsers, onError]);

  useEffect(() => {
    if (!isOpen) return;

    let active = true;
    const debounceTimer = setTimeout(async () => {
      setLoading(true);
      try {
        const trimmed = searchTerm.trim();
        const response = await api.get('/users', {
          params: trimmed ? { search: trimmed } : {},
        });

        if (!active) return;
        const list = Array.isArray(response.data)
          ? response.data
          : response.data?.users || [];
        setUsers(filterRef.current ? filterRef.current(list) : list);
      } catch (error) {
        if (!active) return;
        onErrorRef.current?.(error.response?.data?.message || 'Failed to load users');
        setUsers([]);
      } finally {
        if (active) setLoading(false);
      }
    }, 300);

    return () => {
      active = false;
      clearTimeout(debounceTimer);
    };
  }, [isOpen, searchTerm]);

  return { users, loading };
};
