import { cleanUsername, isValidUsername } from './normalize.js';

export const DEFAULT_TIKTOK_USERNAME = 'prnk911';
export const LEGACY_TIKTOK_USERNAME = 'prank911';
export const OFFLINE_RETRY_MS = 12000;

export function migrateLiveUsername(value) {
  const cleaned = cleanUsername(value);
  if (cleaned.toLowerCase() === LEGACY_TIKTOK_USERNAME) return DEFAULT_TIKTOK_USERNAME;
  return cleaned;
}

export function resolveLiveUsername(queryUser, fallback = DEFAULT_TIKTOK_USERNAME) {
  const fromQuery = migrateLiveUsername(queryUser);
  if (fromQuery && isValidUsername(fromQuery)) return fromQuery;
  const cleanedFallback = migrateLiveUsername(fallback);
  if (cleanedFallback && isValidUsername(cleanedFallback)) return cleanedFallback;
  return DEFAULT_TIKTOK_USERNAME;
}

export function isOfflineError(message) {
  return /offline|not live|UserOffline|isn't online|is not online|not online/i.test(String(message || ''));
}

export function isWaitingForLiveError(message) {
  const text = String(message || '');
  return isOfflineError(text) || /user_not_found|19881007|Failed to retrieve Room ID|Failed to extract the SIGI_STATE|LIVE has ended|room.?id/i.test(text);
}

export function friendlyConnectMessage(username, errorMessage) {
  if (isWaitingForLiveError(errorMessage)) {
    return `بانتظار بدء بث @${username} على تيك توك — إعادة المحاولة تلقائياً`;
  }
  return `تعذّر الاتصال ببث @${username} — إعادة المحاولة تلقائياً`;
}
