export const pages = {
  '/credit-plan.mjs': {file:'credit-plan.mjs',type:'text/javascript; charset=utf-8'},
  '/credit-editor.mjs': {file:'credit-editor.mjs',type:'text/javascript; charset=utf-8'},
  '/credit-view.mjs': {file:'credit-view.mjs',type:'text/javascript; charset=utf-8'},
  '/credit.css': {file:'credit.css',type:'text/css; charset=utf-8'},
  '/spending-chat.mjs': {file:'spending-chat.mjs',type:'text/javascript; charset=utf-8'},
  '/pay-history.mjs': {file:'pay-history.mjs',type:'text/javascript; charset=utf-8'},
  '/pay-history-chat.mjs': {file:'pay-history-chat.mjs',type:'text/javascript; charset=utf-8'},
  '/household-chat.mjs': {file:'household-chat.mjs',type:'text/javascript; charset=utf-8'},
  '/savings-time.mjs': {file:'savings-time.mjs',type:'text/javascript; charset=utf-8'},
  '/goal-chat.mjs': {file:'goal-chat.mjs',type:'text/javascript; charset=utf-8'},
  '/priority-chat.mjs': {file:'priority-chat.mjs',type:'text/javascript; charset=utf-8'},
  '/roadmap.mjs': {file:'roadmap.mjs',type:'text/javascript; charset=utf-8'},
  '/saving.mjs': {file:'saving.mjs',type:'text/javascript; charset=utf-8'},
  '/outlook.mjs': {file:'outlook.mjs',type:'text/javascript; charset=utf-8'},
  '/outlook.css': {file:'outlook.css',type:'text/css; charset=utf-8'},
  '/roadmap.css': {file:'roadmap.css',type:'text/css; charset=utf-8'},
  '/payday-report.css': {file:'payday-report.css',type:'text/css; charset=utf-8'},
  '/purchase-date.mjs': {file:'purchase-date.mjs', type:'text/javascript; charset=utf-8'},
  '/purchase.mjs': {file:'purchase.mjs', type:'text/javascript; charset=utf-8'},
  '/mobile.css': {file:'mobile.css', type:'text/css; charset=utf-8'},
  '/bills.css': {file:'bills.css', type:'text/css; charset=utf-8'},
  '/penney.css': {file:'penney.css', type:'text/css; charset=utf-8'},
  '/autopay.css': {file:'autopay.css', type:'text/css; charset=utf-8'},
  '/activity.css': {file:'activity.css', type:'text/css; charset=utf-8'},
  '/budget.css': {file:'budget.css', type:'text/css; charset=utf-8'},
  '/mobile.mjs': {file:'mobile.mjs', type:'text/javascript; charset=utf-8'},
  '/bill-status.mjs': {file:'bill-status.mjs', type:'text/javascript; charset=utf-8'},
  '/penney.mjs': {file:'penney.mjs', type:'text/javascript; charset=utf-8'},
  '/autopay.mjs': {file:'autopay.mjs', type:'text/javascript; charset=utf-8'},
  '/activity.mjs': {file:'activity.mjs', type:'text/javascript; charset=utf-8'},
  '/budget.mjs': {file:'budget.mjs', type:'text/javascript; charset=utf-8'},
  '/ai-privacy.mjs': {file:'ai-privacy.mjs', type:'text/javascript; charset=utf-8'},
  '/': {file:'index.html', type:'text/html; charset=utf-8'},
  '/index.html': {file:'index.html', type:'text/html; charset=utf-8'},
  '/pilot.mjs': {file:'pilot.mjs', type:'text/javascript; charset=utf-8'},
  '/live-setup.mjs': {file:'live-setup.mjs', type:'text/javascript; charset=utf-8'},
  '/pilot.css': {file:'pilot.css', type:'text/css; charset=utf-8'},
  '/coach-editor.mjs': {file:'coach-editor.mjs', type:'text/javascript; charset=utf-8'},
  '/coach-voice.mjs': {file:'coach-voice.mjs', type:'text/javascript; charset=utf-8'},
  '/coach-editor.css': {file:'coach-editor.css', type:'text/css; charset=utf-8'},
  '/paycheck.mjs': {file:'paycheck.mjs', type:'text/javascript; charset=utf-8'},
  '/paycheck.css': {file:'paycheck.css', type:'text/css; charset=utf-8'},
  '/alerts.mjs': {file:'alerts.mjs', type:'text/javascript; charset=utf-8'},
  '/alerts.css': {file:'alerts.css', type:'text/css; charset=utf-8'},
  '/push-client.mjs': {file:'push-client.mjs', type:'text/javascript; charset=utf-8'},
  '/alerts-sw.js': {file:'alerts-sw.js', type:'text/javascript; charset=utf-8'},
  '/manifest.webmanifest': {file:'manifest.webmanifest', type:'application/manifest+json'},
  '/icon-180.png': {file:'icon-180.png', type:'image/png'},
  '/icon-192.png': {file:'icon-192.png', type:'image/png'},
  '/icon-512.png': {file:'icon-512.png', type:'image/png'},
  '/app.js': {file:'app.js', type:'text/javascript; charset=utf-8'},
  '/projection.mjs': {file:'projection.mjs', type:'text/javascript; charset=utf-8'},
  '/payday.mjs': {file:'payday.mjs', type:'text/javascript; charset=utf-8'},
  '/plan-status.mjs': {file:'plan-status.mjs',type:'text/javascript; charset=utf-8'},
  '/bank-refresh.mjs': {file:'bank-refresh.mjs', type:'text/javascript; charset=utf-8'},
  '/forecast.mjs': {file:'forecast.mjs', type:'text/javascript; charset=utf-8'},
  '/spending.mjs': {file:'spending.mjs', type:'text/javascript; charset=utf-8'},
  '/authenticator-qr.mjs': {file:'authenticator-qr.mjs', type:'text/javascript; charset=utf-8'},
  '/qr-generator-2.0.4.mjs': {file:'qr-generator-2.0.4.mjs', type:'text/javascript; charset=utf-8'},
  '/styles.css': {file:'styles.css', type:'text/css; charset=utf-8'},
};

export function protect(response) {
  const result = new Response(response.body, response);
  const headers = result.headers;
  headers.set('X-Content-Type-Options','nosniff');
  headers.set('Referrer-Policy','same-origin');
  headers.set('Cache-Control','no-store');
  headers.set('Permissions-Policy','camera=(), microphone=(), geolocation=()');
  headers.set('Content-Security-Policy', [
    "default-src 'self'", "base-uri 'self'", "object-src 'none'", "form-action 'self'",
    "script-src 'self' https://cdn.plaid.com", "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https://cdn.plaid.com", "font-src 'self'", "frame-src https://cdn.plaid.com https://*.plaid.com",
    "connect-src 'self' https://sandbox.plaid.com https://*.plaid.com",
  ].join('; '));
  return result;
}

export function serverFailure() {
  return Response.json({error:'The request could not be completed. Please refresh and try again.'}, {status:500});
}
