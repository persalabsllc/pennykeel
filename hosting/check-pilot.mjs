// Explicit opt-in for a production setup check. No user, Link session or bank Item is created.
// Report only fixed status labels. Do not log errors, identifiers, credentials or API responses.
import {identityKeyConfigured} from '../src/identity-crypto.mjs';
import {checkPilotCredentials} from '../src/pilot-provider.mjs';
import {createGatewayDatabase} from './d1-client.mjs';

export async function checkSetup(env,openDb=createGatewayDatabase) {
  if(env.VERCEL_ENV!=='production'||!env.VERCEL_GIT_COMMIT_MESSAGE?.includes('[check-pilot]')) return null;
  const key=env.PENNYKEEL_LIVE_KEY, id=env.PENNYKEEL_LIVE_MEMBER_ID;
  const checks={
    origin:env.PENNYKEEL_LIVE_ORIGIN==='https://pennykeel.vercel.app',
    encryption:identityKeyConfigured(env) && identityKeyConfigured({PENNYKEEL_IDENTITY_KEY:key}) && key!==env.PENNYKEEL_IDENTITY_KEY,
    enrollment:'unverified',plaid:'unverified'
  };
  if(!checks.origin||!checks.encryption) return checks;
  try {
    const ready=id && await openDb(env).prepare(
      "SELECT 1 AS ready FROM mfa_factors f JOIN members m ON m.id=f.member_id WHERE f.member_id=? AND f.active=1 AND m.email NOT LIKE ? LIMIT 1"
    ).bind(id,'sample-%@example.invalid').first();
    checks.enrollment=ready?.ready===1?'ready':'check-member-or-mfa';
  } catch { checks.enrollment='unreachable'; }
  const client=env.PLAID_PRODUCTION_CLIENT_ID?.trim();
  const secret=env.PLAID_PRODUCTION_SECRET?.trim();
  if(!client || !secret) checks.plaid='missing-key';
  else if(client===secret) checks.plaid='identical-fields';
  else if(!/^[!-~]+$/.test(client)) checks.plaid='client-id-format';
  else if(!/^[!-~]+$/.test(secret)) checks.plaid='secret-format';
  else try {
    checks.plaid=await checkPilotCredentials(env)?'accepted':'unexpected-response';
  } catch(error) {
    checks.plaid=error.setupReason || 'check-credentials-or-service';
    // A format hint is useful only after rejection. Avoid relying on lengths for authentication.
    if(checks.plaid==='INVALID_API_KEYS' && !/^[0-9a-f]{24}$/i.test(client))
      checks.plaid='rejected-check-client-id';
  }
  return checks;
}

if(import.meta.main) {
  const outcome=await checkSetup(process.env);
  if(outcome) console.log('PennyKeel readiness',JSON.stringify(outcome));
}
