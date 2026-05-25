import { useCallback, useEffect, useState } from 'react';

const APP_NAME = 'Nexus Chat';

export function useNotifications() {
  const [permission, setPermission] = useState(
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported',
  );

  useEffect(() => {
    if (typeof Notification === 'undefined') return;
    setPermission(Notification.permission);
  }, []);

  const requestPermission = useCallback(async () => {
    if (typeof Notification === 'undefined') return 'unsupported';
    if (Notification.permission === 'granted') {
      setPermission('granted');
      return 'granted';
    }
    const result = await Notification.requestPermission();
    setPermission(result);
    return result;
  }, []);

  /**
   * Show a browser notification when the tab is unfocused.
   * @param {string} title   - Notification title
   * @param {string} body    - Notification body
   * @param {string} [icon]  - Optional icon URL
   * @param {function} [onClick] - Callback when notification is clicked
   */
  const sendNotification = useCallback(
    (title, body, { icon, onClick } = {}) => {
      if (
        typeof Notification === 'undefined' ||
        Notification.permission !== 'granted' ||
        document.visibilityState === 'visible'
      ) return;

      const n = new Notification(`${APP_NAME} — ${title}`, {
        body,
        icon:   icon ?? '/favicon.svg',
        badge:  '/favicon.svg',
        silent: false,
      });

      if (onClick) {
        n.addEventListener('click', () => {
          window.focus();
          onClick();
          n.close();
        });
      }

      // Auto-close after 8 seconds
      setTimeout(() => n.close(), 8000);
    },
    [],
  );

  return { permission, requestPermission, sendNotification };
}
