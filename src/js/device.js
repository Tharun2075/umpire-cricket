/**
 * Device fingerprint — generates a stable ID for this browser session.
 * Not a security boundary, just a loggable identifier for the audit trail.
 */
export function getDeviceId() {
  const STORAGE_KEY = 'umpire_device_id';
  let id = localStorage.getItem(STORAGE_KEY);
  if (!id) {
    const random = Math.random().toString(36).substring(2, 10);
    id = `dev_${random}`;
    localStorage.setItem(STORAGE_KEY, id);
  }
  return id;
}
