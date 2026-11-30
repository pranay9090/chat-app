// ============================================================================
// Axios API Client
// Centralized HTTP client configured for the backend API
// ============================================================================

import axios from 'axios';
import { BASE_URL } from "../config";

// Create an axios instance with base URL pointing to the Express server
const api = axios.create({
  baseURL: `${BASE_URL}/api`,
  timeout: 60000,
});

// Request interceptor: reads JWT token from localStorage and attaches it
api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('token');

    // If token exists, add it to Authorization header
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }

    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

// Response interceptor: redirect to login if unauthorized on protected requests
api.interceptors.response.use(
  (response) => response,
  (error) => {
    const requestUrl = error.config?.url || '';
    const isAuthRequest =
      requestUrl.includes('/auth/login') || requestUrl.includes('/auth/register');

    if (error.response && error.response.status === 401 && !isAuthRequest) {
      localStorage.removeItem('token');
      localStorage.removeItem('user');
      if (window.location.pathname !== '/login') {
        window.location.href = '/login';
      }
    }
    return Promise.reject(error);
  }
);

export default api;
