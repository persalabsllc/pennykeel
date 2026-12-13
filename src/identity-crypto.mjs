// Server-only authenticated encryption. Ciphertexts are bound to their purpose and member.
const text = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal: true});

function base64url(bytes) {
  // Chunk the spread to support longer encrypted records without overflowing the call stack.
  let binary='';
  for(let i=0;i<bytes.length;i+=8192) binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(binary).replaceAll('+','-').replaceAll('/','_').replace(/=+$/, '');
}

function decode(value) {
  if (typeof value !== 'string' || !/^[\w-]+$/.test(value)) throw Error('Invalid encoding.');
  const bytes = Uint8Array.from(atob(value.replaceAll('-','+').replaceAll('_','/')), c => c.charCodeAt(0));
  if (base64url(bytes) !== value) throw Error('Invalid encoding.');
  return bytes;
}

export function identityKeyConfigured(env) {
  const value = env?.PENNYKEEL_IDENTITY_KEY;
  if (typeof value !== 'string' || value.length !== 43) return false;
  try { return decode(value).length === 32; } catch { return false; }
}

function cryptoError() {
  return Object.assign(new Error('Secure account settings are temporarily unavailable.'), {status:503});
}

async function identityKey(env) {
  if (!identityKeyConfigured(env)) throw cryptoError();
  return crypto.subtle.importKey('raw',decode(env.PENNYKEEL_IDENTITY_KEY),'AES-GCM',false,['encrypt','decrypt']);
}

function aad(memberId,purpose) {
  if (typeof memberId !== 'string' || !memberId || typeof purpose !== 'string' || !purpose) throw cryptoError();
  return text.encode(JSON.stringify(['PennyKeel', 'identity', 1, memberId, purpose]));
}

export async function sealIdentity(env,memberId,purpose,value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(memberId,purpose)},
    await identityKey(env), text.encode(JSON.stringify(value)));
  return ['v1',base64url(iv),base64url(new Uint8Array(bytes))].join('.');
}

export async function openIdentity(env,memberId,purpose,encrypted) {
  try {
    const parts = encrypted.split('.');
    if (parts.length !== 3 || parts[0] !== 'v1') throw cryptoError();
    const iv = decode(parts[1]);
    if (iv.length !== 12) throw cryptoError();
    const bytes = await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:aad(memberId,purpose)},
      await identityKey(env), decode(parts[2]));
    return JSON.parse(decoder.decode(bytes));
  } catch { throw cryptoError(); }
}
